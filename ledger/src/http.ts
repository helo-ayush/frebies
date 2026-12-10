/** Responses, errors, security headers and capped body reading. */
import { randomHex, utf8 } from "./crypto";

/** An error whose message is safe to show the caller. Anything else becomes a 500 with an error id. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly extra?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

export const badRequest = (message: string, code = "BAD_REQUEST", extra?: Record<string, unknown>) =>
  new ApiError(400, code, message, extra);
export const unauthorized = (message = "Sign in again.", code = "UNAUTHORIZED") => new ApiError(401, code, message);
export const forbidden = (message = "You can't do that.", code = "FORBIDDEN") => new ApiError(403, code, message);
export const notFound = (message = "Not found.", code = "NOT_FOUND") => new ApiError(404, code, message);
export const conflict = (message: string, code = "CONFLICT", extra?: Record<string, unknown>) =>
  new ApiError(409, code, message, extra);
export const tooLarge = (max: number) => new ApiError(413, "TOO_LARGE", `The request body is larger than ${max} bytes.`);
export const tooMany = (retryAfterSec: number) =>
  new ApiError(429, "RATE_LIMITED", "Too many requests. Try again in a moment.", { retryAfterSec });
export const unavailable = (message: string, code = "UNAVAILABLE") => new ApiError(503, code, message);

export const JSON_LIMIT = 16 * 1024;
export const WEBHOOK_LIMIT = 256 * 1024;

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-site",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
};

/** Adds the security headers every response carries (and no-store unless the route set its own caching). */
export function secure(res: Response): Response {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) out.headers.set(k, v);
  if (!out.headers.has("Cache-Control")) out.headers.set("Cache-Control", "no-store");
  return out;
}

export function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

export function newErrorId(): string {
  return randomHex(6);
}

/** Converts any thrown value into a response. Internal details only go to the log, keyed by an error id. */
export function errorResponse(err: unknown, log: (entry: Record<string, unknown>) => void, context: Record<string, unknown>): Response {
  if (err instanceof ApiError) {
    const headers: Record<string, string> = {};
    if (err.status === 429 && typeof err.extra?.retryAfterSec === "number") headers["Retry-After"] = String(err.extra.retryAfterSec);
    if (err.status >= 500) {
      const errorId = newErrorId();
      log({ level: "error", event: "request_failed", errorId, code: err.code, message: err.message, ...context });
      return json(err.status, { error: err.message, code: err.code, errorId, ...(err.extra ?? {}) }, headers);
    }
    return json(err.status, { error: err.message, code: err.code, ...(err.extra ?? {}) }, headers);
  }
  const errorId = newErrorId();
  const message = err instanceof Error ? err.message : String(err);
  const d1 = /D1_|SQLITE_|D1 /i.test(message);
  log({
    level: "error",
    event: d1 ? "d1_error" : "internal_error",
    errorId,
    message: message.slice(0, 500),
    stack: err instanceof Error && err.stack ? err.stack.split("\n").slice(0, 6).join(" | ") : undefined,
    ...context,
  });
  if (d1) return json(503, { error: "The ledger is busy. Try again shortly.", code: "LEDGER_UNAVAILABLE", errorId });
  return json(500, { error: "Something went wrong on our side.", code: "INTERNAL", errorId });
}

/** Reads the raw body, refusing anything over `max` bytes without buffering it. */
export async function readBody(req: Request, max: number): Promise<Uint8Array> {
  const declared = req.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d{1,12}$/.test(declared)) throw badRequest("Bad Content-Length.");
    if (Number(declared) > max) throw tooLarge(max);
  }
  if (!req.body) return new Uint8Array(0);
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      throw tooLarge(max);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Parses a JSON object body. An empty body is `{}`. */
export function parseJsonObject(bytes: Uint8Array): Record<string, unknown> {
  if (bytes.byteLength === 0) return {};
  let value: unknown;
  try {
    value = JSON.parse(utf8(bytes));
  } catch {
    throw badRequest("The body is not valid JSON.", "BAD_JSON");
  }
  if (!isRecord(value)) throw badRequest("The body must be a JSON object.", "BAD_JSON");
  return value;
}

export function requireJsonContentType(req: Request): void {
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("application/json")) throw new ApiError(415, "UNSUPPORTED_MEDIA_TYPE", "Send JSON (Content-Type: application/json).");
}

export function intField(body: Record<string, unknown>, name: string, min: number, max: number, fallback?: number): number {
  const value = body[name] === undefined ? fallback : body[name];
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw badRequest(`${name} must be a whole number from ${min} to ${max}.`, "BAD_FIELD", { field: name });
  }
  return value;
}

export function stringField(body: Record<string, unknown>, name: string, re: RegExp): string {
  const value = body[name];
  if (typeof value !== "string" || !re.test(value)) throw badRequest(`${name} is missing or malformed.`, "BAD_FIELD", { field: name });
  return value;
}
