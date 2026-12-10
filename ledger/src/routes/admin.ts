/**
 * Admin endpoints. Two ways in (see app.ts): a Clerk session of a user listed in ADMIN_USER_IDS whose second factor
 * was verified recently, or a request signed with LEDGER_ADMIN_SECRET by the owner's admin command line
 * (scripts/admin.mjs; the actor is then "cli"). Every change is journaled and logged with the actor and, for Clerk
 * admins, the session id. Adjustments need an idempotency key and are capped per call and per actor per 24 hours;
 * the other changes take an optional key, and with one they apply at most once.
 */
import type { Ctx } from "../context";
import { USER_ID_RE } from "../env";
import { ApiError, JSON_LIMIT, badRequest, conflict, intField, json, notFound, parseJsonObject, readBody, stringField } from "../http";
import { InsufficientForAdjust, effectiveBalance, holdJson, type AccountRow, type AdminLogKeyRow } from "../ledger";

const KEY_RE = /^[A-Za-z0-9_.:-]{8,80}$/;
/** Largest adjustment (either way) in one call. */
export const MAX_ADJUST = 10_000;
/** Journal rows the account view returns by default, and at most (`?entries=`). */
const VIEW_ENTRIES = 50;
const MAX_VIEW_ENTRIES = 200;

function actorOf(ctx: Ctx): string {
  if (!ctx.userId) throw new Error("admin route without a user");
  return ctx.userId;
}

/** The JSON body: already read (and covered by the signature) on a signed request, else read here. */
async function bodyOf(ctx: Ctx): Promise<Record<string, unknown>> {
  return parseJsonObject(ctx.body ?? (await readBody(ctx.req, JSON_LIMIT)));
}

/** An optional reason (3 to 200 characters), or null. */
function optionalReason(body: Record<string, unknown>): string | null {
  if (body.reason === undefined || body.reason === null) return null;
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 3 || reason.length > 200) throw badRequest("reason must be 3 to 200 characters.", "BAD_FIELD", { field: "reason" });
  return reason;
}

/** An optional idempotency key, namespaced by the action, or null. */
function optionalKey(body: Record<string, unknown>, action: string): string | null {
  if (body.key === undefined || body.key === null) return null;
  return `${action}:${stringField(body, "key", KEY_RE)}`;
}

/** A key used before: the same change again is a no-op (replayed), a different one a conflict. */
function replayed(earlier: AdminLogKeyRow | null, userId: string): boolean {
  if (!earlier) return false;
  if (earlier.target_user !== userId) throw conflict("This key was already used for a different change.", "KEY_CONFLICT");
  return true;
}

function accountJson(a: AccountRow, now: number) {
  return {
    userId: a.user_id,
    status: a.status,
    frozenReason: a.frozen_reason,
    adminFrozen: a.admin_frozen === 1,
    balance: effectiveBalance(a, now),
    stored: { daily: a.daily_remaining, dailyDay: a.daily_day, plan: a.plan_remaining, planId: a.plan_id, planStartedAt: a.plan_started_at, planExpiresAt: a.plan_expires_at, topup: a.topup_remaining, held: a.held },
    eligibility: a.eligibility,
    emailVerified: a.email_verified,
    checkedAt: a.checked_at,
    createdAt: a.created_at,
    updatedAt: a.updated_at,
  };
}

export async function postAdjust(ctx: Ctx): Promise<Response> {
  const actor = actorOf(ctx);
  const body = await bodyOf(ctx);
  const userId = stringField(body, "userId", USER_ID_RE);
  const amount = intField(body, "amount", -MAX_ADJUST, MAX_ADJUST);
  if (amount === 0) throw badRequest("amount must not be 0.", "BAD_FIELD", { field: "amount" });
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  if (reason.length < 3 || reason.length > 200) throw badRequest("reason must be 3 to 200 characters.", "BAD_FIELD", { field: "reason" });
  // A key the caller chooses (e.g. the ticket id), so a retry of the same adjustment cannot apply it twice.
  if (body.key === undefined) throw badRequest("key is required (8 to 80 characters, the same for a retry).", "BAD_FIELD", { field: "key" });
  const key = stringField(body, "key", KEY_RE);
  const idemKey = `adjust:${key}`;
  try {
    const { entry, account, applied } = await ctx.ledger.adjust(userId, amount, idemKey, actor, reason, ctx.now, {
      dailyCap: ctx.cfg.adminAdjustPerDay,
      sessionId: ctx.sessionId,
    });
    if (!entry) {
      ctx.deps.log({ level: "warn", event: "admin_adjust_capped", actor, userId, amount });
      throw new ApiError(429, "ADJUST_DAILY_CAP", `Adjustments are capped at ${ctx.cfg.adminAdjustPerDay} credits per admin per 24 hours.`);
    }
    if (entry.kind !== "adjust" || entry.user_id !== userId || entry.d_topup !== amount) {
      throw conflict("This key was already used for a different adjustment.", "ADJUST_CONFLICT");
    }
    if (applied) ctx.deps.log({ level: "info", event: "admin_adjust", actor, userId, amount });
    return json(200, { key, amount, replayed: !applied, account: accountJson(account, ctx.now) });
  } catch (err) {
    if (err instanceof InsufficientForAdjust) throw conflict("The top-up bucket does not have that many credits.", "INSUFFICIENT_TOPUP");
    throw err;
  }
}

async function setFrozen(ctx: Ctx, frozen: boolean): Promise<Response> {
  const actor = actorOf(ctx);
  const body = await bodyOf(ctx);
  const userId = stringField(body, "userId", USER_ID_RE);
  if (body.clearDisputes !== undefined && typeof body.clearDisputes !== "boolean") {
    throw badRequest("clearDisputes must be true or false.", "BAD_FIELD", { field: "clearDisputes" });
  }
  const clearDisputes = !frozen && body.clearDisputes === true;
  const reason = optionalReason(body);
  const idemKey = optionalKey(body, frozen ? "freeze" : "unfreeze");
  const { account, earlier } = await ctx.ledger.setFrozen(userId, frozen, actor, ctx.now, { clearDisputes, sessionId: ctx.sessionId, reason, idemKey });
  const again = replayed(earlier, userId);
  if (!again) ctx.deps.log({ level: "info", event: frozen ? "admin_freeze" : "admin_unfreeze", actor, userId, clearDisputes, status: account.status });
  return json(200, { replayed: again, account: accountJson(account, ctx.now) });
}

export const postFreeze = (ctx: Ctx) => setFrozen(ctx, true);
/** Lifts an admin freeze. A chargeback freeze stays unless the body says clearDisputes: true. */
export const postUnfreeze = (ctx: Ctx) => setFrozen(ctx, false);

/** Takes the email identity away from an account (it stops getting daily credits; the identity is free again). */
export async function postReleaseIdentity(ctx: Ctx): Promise<Response> {
  const actor = actorOf(ctx);
  const body = await bodyOf(ctx);
  const userId = stringField(body, "userId", USER_ID_RE);
  const { account, earlier } = await ctx.ledger.releaseIdentity(userId, actor, ctx.sessionId, ctx.now, optionalKey(body, "release"));
  if (!account) throw notFound("No such account.", "ACCOUNT_NOT_FOUND");
  const again = replayed(earlier, userId);
  if (!again) ctx.deps.log({ level: "info", event: "admin_identity_release", actor, userId });
  return json(200, { replayed: again, account: accountJson(account, ctx.now) });
}

/** Asks for a new eligibility check on the account's next GET /v1/me (any state except eligible). */
export async function postRecheck(ctx: Ctx): Promise<Response> {
  const actor = actorOf(ctx);
  const body = await bodyOf(ctx);
  const userId = stringField(body, "userId", USER_ID_RE);
  const { account, earlier } = await ctx.ledger.recheckEligibility(userId, actor, ctx.sessionId, ctx.now, optionalKey(body, "recheck"));
  if (!account) throw notFound("No such account.", "ACCOUNT_NOT_FOUND");
  const again = replayed(earlier, userId);
  if (!again) ctx.deps.log({ level: "info", event: "admin_recheck", actor, userId, eligibility: account.eligibility });
  return json(200, { replayed: again, account: accountJson(account, ctx.now) });
}

export async function getAdminAccount(ctx: Ctx): Promise<Response> {
  const userId = ctx.params[0] ?? "";
  if (!USER_ID_RE.test(userId)) throw badRequest("Bad user id.", "BAD_USER");
  const wanted = ctx.url.searchParams.get("entries");
  let entries = VIEW_ENTRIES;
  if (wanted !== null) {
    if (!/^\d{1,3}$/.test(wanted) || Number(wanted) < 1 || Number(wanted) > MAX_VIEW_ENTRIES) {
      throw badRequest(`entries must be a whole number from 1 to ${MAX_VIEW_ENTRIES}.`, "BAD_FIELD", { field: "entries" });
    }
    entries = Number(wanted);
  }
  const view = await ctx.ledger.adminView(userId, entries);
  return json(200, {
    account: view.account ? accountJson(view.account, ctx.now) : null,
    activeHolds: view.activeHolds.map(holdJson),
    entries: view.entries,
    payments: view.payments,
    orders: view.orders,
    disputes: view.disputes,
    openClaims: view.openClaims,
    log: view.log,
  });
}
