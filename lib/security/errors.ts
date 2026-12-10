/**
 * Errors whose message is safe to show to the person who made the request.
 *
 * Throw a ClientError for anything the caller did wrong or can fix (bad input, too large, not signed in,
 * rate limited, not enough credits). The worker's top-level handler sends `{ error: message, code, ...extra }`
 * with `status`. Every other thrown value becomes a generic 500 with an error id, and the real message is
 * only logged on the server (it can hold ffmpeg command lines, paths or upstream replies).
 */
export class ClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "ClientError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const isClientError = (err: unknown): err is ClientError => err instanceof ClientError;

export const badRequest = (message: string, code = "BAD_REQUEST", extra?: Record<string, unknown>) =>
  new ClientError(400, code, message, extra);
export const authRequired = (message = "Sign in to use this tool.") => new ClientError(401, "AUTH_REQUIRED", message);
export const forbidden = (message = "You can't do that.", code = "FORBIDDEN") => new ClientError(403, code, message);
export const notFound = (message = "Not found.", code = "NOT_FOUND") => new ClientError(404, code, message);
export const conflict = (message: string, code = "CONFLICT", extra?: Record<string, unknown>) =>
  new ClientError(409, code, message, extra);
export const tooLarge = (message: string, extra?: Record<string, unknown>) =>
  new ClientError(413, "TOO_LARGE", message, extra);
export const unsupportedMedia = (message: string, extra?: Record<string, unknown>) =>
  new ClientError(415, "MEDIA_REJECTED", message, extra);
export const rateLimited = (message: string, retryAfterSec: number, code = "RATE_LIMITED") =>
  new ClientError(429, code, message, { retryAfterSec });
export const insufficientCredits = (required: number, balance: number) =>
  new ClientError(402, "INSUFFICIENT_CREDITS", `This run needs ${required} credits and you have ${balance}.`, {
    required,
    balance,
  });
export const unavailable = (message: string, code = "UNAVAILABLE") => new ClientError(503, code, message);
