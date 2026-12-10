/**
 * One reader for every worker reply, so each studio shows the same plain message for the same problem.
 *
 * The worker answers a problem the user can fix with `{ error, code, ...extra }` and its status. Anything
 * else is a 500 with an `errorId` (the details stay in the worker's logs).
 *
 *   401 AUTH_REQUIRED                                  open the sign-in gate
 *   402 INSUFFICIENT_CREDITS { required, balance, reason }  "Not enough credits" (CreditGate's 402 mode)
 *   403 ACCOUNT_FROZEN                                 the account is on hold
 *   409 PRICE_CHANGED { required, maxCredits }         the run costs more than the page showed (X-Max-Credits);
 *                                                      nothing was held or started: show the new price, ask again
 *   400 VOICE_CONSENT_REQUIRED                         a copied voice was sent without voiceConsent: true
 *   429 RATE_LIMITED | QUEUE_FULL | TOO_MANY_ACTIVE_JOBS | DAILY_LIMIT { retryAfterSec }
 *   413 TOO_LARGE, 415 MEDIA_REJECTED                  the worker's own message
 *   507 STORAGE_FULL                                   the worker's own message
 *   500 INTERNAL { errorId }                           a generic message with the error id
 */

export type WorkerErrorCode =
  | "AUTH_REQUIRED"
  | "INSUFFICIENT_CREDITS"
  | "RATE_LIMITED"
  | "QUEUE_FULL"
  | "TOO_MANY_ACTIVE_JOBS"
  | "TOO_LARGE"
  | "MEDIA_REJECTED"
  | "STORAGE_FULL"
  | "DAILY_LIMIT"
  | "PRICE_CHANGED"
  | "VOICE_CONSENT_REQUIRED"
  | "INTERNAL"
  | "WORKER_UNAVAILABLE"
  | (string & {});

export class WorkerRequestError extends Error {
  readonly status: number;
  readonly code: WorkerErrorCode;
  /** 402: credits the run needs, and what the account has. */
  readonly required?: number;
  readonly balance?: number;
  /** 402: "no_account" when the credit ledger has no account for this user yet (GET /v1/me makes one). */
  readonly reason?: string;
  /** 409 PRICE_CHANGED: the ceiling the page sent (X-Max-Credits), as the worker read it. */
  readonly maxCredits?: number;
  /** 429: how long to wait before trying again. */
  readonly retryAfterSec?: number;
  /** 500: quote this when asking for help. */
  readonly errorId?: string;

  constructor(info: {
    status: number;
    code: WorkerErrorCode;
    message: string;
    required?: number;
    balance?: number;
    reason?: string;
    maxCredits?: number;
    retryAfterSec?: number;
    errorId?: string;
  }) {
    super(info.message);
    this.name = "WorkerRequestError";
    this.status = info.status;
    this.code = info.code;
    this.required = info.required;
    this.balance = info.balance;
    this.reason = info.reason;
    this.maxCredits = info.maxCredits;
    this.retryAfterSec = info.retryAfterSec;
    this.errorId = info.errorId;
  }
}

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

const text = (value: unknown): string | undefined =>
  typeof value === "string" && value.trim() ? value.trim() : undefined;

function waitText(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return "a moment";
  if (seconds < 60) {
    const s = Math.max(1, Math.ceil(seconds));
    return `${s} ${s === 1 ? "second" : "seconds"}`;
  }
  if (seconds < 90 * 60) {
    const m = Math.ceil(seconds / 60);
    return `${m} ${m === 1 ? "minute" : "minutes"}`;
  }
  return `about ${Math.max(2, Math.round(seconds / 3600))} hours`;
}

function retryAfterFromHeader(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, (at - Date.now()) / 1000) : undefined;
}

/** What a run that copies a voice says when the consent box was not ticked (400 VOICE_CONSENT_REQUIRED). */
export const VOICE_CONSENT_MESSAGE =
  "This copies a voice. Tick the box to confirm it's your voice, or that everyone whose voice is copied agreed, then run it again.";

/** Turns a worker status and JSON body into an error whose message is fit to show. */
export function workerError(status: number, body: unknown, retryAfterHeader?: string | null): WorkerRequestError {
  const data = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const serverMessage = text(data.error) ?? text(data.message);
  const rawCode = text(data.code);
  const errorId = text(data.errorId);

  if (status === 401 || rawCode === "AUTH_REQUIRED") {
    return new WorkerRequestError({ status: 401, code: "AUTH_REQUIRED", message: "Sign in to continue." });
  }

  if (status === 402 || rawCode === "INSUFFICIENT_CREDITS") {
    const required = num(data.required);
    const balance = num(data.balance);
    const reason = text(data.reason);
    return new WorkerRequestError({
      status: 402,
      code: "INSUFFICIENT_CREDITS",
      required,
      balance,
      reason,
      message:
        reason === "no_account"
          ? "Your credits are still being set up. Reload the page, then try again."
          : required !== undefined && balance !== undefined
            ? `Not enough credits. This run needs ${required} and you have ${balance}.`
            : "Not enough credits for this run.",
    });
  }

  if (status === 403 && rawCode === "ACCOUNT_FROZEN") {
    return new WorkerRequestError({
      status,
      code: "ACCOUNT_FROZEN",
      message: "This account is on hold, so it can't run paid tools right now. Contact support to sort it out.",
    });
  }

  if (status === 409 && rawCode === "PRICE_CHANGED") {
    const required = num(data.required);
    return new WorkerRequestError({
      status,
      code: "PRICE_CHANGED",
      required,
      maxCredits: num(data.maxCredits),
      message:
        required !== undefined
          ? `This run costs ${required} ${required === 1 ? "credit" : "credits"}, more than shown. Check the price and try again.`
          : "The price of this run changed. Check it and try again.",
    });
  }

  if (rawCode === "VOICE_CONSENT_REQUIRED") {
    // The run copies a voice and the page sent no consent for it: nothing was held or started.
    return new WorkerRequestError({ status, code: "VOICE_CONSENT_REQUIRED", message: VOICE_CONSENT_MESSAGE });
  }

  if (status === 429) {
    const retryAfterSec = num(data.retryAfterSec) ?? retryAfterFromHeader(retryAfterHeader);
    const code = rawCode ?? "RATE_LIMITED";
    const wait = waitText(retryAfterSec);
    // The worker's own message says which limit it was (a daily one, a run still going); keep it.
    const message =
      code === "QUEUE_FULL"
        ? `The queue is full right now. Try again in ${wait}.`
        : code === "TOO_MANY_ACTIVE_JOBS"
          ? `You already have the most jobs running at once. Try again in ${wait}, or when one finishes.`
          : (serverMessage ?? `Too many requests. Try again in ${wait}.`);
    return new WorkerRequestError({ status, code, message, retryAfterSec });
  }

  if (status === 413 || rawCode === "TOO_LARGE") {
    return new WorkerRequestError({
      status,
      code: "TOO_LARGE",
      message: serverMessage ?? "This file is too large.",
    });
  }

  if (status === 415 || rawCode === "MEDIA_REJECTED") {
    return new WorkerRequestError({
      status,
      code: "MEDIA_REJECTED",
      message: serverMessage ?? "This file could not be read. Try a common audio, video or image format.",
    });
  }

  if (status === 503 || rawCode === "WORKER_UNAVAILABLE") {
    return new WorkerRequestError({
      status,
      code: rawCode ?? "WORKER_UNAVAILABLE",
      message: serverMessage ?? "The media server is starting up. Try again in a minute.",
    });
  }

  if (status === 507 || rawCode === "STORAGE_FULL") {
    return new WorkerRequestError({
      status,
      code: "STORAGE_FULL",
      message: serverMessage ?? "Storage is full right now. Please try again later.",
    });
  }

  if (status >= 500) {
    return new WorkerRequestError({
      status,
      code: "INTERNAL",
      errorId,
      message: errorId
        ? `Something went wrong on our side. Try again. (Error id: ${errorId})`
        : "Something went wrong on our side. Try again.",
    });
  }

  if (status === 404) {
    return new WorkerRequestError({
      status,
      code: rawCode ?? "NOT_FOUND",
      message: serverMessage ?? "Not found. It may have expired.",
    });
  }

  return new WorkerRequestError({
    status,
    code: rawCode ?? "BAD_REQUEST",
    message: serverMessage ?? "That request could not be completed. Try again.",
  });
}

/**
 * Reads a worker reply. Resolves with the JSON body when the request worked; otherwise throws a
 * WorkerRequestError carrying a message fit to show.
 */
export async function readWorkerJson<T>(res: Response): Promise<T> {
  const raw = await res.text().catch(() => "");
  let body: unknown = null;
  if (raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
  }
  if (!res.ok) throw workerError(res.status, body, res.headers.get("retry-after"));
  // An empty success (204) carries nothing to read.
  if (!raw.trim()) return {} as T;
  if (!body || typeof body !== "object") {
    throw new WorkerRequestError({
      status: 502,
      code: "BAD_REPLY",
      message: "The server sent an unexpected reply. Try again.",
    });
  }
  return body as T;
}

/** True when the error means "sign in first": open the sign-in gate instead of showing a message. */
export function isAuthRequired(err: unknown): boolean {
  return err instanceof WorkerRequestError && err.code === "AUTH_REQUIRED";
}

/** What a 402 said: the credits the run needs and what the account has (either may be missing). */
export type CreditShortfall = { required?: number; balance?: number; reason?: string };

/**
 * The details of a "not enough credits" refusal, or null for any other error. Show them (CreditGate's 402
 * mode) and let the person decide; never send the run again by itself.
 */
export function creditShortfall(err: unknown): CreditShortfall | null {
  if (!(err instanceof WorkerRequestError) || err.code !== "INSUFFICIENT_CREDITS") return null;
  return { required: err.required, balance: err.balance, reason: err.reason };
}

/**
 * The worker's own price when it refused a run that costs more than the page showed (409 PRICE_CHANGED), or
 * null for any other error. Show it and let the person run again; never resend with a higher ceiling by itself.
 */
export function priceChange(err: unknown): { required?: number; maxCredits?: number } | null {
  if (!(err instanceof WorkerRequestError) || err.code !== "PRICE_CHANGED") return null;
  return { required: err.required, maxCredits: err.maxCredits };
}

/** True when the worker refused a run that copies a voice because no consent came with it. */
export function isVoiceConsentRequired(err: unknown): boolean {
  return err instanceof WorkerRequestError && err.code === "VOICE_CONSENT_REQUIRED";
}

/** True when the request was stopped on purpose (a Stop button, a new file). Show nothing. */
export function isAbort(err: unknown): boolean {
  return (
    (typeof DOMException !== "undefined" && err instanceof DOMException && err.name === "AbortError") ||
    (err instanceof Error && err.name === "AbortError")
  );
}

/** The message to show for anything a worker call threw. Network and programming errors get `fallback`. */
export function errorText(err: unknown, fallback: string): string {
  if (err instanceof WorkerRequestError) return err.message;
  if (err instanceof TypeError) return fallback;
  if (err instanceof Error && err.message.trim()) return err.message;
  return fallback;
}
