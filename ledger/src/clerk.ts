/**
 * Clerk: local verification of session tokens (RS256 with CLERK_JWT_KEY, no network call) and one Backend API
 * read of the user for daily-credit eligibility.
 */
import { base64ToBytes, base64UrlToBytes, enc, utf8 } from "./crypto";
import { USER_ID_RE } from "./env";
import { isRecord, unauthorized } from "./http";

const CLOCK_SKEW_MS = 5_000;
const MAX_TOKEN_CHARS = 8_192;

const keyCache = new Map<string, Promise<CryptoKey>>();

/** Imports CLERK_JWT_KEY (a PEM "PUBLIC KEY"; literal "\n" sequences are accepted). Cached per isolate. */
export function importClerkKey(pem: string): Promise<CryptoKey> {
  const normalized = pem.replace(/\\n/g, "\n").trim();
  let key = keyCache.get(normalized);
  if (!key) {
    const body = normalized
      .replace(/-----BEGIN PUBLIC KEY-----/, "")
      .replace(/-----END PUBLIC KEY-----/, "")
      .replace(/\s+/g, "");
    const der = base64ToBytes(body);
    key = der
      ? crypto.subtle.importKey("spki", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"])
      : Promise.reject(new Error("CLERK_JWT_KEY is not a PEM public key"));
    key.catch(() => keyCache.delete(normalized));
    keyCache.set(normalized, key);
  }
  return key;
}

export interface SessionClaims {
  userId: string;
  sessionId: string | null;
  azp: string;
  /**
   * Clerk's factor verification age: minutes since the session's first and second factor were verified
   * (-1 = never). Null when the token has no `fva` claim.
   */
  fva: [number, number] | null;
}

function factorAges(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [a, b] = value as unknown[];
  return Number.isInteger(a) && Number.isInteger(b) ? [a as number, b as number] : null;
}

/** True when the session's second factor was verified within `maxAgeMin` minutes. */
export function hasFreshSecondFactor(claims: SessionClaims, maxAgeMin: number): boolean {
  const second = claims.fva?.[1];
  return typeof second === "number" && second >= 0 && second <= maxAgeMin;
}

function parseSegment(segment: string): Record<string, unknown> | null {
  const bytes = base64UrlToBytes(segment);
  if (!bytes) return null;
  try {
    const value: unknown = JSON.parse(utf8(bytes));
    return isRecord(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Verifies a Clerk session token. Throws a 401 ApiError on any problem; `reason` is logged by the caller,
 * never shown to the client.
 */
export async function verifySessionToken(
  token: string,
  options: { key: CryptoKey; authorizedParties: ReadonlySet<string>; issuer: string | null; now: number },
): Promise<SessionClaims> {
  const fail = (reason: string): never => {
    const err = unauthorized("Your session is not valid. Sign in again.", "INVALID_TOKEN");
    (err as { reason?: string }).reason = reason;
    throw err;
  };
  if (!token || token.length > MAX_TOKEN_CHARS) fail("token_size");
  const parts = token.split(".");
  if (parts.length !== 3) fail("token_shape");
  const [h, p, s] = parts as [string, string, string];
  const header = parseSegment(h);
  if (!header || header.alg !== "RS256") fail("alg");
  if (header && header.typ !== undefined && header.typ !== "JWT") fail("typ");
  const signature = base64UrlToBytes(s);
  if (!signature || signature.length === 0) fail("signature_encoding");
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", options.key, signature as Uint8Array, enc.encode(`${h}.${p}`));
  if (!valid) fail("signature");
  const claims = parseSegment(p);
  if (!claims) return fail("payload");
  const { now } = options;
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= now - CLOCK_SKEW_MS) fail("expired");
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf * 1000 > now + CLOCK_SKEW_MS)) fail("not_yet_valid");
  if (claims.iat !== undefined && (typeof claims.iat !== "number" || claims.iat * 1000 > now + CLOCK_SKEW_MS)) fail("issued_in_future");
  if (typeof claims.azp !== "string" || !options.authorizedParties.has(claims.azp)) fail("azp");
  if (options.issuer !== null && claims.iss !== options.issuer) fail("iss");
  if (claims.sts !== undefined && claims.sts !== "active") fail("session_status");
  if (typeof claims.sub !== "string" || !USER_ID_RE.test(claims.sub)) fail("sub");
  return {
    userId: claims.sub as string,
    sessionId: typeof claims.sid === "string" ? claims.sid : null,
    azp: claims.azp as string,
    fva: factorAges(claims.fva),
  };
}

/** The parts of a Clerk Backend API user that eligibility needs. */
export interface ClerkUserFacts {
  /** The verified email that identifies the person, or null when none is verified. */
  email: string | null;
  blocked: boolean;
}

interface ClerkVerification {
  status?: unknown;
  strategy?: unknown;
}

function verified(v: unknown): boolean {
  return isRecord(v) && (v as ClerkVerification).status === "verified";
}

/**
 * Picks the verified primary email, else an email address Clerk verified through OAuth. Only Clerk's own
 * email_addresses count: an external account's profile email (e.g. a GitHub profile address) proves nothing.
 */
export function pickVerifiedEmail(user: Record<string, unknown>): string | null {
  const emails = Array.isArray(user.email_addresses) ? user.email_addresses.filter(isRecord) : [];
  const primary = emails.find((e) => e.id === user.primary_email_address_id);
  if (primary && verified(primary.verification) && typeof primary.email_address === "string") return primary.email_address;
  for (const e of emails) {
    const strategy = isRecord(e.verification) ? e.verification.strategy : undefined;
    if (verified(e.verification) && typeof strategy === "string" && strategy.startsWith("from_oauth_") && typeof e.email_address === "string") {
      return e.email_address;
    }
  }
  return null;
}

export class ClerkUnavailable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ClerkUnavailable";
  }
}

/** Clerk answered 404: no such user in this instance. */
export class ClerkUserNotFound extends Error {
  constructor() {
    super("clerk_user_not_found");
    this.name = "ClerkUserNotFound";
  }
}

/**
 * Reads one user from the Clerk Backend API. Throws ClerkUserNotFound on 404 and ClerkUnavailable on network
 * errors, timeouts and other non-200s.
 */
export async function fetchClerkUser(userId: string, secretKey: string, fetchImpl: typeof fetch, timeoutMs = 5_000): Promise<ClerkUserFacts> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${secretKey}`, Accept: "application/json" },
      signal: controller.signal,
    });
    if (res.status === 404) throw new ClerkUserNotFound();
    if (res.status !== 200) throw new ClerkUnavailable(`clerk_status_${res.status}`);
    const body: unknown = await res.json();
    if (!isRecord(body) || body.id !== userId) throw new ClerkUnavailable("clerk_bad_body");
    return { email: pickVerifiedEmail(body), blocked: body.banned === true || body.locked === true };
  } catch (err) {
    if (err instanceof ClerkUnavailable || err instanceof ClerkUserNotFound) throw err;
    throw new ClerkUnavailable(controller.signal.aborted ? "clerk_timeout" : "clerk_network");
  } finally {
    clearTimeout(timer);
  }
}
