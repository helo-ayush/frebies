/** Worker-to-worker endpoints (HMAC signed): reserve, heartbeat, capture, release, balance. */
import { nextDailyResetAt } from "../../../lib/billing/catalog";
import type { Ctx } from "../context";
import { HOLD_ID_RE, TOOL_RE, USER_ID_RE } from "../env";
import { ApiError, badRequest, intField, isRecord, json, notFound, parseJsonObject, stringField } from "../http";
import { effectiveBalance, holdJson, type AccountRow, type HoldRow } from "../ledger";

export const MAX_HOLD_AMOUNT = 100_000;
/** Holds are kept forever (the journal points at them), so their free-form meta stays small. */
export const MAX_META_CHARS = 256;
const MAX_EXTEND_IDS = 100;
const DEFAULT_TTL_SEC = 900;

function bodyOf(ctx: Ctx): Record<string, unknown> {
  return parseJsonObject(ctx.body ?? new Uint8Array(0));
}

function holdIdParam(ctx: Ctx): string {
  const id = ctx.params[0] ?? "";
  if (!HOLD_ID_RE.test(id)) throw badRequest("Bad hold id.", "BAD_HOLD_ID");
  return id;
}

function result(ctx: Ctx, hold: HoldRow, account: AccountRow) {
  return { hold: holdJson(hold), balance: effectiveBalance(account, ctx.now) };
}

export async function postHold(ctx: Ctx): Promise<Response> {
  const body = bodyOf(ctx);
  const holdId = stringField(body, "holdId", HOLD_ID_RE);
  const userId = stringField(body, "userId", USER_ID_RE);
  const amount = intField(body, "amount", 1, MAX_HOLD_AMOUNT);
  const tool = stringField(body, "tool", TOOL_RE);
  const priceVersion = intField(body, "priceVersion", 1, 1_000_000);
  const ttlSec = intField(body, "ttlSec", 30, 86_400, DEFAULT_TTL_SEC);
  let metaJson: string | null = null;
  if (body.meta !== undefined && body.meta !== null) {
    if (!isRecord(body.meta)) throw badRequest("meta must be an object.", "BAD_META");
    metaJson = JSON.stringify(body.meta);
    if (metaJson.length > MAX_META_CHARS) throw badRequest(`meta must be at most ${MAX_META_CHARS} JSON characters.`, "BAD_META");
  }

  const out = await ctx.ledger.reserve({ holdId, userId, amount, tool, priceVersion, metaJson, ttlMs: ttlSec * 1000 }, ctx.now);
  switch (out.kind) {
    case "ok":
      return json(200, result(ctx, out.hold, out.account));
    case "closed":
      // The same request again after its hold was settled: nothing was charged now. A worker that lost the
      // first answer learns how the hold ended instead of treating it as a fresh reservation.
      return json(409, { error: `This hold is already ${out.hold.state}.`, code: "HOLD_CLOSED", ...result(ctx, out.hold, out.account) });
    case "conflict":
      return json(409, { error: "This hold id is already used for a different request.", code: "HOLD_CONFLICT" });
    case "frozen":
      return json(403, { error: "This account is on hold.", code: "ACCOUNT_FROZEN" });
    case "insufficient":
      return json(402, {
        error: `This run needs ${amount} credits.`,
        code: "INSUFFICIENT_CREDITS",
        required: amount,
        balance: out.balance,
        ...(out.account ? {} : { reason: "no_account" }),
      });
  }
}

export async function postExtend(ctx: Ctx): Promise<Response> {
  const body = bodyOf(ctx);
  const ids = body.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > MAX_EXTEND_IDS || !ids.every((id) => typeof id === "string" && HOLD_ID_RE.test(id))) {
    throw badRequest(`ids must be 1 to ${MAX_EXTEND_IDS} hold ids.`, "BAD_IDS");
  }
  const ttlSec = intField(body, "ttlSec", 30, 86_400, DEFAULT_TTL_SEC);
  const unique = [...new Set(ids as string[])];
  return json(200, { holds: await ctx.ledger.extend(unique, ttlSec * 1000, ctx.now) });
}

export async function postCapture(ctx: Ctx): Promise<Response> {
  const holdId = holdIdParam(ctx);
  const amount = intField(bodyOf(ctx), "amount", 0, MAX_HOLD_AMOUNT);
  const out = await ctx.ledger.capture(holdId, amount, ctx.now);
  if (out.kind === "missing") throw notFound("No such hold.", "HOLD_NOT_FOUND");
  const { hold, account } = out;
  const body = result(ctx, hold, account);
  if (hold.state === "captured") {
    if (hold.captured === amount) return json(200, body);
    return json(409, { error: `This hold was already captured with ${hold.captured} credits.`, code: "CAPTURE_MISMATCH", ...body });
  }
  if (hold.state === "active") {
    if (amount > hold.amount) return json(400, { error: `amount is larger than the hold (${hold.amount}).`, code: "AMOUNT_EXCEEDS_HOLD", ...body });
    throw new ApiError(503, "LEDGER_UNAVAILABLE", "The capture did not apply. Try again.");
  }
  return json(409, { error: `This hold is already ${hold.state}.`, code: "HOLD_CLOSED", ...body });
}

export async function postRelease(ctx: Ctx): Promise<Response> {
  const holdId = holdIdParam(ctx);
  const out = await ctx.ledger.release(holdId, ctx.now);
  if (out.kind === "missing") throw notFound("No such hold.", "HOLD_NOT_FOUND");
  const { hold, account } = out;
  const body = result(ctx, hold, account);
  if (hold.state === "released" || hold.state === "expired") return json(200, body);
  if (hold.state === "captured") return json(409, { error: "This hold was already captured.", code: "HOLD_CLOSED", ...body });
  throw new ApiError(503, "LEDGER_UNAVAILABLE", "The release did not apply. Try again.");
}

export async function getBalance(ctx: Ctx): Promise<Response> {
  const userId = ctx.params[0] ?? "";
  if (!USER_ID_RE.test(userId)) throw badRequest("Bad user id.", "BAD_USER");
  const account = await ctx.ledger.getAccount(userId);
  const planActive = !!account && account.plan_expires_at !== null && account.plan_expires_at > ctx.now;
  return json(200, {
    userId,
    exists: account !== null,
    status: account?.status ?? "active",
    balance: effectiveBalance(account, ctx.now),
    dailyEligible: account?.eligibility === "eligible",
    dailyResetAt: nextDailyResetAt(ctx.now),
    planExpiresAt: planActive ? account.plan_expires_at : null,
  });
}
