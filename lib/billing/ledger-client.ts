/**
 * Node client for the frebies credit ledger (the `frebies-ledger` Cloudflare Worker).
 *
 * The HF worker uses it around every paid job:
 *   reserve (before upload/queue) -> extend (heartbeat while queued or running) -> capture (job done) or
 *   release (job failed or cancelled before it started).
 *
 * Every call is signed with LEDGER_HMAC_SECRET:
 *   x-ledger-ts  = Date.now() in ms
 *   x-ledger-sig = hex HMAC-SHA256(secret, ts + "\n" + METHOD + "\n" + path + "\n" + hex sha256(body))
 * Every call is idempotent on the ledger side, so network errors, timeouts, 429 and 5xx answers are retried
 * with the same body (Retry-After honoured), within a total time budget per call. A reserve is the exception
 * for 429: a refusal for too many requests is final (retrying it would only add to the traffic that caused
 * it), and nothing was reserved, so nothing is released afterwards either. Configuration comes from
 * LEDGER_URL, LEDGER_HMAC_SECRET and, when the ledger sets one, LEDGER_GATE_TOKEN (sent as x-ledger-gate).
 *
 * Uses node:crypto and fetch only.
 */
import crypto from "node:crypto";
import { PRICE_VERSION } from "./prices";

export type HoldState = "active" | "captured" | "released" | "expired";

export interface LedgerBalance {
  daily: number;
  plan: number;
  topup: number;
  /** daily + plan + topup: what can be reserved right now. */
  total: number;
  /** Credits reserved by active holds (not part of total). */
  held: number;
}

export interface LedgerHold {
  id: string;
  userId: string;
  amount: number;
  state: HoldState;
  captured: number | null;
  tool: string;
  priceVersion: number;
  parts: { daily: number; plan: number; topup: number };
  createdAt: number;
  expiresAt: number;
  closedAt: number | null;
}

export interface HoldResult {
  hold: LedgerHold;
  balance: LedgerBalance;
}

export interface AccountBalance {
  userId: string;
  /** False until the user has opened the site once (GET /v1/me creates the account). */
  exists: boolean;
  status: "active" | "frozen";
  balance: LedgerBalance;
  dailyEligible: boolean;
  dailyResetAt: number;
  planExpiresAt: number | null;
}

export interface ExtendResult {
  holds: Array<{ id: string; state: HoldState | "missing"; expiresAt: number | null }>;
}

/** Base class for every error this client throws. */
export class LedgerError extends Error {
  readonly code: string;
  /** HTTP status from the ledger, or null when no answer arrived. */
  readonly status: number | null;
  readonly errorId?: string;

  constructor(message: string, code: string, status: number | null, errorId?: string) {
    super(message);
    this.name = "LedgerError";
    this.code = code;
    this.status = status;
    this.errorId = errorId;
  }
}

/**
 * 402: the user cannot afford the hold. `balance` is what they can spend right now. `reason` is "no_account"
 * when the user has never opened the site (GET /v1/me creates the account), else null.
 */
export class InsufficientCredits extends LedgerError {
  readonly required: number;
  readonly balance: number;
  readonly reason: string | null;

  constructor(required: number, balance: number, reason: string | null = null) {
    super(
      reason === "no_account"
        ? `This run needs ${required} credits. Open the site once to set up your credits.`
        : `This run needs ${required} credits and you have ${balance}.`,
      "INSUFFICIENT_CREDITS",
      402,
    );
    this.name = "InsufficientCredits";
    this.required = required;
    this.balance = balance;
    this.reason = reason;
  }
}

/**
 * The ledger could not be reached, timed out, kept failing (5xx/429), sent a malformed answer, or this client is
 * not configured. `retryAfterMs` is the ledger's Retry-After when it asked for a longer wait than the budget left.
 */
export class LedgerUnavailable extends LedgerError {
  readonly retryAfterMs: number | null;

  constructor(message: string, status: number | null = null, errorId?: string, retryAfterMs: number | null = null) {
    super(message, "LEDGER_UNAVAILABLE", status, errorId);
    this.name = "LedgerUnavailable";
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * 409: the request conflicts with what the ledger already holds. Codes:
 * - HOLD_CONFLICT: the hold id exists with a different user, amount or tool.
 * - HOLD_CLOSED: the hold is already settled differently (e.g. capture after it expired; `hold.state` says how).
 * - CAPTURE_MISMATCH: the hold was already captured with a different amount.
 * - INSUFFICIENT_CREDITS is never a 409; see InsufficientCredits.
 */
export class LedgerConflict extends LedgerError {
  readonly hold?: LedgerHold;

  constructor(message: string, code: string, hold?: LedgerHold) {
    super(message, code, 409);
    this.name = "LedgerConflict";
    this.hold = hold;
  }
}

/** Any other refusal (400 bad input, 401 bad signature, 403 frozen account, 404 unknown hold). Not retried. */
export class LedgerRequestError extends LedgerError {
  constructor(message: string, code: string, status: number | null, errorId?: string) {
    super(message, code, status, errorId);
    this.name = "LedgerRequestError";
  }
}

export interface LedgerClientOptions {
  /** Base URL, e.g. https://ledger.frebies.in. Defaults to process.env.LEDGER_URL. */
  url?: string;
  /** Defaults to process.env.LEDGER_HMAC_SECRET. */
  secret?: string;
  /** Per attempt. Default 8000 ms. */
  timeoutMs?: number;
  /** Total attempts for retryable failures. Default 3. */
  maxAttempts?: number;
  /** Time budget for one call, attempts and waits included. Default 12000 ms. */
  maxTotalMs?: number;
  /** Sent as x-ledger-gate when the ledger has LEDGER_GATE_TOKEN set. Defaults to process.env.LEDGER_GATE_TOKEN. */
  gateToken?: string;
  /** Default lease for new holds and heartbeats. Default 900 s. */
  defaultTtlSec?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export const LEDGER_USER_ID_RE = /^user_[A-Za-z0-9]{1,60}$/;
export const LEDGER_HOLD_ID_RE = /^[A-Za-z0-9_.:-]{8,80}$/;
const TOOL_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const MAX_AMOUNT = 100_000;
/** Same limit as the ledger (holds are kept forever, so their meta stays small). */
export const MAX_META_CHARS = 256;
const MAX_EXTEND_IDS = 100;
/** Longest Retry-After this client will wait for (within its time budget). */
const MAX_RETRY_AFTER_MS = 60_000;
const HOLD_STATES: ReadonlySet<string> = new Set(["active", "captured", "released", "expired"]);

/**
 * The ledger keys accounts on Clerk user ids ("user_..."). The HF worker's owner ids are "user:<clerk id>".
 * Returns null for guests and anything else that cannot own credits.
 */
export function toLedgerUserId(ownerOrUserId: string | null | undefined): string | null {
  if (typeof ownerOrUserId !== "string") return null;
  const id = ownerOrUserId.startsWith("user:") ? ownerOrUserId.slice("user:".length) : ownerOrUserId;
  return LEDGER_USER_ID_RE.test(id) ? id : null;
}

/** The signature the ledger expects (exported for tests and the smoke script). */
export function signLedgerRequest(secret: string, ts: string, method: string, path: string, body: string | Uint8Array): string {
  const bodyHash = crypto.createHash("sha256").update(body).digest("hex");
  return crypto
    .createHmac("sha256", secret)
    .update(`${ts}\n${method.toUpperCase()}\n${path}\n${bodyHash}`)
    .digest("hex");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** An environment variable where there is a process (Node); undefined in runtimes without one. */
const envVar = (name: string): string | undefined => (typeof process === "undefined" ? undefined : process.env?.[name]);

/** Retry-After in ms (delta seconds or an HTTP date), 0 when absent or unreadable. */
function retryAfterMs(value: string | null, now: number): number {
  if (!value) return 0;
  const v = value.trim();
  if (/^\d{1,6}$/.test(v)) return Math.min(Number(v) * 1000, MAX_RETRY_AFTER_MS);
  const at = Date.parse(v);
  return Number.isFinite(at) ? Math.min(Math.max(0, at - now), MAX_RETRY_AFTER_MS) : 0;
}

export class LedgerClient {
  private readonly baseUrl: string | null;
  private readonly secret: string | null;
  private readonly timeoutMs: number;
  private readonly maxAttempts: number;
  private readonly maxTotalMs: number;
  private readonly gateToken: string | null;
  private readonly defaultTtlSec: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(options: LedgerClientOptions = {}) {
    const url = (options.url ?? envVar("LEDGER_URL") ?? "").trim().replace(/\/+$/, "");
    const secret = options.secret ?? envVar("LEDGER_HMAC_SECRET") ?? "";
    const urlOk = /^https:\/\/[^/\s]+$/i.test(url) || /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(url);
    this.baseUrl = urlOk ? url : null;
    this.secret = secret.length >= 32 ? secret : null;
    this.timeoutMs = options.timeoutMs ?? 8000;
    this.maxAttempts = Math.max(1, Math.min(6, options.maxAttempts ?? 3));
    this.maxTotalMs = Math.max(1, options.maxTotalMs ?? 12_000);
    const gate = (options.gateToken ?? envVar("LEDGER_GATE_TOKEN") ?? "").trim();
    this.gateToken = gate ? gate : null;
    this.defaultTtlSec = options.defaultTtlSec ?? 900;
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
  }

  /** True when LEDGER_URL is an https origin and LEDGER_HMAC_SECRET has at least 32 characters. */
  isConfigured(): boolean {
    return this.baseUrl !== null && this.secret !== null;
  }

  /**
   * Reserves `amount` credits for a job. `holdId` is the idempotency key (use `jobId:attempt` when a job id
   * is reused across retries). Repeating the call with the same id, user, amount and tool returns the same
   * active hold. Throws InsufficientCredits (402), LedgerConflict (409: HOLD_CONFLICT, or HOLD_CLOSED when that
   * hold id was already settled - nothing is reserved then) or LedgerRequestError (403 frozen account).
   * On LedgerUnavailable the hold id is released once, best effort (the reserve may have applied unseen), so
   * a retry needs a new hold id.
   */
  async reserve(
    holdId: string,
    userId: string,
    amount: number,
    tool: string,
    meta?: Record<string, unknown>,
    options: { ttlSec?: number; priceVersion?: number } = {},
  ): Promise<HoldResult> {
    this.assertHoldId(holdId);
    const ledgerUserId = toLedgerUserId(userId);
    if (!ledgerUserId) throw new LedgerRequestError("Only signed-in users can hold credits.", "BAD_USER", null);
    if (!Number.isInteger(amount) || amount < 1 || amount > MAX_AMOUNT) {
      throw new LedgerRequestError(`amount must be a whole number from 1 to ${MAX_AMOUNT}`, "BAD_AMOUNT", null);
    }
    if (!TOOL_RE.test(tool)) throw new LedgerRequestError("tool must be a short lower-case id", "BAD_TOOL", null);
    if (meta !== undefined) {
      if (!isRecord(meta) || JSON.stringify(meta).length > MAX_META_CHARS) {
        throw new LedgerRequestError(`meta must be an object of at most ${MAX_META_CHARS} JSON characters`, "BAD_META", null);
      }
    }
    const body = {
      holdId,
      userId: ledgerUserId,
      amount,
      tool,
      priceVersion: options.priceVersion ?? PRICE_VERSION,
      ttlSec: options.ttlSec ?? this.defaultTtlSec,
      meta: meta ?? null,
    };
    let res: { status: number; body: Record<string, unknown> };
    try {
      res = await this.call("POST", "/v1/holds", body, { retryRateLimited: false });
    } catch (err) {
      // A 429 never reached the hold (the ledger refuses before it, or the edge in front of it does).
      if (err instanceof LedgerUnavailable && err.status !== 429 && this.isConfigured()) await this.releaseQuietly(holdId);
      throw err;
    }
    if (res.status !== 200) throw this.errorFrom(res.status, res.body);
    const out = this.holdResult(res.body);
    const h = out.hold;
    if (h.id !== holdId || h.userId !== ledgerUserId || h.amount !== amount || h.tool !== tool) {
      throw new LedgerConflict("The ledger answered with a different hold.", "HOLD_CONFLICT", h);
    }
    if (h.state !== "active") throw new LedgerConflict(`This hold is already ${h.state}.`, "HOLD_CLOSED", h);
    return out;
  }

  /** One release attempt that never throws (after a reserve whose answers were all lost). */
  private async releaseQuietly(holdId: string): Promise<void> {
    try {
      await this.call("POST", `/v1/holds/${holdId}/release`, {}, { attempts: 1 });
    } catch {
      // The hold's lease ends it anyway.
    }
  }

  /** Heartbeat for queued and running jobs: pushes each active hold's expiry to now + ttlSec (24 h lifetime cap). */
  async extend(ids: string[], ttlSec?: number): Promise<ExtendResult> {
    if (!Array.isArray(ids)) throw new LedgerRequestError("ids must be an array", "BAD_IDS", null);
    if (ids.length === 0) return { holds: [] };
    if (ids.length > MAX_EXTEND_IDS) throw new LedgerRequestError(`at most ${MAX_EXTEND_IDS} ids per call`, "BAD_IDS", null);
    for (const id of ids) this.assertHoldId(id);
    const res = await this.call("POST", "/v1/holds/extend", { ids, ttlSec: ttlSec ?? this.defaultTtlSec });
    if (res.status !== 200) throw this.errorFrom(res.status, res.body);
    const holds = Array.isArray(res.body.holds) ? res.body.holds : [];
    return {
      holds: holds.filter(isRecord).map((h) => ({
        id: String(h.id),
        state: (typeof h.state === "string" ? h.state : "missing") as HoldState | "missing",
        expiresAt: typeof h.expiresAt === "number" ? h.expiresAt : null,
      })),
    };
  }

  /**
   * Settles a hold: keeps `amount` (0..held) and returns the rest to the buckets it came from. Idempotent.
   * A hold that was already released or expired throws LedgerConflict("HOLD_CLOSED") with `hold.state`:
   * the job then ran unbilled; deliver the result and log it.
   */
  async capture(holdId: string, amount: number): Promise<HoldResult> {
    this.assertHoldId(holdId);
    if (!Number.isInteger(amount) || amount < 0 || amount > MAX_AMOUNT) {
      throw new LedgerRequestError(`amount must be a whole number from 0 to ${MAX_AMOUNT}`, "BAD_AMOUNT", null);
    }
    const res = await this.call("POST", `/v1/holds/${holdId}/capture`, { amount });
    if (res.status === 200) return this.holdResult(res.body);
    throw this.errorFrom(res.status, res.body);
  }

  /** Gives every credit of a hold back (failed run). Idempotent; a captured hold throws LedgerConflict("HOLD_CLOSED"). */
  async release(holdId: string): Promise<HoldResult> {
    this.assertHoldId(holdId);
    const res = await this.call("POST", `/v1/holds/${holdId}/release`, {});
    if (res.status === 200) return this.holdResult(res.body);
    throw this.errorFrom(res.status, res.body);
  }

  /**
   * Read-only balance for pre-checks. Never creates the account. `quick`: one attempt of at most 3 seconds,
   * for a check a request waits on (its caller goes on without it when the ledger is slow).
   */
  async getBalance(userId: string, options: { quick?: boolean } = {}): Promise<AccountBalance> {
    const ledgerUserId = toLedgerUserId(userId);
    if (!ledgerUserId) throw new LedgerRequestError("Only signed-in users have a balance.", "BAD_USER", null);
    const res = await this.call(
      "GET",
      `/v1/balance/${ledgerUserId}`,
      undefined,
      options.quick ? { attempts: 1, timeoutMs: 3000, retryRateLimited: false } : {},
    );
    if (res.status !== 200) throw this.errorFrom(res.status, res.body);
    const b = res.body;
    return {
      userId: String(b.userId ?? ledgerUserId),
      exists: b.exists === true,
      status: b.status === "frozen" ? "frozen" : "active",
      balance: this.balance(b.balance),
      dailyEligible: b.dailyEligible === true,
      dailyResetAt: num(b.dailyResetAt),
      planExpiresAt: typeof b.planExpiresAt === "number" ? b.planExpiresAt : null,
    };
  }

  private assertHoldId(holdId: string): void {
    if (typeof holdId !== "string" || !LEDGER_HOLD_ID_RE.test(holdId)) {
      throw new LedgerRequestError("holdId must be 8-80 characters of A-Z a-z 0-9 _ . : -", "BAD_HOLD_ID", null);
    }
  }

  private balance(value: unknown): LedgerBalance {
    const b = isRecord(value) ? value : {};
    return { daily: num(b.daily), plan: num(b.plan), topup: num(b.topup), total: num(b.total), held: num(b.held) };
  }

  /** A hold from the ledger, or null when it is malformed (no id, or no known state). */
  private hold(value: unknown): LedgerHold | null {
    if (!isRecord(value) || typeof value.id !== "string" || typeof value.state !== "string" || !HOLD_STATES.has(value.state)) return null;
    const h = value;
    const parts = isRecord(h.parts) ? h.parts : {};
    return {
      id: h.id as string,
      userId: String(h.userId ?? ""),
      amount: num(h.amount),
      state: h.state as HoldState,
      captured: typeof h.captured === "number" ? h.captured : null,
      tool: String(h.tool ?? ""),
      priceVersion: num(h.priceVersion),
      parts: { daily: num(parts.daily), plan: num(parts.plan), topup: num(parts.topup) },
      createdAt: num(h.createdAt),
      expiresAt: num(h.expiresAt),
      closedAt: typeof h.closedAt === "number" ? h.closedAt : null,
    };
  }

  private holdResult(body: Record<string, unknown>): HoldResult {
    const hold = this.hold(body.hold);
    if (!hold) throw new LedgerUnavailable("The ledger sent a malformed hold.");
    return { hold, balance: this.balance(body.balance) };
  }

  private errorFrom(status: number, body: Record<string, unknown>): LedgerError {
    const code = typeof body.code === "string" ? body.code : `HTTP_${status}`;
    const message = typeof body.error === "string" ? body.error : `Ledger answered ${status}.`;
    const errorId = typeof body.errorId === "string" ? body.errorId : undefined;
    if (status === 402) return new InsufficientCredits(num(body.required), num(body.balance), typeof body.reason === "string" ? body.reason : null);
    if (status === 409) return new LedgerConflict(message, code, this.hold(body.hold) ?? undefined);
    if (status >= 500 || status === 429) return new LedgerUnavailable(message, status, errorId);
    return new LedgerRequestError(message, code, status, errorId);
  }

  private async call(
    method: "GET" | "POST",
    path: string,
    payload?: unknown,
    options: { attempts?: number; timeoutMs?: number; retryRateLimited?: boolean } = {},
  ): Promise<{ status: number; body: Record<string, unknown> }> {
    if (!this.baseUrl || !this.secret) {
      throw new LedgerUnavailable("The ledger is not configured (LEDGER_URL / LEDGER_HMAC_SECRET).");
    }
    const attempts = options.attempts ?? this.maxAttempts;
    const perAttemptMs = Math.min(this.timeoutMs, options.timeoutMs ?? this.timeoutMs);
    const body = payload === undefined ? "" : JSON.stringify(payload);
    const deadline = this.now() + Math.min(this.maxTotalMs, options.attempts === 1 ? perAttemptMs : this.maxTotalMs);
    let lastError: LedgerError = new LedgerUnavailable("The ledger did not answer.");
    let askedWait = 0;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      if (attempt > 1) {
        const base = 300 * 3 ** (attempt - 2);
        const wait = Math.max(base + Math.floor(Math.random() * base * 0.25), askedWait);
        if (this.now() + wait >= deadline) {
          // No time left in the budget for the wait the ledger asked for (or the backoff).
          if (askedWait > 0) lastError = new LedgerUnavailable(lastError.message, lastError.status, lastError.errorId, askedWait);
          break;
        }
        await this.sleep(wait);
      }
      const remaining = deadline - this.now();
      if (remaining <= 0) break;
      const timeoutMs = Math.min(perAttemptMs, remaining);
      const ts = String(Math.floor(this.now()));
      const headers: Record<string, string> = {
        "x-ledger-ts": ts,
        "x-ledger-sig": signLedgerRequest(this.secret, ts, method, path, body),
      };
      if (this.gateToken) headers["x-ledger-gate"] = this.gateToken;
      if (method === "POST") headers["content-type"] = "application/json";
      const controller = new AbortController();
      const timer: ReturnType<typeof setTimeout> = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
          method,
          headers,
          body: method === "POST" ? body : undefined,
          signal: controller.signal,
          redirect: "error",
        });
        const text = await res.text();
        let parsed: unknown = {};
        try {
          parsed = text ? JSON.parse(text) : {};
        } catch {
          parsed = {};
        }
        const json = isRecord(parsed) ? parsed : {};
        if (res.status >= 500 || res.status === 429) {
          lastError = this.errorFrom(res.status, json);
          askedWait = retryAfterMs(res.headers.get("retry-after"), this.now());
          if (res.status === 429 && options.retryRateLimited === false) {
            throw new LedgerUnavailable(lastError.message, 429, lastError.errorId, askedWait || null);
          }
          continue;
        }
        return { status: res.status, body: json };
      } catch (err) {
        if (err instanceof LedgerError) throw err;
        const timedOut = controller.signal.aborted;
        lastError = new LedgerUnavailable(timedOut ? `The ledger did not answer within ${timeoutMs} ms.` : "Could not reach the ledger.");
        askedWait = 0;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof LedgerUnavailable ? lastError : new LedgerUnavailable(lastError.message, lastError.status);
  }
}

let shared: LedgerClient | null = null;

/** A process-wide client built from LEDGER_URL and LEDGER_HMAC_SECRET. */
export function getLedgerClient(): LedgerClient {
  if (!shared) shared = new LedgerClient();
  return shared;
}
