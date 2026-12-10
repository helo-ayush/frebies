/**
 * Credits for the paid runs of the HF worker (Image Upscaler, Vocal Remover, Text to Speech, Speech to Text,
 * Video Dubbing), on top of the ledger client in ./ledger-client.ts.
 *
 * Every paid run goes: measure the input on the server -> price it with ./prices.ts -> reserveCharge() (a hold
 * on the ledger, before the run enters any queue or calls anything outside) -> the run -> capture() when it
 * worked, release() when it failed, was cancelled or was dropped. A run that holds credits is kept alive on
 * the ledger by one heartbeat for the whole process (extend every BILLING_HEARTBEAT_MS, 4 minutes by default,
 * with a lease of BILLING_HOLD_TTL_SEC, 15 minutes by default), so a worker that dies simply stops extending
 * and the ledger's cron gives the credits back when the lease runs out.
 *
 * capture() and release() never throw and are idempotent: the first one decides. When the ledger can't be
 * reached a release keeps trying in the background for about 20 minutes (BILLING_SETTLE_RETRY_MS); a capture
 * keeps trying, and its hold keeps being extended, until the hold's 24-hour lifetime is over. A capture that
 * is lost (the hold expired first) leaves the user uncharged and logs `billing_capture_lost`.
 *
 * A run its owner stops or deletes is settled by settleStoppedRun(): charged once its work has begun (the
 * Terms and the Refund policy: "If you stop or delete a run after it has started, its credits are not
 * returned"), given back before that.
 *
 * Configuration: LEDGER_URL and LEDGER_HMAC_SECRET (LEDGER_GATE_TOKEN when the ledger sets one). Without
 * them every paid run answers 503 BILLING_UNAVAILABLE. BILLING_DISABLED=1 runs paid tools without charging,
 * for local runs only: with NODE_ENV=production it is ignored.
 */
import { ClientError, authRequired } from "@/lib/security/errors";
import {
  InsufficientCredits,
  LEDGER_HOLD_ID_RE,
  LedgerConflict,
  LedgerRequestError,
  LedgerUnavailable,
  getLedgerClient,
  toLedgerUserId,
} from "./ledger-client";

/** The ledger's tool ids (also the names in lib/billing/prices.ts PRICE_TABLE). */
export type BillingTool = "upscale" | "vocal" | "tts" | "stt" | "dub-script" | "dub" | "dub-revoice";

/**
 * held: reserved, the run is queued or working. captured: charged (`amount` is what was kept). released:
 * given back (failed run, or a capture the ledger no longer took). free: nothing was reserved (a free step,
 * or billing switched off for a local run).
 */
export type ChargeState = "held" | "captured" | "released" | "free";

/** What a job's JSON shows about its credits. */
export interface JobCredits {
  amount: number;
  state: ChargeState;
}

/** The credits one paid run holds. capture() and release() never throw and only the first one counts. */
export interface JobCharge {
  readonly holdId: string;
  /** The ledger's user id ("user_..."). */
  readonly userId: string;
  readonly tool: BillingTool;
  /** Credits reserved. */
  readonly amount: number;
  readonly state: ChargeState;
  /** When the hold was reserved (ms). The ledger ends every hold 24 hours after this, extended or not. */
  readonly reservedAt: number;
  /**
   * Keeps `amount` (0 to the amount reserved, all of it by default) and gives the rest back. 0 releases.
   * `reason` goes to the log only.
   */
  capture(amount?: number, reason?: string): Promise<void>;
  /** Gives everything back. `reason` goes to the log only. */
  release(reason: string): Promise<void>;
  credits(): JobCredits;
}

// ---------------------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------------------

const IS_PRODUCTION = process.env.NODE_ENV === "production";

function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) {
    console.warn(`[billing] ${name}=${raw.slice(0, 20)} is not a whole number from ${min} to ${max}; using ${fallback}.`);
    return fallback;
  }
  return n;
}

/** How often active holds are extended. */
export const HEARTBEAT_MS = intEnv("BILLING_HEARTBEAT_MS", 4 * 60_000, 1_000, 60 * 60_000);
/** The lease each hold gets (on reserve and on every heartbeat). The ledger accepts 30 s to 24 h. */
export const HOLD_TTL_SEC = intEnv("BILLING_HOLD_TTL_SEC", 900, 30, 86_400);
/** How long a release keeps trying while the ledger can't be reached (a capture tries for the hold's lifetime). */
const SETTLE_RETRY_WINDOW_MS = intEnv("BILLING_SETTLE_RETRY_MS", 20 * 60_000, 5_000, 2 * 60 * 60_000);
/** Waits between background attempts (the last one repeats until the window is over). */
const SETTLE_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000, 240_000, 300_000];
/** The ledger ends every hold this long after it was reserved, however often it is extended. */
export const HOLD_LIFETIME_MS = 24 * 60 * 60_000;
const MAX_EXTEND_IDS = 100;
const MAX_META_CHARS = 256;
/**
 * After the ledger refused an owner for lack of credits, runs that need more than the balance it reported are
 * refused here, without asking the ledger again, for this long. A purchase shows up after at most this wait.
 * A "no_account" refusal is never kept: the site opens the account and sends the run again at once.
 */
const REFUSAL_FRESH_MS = 15_000;
/** Owners whose last refusal is remembered, at most (the oldest go first). */
const MAX_REFUSALS = 20_000;
/**
 * "no_account" answers the ledger may give one owner in a row before the worker answers them itself: the
 * first few always go to the ledger (so a run sent right after the account was opened gets through), then one
 * more every REFUSAL_FRESH_MS while they keep coming.
 */
const NO_ACCOUNT_ASKS = 3;

/**
 * Whether a run its owner stops or deletes after its work began is charged. True: the Terms and the Refund
 * policy say "If you stop or delete a run after it has started, its credits are not returned". With false
 * such runs give their credits back. Either way a stopped run's results are never served: a run keeps them
 * withheld (GenerationStore.withhold) until it is done and charged, and deleting it withholds them at once.
 */
export const CHARGE_STOPPED_RUNS = true;

const disabledAsked = (process.env.BILLING_DISABLED ?? "").trim() === "1";
/** BILLING_DISABLED=1 counts only outside production. */
const billingDisabled = disabledAsked && !IS_PRODUCTION;

/** True when LEDGER_URL and LEDGER_HMAC_SECRET are set (and usable: an https origin, a secret of 32+ characters). */
export function billingConfigured(): boolean {
  const url = (process.env.LEDGER_URL ?? "").trim();
  const secret = process.env.LEDGER_HMAC_SECRET ?? "";
  return Boolean(url && secret) && getLedgerClient().isConfigured();
}

/** "ledger": runs are charged. "disabled": a local run without charging. "off": paid runs answer 503. */
export type BillingMode = "ledger" | "disabled" | "off";

export function billingMode(): BillingMode {
  if (billingDisabled) return "disabled";
  return billingConfigured() ? "ledger" : "off";
}

/** One line for the start-up log saying how paid runs are billed. */
export function billingStartupLine(): string {
  const mode = billingMode();
  if (mode === "disabled") {
    return "[billing] BILLING_DISABLED=1: paid tools run WITHOUT charging credits (local runs only).";
  }
  const ignored = disabledAsked && IS_PRODUCTION ? " BILLING_DISABLED=1 is ignored in production." : "";
  if (mode === "off") {
    const url = (process.env.LEDGER_URL ?? "").trim();
    const secret = process.env.LEDGER_HMAC_SECRET ?? "";
    const why = !url || !secret ? "LEDGER_URL or LEDGER_HMAC_SECRET is not set" : "LEDGER_URL or LEDGER_HMAC_SECRET is not usable";
    return `[billing] ${why}: every paid run answers 503 BILLING_UNAVAILABLE.${ignored}`;
  }
  return (
    `[billing] credits on the ledger (heartbeat every ${Math.round(HEARTBEAT_MS / 1000)} s, lease ${HOLD_TTL_SEC} s, ` +
    `gate token ${(process.env.LEDGER_GATE_TOKEN ?? "").trim() ? "on" : "off"}).${ignored}`
  );
}

/**
 * No Retry-After on purpose: the site sends a 503 that carries one again by itself (lib/worker/client.ts), which
 * with the ledger down meant the same upload 5 times over about 2 minutes before the person saw this message.
 * The ledger client has already retried by the time this is sent, so the answer is final for this click.
 */
export const billingUnavailable = () =>
  new ClientError(503, "BILLING_UNAVAILABLE", "Paid tools are paused for a moment. Please try again soon.");

/** For the start of every paid POST: 503 BILLING_UNAVAILABLE when runs can't be charged. */
export function assertPaidToolsOpen(): void {
  if (billingMode() === "off") throw billingUnavailable();
}

/**
 * 409 PRICE_CHANGED: the run costs more than the page showed (`maxCredits`). Nothing was reserved or started;
 * the page shows the new price and asks again.
 */
export const priceChanged = (required: number, shown: number) =>
  new ClientError(409, "PRICE_CHANGED", `This run now costs ${required} ${required === 1 ? "credit" : "credits"}, not ${shown}.`, {
    required,
    maxCredits: shown,
  });

/**
 * A run its owner stopped or deleted. Once its work had begun (sent to the GPU or voice server, or the dub
 * picked up), it is charged in full when CHARGE_STOPPED_RUNS is on; before that everything goes back.
 */
export function settleStoppedRun(charge: JobCharge | null | undefined, how: { workBegan: boolean }): void {
  if (!charge) return;
  if (CHARGE_STOPPED_RUNS && how.workBegan) void charge.capture(undefined, "stopped");
  else void charge.release("cancelled");
}

/**
 * A run's hold id, from its own unique id (job ids are unique, and a retry is a new job, so a hold id is
 * never used twice). Throws for an id the ledger would refuse: that is a bug, never the user's fault.
 */
export function holdIdFor(runId: string): string {
  if (!LEDGER_HOLD_ID_RE.test(runId)) throw new Error(`run id ${runId.slice(0, 90)} can't be a hold id`);
  return runId;
}

// ---------------------------------------------------------------------------------------------------------
// Charges
// ---------------------------------------------------------------------------------------------------------

/** Charges whose hold is still active on the ledger, by hold id: what the heartbeat extends. */
const active = new Map<string, LedgerCharge>();
let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
let heartbeatRunning = false;

function log(level: "info" | "warn" | "error", event: string, fields: Record<string, string | number | null>): void {
  const parts = Object.entries(fields).map(([k, v]) => `${k}=${v === null ? "-" : v}`);
  const line = `[billing] ${event} ${parts.join(" ")}`;
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
}

function errText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.replace(/\s+/g, " ").slice(0, 160);
}

function startHeartbeat(): void {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    void heartbeat();
  }, HEARTBEAT_MS);
  heartbeatTimer.unref();
}

/**
 * Extends every active hold, 100 per call. Holds the ledger says are closed leave the list (extending them
 * again changes nothing); the run goes on, and its capture is still tried when it ends: a hold whose lease ran
 * out is reported "expired" before the ledger's cron has closed it, and until then a capture still lands.
 */
async function heartbeat(): Promise<void> {
  if (heartbeatRunning || active.size === 0) return;
  heartbeatRunning = true;
  try {
    const ids = [...active.keys()];
    let extended = 0;
    for (let i = 0; i < ids.length; i += MAX_EXTEND_IDS) {
      const batch = ids.slice(i, i + MAX_EXTEND_IDS);
      try {
        const res = await getLedgerClient().extend(batch, HOLD_TTL_SEC);
        for (const h of res.holds) {
          const charge = active.get(h.id);
          if (!charge) continue;
          if (h.state === "active") {
            extended += 1;
            continue;
          }
          active.delete(h.id);
          charge.closedOnLedger(h.state);
          log("warn", "billing_hold_closed", { hold: h.id, tool: charge.tool, state: h.state });
        }
      } catch (err) {
        log("warn", "billing_heartbeat_failed", { holds: batch.length, error: errText(err) });
      }
    }
    if (!IS_PRODUCTION && extended > 0) log("info", "billing_heartbeat", { extended, ttlSec: HOLD_TTL_SEC });
  } finally {
    heartbeatRunning = false;
  }
}

type SettleKind = "capture" | "release";

class LedgerCharge implements JobCharge {
  private current: ChargeState = "held";
  private kept = 0;
  private settling: Promise<void> | null = null;
  /** Set when the heartbeat found the hold closed on the ledger (expired, released, missing). For the log. */
  private closedAs: string | null = null;

  constructor(
    readonly holdId: string,
    readonly userId: string,
    readonly tool: BillingTool,
    readonly amount: number,
    /** Taken just before the reserve was sent, so never later than the ledger's own creation time. */
    readonly reservedAt: number,
  ) {}

  get state(): ChargeState {
    return this.current;
  }

  credits(): JobCredits {
    return { amount: this.current === "captured" ? this.kept : this.amount, state: this.current };
  }

  /** Never serialised into job files with its internals. */
  toJSON(): JobCredits & { holdId: string } {
    return { holdId: this.holdId, ...this.credits() };
  }

  closedOnLedger(state: string): void {
    this.closedAs = state;
  }

  capture(amount?: number, reason = "done"): Promise<void> {
    if (this.settling) return this.settling;
    let keep = amount === undefined ? this.amount : Math.round(amount);
    if (!Number.isFinite(keep) || keep < 0 || keep > this.amount) {
      log("error", "billing_bad_capture_amount", { hold: this.holdId, asked: String(amount), held: this.amount });
      keep = Number.isFinite(keep) ? Math.min(this.amount, Math.max(0, keep)) : this.amount;
    }
    if (keep === 0) return this.release("nothing_to_charge");
    this.settling = this.settle("capture", keep, reason);
    return this.settling;
  }

  release(reason: string): Promise<void> {
    if (this.settling) return this.settling;
    // A hold being given back needs no heartbeat: if every release fails, its lease runs out, which also gives it back.
    active.delete(this.holdId);
    // What the ledger last said about this owner's balance is out of date now.
    forgetRefusal(this.userId);
    this.settling = this.settle("release", 0, reason);
    return this.settling;
  }

  /**
   * First attempt now; if the ledger can't be reached, more in the background. Resolves after the first.
   * A release gives up after SETTLE_RETRY_WINDOW_MS (the lease gives the credits back anyway). A capture is
   * for a delivered result, so it keeps trying, and its hold stays on the heartbeat, until the hold's
   * lifetime is over: when the ledger comes back, the hold is extended and the capture lands.
   */
  private async settle(kind: SettleKind, keep: number, reason: string): Promise<void> {
    const startedAt = Date.now();
    if (await this.attempt(kind, keep, reason, 1)) return;
    const window =
      kind === "capture" ? Math.max(SETTLE_RETRY_WINDOW_MS, this.reservedAt + HOLD_LIFETIME_MS - startedAt) : SETTLE_RETRY_WINDOW_MS;
    const retry = (n: number) => {
      const wait = SETTLE_RETRY_DELAYS_MS[Math.min(n - 1, SETTLE_RETRY_DELAYS_MS.length - 1)];
      if (Date.now() + wait - startedAt > window) {
        this.giveUp(kind, reason);
        return;
      }
      const timer = setTimeout(() => {
        void this.attempt(kind, keep, reason, n + 1).then((done) => {
          if (!done) retry(n + 1);
        });
      }, wait);
      timer.unref();
    };
    retry(1);
  }

  /**
   * True when the hold is settled one way or another (nothing more to try). A capture is always sent, even
   * when the heartbeat saw the hold as closed: the ledger alone knows whether it still takes it.
   */
  private async attempt(kind: SettleKind, keep: number, reason: string, n: number): Promise<boolean> {
    try {
      const client = getLedgerClient();
      if (kind === "capture") {
        const res = await client.capture(this.holdId, keep);
        this.current = "captured";
        this.kept = typeof res.hold.captured === "number" ? res.hold.captured : keep;
        active.delete(this.holdId);
        log("info", "billing_captured", {
          hold: this.holdId,
          tool: this.tool,
          credits: this.kept,
          held: this.amount,
          ...(reason !== "done" ? { reason } : {}),
          ...(this.closedAs ? { heartbeatSaw: this.closedAs } : {}),
        });
      } else {
        const res = await client.release(this.holdId);
        this.current = "released";
        log("info", "billing_released", { hold: this.holdId, tool: this.tool, credits: this.amount, reason, ledger: res.hold.state });
      }
      return true;
    } catch (err) {
      if (err instanceof LedgerUnavailable) {
        log("warn", `billing_${kind}_retry`, { hold: this.holdId, attempt: n, error: errText(err) });
        return false;
      }
      if (err instanceof LedgerConflict) {
        if (kind === "capture" && err.code === "CAPTURE_MISMATCH") {
          // Already captured with another amount (a repeat after a lost answer): that one stands.
          this.current = "captured";
          this.kept = err.hold?.captured ?? keep;
          active.delete(this.holdId);
          log("error", "billing_capture_mismatch", { hold: this.holdId, asked: keep, kept: this.kept });
          return true;
        }
        if (kind === "capture") {
          this.lostCapture(`hold ${err.hold?.state ?? this.closedAs ?? "closed"}`);
          return true;
        }
        // A release of a hold that was captured: the charge stands.
        this.current = err.hold?.state === "captured" ? "captured" : "released";
        if (this.current === "captured") this.kept = err.hold?.captured ?? this.amount;
        log("error", "billing_release_refused", { hold: this.holdId, ledger: err.hold?.state ?? err.code, reason });
        return true;
      }
      if (err instanceof LedgerRequestError && err.status === 404) {
        if (kind === "capture") this.lostCapture("hold not found");
        else this.current = "released";
        return true;
      }
      if (err instanceof LedgerRequestError && err.status === 401) {
        // Signature or gate refused: a configuration problem that may be fixed while we keep trying.
        log("error", `billing_${kind}_retry`, { hold: this.holdId, attempt: n, error: `${err.code} (check LEDGER_HMAC_SECRET / LEDGER_GATE_TOKEN)` });
        return false;
      }
      log("error", `billing_${kind}_failed`, { hold: this.holdId, error: errText(err) });
      if (kind === "capture") this.lostCapture("refused");
      else this.current = "released";
      return true;
    }
  }

  private lostCapture(why: string): void {
    this.current = "released";
    active.delete(this.holdId);
    log("error", "billing_capture_lost", { hold: this.holdId, tool: this.tool, credits: this.amount, why });
  }

  private giveUp(kind: SettleKind, reason: string): void {
    if (kind === "capture") {
      // Past the hold's lifetime: the ledger has given the credits back, so the user is not charged for this run.
      this.lostCapture("ledger unreachable until the hold's lifetime ended");
      return;
    }
    this.current = "released";
    log("error", "billing_release_gave_up", { hold: this.holdId, tool: this.tool, reason, note: "the lease gives it back" });
  }
}

/** A run that holds nothing: a free step, or billing switched off for a local run. */
class FreeCharge implements JobCharge {
  readonly state: ChargeState = "free";
  readonly reservedAt = Date.now();

  constructor(
    readonly holdId: string,
    readonly userId: string,
    readonly tool: BillingTool,
    readonly amount: number,
  ) {}

  capture(): Promise<void> {
    return Promise.resolve();
  }

  release(): Promise<void> {
    return Promise.resolve();
  }

  credits(): JobCredits {
    return { amount: 0, state: "free" };
  }

  toJSON(): JobCredits & { holdId: string } {
    return { holdId: this.holdId, ...this.credits() };
  }
}

function cleanMeta(meta: Record<string, unknown> | undefined, holdId: string): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  if (JSON.stringify(meta).length <= MAX_META_CHARS) return meta;
  log("warn", "billing_meta_dropped", { hold: holdId });
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------
// Owners who can't pay. Every refused run still made one signed ledger call, so accounts with no credits
// could drive the ledger's traffic (and the decodes before it) as fast as their request limits allowed. The
// ledger's last refusal is kept for REFUSAL_FRESH_MS: runs needing more than the balance it reported are
// refused here, and long uploads are refused before they are decoded (precheckCredits).
//
// A refusal for "no_account" (the person never opened the site) is not kept: the site opens the account at
// once and sends the run again, which must reach the ledger. Those owners get NO_ACCOUNT_ASKS ledger answers
// in a row instead, then one every REFUSAL_FRESH_MS (answered here in between), so they can't flood it either.
// ---------------------------------------------------------------------------------------------------------

type Refusal = { balance: number; reason: string | null; at: number };
const refusals = new Map<string, Refusal>();
/** Owners the ledger answered "no_account": asks left, and when the count last changed. */
const noAccountAsks = new Map<string, { left: number; at: number }>();

function noteRefusal(userId: string, balance: number, reason: string | null): void {
  if (reason === "no_account") {
    noteNoAccount(userId);
    return;
  }
  const now = Date.now();
  noAccountAsks.delete(userId);
  refusals.delete(userId);
  refusals.set(userId, { balance: Math.max(0, Math.floor(balance)), reason, at: now });
  if (refusals.size <= MAX_REFUSALS) return;
  for (const [key, r] of refusals) if (now - r.at >= REFUSAL_FRESH_MS) refusals.delete(key);
  for (const key of refusals.keys()) {
    if (refusals.size <= Math.floor(MAX_REFUSALS * 0.9)) break;
    refusals.delete(key);
  }
}

/** Asks this owner has left before a "no_account" is answered here (refilled one per REFUSAL_FRESH_MS). */
function noAccountAsksLeft(userId: string, now = Date.now()): number {
  const entry = noAccountAsks.get(userId);
  if (!entry) return NO_ACCOUNT_ASKS;
  return Math.min(NO_ACCOUNT_ASKS, entry.left + Math.floor((now - entry.at) / REFUSAL_FRESH_MS));
}

/** The ledger said "no_account" once more: one ask fewer. */
function noteNoAccount(userId: string): void {
  const now = Date.now();
  const left = Math.max(0, noAccountAsksLeft(userId, now) - 1);
  refusals.delete(userId);
  noAccountAsks.delete(userId);
  noAccountAsks.set(userId, { left, at: now });
  if (noAccountAsks.size <= MAX_REFUSALS) return;
  // The oldest go first (this owner was just put last).
  for (const key of noAccountAsks.keys()) {
    if (noAccountAsks.size <= Math.floor(MAX_REFUSALS * 0.9)) break;
    noAccountAsks.delete(key);
  }
}

/** A "no_account" answered here, without the ledger: this owner keeps asking faster than NO_ACCOUNT_ASKS allows. */
function noAccountFlood(userId: string, amount: number): ClientError | null {
  if (!noAccountAsks.has(userId) || noAccountAsksLeft(userId) > 0) return null;
  return insufficientCredits(amount, 0, "no_account");
}

/** The owner's balance may have gone up (one of their holds was given back, or a run was reserved). */
function forgetRefusal(userId: string): void {
  refusals.delete(userId);
  noAccountAsks.delete(userId);
}

function freshRefusal(userId: string): Refusal | null {
  const r = refusals.get(userId);
  if (!r) return null;
  if (Date.now() - r.at < REFUSAL_FRESH_MS) return r;
  refusals.delete(userId);
  return null;
}

function insufficientCredits(required: number, balance: number, reason: string | null): ClientError {
  const err = new InsufficientCredits(required, balance, reason);
  return new ClientError(402, "INSUFFICIENT_CREDITS", err.message, { required, balance, reason });
}

/**
 * For routes that decode a long upload before they can price it (speech to text, the dub script step, the
 * vocal remover): refuses at once an owner who can't pay even `minAmount`, the smallest price of the run, so
 * accounts with no credits get no decode. 402 (with `reason: "no_account"` for someone who never opened the
 * site) or 403 ACCOUNT_FROZEN. Uses the ledger's last refusal while it is fresh, else one quick balance read;
 * when the ledger can't answer, the request goes on and the hold after the measurement decides.
 */
export async function precheckCredits(ownerId: string, minAmount: number): Promise<void> {
  if (billingMode() !== "ledger") return;
  const userId = ownerId.startsWith("user:") ? toLedgerUserId(ownerId) : null;
  if (!userId) throw authRequired("Sign in to use this tool.");
  const known = freshRefusal(userId);
  if (known && known.balance < minAmount) throw insufficientCredits(minAmount, known.balance, known.reason);
  const flood = noAccountFlood(userId, minAmount);
  if (flood) throw flood;
  let account;
  try {
    account = await getLedgerClient().getBalance(userId, { quick: true });
  } catch (err) {
    log("warn", "billing_precheck_skipped", { tool: "precheck", error: errText(err) });
    return;
  }
  if (account.status === "frozen") throw new ClientError(403, "ACCOUNT_FROZEN", "Your account is on hold. Please contact support.");
  const reason = account.exists ? null : "no_account";
  if (account.exists) noAccountAsks.delete(userId);
  if (account.balance.total < minAmount) {
    noteRefusal(userId, account.balance.total, reason);
    throw insufficientCredits(minAmount, account.balance.total, reason);
  }
}

/**
 * Reserves `amount` credits for one run before it starts. Throws a ClientError the worker sends as is:
 * 402 INSUFFICIENT_CREDITS { required, balance, reason }, 403 ACCOUNT_FROZEN, 503 BILLING_UNAVAILABLE, 401
 * for an owner that is not a signed-in user. A hold id the ledger already knows (HOLD_CLOSED, HOLD_CONFLICT)
 * is a plain Error: a 500 with an error id, and the run never starts.
 */
export async function reserveCharge(input: {
  ownerId: string;
  tool: BillingTool;
  amount: number;
  holdId: string;
  meta?: Record<string, unknown>;
}): Promise<JobCharge> {
  const { ownerId, tool, amount, holdId } = input;
  const userId = ownerId.startsWith("user:") ? toLedgerUserId(ownerId) : null;
  if (!userId) throw authRequired("Sign in to use this tool.");
  if (!Number.isInteger(amount) || amount < 0) throw new Error(`bad credit amount ${String(amount)} for ${tool}`);
  if (!LEDGER_HOLD_ID_RE.test(holdId)) throw new Error(`bad hold id for ${tool}`);

  const mode = billingMode();
  if (mode === "off") throw billingUnavailable();
  if (mode === "disabled" || amount === 0) return new FreeCharge(holdId, userId, tool, amount);

  // The ledger refused this owner a moment ago and said how much they have: no need to ask it again.
  const known = freshRefusal(userId);
  if (known && amount > known.balance) throw insufficientCredits(amount, known.balance, known.reason);
  const flood = noAccountFlood(userId, amount);
  if (flood) throw flood;

  const reservedAt = Date.now();
  try {
    await getLedgerClient().reserve(holdId, userId, amount, tool, cleanMeta(input.meta, holdId), { ttlSec: HOLD_TTL_SEC });
  } catch (err) {
    if (err instanceof InsufficientCredits) {
      noteRefusal(userId, err.balance, err.reason);
      throw insufficientCredits(err.required, err.balance, err.reason);
    }
    if (err instanceof LedgerUnavailable) {
      log("warn", "billing_reserve_unavailable", { hold: holdId, tool, error: errText(err) });
      throw billingUnavailable();
    }
    if (err instanceof LedgerRequestError && err.code === "ACCOUNT_FROZEN") {
      throw new ClientError(403, "ACCOUNT_FROZEN", "Your account is on hold. Please contact support.");
    }
    if (err instanceof LedgerRequestError && err.status === 401) {
      log("error", "billing_reserve_refused", { hold: holdId, tool, error: `${err.code} (check LEDGER_HMAC_SECRET / LEDGER_GATE_TOKEN)` });
      throw billingUnavailable();
    }
    if (err instanceof LedgerConflict) {
      // A fresh hold id the ledger already knows: never run on it.
      log("error", "billing_reserve_conflict", { hold: holdId, tool, code: err.code, ledger: err.hold?.state ?? null });
    }
    throw err;
  }

  forgetRefusal(userId);
  const charge = new LedgerCharge(holdId, userId, tool, amount, reservedAt);
  active.set(holdId, charge);
  startHeartbeat();
  log("info", "billing_held", { hold: holdId, tool, credits: amount });
  return charge;
}

/**
 * Takes over a hold this worker reserved before it restarted, for a queued run that resumes (a dub that had
 * not started). The hold is extended at once: when the ledger still has it active it is this run's charge
 * again (on the heartbeat, settled as usual) and nothing new is held. Null when it is gone (its lease ran out
 * while the worker was away, so the credits went back, or it was released): the caller reserves the run
 * again. Throws 503 BILLING_UNAVAILABLE when the ledger can't say (the old hold then runs out by itself).
 */
export async function resumeCharge(input: {
  ownerId: string;
  tool: BillingTool;
  amount: number;
  holdId: string;
  reservedAt: number;
}): Promise<JobCharge | null> {
  const { ownerId, tool, amount, holdId } = input;
  const userId = ownerId.startsWith("user:") ? toLedgerUserId(ownerId) : null;
  if (!userId) throw authRequired("Sign in to use this tool.");
  if (!Number.isInteger(amount) || amount < 0) throw new Error(`bad credit amount ${String(amount)} for ${tool}`);
  if (!LEDGER_HOLD_ID_RE.test(holdId)) throw new Error(`bad hold id for ${tool}`);

  const mode = billingMode();
  if (mode === "off") throw billingUnavailable();
  if (mode === "disabled" || amount === 0) return new FreeCharge(holdId, userId, tool, amount);

  let state: string;
  try {
    const res = await getLedgerClient().extend([holdId], HOLD_TTL_SEC);
    state = res.holds.find((h) => h.id === holdId)?.state ?? "missing";
  } catch (err) {
    log("warn", "billing_resume_unavailable", { hold: holdId, tool, error: errText(err) });
    throw billingUnavailable();
  }
  if (state === "captured") {
    // Never the case for a run that had not started; if it is, the run was paid for and is not charged again.
    log("error", "billing_resume_already_captured", { hold: holdId, tool });
    return new FreeCharge(holdId, userId, tool, amount);
  }
  if (state !== "active") {
    log("info", "billing_resume_gone", { hold: holdId, tool, ledger: state });
    return null;
  }
  const now = Date.now();
  const reservedAt = Number.isFinite(input.reservedAt) && input.reservedAt > 0 ? Math.min(input.reservedAt, now) : now;
  const charge = new LedgerCharge(holdId, userId, tool, amount, reservedAt);
  active.set(holdId, charge);
  startHeartbeat();
  log("info", "billing_resumed", { hold: holdId, tool, credits: amount });
  return charge;
}

/** Holds this process keeps alive right now (for tests and the status log). */
export function activeHoldCount(): number {
  return active.size;
}
