import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { verifyToken } from "@clerk/backend";
import {
  DEFAULT_TTS_SETTINGS,
  TTS_BITRATES,
  TTS_LANGUAGES,
  TTS_MAX_CHARS,
  TTS_STYLES,
  VOICES,
  type TtsFormat,
  type TtsLanguage,
  type TtsStyle,
  type VoiceId,
} from "@/components/tool/audio/tts/model";
import { clientGone, transcribeSpeechForm } from "@/lib/audio/stt-deepgram";
import { getTtsManager, type TtsAdmitHooks, type TtsJobInput } from "@/lib/audio/tts-manager";
import { getVocalManager, type CreateVocalJobInput, type VocalJobHooks } from "@/lib/audio/vocal-manager";
import {
  dubCost,
  dubRevoiceCost,
  dubScriptCost,
  sttCost,
  ttsCost,
  upscaleCost,
  vocalCost,
} from "@/lib/billing/prices";
import { describeWait } from "@/lib/billing/fair-use";
import { InsufficientCredits } from "@/lib/billing/ledger-client";
import {
  assertPaidToolsOpen,
  billingMode,
  billingStartupLine,
  holdIdFor,
  precheckCredits,
  priceChanged,
  reserveCharge,
  resumeCharge,
  type BillingTool,
  type JobCharge,
} from "@/lib/billing/worker-billing";
import { getUpscaleManager, type CreateUpscaleJobInput, type UpscaleJobHooks } from "@/lib/image/upscale-manager";
import { isAdminOwner } from "@/lib/security/admin";
import {
  ClientError,
  authRequired,
  badRequest,
  conflict,
  forbidden,
  isClientError,
  notFound,
  rateLimited,
  tooLarge,
  unavailable,
} from "@/lib/security/errors";
import {
  IdempotencyStore,
  KB,
  LARGE_BODY_BYTES,
  MB,
  declaredLength,
  discardBody,
  fileResponseHeaders,
  hasUnreadBody,
  isMultipart,
  parseJsonObject,
  readBody,
  readFormData,
  readIdempotencyKey,
  readJsonObject,
  rejectDeclaredTooLarge,
  type BodyLimit,
} from "@/lib/security/http";
import { ConcurrencyLimiter, TokenBucketLimiter, clientIpKey, publicClientIpKey } from "@/lib/security/rate-limit";
import { assertUsageLeft, chargeUsage, type UsageKind } from "@/lib/security/usage-budget";
import { requireVoiceConsent } from "@/lib/security/voice-consent";
import { getGenerationStore, type StoredGenerationRecord } from "@/lib/storage/generation-store";
import type {
  UpscaleContentProfile,
  UpscaleEngineModel,
  UpscaleFactor,
  UpscaleFormat,
  UpscaleTargetPreset,
  UpscaleTier,
} from "@/components/tool/upscaler/model";
import type {
  VocalBitrate,
  VocalChannelMode,
  VocalEngineModel,
  VocalOutputFormat,
  VocalSampleRate,
  VocalStemOutputMode,
} from "@/components/tool/audio/vocal/model";
import {
  prepareAudioForDeepgramAndVad,
  transcribeAudioWithDeepgram,
} from "@/lib/video/dub-deepgram";
import { assertValidSegmentTimes } from "@/lib/video/dub-audio";
import { copiesVoice, getVideoDubManager, type DubRevoiceHooks, type DubRunHooks } from "@/lib/video/dub-manager";
import { separateAudioStemsWithGpu } from "@/lib/video/dub-vocal-separator";
import {
  chunkAndTranslateWordsWithOpenRouter,
  translateDubSegments,
} from "@/lib/video/dub-translate";
import {
  DUB_SOURCE_LANGUAGES,
  DUB_TARGET_LANGUAGES,
  DUB_TONES,
  MAX_DUB_DURATION_SEC,
  MAX_DUB_LANGUAGES_PER_RUN,
  MAX_DUB_SCRIPT_CHARS_PER_MIN,
  type DubCloneSource,
  type DubLanguageCode,
  type DubSegment,
  type DubTargetLanguageCode,
  type DubTone,
  type DubVoiceMode,
  type VadReferenceInfo,
} from "@/lib/video/dub-types";
import { extractVad20sCloneReference } from "@/lib/video/dub-vad";

// ---------------------------------------------------------------------------------------------------------
// Settings. The worker refuses to start when one it can't run safely without is missing.
// ---------------------------------------------------------------------------------------------------------

const PORT = Number.parseInt(process.env.PORT || "7860", 10) || 7860;
const IS_PRODUCTION = process.env.NODE_ENV === "production";
/** Every interface on the Space (its proxy reaches the container from outside); this machine only elsewhere, unless HOST says otherwise. */
const HOST = (process.env.HOST || "").trim() || (IS_PRODUCTION ? "0.0.0.0" : "127.0.0.1");

function refuseToStart(message: string): never {
  console.error(`[frebies-hf-worker] Not starting: ${message}`);
  process.exit(1);
}

/** Signs the worker's own tokens. There is no fallback value. */
const WORKER_SECRET = (process.env.WORKER_SECRET || "").trim();
if (WORKER_SECRET.length < 32) {
  refuseToStart("WORKER_SECRET is missing or shorter than 32 characters. Set it as a Space secret.");
}
/** sha256 of WORKER_SECRET values that were once published (an old fallback in the code): anyone could sign with them. */
const PUBLISHED_SECRET_HASHES = new Set(["b0c8939fc31d15826b337f49afbf0e84b9d3dca2ccae8c2d2419c65b89b06023"]);
if (PUBLISHED_SECRET_HASHES.has(crypto.createHash("sha256").update(WORKER_SECRET).digest("hex"))) {
  refuseToStart("WORKER_SECRET is a value that was once published. Set a new random one (64 hex characters).");
}

/** Sites that may call this worker (CORS) and whose Clerk sign-ins it accepts (the token's `azp`). */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, "").toLowerCase())
  .filter(Boolean);
if (ALLOWED_ORIGINS.length === 0) {
  if (IS_PRODUCTION) refuseToStart("ALLOWED_ORIGINS is empty. Set it to the site's origins, comma separated.");
  console.warn("[frebies-hf-worker] ALLOWED_ORIGINS is empty: no site can call this worker and sign-in is off.");
}
const ALLOWED_ORIGIN_SET = new Set(ALLOWED_ORIGINS);

/** The address browsers reach this worker at. File links are built on it, never on request headers. */
const PUBLIC_BASE = ((): string => {
  const raw = (process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (raw) {
    let protocol = "";
    try {
      protocol = new URL(raw).protocol;
    } catch {
      protocol = "";
    }
    if (protocol !== "https:" && protocol !== "http:") refuseToStart("PUBLIC_URL is not a valid http(s) address.");
    return raw;
  }
  if (IS_PRODUCTION) refuseToStart("PUBLIC_URL is not set. Set it to this worker's public address.");
  return `http://127.0.0.1:${PORT}`;
})();

const CLERK_SECRET_KEY = (process.env.CLERK_SECRET_KEY || "").trim();
/** Clerk's PEM public key. With it a sign-in is checked locally, without calling Clerk. */
const CLERK_JWT_KEY = (process.env.CLERK_JWT_KEY || "").trim().replace(/\\n/g, "\n");
const SIGN_IN_READY = Boolean(CLERK_SECRET_KEY || CLERK_JWT_KEY) && ALLOWED_ORIGINS.length > 0;
if (IS_PRODUCTION && CLERK_SECRET_KEY.startsWith("sk_test_")) {
  console.warn(
    "[frebies-hf-worker] CLERK_SECRET_KEY belongs to a Clerk development instance: anyone can make test accounts " +
      "there, and every account gets its own limits. Use a production instance.",
  );
}

const SESSION_TTL_MS = 60 * 60 * 1000;
const FILE_LINK_TTL_MS = 6 * 60 * 60 * 1000;
/** File links handed out within the same hour share one expiry, so a polling page keeps one link per file (and the browser's copy of it). */
const FILE_LINK_STEP_MS = 60 * 60 * 1000;

/** Largest request body per route. */
const LIMITS = {
  session: 16 * KB,
  json: 2 * MB,
  ttsJob: 30 * MB,
  dubJobJson: 8 * MB,
  dubMultipart: 165 * MB,
  upscale: 26 * MB,
  vocal: 62 * MB,
  stt: 52 * MB,
  vaultAttach: 50 * MB,
} as const;

const DUB_AUDIO_TOO_LARGE = "The extracted audio can be up to 160 MB.";
const VAULT_TOO_LARGE =
  "Cloud vault MP4 archive accepts files up to 45 MB (larger MP4s download directly from browser).";

// ---------------------------------------------------------------------------------------------------------
// Abuse limits (in memory; see lib/security/rate-limit.ts)
// ---------------------------------------------------------------------------------------------------------

type JobFamily = "upscale" | "vocal" | "tts" | "dub" | "stt";

/** Job-creating POSTs (retries included) per owner and tool: a burst of 12, then about 12 a minute. */
const jobsPerMinute = new TokenBucketLimiter(12, 60_000);
/** ...and about 200 a day. */
const jobsPerDay = new TokenBucketLimiter(200, 24 * 60 * 60_000);
/** All requests of one owner: far above what the pages poll, a ceiling for scripts. */
const requestsPerOwner = new TokenBucketLimiter(600, 60_000);
/** Requests made with a file link (players and downloads fetch in pieces): their own budget, so they never use up the one above. */
const fileRequestsPerOwner = new TokenBucketLimiter(600, 60_000);
/** Stored files being streamed out at once, per owner and in all (each holds a storage connection). */
const fileStreams = new ConcurrencyLimiter(8, 32);
/** Sign-in checks on /api/session per client IP. */
const sessionsPerIp = new TokenBucketLimiter(30, 60_000);
/**
 * New accounts that start paid runs from one public address: 10 an hour. Each account has its own limits,
 * so this keeps a pile of fresh sign-ups from one place from multiplying them.
 */
const newOwnersPerIp = new TokenBucketLimiter(10, 60 * 60_000);
/** Accounts already counted on an address (`address|owner` -> when), for a day. */
const ownersSeenOnIp = new Map<string, number>();
/** One wake request per owner and GPU server every 2 minutes. */
const wakesPerOwner = new TokenBucketLimiter(1, 2 * 60_000);
/**
 * Speech to text and dub transcription: one at a time per owner, and a few in all (a 2-hour transcription
 * decodes hundreds of megabytes).
 */
const sttInFlight = new ConcurrencyLimiter(1, 4);
const transcribeInFlight = new ConcurrencyLimiter(1, 2);
/** Bodies over 10 MB being received or worked on at once: 6 in all, 1 per owner. */
const largeUploads = new ConcurrencyLimiter(1, 6);
/** First answers of job-creating POSTs that carried an Idempotency-Key. */
const idempotency = new IdempotencyStore();
/** Dub jobs whose video is being saved right now. */
const vaultSavesInProgress = new Set<string>();

// ---------------------------------------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------------------------------------

function signText(text: string): string {
  return crypto.createHmac("sha256", WORKER_SECRET).update(text).digest("hex");
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const encodeOwner = (ownerId: string): string => Buffer.from(ownerId, "utf8").toString("base64url");

/** The worker's own short-lived token for one signed-in owner (the browser sends it as `x-worker-token`). */
function mintSessionToken(ownerId: string): { token: string; expiresAt: number } {
  const encodedOwner = encodeOwner(ownerId);
  const expiresAt = Date.now() + SESSION_TTL_MS;
  return { token: `${encodedOwner}.${expiresAt}.${signText(`${encodedOwner}.${expiresAt}`)}`, expiresAt };
}

/** A link token that opens one file path only (GET), so audio players and downloads need no headers. */
function mintFileToken(ownerId: string, pathname: string): string {
  const encodedOwner = encodeOwner(ownerId);
  // Between 5 and 6 hours from now, the same all hour.
  const exp = Math.floor((Date.now() + FILE_LINK_TTL_MS) / FILE_LINK_STEP_MS) * FILE_LINK_STEP_MS;
  return `${encodedOwner}.${exp}.${signText(`file:${pathname}:${encodedOwner}.${exp}`)}`;
}

/**
 * Checks a `<owner>.<expiry>.<signature>` token and returns its owner. Only signed-in owners ("user:...")
 * pass, so guest tokens from older builds stop working, and expiries further out than this build hands
 * out are refused too.
 */
function readSignedOwner(
  token: string,
  signedText: (encodedOwner: string, exp: string) => string,
  maxTtlMs: number,
): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedOwner, expStr, sig] = parts;
  if (!/^[A-Za-z0-9_-]{1,400}$/.test(encodedOwner) || !/^\d{1,16}$/.test(expStr) || !/^[0-9a-f]{64}$/.test(sig)) {
    return null;
  }
  const exp = Number(expStr);
  const now = Date.now();
  if (exp <= now || exp - now > maxTtlMs + 60_000) return null;
  if (!safeTimingEqual(sig, signText(signedText(encodedOwner, expStr)))) return null;
  const ownerId = Buffer.from(encodedOwner, "base64url").toString("utf8").trim();
  return /^user:[A-Za-z0-9_-]{3,128}$/.test(ownerId) ? ownerId : null;
}

function headerStr(req: IncomingMessage, name: string): string {
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0] ?? "";
  return typeof raw === "string" ? raw : "";
}

/** The signed-in owner of a request: an `ft` file link (GET, bound to its path) or `x-worker-token`. */
function authenticateRequest(req: IncomingMessage, url: URL): { ownerId: string; viaFileLink: boolean } | null {
  if (req.method === "GET") {
    const fileToken = url.searchParams.get("ft");
    if (fileToken) {
      const owner = readSignedOwner(fileToken, (o, exp) => `file:${url.pathname}:${o}.${exp}`, FILE_LINK_TTL_MS);
      if (owner) return { ownerId: owner, viaFileLink: true };
    }
  }
  const token = headerStr(req, "x-worker-token").trim();
  const owner = token ? readSignedOwner(token, (o, exp) => `${o}.${exp}`, SESSION_TTL_MS) : null;
  return owner ? { ownerId: owner, viaFileLink: false } : null;
}

// ---------------------------------------------------------------------------------------------------------
// Request context and answers
// ---------------------------------------------------------------------------------------------------------

type RequestCtx = {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  method: string;
  ownerId: string;
  isAdmin: boolean;
  /** Signed in by an `ft` file link rather than the session token. */
  viaFileLink: boolean;
  /** The JSON answer sent for this request, kept so an Idempotency-Key repeat can get it back. */
  answered: { status: number; json: string } | null;
  /** Gives back this request's large-upload slot, once it holds one. */
  releaseUpload: (() => void) | null;
  /** True once this request reserved credits for a run (a free step, or a refusal, leaves it false). */
  chargedRun: boolean;
};

const requestContext = new AsyncLocalStorage<RequestCtx>();

/** File paths in JSON answers become full links to this worker that open without headers. */
const FILE_PATH_IN_JSON = /"(\/api\/(?:generations\/[^"/?]+\/file|audio\/tts\/jobs\/[^"/?]+\/audio))(\?[^"]*)?"/g;

function withFileLinks(body: string): string {
  const ctx = requestContext.getStore();
  if (!ctx || !body.includes('"/api/')) return body;
  return body.replace(FILE_PATH_IN_JSON, (_m, pathname: string, query: string | undefined) => {
    const sep = query ? `${query}&` : "?";
    return `"${PUBLIC_BASE}${pathname}${sep}ft=${mintFileToken(ctx.ownerId, pathname)}"`;
  });
}

/** Headers every answer carries. CORS headers go only to the sites in ALLOWED_ORIGINS. */
function applyBaseHeaders(req: IncomingMessage, res: ServerResponse): void {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
  res.setHeader("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'");
  res.setHeader("Vary", "Origin");
  const origin = headerStr(req, "origin").trim();
  if (origin && ALLOWED_ORIGIN_SET.has(origin.toLowerCase())) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "content-type, authorization, x-worker-token, idempotency-key, x-max-credits");
    res.setHeader(
      "Access-Control-Expose-Headers",
      "Content-Disposition, Content-Length, Content-Type, Retry-After, Idempotent-Replayed",
    );
    res.setHeader("Access-Control-Max-Age", "7200");
  }
}

/** Closes the connection after answering when the client is still sending a body nobody will read. */
function closeIfBodyUnread(res: ServerResponse, headers: Record<string, string>): Record<string, string> {
  return hasUnreadBody(res.req) ? { ...headers, Connection: "close" } : headers;
}

function writeJson(res: ServerResponse, status: number, json: string, headers: Record<string, string> = {}): void {
  const body = withFileLinks(json);
  res.writeHead(
    status,
    closeIfBodyUnread(res, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": String(Buffer.byteLength(body)),
      "Cache-Control": "no-store",
      ...headers,
    }),
  );
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, payload: unknown, headers?: Record<string, string>): void {
  const json = JSON.stringify(payload);
  const ctx = requestContext.getStore();
  if (ctx && ctx.res === res) ctx.answered = { status, json };
  writeJson(res, status, json, headers);
}

/**
 * The one error mapper. A ClientError goes out as `{ error, code, ...extra }` with its status; anything
 * else is a plain 500 with an error id, and the real error is only logged under that id.
 */
function sendError(res: ServerResponse, err: unknown): void {
  if (res.headersSent || res.writableEnded) {
    if (!isClientError(err)) console.error("[hf-worker] error after the answer was sent:", err);
    return;
  }
  if (isClientError(err)) {
    const headers: Record<string, string> = {};
    const retryAfter = err.extra?.retryAfterSec;
    if (typeof retryAfter === "number" && Number.isFinite(retryAfter)) {
      headers["Retry-After"] = String(Math.max(1, Math.ceil(retryAfter)));
    }
    sendJson(res, err.status, { ...(err.extra ?? {}), error: err.message, code: err.code }, headers);
    return;
  }
  const errorId = crypto.randomBytes(6).toString("hex");
  const where = `${res.req.method} ${(res.req.url || "").split("?")[0]}`;
  console.error(`[hf-worker] error ${errorId} on ${where}:`, err);
  sendJson(res, 500, { error: "Something went wrong. Please try again.", code: "INTERNAL", errorId });
}

/** Sends a whole file, or the byte range the browser asked for (audio players seek this way). */
function sendFileBuffer(req: IncomingMessage, res: ServerResponse, buffer: Buffer, headers: Record<string, string>): void {
  const total = buffer.length;
  const range = /^bytes=(\d*)-(\d*)$/.exec(headerStr(req, "range").trim());
  const base = { ...headers, "Accept-Ranges": "bytes" };
  if (range && (range[1] || range[2])) {
    let start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
    let end = range[1] && range[2] ? Number(range[2]) : total - 1;
    end = Math.min(end, total - 1);
    if (start > end || start >= total) {
      res.writeHead(416, { ...base, "Content-Range": `bytes */${total}` });
      res.end();
      return;
    }
    start = Math.max(0, start);
    res.writeHead(206, { ...base, "Content-Range": `bytes ${start}-${end}/${total}`, "Content-Length": String(end - start + 1) });
    res.end(buffer.subarray(start, end + 1));
    return;
  }
  res.writeHead(200, { ...base, "Content-Length": String(total) });
  res.end(buffer);
}

/** A job or file id from the path. Anything that doesn't look like one of ours is simply not found. */
function pathId(raw: string): string {
  let id = "";
  try {
    id = decodeURIComponent(raw);
  } catch {
    id = "";
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id)) throw notFound();
  return id;
}

/** A `{ error, status }` result from a manager, as a ClientError (4xx) or an internal error. */
function resultError(status: number, message: string): Error {
  if (status >= 400 && status < 500) {
    const code = status === 404 ? "NOT_FOUND" : status === 409 ? "CONFLICT" : status === 413 ? "TOO_LARGE" : "BAD_REQUEST";
    return new ClientError(status, code, message);
  }
  return new Error(`Manager answered ${status}: ${message}`);
}

// ---------------------------------------------------------------------------------------------------------
// Limits for job-creating POSTs
// ---------------------------------------------------------------------------------------------------------

/** Bodies over 10 MB take one of a few slots, so a burst of them can't run the worker out of memory. */
function claimUploadSlot(ctx: RequestCtx): void {
  if (ctx.releaseUpload) return;
  const release = largeUploads.tryAcquire(ctx.ownerId);
  if (!release) {
    if (largeUploads.inUse(ctx.ownerId) > 0) {
      throw rateLimited("Wait for your other upload to finish, then try again.", 15);
    }
    throw new ClientError(503, "BUSY", "The server is busy with other uploads. Try again in a minute.", {
      retryAfterSec: 30,
    });
  }
  ctx.releaseUpload = release;
  ctx.res.once("close", release);
}

/**
 * A paid run from an account not yet seen on this public address counts against the address's hourly
 * allowance of new accounts. Requests without a public address (local runs) are not counted.
 */
function checkNewOwnerOnIp(ctx: RequestCtx): void {
  if (ctx.isAdmin) return;
  const ip = publicClientIpKey(ctx.req);
  if (!ip) return;
  const key = `${ip}|${ctx.ownerId}`;
  const now = Date.now();
  const seenAt = ownersSeenOnIp.get(key);
  if (seenAt !== undefined && now - seenAt < 24 * 60 * 60_000) return;
  const allowed = newOwnersPerIp.take(ip);
  if (!allowed.ok) {
    throw rateLimited("Too many accounts have started runs from your network. Try again later.", allowed.retryAfterSec);
  }
  ownersSeenOnIp.delete(key);
  ownersSeenOnIp.set(key, now);
  for (const [k, at] of ownersSeenOnIp) {
    if (ownersSeenOnIp.size <= 50_000 && now - at < 24 * 60 * 60_000) break;
    ownersSeenOnIp.delete(k);
  }
}

function takeJobQuota(ctx: RequestCtx, family: JobFamily): void {
  const key = `${ctx.ownerId}|${family}`;
  const day = jobsPerDay.check(key);
  if (!day.ok) {
    throw rateLimited(
      `You've started the most runs of this tool allowed in a day. You can start more ${describeWait(day.retryAfterSec)}.`,
      day.retryAfterSec,
      "DAILY_LIMIT",
    );
  }
  const minute = jobsPerMinute.check(key);
  if (!minute.ok) {
    throw rateLimited(`You're starting runs too fast. Try again in ${minute.retryAfterSec} seconds.`, minute.retryAfterSec);
  }
  jobsPerDay.take(key);
  jobsPerMinute.take(key);
}

/**
 * Every POST that starts paid work goes through here (job creation, retries, STT, transcribe, translate,
 * line edits; vault saves too, with `paid: false`). In order: credits open at all (503 BILLING_UNAVAILABLE
 * when the ledger is not set up), the declared size, the Idempotency-Key (a repeat gets the first answer
 * back, or 409 while that one still runs, so it is never charged twice), for uploads that are decoded before
 * they can be priced the credits pre-check (`minCredits`: an account that can't pay the smallest price is
 * refused before its upload is read or decoded), the large-upload slot, the one-at-a-time cap, new accounts
 * per address, the per-owner quota, then the handler. The run's credits are reserved by the handlers through
 * the managers' hooks (reserveRun), once the input is measured on the server and before the run is queued or
 * anything outside is called.
 */
async function runJobPost(
  ctx: RequestCtx,
  opts: {
    family: JobFamily;
    limit: { maxBytes: number; message?: string };
    inFlight?: ConcurrencyLimiter;
    inFlightMessage?: string;
    /** False for a POST that starts no paid work (saving a finished dub's video). */
    paid?: boolean;
    /** The smallest price of the run, checked against the balance before the upload is read (see precheckCredits). */
    minCredits?: number;
  },
  handler: (limit: BodyLimit) => Promise<void>,
): Promise<void> {
  if (opts.paid !== false) assertPaidToolsOpen();
  const limit: BodyLimit = { ...opts.limit, onLarge: () => claimUploadSlot(ctx) };
  rejectDeclaredTooLarge(ctx.req, limit);
  readMaxCredits(ctx);

  const key = readIdempotencyKey(ctx.req);
  const scope = key ? `${ctx.ownerId}\n${ctx.method} ${ctx.url.pathname}\n${key}` : null;
  if (scope) {
    const prior = idempotency.begin(scope);
    if (prior.kind === "done") {
      writeJson(ctx.res, prior.status, prior.body, { "Idempotent-Replayed": "true" });
      return;
    }
    if (prior.kind === "pending") throw conflict("This request is still running. Wait for it to finish.", "IN_PROGRESS");
  }

  let kept = false;
  let releaseRun: (() => void) | null = null;
  try {
    if (opts.paid !== false && opts.minCredits !== undefined) {
      try {
        await precheckCredits(ctx.ownerId, opts.minCredits);
      } catch (err) {
        // Refused before the upload is decoded (or takes a one-at-a-time place): the upload is still read and
        // thrown away first, so the browser gets this answer instead of a dropped connection.
        if (hasUnreadBody(ctx.req)) await discardBody(ctx.req, limit).catch(() => {});
        throw err;
      }
    }
    const declared = declaredLength(ctx.req);
    if (declared !== null && declared > LARGE_BODY_BYTES) claimUploadSlot(ctx);
    if (opts.inFlight) {
      releaseRun = opts.inFlight.tryAcquire(ctx.ownerId);
      if (!releaseRun) {
        if (opts.inFlight.inUse(ctx.ownerId) > 0) {
          throw rateLimited(opts.inFlightMessage || "Wait for your current run to finish, then try again.", 10);
        }
        // Full with other people's runs: worth retrying shortly.
        throw new ClientError(503, "BUSY", "The server is busy right now. Try again in a minute.", { retryAfterSec: 20 });
      }
    }
    checkNewOwnerOnIp(ctx);
    takeJobQuota(ctx, opts.family);
    await handler(limit);
    const answer = ctx.answered;
    if (answer && answer.status >= 200 && answer.status < 300) {
      // Only a run that really holds credits lets its owner wake that GPU server for the next hour: a free
      // step (a covered translate, a free re-voice, saving a dub's video) does not.
      if (ctx.chargedRun) noteRecentJob(ctx.ownerId, opts.family);
      if (scope) {
        idempotency.complete(scope, answer.status, answer.json);
        kept = true;
      }
    }
  } finally {
    releaseRun?.();
    ctx.releaseUpload?.();
    if (scope && !kept) idempotency.abandon(scope);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Credits (lib/billing/worker-billing.ts). Prices come from lib/billing/prices.ts, fed only with what this
// server measured: decoded image size, decoded or probed audio length, the script's characters.
// ---------------------------------------------------------------------------------------------------------

/** A run id of `prefix_` and 16 random hex characters, for runs that are not jobs (STT, transcribe, translate). */
function newRunId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}

/** Header with the most credits the person agreed to for this run (the price the page showed). */
const MAX_CREDITS_HEADER = "x-max-credits";

/**
 * The run's price ceiling from X-Max-Credits, or null when the page sent none. A ceiling only ever lowers
 * what can be charged: the price itself is always this server's. A malformed value is a 400.
 */
function readMaxCredits(ctx: RequestCtx): number | null {
  const raw = headerStr(ctx.req, MAX_CREDITS_HEADER).trim();
  if (!raw) return null;
  if (!/^\d{1,6}$/.test(raw)) throw badRequest("The price sent with this run is not valid.", "BAD_MAX_CREDITS");
  return Number(raw);
}

/** 409 PRICE_CHANGED before anything is held or run, when the price is above the ceiling the page sent. */
function assertWithinCeiling(ctx: RequestCtx, amount: number): void {
  const ceiling = readMaxCredits(ctx);
  if (ceiling !== null && amount > ceiling) throw priceChanged(amount, ceiling);
}

/** Records that this request holds credits for a run (see RequestCtx.chargedRun). */
function noteCharged(ctx: RequestCtx, charge: JobCharge): void {
  if (charge.state === "held" || (billingMode() === "disabled" && charge.amount > 0)) ctx.chargedRun = true;
}

/**
 * Reserves a paid run's credits. The per-owner daily allowance (lib/security/usage-budget.ts) stays as an
 * abuse ceiling on top: it is checked first, taken once the hold exists, and a hold whose allowance ran out
 * in between goes straight back. A price above the page's ceiling (X-Max-Credits) is refused first, with
 * 409 PRICE_CHANGED. Throws the ClientErrors of reserveCharge (402, 403, 503) or a 429.
 */
async function reserveRun(
  ctx: RequestCtx,
  run: {
    tool: BillingTool;
    amount: number;
    runId: string;
    meta?: Record<string, unknown>;
    usage?: { kind: UsageKind; amount: number };
  },
): Promise<JobCharge> {
  assertWithinCeiling(ctx, run.amount);
  if (run.usage) assertUsageLeft(ctx.ownerId, run.usage.kind, run.usage.amount);
  const charge = await reserveCharge({
    ownerId: ctx.ownerId,
    tool: run.tool,
    amount: run.amount,
    holdId: holdIdFor(run.runId),
    meta: run.meta,
  });
  if (run.usage) {
    try {
      chargeUsage(ctx.ownerId, run.usage.kind, run.usage.amount);
    } catch (err) {
      void charge.release("daily_allowance");
      throw err;
    }
  }
  noteCharged(ctx, charge);
  return charge;
}

const roundSec = (sec: number) => Math.round(sec * 10) / 10;

/** Upscale: priced by the output the job will make (measured input size x scale, after any size-limit clamp). */
function upscaleHooks(ctx: RequestCtx): UpscaleJobHooks {
  return {
    onMeasured: ({ jobId, mode, outWidth, outHeight }) =>
      reserveRun(ctx, {
        tool: "upscale",
        amount: upscaleCost({ mode, outWidth, outHeight }),
        runId: jobId,
        meta: { mode, w: outWidth, h: outHeight },
      }),
  };
}

/** Vocal remover: priced by the decoded length. A file refused for being too long only uses up allowance. */
function vocalHooks(ctx: RequestCtx): VocalJobHooks {
  return {
    onMeasured: async (sec, { jobId, refused }) => {
      if (refused) {
        chargeUsage(ctx.ownerId, "vocal", sec);
        return null;
      }
      return reserveRun(ctx, {
        tool: "vocal",
        amount: vocalCost({ durationSec: sec }),
        runId: jobId,
        meta: { sec: roundSec(sec) },
        usage: { kind: "vocal", amount: sec },
      });
    },
  };
}

/**
 * Text to speech: priced by the script's characters, plus the custom-voice extra when a voice clip is used.
 * A custom voice's consent time goes into the hold's meta too (lib/security/voice-consent.ts).
 */
function ttsHooks(ctx: RequestCtx): TtsAdmitHooks {
  return {
    onAdmit: (chars, { jobId, customVoice, voiceConsentAt }) =>
      reserveRun(ctx, {
        tool: "tts",
        amount: ttsCost({ characters: chars, customVoice }),
        runId: jobId,
        meta: { chars, voice: customVoice ? "custom" : "preset", ...(customVoice && voiceConsentAt ? { voiceConsentAt } : {}) },
        usage: { kind: "tts", amount: chars },
      }),
  };
}

/**
 * Dubbing: priced by the measured length, per language. Every language holds its own credits (hold id = its
 * dub's id), so each is settled the moment it ends and no hold has to outlive a whole multi-language run (the
 * ledger ends a hold after 24 hours). The run is taken whole or not at all: when one language can't be held,
 * the ones already held go back and the answer is one 402 for the whole run. A language that waited so long
 * in the queue that its hold grew old is held again under a new id before it starts (onRenew). A dub that
 * copies a voice has its consent time in each hold's meta (lib/security/voice-consent.ts).
 */
function dubRunHooks(ctx: RequestCtx, voiceConsentAt: string | null): DubRunHooks {
  const ownerId = ctx.ownerId;
  const consent = voiceConsentAt ? { voiceConsentAt } : {};
  return {
    ...dubLaterHooks(ownerId, voiceConsentAt),
    onMeasured: async (sec, languages, { jobIds }) => {
      const each = dubCost({ durationSec: sec, languages: 1 });
      const total = each * jobIds.length;
      assertWithinCeiling(ctx, total);
      assertUsageLeft(ownerId, "dub", sec * languages);
      const charges: JobCharge[] = [];
      try {
        for (const jobId of jobIds) {
          charges.push(
            await reserveCharge({
              ownerId,
              tool: "dub",
              amount: each,
              holdId: holdIdFor(jobId),
              meta: { sec: roundSec(sec), langs: languages, ...consent },
            }),
          );
        }
        chargeUsage(ownerId, "dub", sec * languages);
      } catch (err) {
        for (const charge of charges) void charge.release("not_queued");
        if (isClientError(err) && err.code === "INSUFFICIENT_CREDITS") {
          // One answer for the whole run: what it needs and what the account had before any of it was held.
          const balance = Number(err.extra?.balance ?? 0) + charges.reduce((n, c) => n + c.amount, 0);
          const reason = typeof err.extra?.reason === "string" ? err.extra.reason : null;
          throw new ClientError(402, "INSUFFICIENT_CREDITS", new InsufficientCredits(total, balance, reason).message, {
            required: total,
            balance,
            reason,
          });
        }
        throw err;
      }
      for (const charge of charges) noteCharged(ctx, charge);
      return charges;
    },
  };
}

/**
 * The credit hooks a dub uses after it was queued, also when it is picked up again after a restart (no
 * request then): a hold that grew old is held again under a new id (onRenew), and the hold a dub had before
 * a restart is taken over while the ledger still has it (onAdopt).
 */
function dubLaterHooks(ownerId: string, voiceConsentAt: string | null): Pick<DubRunHooks, "onRenew" | "onAdopt"> {
  return {
    onRenew: ({ jobId, measuredSec, attempt }) =>
      reserveCharge({
        ownerId,
        tool: "dub",
        amount: dubCost({ durationSec: measuredSec, languages: 1 }),
        holdId: holdIdFor(`${jobId}.r${attempt}`),
        meta: { sec: roundSec(measuredSec), renewed: attempt, ...(voiceConsentAt ? { voiceConsentAt } : {}) },
      }),
    onAdopt: (hold) => resumeCharge({ ownerId, tool: "dub", ...hold }),
  };
}

/**
 * A line re-voice, priced by the new text it voices: the first few of a dub are free up to 1,000 characters
 * (no hold), later ones and longer text pay the Text to Speech rate (lib/billing/prices.ts dubRevoiceCost).
 */
function dubRevoiceHooks(ctx: RequestCtx): DubRevoiceHooks {
  return {
    onRevoice: ({ jobId, revisionIndex, characters, opId }) =>
      reserveRun(ctx, {
        tool: "dub-revoice",
        amount: dubRevoiceCost({ revisionIndex, characters }),
        runId: `${jobId}.rv${revisionIndex}.${opId}`,
        meta: { job: jobId, rev: revisionIndex, chars: characters },
      }),
  };
}

/**
 * The dub script step (transcribe and translate) is paid per minute of audio. Translating a script again is
 * part of that step: free for the very lines a paid script step gave this owner (its transcript, or the lines
 * of a translate that paid) in the last day. Each line is remembered as a short hash of its text, so only the
 * text that was paid for counts: never a time or an offset a browser sent. A script with new or changed lines
 * is still free when they are a small edit (SCRIPT_EDIT_FREE_SHARE of the covered text, at least
 * SCRIPT_EDIT_FREE_CHARS and at most SCRIPT_EDIT_MAX_CHARS characters); otherwise it pays the script step for
 * the new lines' length, and those lines are covered from then on. In memory: a restart forgets it.
 */
const SCRIPT_COVER_MS = 24 * 60 * 60_000;
const SCRIPT_EDIT_FREE_CHARS = 300;
const SCRIPT_EDIT_FREE_SHARE = 0.15;
const SCRIPT_EDIT_MAX_CHARS = 2_000;
/** Lines remembered per owner, and in all (the oldest go first). */
const MAX_COVERED_LINES_PER_OWNER = 8_000;
const MAX_COVERED_LINES = 200_000;
/** owner -> (line hash -> when it was paid), owners in least-recently-paid order. */
const coveredLines = new Map<string, Map<string, number>>();
let coveredLineCount = 0;

/** A script line as the translate route reads it (trimmed, at most 1,000 characters), hashed. */
function scriptLineKey(text: string): string {
  const line = text.trim().slice(0, 1000).replace(/\s+/g, " ").toLowerCase();
  return crypto.createHash("sha256").update(line).digest("base64url").slice(0, 22);
}

/** Lines a paid script step gave (or a paid translate was sent): free to translate again for a day. */
function noteCoveredLines(ownerId: string, texts: string[]): void {
  const now = Date.now();
  const mine = coveredLines.get(ownerId) ?? new Map<string, number>();
  coveredLines.delete(ownerId);
  coveredLines.set(ownerId, mine);
  for (const text of texts) {
    if (!text.trim()) continue;
    const key = scriptLineKey(text);
    if (!mine.has(key)) coveredLineCount += 1;
    mine.delete(key);
    mine.set(key, now);
  }
  for (const [key, at] of mine) {
    if (mine.size <= MAX_COVERED_LINES_PER_OWNER && now - at < SCRIPT_COVER_MS) break;
    mine.delete(key);
    coveredLineCount -= 1;
  }
  for (const [owner, lines] of coveredLines) {
    if (coveredLineCount <= MAX_COVERED_LINES) break;
    if (owner === ownerId && coveredLines.size > 1) continue;
    coveredLines.delete(owner);
    coveredLineCount -= lines.size;
  }
}

/** The lines of a script this owner has not paid the script step for (in the last day). */
function uncoveredLines(ownerId: string, segments: DubSegment[]): DubSegment[] {
  const mine = coveredLines.get(ownerId);
  const now = Date.now();
  return segments.filter((s) => {
    const at = mine?.get(scriptLineKey(s.sourceText));
    return at === undefined || now - at >= SCRIPT_COVER_MS;
  });
}

/** How many of a script's characters can be new or changed and its translation still be free. */
function scriptEditAllowance(coveredChars: number): number {
  if (coveredChars <= 0) return 0;
  return Math.min(SCRIPT_EDIT_MAX_CHARS, Math.max(SCRIPT_EDIT_FREE_CHARS, Math.floor(coveredChars * SCRIPT_EDIT_FREE_SHARE)));
}

/**
 * How long a set of script lines counts as: the longer of the time the lines take (each line's own length,
 * added up) and the time their text would take at MAX_DUB_SCRIPT_CHARS_PER_MIN, so short times can't hide a
 * long text.
 */
function scriptSeconds(segments: DubSegment[]): number {
  const spokenSec = segments.reduce((n, s) => n + Math.max(0, s.endSec - s.startSec), 0);
  const chars = segments.reduce((n, s) => n + s.sourceText.length, 0);
  return Math.max(1, spokenSec, (chars / MAX_DUB_SCRIPT_CHARS_PER_MIN) * 60);
}

type WakeTarget = "gpu-studio" | "audio-engine";

/** The GPU server each kind of run uses (speech to text uses none of ours). */
const WAKE_TARGET: Record<JobFamily, WakeTarget | null> = {
  upscale: "gpu-studio",
  vocal: "gpu-studio",
  tts: "audio-engine",
  dub: "audio-engine",
  stt: null,
};
/** A run started this recently lets its owner wake that GPU server. */
const RECENT_JOB_MS = 60 * 60_000;
/** When each owner last started a run on each GPU server (`owner|server` -> when), oldest first. */
const recentJobs = new Map<string, number>();

function noteRecentJob(ownerId: string, family: JobFamily): void {
  const target = WAKE_TARGET[family];
  if (!target) return;
  const key = `${ownerId}|${target}`;
  const now = Date.now();
  recentJobs.delete(key);
  recentJobs.set(key, now);
  for (const [k, at] of recentJobs) {
    if (recentJobs.size <= 20_000 && now - at < RECENT_JOB_MS) break;
    recentJobs.delete(k);
  }
}

/**
 * Whether this request may wake a GPU server. Admins always may. Anyone else only after starting a run on
 * that server in the last hour (opening a page never wakes one; a run wakes it by itself), and then once
 * per 2 minutes per server. `asked` is the page's "Wake now" button: without a recent run the owner is
 * told why instead of seeing nothing happen.
 */
function mayWake(ctx: RequestCtx, target: WakeTarget, opts: { asked?: boolean } = {}): boolean {
  if (ctx.isAdmin) return true;
  const startedAt = recentJobs.get(`${ctx.ownerId}|${target}`);
  if (startedAt === undefined || Date.now() - startedAt >= RECENT_JOB_MS) {
    if (opts.asked) throw conflict("The server starts by itself when you run a job.", "WAKE_NEEDS_JOB");
    return false;
  }
  return wakesPerOwner.take(`${ctx.ownerId}|${target}`).ok;
}

type StatusOptions = { wakeIfDown?: boolean; force?: boolean; detailed?: boolean };

/** Admins get detailed studio status; everyone else the coarse one (the managers read `detailed`). */
function statusOptions(ctx: RequestCtx, opts: { wakeIfDown?: boolean; force?: boolean } = {}): StatusOptions {
  return { ...opts, detailed: ctx.isAdmin };
}

type DetailOptions = { detailed?: boolean };

/** Storage numbers for this owner; bucket names and totals only for admins (managers that read `detailed`). */
function storageStatsFor<T>(
  ctx: RequestCtx,
  manager: { getStorageStats(ownerId: string, opts?: DetailOptions): Promise<T> },
): Promise<T> {
  return manager.getStorageStats(ctx.ownerId, { detailed: ctx.isAdmin });
}

function cachedStorageStatsFor<T>(
  ctx: RequestCtx,
  manager: { getCachedStorageStats(ownerId: string, opts?: DetailOptions): T },
): T {
  return manager.getCachedStorageStats(ctx.ownerId, { detailed: ctx.isAdmin });
}

function cachedPoolFor<T>(ctx: RequestCtx, manager: { getCachedPoolSnapshot(opts?: DetailOptions): T }): T {
  return manager.getCachedPoolSnapshot({ detailed: ctx.isAdmin });
}

// ---------------------------------------------------------------------------------------------------------
// Small parsers
// ---------------------------------------------------------------------------------------------------------

function pickValid<T extends string>(val: unknown, allowed: readonly T[], fallback: T): T {
  return typeof val === "string" && allowed.includes(val as T) ? (val as T) : fallback;
}

function optString(val: unknown, max = 120): string | undefined {
  return typeof val === "string" && val.trim() ? val.trim().slice(0, max) : undefined;
}

function clampNum(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, val));
}

/** A file extension safe to use as a hint (letters and digits only). */
function safeExt(fileName: string): string | undefined {
  const ext = fileName.includes(".") ? fileName.split(".").pop()?.toLowerCase() : undefined;
  return ext && /^[a-z0-9]{1,8}$/.test(ext) ? ext : undefined;
}

/** Aborts when the browser goes away before its answer is sent, so the LLM calls made for it stop too. */
function abortOnDisconnect(res: ServerResponse): AbortSignal {
  const controller = new AbortController();
  res.once("close", () => {
    if (!res.writableFinished) controller.abort();
  });
  return controller.signal;
}

/** A pinned GPU studio is for admins testing one server; everyone else gets "auto". */
function preferredStudioFor(ctx: RequestCtx, val: unknown): string {
  const asked = optString(val, 100);
  return ctx.isAdmin && asked ? asked : "auto";
}

/** Upload forms may carry their settings as one JSON `settings` field. */
function formSettings(form: FormData): Record<string, unknown> {
  const raw = form.get("settings");
  if (typeof raw !== "string" || !raw.trim()) return {};
  return parseJsonObject(raw, "The settings sent with the file are not valid.");
}

/** Base64 from a JSON field, with any `data:...;base64,` prefix removed. */
function base64Field(val: unknown): string {
  if (typeof val !== "string") return "";
  const comma = val.lastIndexOf(",");
  return comma >= 0 ? val.slice(comma + 1) : val;
}

/** Line times can't go past a 2-hour dub plus the 15 s of slack the transcribe route allows. */
const MAX_SEGMENT_SEC = MAX_DUB_DURATION_SEC + 15;

/** A line time as sent. Anything but a finite number becomes NaN, which assertValidSegmentTimes refuses. */
function segmentTime(val: unknown): number {
  return typeof val === "number" && Number.isFinite(val) ? val : Number.NaN;
}

/**
 * The script lines of a request. Times are never made up: a line with a missing, negative or inverted
 * time, or one past the 2-hour limit, is a 400 before any work starts.
 */
function parseDubSegmentsArray(rawSegs: unknown[]): DubSegment[] {
  const segments = rawSegs
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
    .map((s, idx) => ({
      id: typeof s.id === "string" && s.id.trim() ? s.id.trim().slice(0, 64) : `seg_${idx + 1}`,
      startSec: segmentTime(s.startSec),
      endSec: segmentTime(s.endSec),
      sourceText: typeof s.sourceText === "string" ? s.sourceText.trim().slice(0, 1000) : "",
      translatedText:
        typeof s.translatedText === "string" ? s.translatedText.trim().slice(0, 1200) : "",
      speaker:
        typeof s.speaker === "number" && Number.isFinite(s.speaker)
          ? clampNum(Math.floor(s.speaker), 0, 99)
          : undefined,
      speakerLabel: typeof s.speakerLabel === "string" ? s.speakerLabel.trim().slice(0, 80) : undefined,
      emotion: typeof s.emotion === "string" ? s.emotion.trim().slice(0, 40) : undefined,
      emoVector: Array.isArray(s.emoVector)
        ? s.emoVector.filter((v): v is number => typeof v === "number" && Number.isFinite(v)).slice(0, 16)
        : undefined,
      audioDirection: typeof s.audioDirection === "string" ? s.audioDirection.trim().slice(0, 120) : undefined,
      audioEvents: Array.isArray(s.audioEvents)
        ? s.audioEvents
            .filter((e): e is string => typeof e === "string")
            .map((e) => e.trim().slice(0, 60))
            .filter(Boolean)
            .slice(0, 16)
        : undefined,
      arousal:
        s.arousal === "low" || s.arousal === "medium" || s.arousal === "high"
          ? (s.arousal as "low" | "medium" | "high")
          : undefined,
      loudnessDb:
        typeof s.loudnessDb === "number" && Number.isFinite(s.loudnessDb) ? clampNum(s.loudnessDb, -120, 20) : undefined,
    }))
    .filter((s) => s.sourceText.length > 0 || s.translatedText.length > 0);
  assertValidSegmentTimes(segments);
  if (segments.some((s) => s.endSec > MAX_SEGMENT_SEC)) {
    throw badRequest("A line runs past the 2-hour limit.", "BAD_SEGMENT_TIME");
  }
  return segments;
}

function parseVadReferenceInfo(raw: unknown): VadReferenceInfo | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const sec = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? clampNum(v, 0, MAX_SEGMENT_SEC) : 0);
  return {
    startSec: sec(r.startSec),
    endSec: sec(r.endSec),
    durationSec: sec(r.durationSec),
    text: typeof r.text === "string" ? r.text.trim().slice(0, 800) : "",
    ...(typeof r.speaker === "number" && Number.isFinite(r.speaker)
      ? { speaker: clampNum(Math.floor(r.speaker), 0, 99) }
      : {}),
  };
}

function parseOptBool(val: unknown): boolean | undefined {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    if (val === "true" || val === "1") return true;
    if (val === "false" || val === "0") return false;
  }
  return undefined;
}

function parseOptNum(val: unknown): number | undefined {
  if (typeof val === "number" && Number.isFinite(val)) return val;
  if (typeof val === "string" && val.trim()) {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------------------
// POST /api/session
// ---------------------------------------------------------------------------------------------------------

/** The `kid` in a JWT's header (never the token itself, which is not logged). */
function tokenKeyId(jwt: string): string {
  try {
    const header = JSON.parse(Buffer.from(jwt.split(".")[0] || "", "base64url").toString("utf8")) as { kid?: unknown };
    return typeof header.kid === "string" && /^[A-Za-z0-9_:.-]{1,100}$/.test(header.kid) ? header.kid : "";
  } catch {
    return "";
  }
}

// Clerk's signing keys. A sign-in is checked here, never by a call to Clerk per request: against
// CLERK_JWT_KEY, or against the key its `kid` names in Clerk's key list, held in memory. A key id not in that
// list fetches it again, at most once a minute however many unknown ids arrive (a forged token can name any
// id), so neither Clerk's API nor its rate limit can be run down from outside.

const CLERK_JWKS_URL = "https://api.clerk.com/v1/jwks";
/** Unknown key ids refresh Clerk's key list at most this often. */
const CLERK_KEYS_REFRESH_MS = 60_000;

/** Clerk's keys by key id, as PEM. */
let clerkKeys = new Map<string, string>();
let clerkKeysFetchedAt = 0;
/** Whether the last fetch of the list worked (if not, an unknown key id is "try later", not "bad sign-in"). */
let clerkKeysLastOk = false;
let clerkKeysLoading: Promise<void> | null = null;
const keyIdsLogged = new Set<string>();

/** Fetches Clerk's key list again unless that was done in the last minute; callers at the same time share one fetch. */
function refreshClerkKeys(): Promise<void> {
  if (clerkKeysLoading) return clerkKeysLoading;
  if (Date.now() - clerkKeysFetchedAt < CLERK_KEYS_REFRESH_MS) return Promise.resolve();
  clerkKeysFetchedAt = Date.now();
  clerkKeysLoading = (async () => {
    try {
      const res = await fetch(CLERK_JWKS_URL, {
        headers: { Authorization: `Bearer ${CLERK_SECRET_KEY}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { keys?: unknown };
      const next = new Map<string, string>();
      for (const jwk of Array.isArray(body.keys) ? body.keys.slice(0, 20) : []) {
        const kid = (jwk as { kid?: unknown } | null)?.kid;
        if (typeof kid !== "string" || !/^[A-Za-z0-9_:.-]{1,100}$/.test(kid)) continue;
        try {
          const key = crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: "jwk" });
          next.set(kid, String(key.export({ type: "spki", format: "pem" })));
        } catch {
          // Not a key we can use.
        }
      }
      clerkKeys = next;
      clerkKeysLastOk = true;
    } catch (err) {
      clerkKeysLastOk = false;
      console.warn(`[hf-worker] session: could not load Clerk's signing keys (${err instanceof Error ? err.message : "error"}).`);
    } finally {
      clerkKeysLoading = null;
    }
  })();
  return clerkKeysLoading;
}

async function verifyClerkUser(bearer: string): Promise<string> {
  const badSignIn = () => authRequired("Your sign-in could not be checked. Sign in again.");
  let sub: unknown;
  let reason: unknown = null;
  const verifyWith = async (jwtKey: string): Promise<boolean> => {
    try {
      sub = (await verifyToken(bearer, { jwtKey, authorizedParties: ALLOWED_ORIGINS })).sub;
      return true;
    } catch (err) {
      reason = (err as { reason?: unknown } | null)?.reason;
      return false;
    }
  };

  let verified = CLERK_JWT_KEY ? await verifyWith(CLERK_JWT_KEY) : false;
  // Only a signature made with another key is worth looking up; an expired or broken token is not.
  if (!verified && (!CLERK_JWT_KEY || reason === "token-invalid-signature") && CLERK_SECRET_KEY) {
    const kid = tokenKeyId(bearer);
    if (!kid) throw badSignIn();
    let pem = clerkKeys.get(kid);
    if (!pem) {
      if (CLERK_JWT_KEY && !keyIdsLogged.has(kid) && keyIdsLogged.size < 50) {
        keyIdsLogged.add(kid);
        console.warn(`[hf-worker] session: a sign-in is signed with key ${kid}, not CLERK_JWT_KEY; checking Clerk's key list.`);
      }
      await refreshClerkKeys();
      pem = clerkKeys.get(kid);
      if (!pem && !clerkKeysLastOk) {
        throw unavailable("Sign-in could not be checked right now. Try again in a minute.", "AUTH_UNAVAILABLE");
      }
    }
    if (pem) verified = await verifyWith(pem);
  }
  if (!verified || typeof sub !== "string" || !/^[A-Za-z0-9_-]{3,128}$/.test(sub)) throw badSignIn();
  return `user:${sub}`;
}

/**
 * The browser trades its Clerk sign-in (Authorization: Bearer <session token>) for this worker's own
 * token. There are no guest tokens: without a valid sign-in the answer is 401.
 */
async function handleSessionRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST, OPTIONS");
    throw new ClientError(405, "METHOD_NOT_ALLOWED", "Use POST.");
  }
  const limit: BodyLimit = { maxBytes: LIMITS.session };
  rejectDeclaredTooLarge(req, limit);
  const bearer = /^Bearer\s+(\S+)$/i.exec(headerStr(req, "authorization").trim())?.[1] ?? "";
  if (!bearer) throw authRequired();
  const allowed = sessionsPerIp.take(clientIpKey(req));
  if (!allowed.ok) throw rateLimited("Too many sign-in checks. Try again in a minute.", allowed.retryAfterSec);
  // The body isn't used (older pages send a guest id, which is ignored); it only has to be small.
  await readBody(req, limit);
  if (!SIGN_IN_READY) throw unavailable("Sign-in is not set up on this server.", "AUTH_UNAVAILABLE");
  const ownerId = await verifyClerkUser(bearer);
  sendJson(res, 200, { ...mintSessionToken(ownerId), isAuthenticated: true });
}

// ---------------------------------------------------------------------------------------------------------
// Stored files
// ---------------------------------------------------------------------------------------------------------

/**
 * Streams a stored file of this owner, or the byte range the browser asked for (audio players seek this
 * way), straight from storage: a file is never read into memory to be sent. False when there is no such file.
 */
async function sendStoredFile(
  ctx: RequestCtx,
  id: string,
  cacheControl: (record: StoredGenerationRecord) => string,
): Promise<boolean> {
  const release = fileStreams.tryAcquire(ctx.ownerId);
  if (!release) {
    throw new ClientError(503, "BUSY", "Too many downloads at once. Try again in a moment.", { retryAfterSec: 5 });
  }
  let sending = false;
  try {
    const opened = await getGenerationStore().openArtifactStream(id, ctx.ownerId, headerStr(ctx.req, "range"));
    if (!opened) return false;
    const { record, status, length, contentRange, body } = opened;
    const headers: Record<string, string> = {
      ...fileResponseHeaders({
        mimeType: record.mimeType,
        fileName: record.fileName || `${id}.bin`,
        download: ctx.url.searchParams.get("download") === "1",
      }),
      "Cache-Control": cacheControl(record),
      "Accept-Ranges": "bytes",
    };
    if (status === 416 || !body) {
      body?.destroy();
      ctx.res.writeHead(416, { ...headers, "Content-Range": contentRange ?? `bytes */${record.byteLength}` });
      ctx.res.end();
      return true;
    }
    ctx.res.writeHead(status, {
      ...headers,
      "Content-Length": String(length),
      ...(contentRange ? { "Content-Range": contentRange } : {}),
    });
    // A reader that takes nothing for a minute is cut off, so it can't hold a stream (and its slot) forever.
    ctx.res.setTimeout(60_000, () => ctx.res.destroy());
    sending = true;
    pipeline(body, ctx.res)
      .catch((err: unknown) => {
        // The browser left, or storage stopped part way: the connection is closed either way.
        const code = (err as { code?: string } | null)?.code;
        if (code !== "ERR_STREAM_PREMATURE_CLOSE") {
          console.warn(`[hf-worker] file ${id} stopped part way: ${code || (err instanceof Error ? err.message : "error")}`);
        }
        if (!ctx.res.destroyed) ctx.res.destroy();
      })
      .finally(release);
    return true;
  } finally {
    if (!sending) release();
  }
}

async function handleGenerationFileRoute(ctx: RequestCtx): Promise<boolean> {
  if (ctx.method !== "GET") return false;
  const match = ctx.url.pathname.match(/^\/api\/generations\/([^/]+)\/file$/);
  if (!match) return false;

  const id = pathId(match[1]);
  if (!(await sendStoredFile(ctx, id, () => "private, max-age=3600"))) {
    throw notFound("Generation artifact not found or expired.");
  }
  return true;
}

// ---------------------------------------------------------------------------------------------------------
// Image upscaler
// ---------------------------------------------------------------------------------------------------------

const MAX_IMAGE_BYTES = 25 * MB;

async function parseUpscaleJobPayload(ctx: RequestCtx, limit: BodyLimit): Promise<CreateUpscaleJobInput> {
  const ownerId = ctx.ownerId;
  if (isMultipart(ctx.req)) {
    const form = await readFormData(ctx.req, limit);
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw badRequest("Please attach an image file to upscale.");
    }
    const imageBuffer = Buffer.from(await file.arrayBuffer());
    if (!imageBuffer.length) throw badRequest("Uploaded image file is empty.");
    if (imageBuffer.length > MAX_IMAGE_BYTES) {
      throw tooLarge("Uploaded image exceeds the 25 MB limit.");
    }

    const settingsObj = formSettings(form);
    const pick = (k: string) => form.get(k) ?? settingsObj[k];
    const factorNum = parseOptNum(pick("factor"));

    return {
      ownerId,
      sourceFileName: (file.name || "image.png").slice(0, 200),
      sourceMimeType: (file.type || "image/png").slice(0, 100),
      imageBuffer,
      originalWidth: parseOptNum(pick("originalWidth")),
      originalHeight: parseOptNum(pick("originalHeight")),
      tier: optString(pick("tier")) as UpscaleTier | undefined,
      engineModel: optString(pick("engineModel")) as UpscaleEngineModel | undefined,
      profile: optString(pick("profile")) as UpscaleContentProfile | undefined,
      factor: factorNum === 2 || factorNum === 4 ? (factorNum as UpscaleFactor) : undefined,
      targetPreset: optString(pick("targetPreset")) as UpscaleTargetPreset | undefined,
      face: parseOptBool(pick("face")),
      denoise: parseOptNum(pick("denoise")),
      sharpen: parseOptNum(pick("sharpen")),
      colorFix: parseOptBool(pick("colorFix")),
      format: optString(pick("format")) as UpscaleFormat | undefined,
      quality: parseOptNum(pick("quality")),
      transparency: parseOptBool(pick("transparency")),
      backgroundColor: optString(pick("backgroundColor"), 32),
      metadata: parseOptBool(pick("metadata")),
    };
  }

  const body = await readJsonObject(ctx.req, limit);
  const cleanB64 = base64Field(body.imageBase64 ?? body.image_base64);
  if (!cleanB64) throw badRequest("Missing image payload.");
  const imageBuffer = Buffer.from(cleanB64, "base64");
  if (!imageBuffer.length) throw badRequest("Decoded image payload is empty.");
  if (imageBuffer.length > MAX_IMAGE_BYTES) {
    throw tooLarge("Uploaded image exceeds the 25 MB limit.");
  }
  const factorNum = parseOptNum(body.factor);

  return {
    ownerId,
    sourceFileName: optString(body.sourceFileName, 200) ?? "image.png",
    sourceMimeType: optString(body.sourceMimeType, 100) ?? "image/png",
    imageBuffer,
    originalWidth: parseOptNum(body.originalWidth),
    originalHeight: parseOptNum(body.originalHeight),
    tier: optString(body.tier) as UpscaleTier | undefined,
    engineModel: optString(body.engineModel) as UpscaleEngineModel | undefined,
    profile: optString(body.profile) as UpscaleContentProfile | undefined,
    factor: factorNum === 2 || factorNum === 4 ? (factorNum as UpscaleFactor) : undefined,
    targetPreset: optString(body.targetPreset) as UpscaleTargetPreset | undefined,
    face: parseOptBool(body.face),
    denoise: parseOptNum(body.denoise),
    sharpen: parseOptNum(body.sharpen),
    colorFix: parseOptBool(body.colorFix),
    format: optString(body.format) as UpscaleFormat | undefined,
    quality: parseOptNum(body.quality),
    transparency: parseOptBool(body.transparency),
    backgroundColor: optString(body.backgroundColor, 32),
    metadata: parseOptBool(body.metadata),
  };
}

async function handleUpscaleRoutes(ctx: RequestCtx): Promise<boolean> {
  const { url, res, method } = ctx;
  const manager = getUpscaleManager();

  if (url.pathname === "/api/image/upscale/status" && (method === "GET" || method === "POST")) {
    // POST is the page's "Wake now" button; GET wakes only with ?wake=1. Forcing a fresh check is for admins.
    const askedWake = method === "POST" || url.searchParams.get("wake") === "1";
    const wakeIfDown = askedWake && mayWake(ctx, "gpu-studio", { asked: method === "POST" });
    const force = ctx.isAdmin && (method === "POST" || url.searchParams.get("force") === "1");
    const [status, storage] = await Promise.all([
      manager.getStatusSnapshot(statusOptions(ctx, { wakeIfDown, force })),
      storageStatsFor(ctx, manager),
    ]);
    sendJson(res, 200, { status, storage });
    return true;
  }

  if (url.pathname === "/api/image/upscale/jobs") {
    if (method === "GET") {
      const [jobs, storage, status] = await Promise.all([
        manager.listJobsAsync(ctx.ownerId),
        storageStatsFor(ctx, manager),
        manager.getStatusSnapshot(statusOptions(ctx)),
      ]);
      sendJson(res, 200, { jobs, storage, status });
      return true;
    }
    if (method === "POST") {
      await runJobPost(
        ctx,
        { family: "upscale", limit: { maxBytes: LIMITS.upscale, message: "Images can be up to 25 MB." } },
        async (limit) => {
          const input = await parseUpscaleJobPayload(ctx, limit);
          const job = await manager.enqueueJob(input, upscaleHooks(ctx));
          sendJson(res, 202, { job });
        },
      );
      return true;
    }
  }

  const jobMatch = url.pathname.match(/^\/api\/image\/upscale\/jobs\/([^/]+)$/);
  if (jobMatch) {
    const id = pathId(jobMatch[1]);
    if (method === "GET") {
      const job = await manager.getJobAsync(id, ctx.ownerId);
      if (!job) throw notFound("Upscale job not found or expired.");
      sendJson(res, 200, { job });
      return true;
    }
    if (method === "POST") {
      await runJobPost(ctx, { family: "upscale", limit: { maxBytes: LIMITS.json } }, async () => {
        const job = await manager.retryJob(id, ctx.ownerId, upscaleHooks(ctx));
        if (!job) throw notFound("Source image unavailable or job not found for retry.");
        sendJson(res, 202, { job });
      });
      return true;
    }
    if (method === "DELETE") {
      const deleted = await manager.deleteJob(id, ctx.ownerId);
      if (!deleted) throw notFound("Cannot delete running or missing upscale job.");
      sendJson(res, 200, { deleted: true });
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Vocal remover
// ---------------------------------------------------------------------------------------------------------

const MAX_VOCAL_BYTES = 60 * MB;

async function parseVocalJobPayload(ctx: RequestCtx, limit: BodyLimit): Promise<CreateVocalJobInput> {
  const ownerId = ctx.ownerId;
  if (isMultipart(ctx.req)) {
    const form = await readFormData(ctx.req, limit);
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw badRequest("Please attach an audio or video file to separate.");
    }
    const audioBuffer = Buffer.from(await file.arrayBuffer());
    if (!audioBuffer.length) throw badRequest("Uploaded audio file is empty.");
    if (audioBuffer.length > MAX_VOCAL_BYTES) {
      throw tooLarge("Uploaded audio exceeds the 60 MB limit.");
    }

    const settingsObj = formSettings(form);
    const pick = (k: string) => form.get(k) ?? settingsObj[k];
    const sr = parseOptNum(pick("sampleRate"));
    const br = parseOptNum(pick("bitrate"));

    return {
      ownerId,
      sourceFileName: (file.name || "audio-track.mp3").slice(0, 200),
      sourceMimeType: (file.type || "audio/mpeg").slice(0, 100),
      audioBuffer,
      engineModel: optString(pick("engineModel")) as VocalEngineModel | undefined,
      stems: optString(pick("stems")) as VocalStemOutputMode | undefined,
      sampleRate: sr === 24000 || sr === 44100 || sr === 48000 ? (sr as VocalSampleRate) : undefined,
      channelMode: optString(pick("channelMode")) as VocalChannelMode | undefined,
      debleed: parseOptBool(pick("debleed")),
      normalize: parseOptBool(pick("normalize")),
      keepBacking: parseOptBool(pick("keepBacking")),
      format: optString(pick("format")) as VocalOutputFormat | undefined,
      bitrate: br === 192 || br === 256 || br === 320 ? (br as VocalBitrate) : undefined,
      metadata: parseOptBool(pick("metadata")),
    };
  }

  const body = await readJsonObject(ctx.req, limit);
  const cleanB64 = base64Field(body.audioBase64 ?? body.audio_base64);
  if (!cleanB64) throw badRequest("Missing audio payload.");
  const audioBuffer = Buffer.from(cleanB64, "base64");
  if (!audioBuffer.length) throw badRequest("Decoded audio payload is empty.");
  if (audioBuffer.length > MAX_VOCAL_BYTES) {
    throw tooLarge("Uploaded audio exceeds the 60 MB limit.");
  }
  const sr = parseOptNum(body.sampleRate);
  const br = parseOptNum(body.bitrate);

  return {
    ownerId,
    sourceFileName: optString(body.sourceFileName, 200) ?? "audio-track.mp3",
    sourceMimeType: optString(body.sourceMimeType, 100) ?? "audio/mpeg",
    audioBuffer,
    engineModel: optString(body.engineModel) as VocalEngineModel | undefined,
    stems: optString(body.stems) as VocalStemOutputMode | undefined,
    sampleRate: sr === 24000 || sr === 44100 || sr === 48000 ? (sr as VocalSampleRate) : undefined,
    channelMode: optString(body.channelMode) as VocalChannelMode | undefined,
    debleed: parseOptBool(body.debleed),
    normalize: parseOptBool(body.normalize),
    keepBacking: parseOptBool(body.keepBacking),
    format: optString(body.format) as VocalOutputFormat | undefined,
    bitrate: br === 192 || br === 256 || br === 320 ? (br as VocalBitrate) : undefined,
    metadata: parseOptBool(body.metadata),
  };
}

async function handleVocalRoutes(ctx: RequestCtx): Promise<boolean> {
  const { url, res, method } = ctx;
  const manager = getVocalManager();

  if (url.pathname === "/api/audio/vocal/status" && (method === "GET" || method === "POST")) {
    const askedWake = method === "POST" || url.searchParams.get("wake") === "1";
    const wakeIfDown = askedWake && mayWake(ctx, "gpu-studio", { asked: method === "POST" });
    const force = ctx.isAdmin && (method === "POST" || url.searchParams.get("force") === "1");
    const [status, storage] = await Promise.all([
      manager.getStatusSnapshot(statusOptions(ctx, { wakeIfDown, force })),
      storageStatsFor(ctx, manager),
    ]);
    sendJson(res, 200, { status, storage });
    return true;
  }

  if (url.pathname === "/api/audio/vocal/jobs") {
    if (method === "GET") {
      const [jobs, storage, status] = await Promise.all([
        manager.listJobsAsync(ctx.ownerId),
        storageStatsFor(ctx, manager),
        manager.getStatusSnapshot(statusOptions(ctx)),
      ]);
      sendJson(res, 200, { jobs, storage, status });
      return true;
    }
    if (method === "POST") {
      await runJobPost(
        ctx,
        {
          family: "vocal",
          limit: { maxBytes: LIMITS.vocal, message: "Audio files can be up to 60 MB." },
          // Decoded before it can be priced: an account that can't pay the smallest price is refused first.
          minCredits: vocalCost({ durationSec: 0 }),
        },
        async (limit) => {
          const input = await parseVocalJobPayload(ctx, limit);
          const job = await manager.enqueueJob(input, vocalHooks(ctx));
          sendJson(res, 202, { job });
        },
      );
      return true;
    }
  }

  const jobMatch = url.pathname.match(/^\/api\/audio\/vocal\/jobs\/([^/]+)$/);
  if (jobMatch) {
    const id = pathId(jobMatch[1]);
    if (method === "GET") {
      const job = await manager.getJobAsync(id, ctx.ownerId);
      if (!job) throw notFound("Vocal job not found or expired.");
      sendJson(res, 200, { job });
      return true;
    }
    if (method === "POST") {
      await runJobPost(ctx, { family: "vocal", limit: { maxBytes: LIMITS.json }, minCredits: vocalCost({ durationSec: 0 }) }, async () => {
        const job = await manager.retryJob(id, ctx.ownerId, vocalHooks(ctx));
        if (!job) throw notFound("Source audio unavailable or job not found for retry.");
        sendJson(res, 202, { job });
      });
      return true;
    }
    if (method === "DELETE") {
      const deleted = await manager.deleteJob(id, ctx.ownerId);
      if (!deleted) throw notFound("Cannot delete running or missing vocal separation job.");
      sendJson(res, 200, { deleted: true });
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Text to speech
// ---------------------------------------------------------------------------------------------------------

async function handleTtsRoutes(ctx: RequestCtx): Promise<boolean> {
  const { url, req, res, method } = ctx;
  const pathname = url.pathname;
  const manager = getTtsManager();

  if (pathname === "/api/audio/tts/status") {
    if (method === "GET") {
      const wake = url.searchParams.get("wake");
      const force = url.searchParams.get("force");
      const wakeIfDown = (wake === "1" || wake === "true") && mayWake(ctx, "audio-engine");
      const pool = await manager.getPoolStatus(
        statusOptions(ctx, { wakeIfDown, force: ctx.isAdmin && (force === "1" || force === "true") }),
      );
      const [storage, jobs] = await Promise.all([
        storageStatsFor(ctx, manager),
        manager.listJobsAsync(ctx.ownerId),
      ]);
      sendJson(res, 200, { pool, jobs, storage, requiresAuth: false });
      return true;
    }

    if (method === "POST") {
      const body = await readJsonObject(req, { maxBytes: LIMITS.json });
      const studioId = optString(body.studioId, 100) ?? null;
      let pool;
      if (studioId) {
        // Redeploying a GPU studio cuts off every job on it, so only admins may.
        if (!ctx.isAdmin) throw forbidden("Only admins can restart a voice server.");
        pool = await manager.restartStudio(studioId, { ownerId: ctx.ownerId });
      } else {
        pool = await manager.getPoolStatus(
          statusOptions(ctx, { wakeIfDown: mayWake(ctx, "audio-engine", { asked: true }), force: ctx.isAdmin }),
        );
      }
      const [storage, jobs] = await Promise.all([
        storageStatsFor(ctx, manager),
        manager.listJobsAsync(ctx.ownerId),
      ]);
      sendJson(res, 200, { pool, jobs, storage });
      return true;
    }
  }

  if (pathname === "/api/audio/tts/jobs") {
    if (method === "GET") {
      const [jobs, pool, storage] = await Promise.all([
        manager.listJobsAsync(ctx.ownerId),
        manager.getPoolStatus(statusOptions(ctx, { wakeIfDown: false })),
        storageStatsFor(ctx, manager),
      ]);
      sendJson(res, 200, { jobs, pool, storage });
      return true;
    }

    if (method === "POST") {
      await runJobPost(
        ctx,
        {
          family: "tts",
          limit: { maxBytes: LIMITS.ttsJob, message: "This request is too large. Use a shorter voice clip." },
        },
        async (limit) => {
          const body = await readJsonObject(req, limit);
          const rawText = typeof body.text === "string" ? body.text.trim() : "";
          if (!rawText) throw badRequest("Please enter a script to synthesize.");
          if (rawText.length > TTS_MAX_CHARS) {
            throw badRequest(`Script exceeds ${TTS_MAX_CHARS.toLocaleString()} character limit.`);
          }

          const voice = pickValid(body.voice, VOICES.map((v) => v.id) as VoiceId[], DEFAULT_TTS_SETTINGS.voice);
          const language = pickValid(body.language, TTS_LANGUAGES.map((l) => l.value) as TtsLanguage[], DEFAULT_TTS_SETTINGS.language);
          const style = pickValid(body.style, TTS_STYLES.map((s) => s.value) as TtsStyle[], DEFAULT_TTS_SETTINGS.style);
          const format = pickValid(body.format, ["mp3", "wav"] as TtsFormat[], DEFAULT_TTS_SETTINGS.format);
          const speedNum =
            typeof body.speed === "number" && Number.isFinite(body.speed) ? body.speed : DEFAULT_TTS_SETTINGS.speed;
          const pitchNum =
            typeof body.pitch === "number" && Number.isFinite(body.pitch) ? body.pitch : DEFAULT_TTS_SETTINGS.pitch;
          const bitrateNum =
            typeof body.bitrate === "number" && TTS_BITRATES.includes(body.bitrate)
              ? body.bitrate
              : DEFAULT_TTS_SETTINGS.bitrate;
          const temperatureNum =
            typeof body.temperature === "number" && Number.isFinite(body.temperature)
              ? Math.min(1.2, Math.max(0.2, body.temperature))
              : DEFAULT_TTS_SETTINGS.temperature;
          const topPNum =
            typeof body.topP === "number" && Number.isFinite(body.topP)
              ? Math.min(1.0, Math.max(0.3, body.topP))
              : DEFAULT_TTS_SETTINGS.topP;

          let customVoice: TtsJobInput["customVoice"] = null;
          if (body.customVoice && typeof body.customVoice === "object") {
            const cv = body.customVoice as Record<string, unknown>;
            if (typeof cv.audioBase64 === "string" && cv.audioBase64.length > 0) {
              if (cv.audioBase64.length > 20 * MB) {
                throw tooLarge("Reference voice clip is too large (max ~14 MB).");
              }
              customVoice = {
                name: typeof cv.name === "string" && cv.name.trim() ? cv.name.trim().slice(0, 48) : "Custom voice",
                audioBase64: cv.audioBase64,
                text: typeof cv.text === "string" ? cv.text.trim().slice(0, 500) : undefined,
              };
            }
          }
          // A voice clip is a copied voice: 400 VOICE_CONSENT_REQUIRED without `voiceConsent: true`, before the
          // clip is stored or any credits are held.
          const voiceConsentAt = customVoice ? requireVoiceConsent(body.voiceConsent) : null;

          const job = await manager.enqueueJob({
            text: rawText,
            voice,
            language,
            style,
            speed: Math.min(1.5, Math.max(0.75, speedNum)),
            pitch: Math.min(1.5, Math.max(0.75, pitchNum)),
            format,
            bitrate: bitrateNum,
            metadata: typeof body.metadata === "boolean" ? body.metadata : DEFAULT_TTS_SETTINGS.metadata,
            paragraphPauses:
              typeof body.paragraphPauses === "boolean" ? body.paragraphPauses : DEFAULT_TTS_SETTINGS.paragraphPauses,
            emphasizeNumbers:
              typeof body.emphasizeNumbers === "boolean" ? body.emphasizeNumbers : DEFAULT_TTS_SETTINGS.emphasizeNumbers,
            temperature: temperatureNum,
            topP: topPNum,
            preferredStudio: preferredStudioFor(ctx, body.preferredStudio),
            ownerId: ctx.ownerId,
            customVoice,
            voiceConsentAt,
          }, ttsHooks(ctx));

          sendJson(res, 202, {
            job,
            pool: cachedPoolFor(ctx, manager),
            storage: cachedStorageStatsFor(ctx, manager),
          });
        },
      );
      return true;
    }
  }

  const audioMatch = /^\/api\/audio\/tts\/jobs\/([^/]+)\/audio$/.exec(pathname);
  if (audioMatch && method === "GET") {
    const id = pathId(audioMatch[1]);
    const cacheFor = (expiresAt: number) => `private, max-age=${Math.max(0, Math.floor((expiresAt - Date.now()) / 1000))}`;
    // Finished audio is a stored file under the job's id: streamed from storage, never read into memory.
    if (await sendStoredFile(ctx, id, (record) => cacheFor(record.expiresAt))) return true;
    // Older jobs may still have it only on this machine.
    const asset = await manager.readJobAudio(id, ctx.ownerId);
    if (!asset) throw notFound("Audio file not ready, evicted, or expired.");

    const remainingSeconds = Math.max(0, Math.floor((asset.expiresAt - Date.now()) / 1000));
    sendFileBuffer(req, res, asset.buffer, {
      ...fileResponseHeaders({
        mimeType: asset.mimeType,
        fileName: asset.fileName,
        download: url.searchParams.get("download") === "1",
      }),
      "Cache-Control": `private, max-age=${remainingSeconds}`,
    });
    return true;
  }

  const jobMatch = /^\/api\/audio\/tts\/jobs\/([^/]+)$/.exec(pathname);
  if (jobMatch) {
    const id = pathId(jobMatch[1]);

    if (method === "GET") {
      const job = await manager.getJobAsync(id, ctx.ownerId);
      if (!job) throw notFound("Generation job not found or expired.");
      sendJson(res, 200, {
        job,
        pool: cachedPoolFor(ctx, manager),
        storage: cachedStorageStatsFor(ctx, manager),
      });
      return true;
    }

    if (method === "POST") {
      await runJobPost(ctx, { family: "tts", limit: { maxBytes: LIMITS.json } }, async (limit) => {
        // A retry reuses the first run's voice clip and keeps its consent. A body may carry `voiceConsent: true`
        // (needed for a clip saved before consent was asked); one that sends a voice clip must.
        const body = await readJsonObject(req, limit);
        const sendsClip =
          Boolean(body.customVoice) &&
          typeof body.customVoice === "object" &&
          typeof (body.customVoice as Record<string, unknown>).audioBase64 === "string" &&
          ((body.customVoice as Record<string, unknown>).audioBase64 as string).length > 0;
        const voiceConsentAt = sendsClip || body.voiceConsent === true ? requireVoiceConsent(body.voiceConsent) : null;
        const job = await manager.retryJob(id, ctx.ownerId, ttsHooks(ctx), { voiceConsentAt });
        if (!job) throw notFound("Generation job not found or expired.");
        sendJson(res, 200, {
          job,
          pool: cachedPoolFor(ctx, manager),
          storage: cachedStorageStatsFor(ctx, manager),
        });
      });
      return true;
    }

    if (method === "DELETE") {
      const deleted = await manager.deleteJob(id, ctx.ownerId);
      if (!deleted) throw badRequest("Cannot delete an active job or unknown generation.");
      sendJson(res, 200, {
        deleted: true,
        pool: cachedPoolFor(ctx, manager),
        storage: await storageStatsFor(ctx, manager),
      });
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Video dubbing
// ---------------------------------------------------------------------------------------------------------

const MAX_DUB_AUDIO_BYTES = 160 * MB;

async function handleDubRoutes(ctx: RequestCtx): Promise<boolean> {
  const { url, req, res, method } = ctx;
  const pathname = url.pathname;
  const ttsManager = getTtsManager();
  const dubManager = getVideoDubManager();

  if (pathname === "/api/video/dub/status") {
    if (method === "GET") {
      const wake = url.searchParams.get("wake");
      const force = url.searchParams.get("force");
      const wakeIfDown = (wake === "1" || wake === "true") && mayWake(ctx, "audio-engine");
      const pool = await ttsManager.getPoolStatus(
        statusOptions(ctx, { wakeIfDown, force: ctx.isAdmin && (force === "1" || force === "true") }),
      );
      const [jobs, storage] = await Promise.all([
        dubManager.listJobsAsync(ctx.ownerId),
        storageStatsFor(ctx, ttsManager),
      ]);
      sendJson(res, 200, { pool, jobs, storage, requiresAuth: false });
      return true;
    }

    if (method === "POST") {
      const pool = await ttsManager.getPoolStatus(
        statusOptions(ctx, { wakeIfDown: mayWake(ctx, "audio-engine", { asked: true }), force: ctx.isAdmin }),
      );
      sendJson(res, 200, { pool });
      return true;
    }
  }

  if (pathname === "/api/video/dub/transcribe" && method === "POST") {
    await runJobPost(
      ctx,
      {
        family: "dub",
        limit: { maxBytes: LIMITS.dubMultipart, message: DUB_AUDIO_TOO_LARGE },
        inFlight: transcribeInFlight,
        inFlightMessage: "Wait for the current transcription to finish, then try again.",
        // The audio is decoded before it can be priced: an account that can't pay the smallest price is refused first.
        minCredits: dubScriptCost({ durationSec: 0 }),
      },
      async (limit) => {
        const form = await readFormData(req, limit);
        const audioField = form.get("audio");
        if (!(audioField instanceof Blob) || audioField.size === 0) {
          throw badRequest("Extracted audio payload is required for Deepgram transcription.");
        }
        if (audioField.size > MAX_DUB_AUDIO_BYTES) {
          throw tooLarge("Uploaded audio exceeds 160 MB limit.");
        }

        const rawSourceLang = form.get("sourceLanguage");
        const sourceLanguage: DubLanguageCode =
          typeof rawSourceLang === "string" && DUB_SOURCE_LANGUAGES.some((l) => l.code === rawSourceLang)
            ? (rawSourceLang as DubLanguageCode)
            : "auto";
        const rawTargetLang = form.get("targetLanguage");
        const targetLanguage: DubTargetLanguageCode =
          typeof rawTargetLang === "string" && DUB_TARGET_LANGUAGES.some((l) => l.code === rawTargetLang)
            ? (rawTargetLang as DubTargetLanguageCode)
            : "hi";
        const rawTone = form.get("tone");
        const tone: DubTone =
          typeof rawTone === "string" && DUB_TONES.some((t) => t.value === rawTone)
            ? (rawTone as DubTone)
            : "natural";

        const autoTranslate = form.get("autoTranslate") !== "false";
        // Where this part starts in the whole file: a number of seconds inside the 2-hour limit.
        const rawTripOffset = form.get("tripOffsetSec");
        const tripOffsetSec =
          typeof rawTripOffset === "string" && rawTripOffset.trim() ? Number(rawTripOffset) : 0;
        if (!Number.isFinite(tripOffsetSec) || tripOffsetSec < 0 || tripOffsetSec > MAX_DUB_DURATION_SEC) {
          throw badRequest("The part's start time is not valid.", "BAD_TRIP_OFFSET");
        }
        const skipVad = form.get("skipVad") === "true";
        const extHint = audioField instanceof File ? safeExt(audioField.name) : "wav";

        const rawBuffer = Buffer.from(await audioField.arrayBuffer());
        // The length limit is applied by the probe, before anything is decoded. Only the mono decode is
        // used here (the stereo one is for separating a dub's background).
        const prepared = await prepareAudioForDeepgramAndVad(rawBuffer, audioField.type || "audio/wav", extHint, {
          maxDurationSec: MAX_DUB_DURATION_SEC + 15 - tripOffsetSec,
          stereo: false,
        });

        if (prepared.durationSeconds + tripOffsetSec > MAX_DUB_DURATION_SEC + 15) {
          throw badRequest("Media duration exceeds the maximum 2-hour (120 minute) limit.");
        }
        // The script step's credits, by the decoded length, before anything goes to Deepgram. Every paid call
        // below stops when the browser goes away, and then the credits go back.
        const gone = abortOnDisconnect(res);
        const charge = await reserveRun(ctx, {
          tool: "dub-script",
          amount: dubScriptCost({ durationSec: prepared.durationSeconds }),
          runId: newRunId("dsc"),
          meta: { sec: roundSec(prepared.durationSeconds), offset: roundSec(tripOffsetSec) },
          usage: { kind: "transcribe", amount: prepared.durationSeconds },
        });
        try {
          const dg = await transcribeAudioWithDeepgram({
            audioBuffer: prepared.deepgramPayload,
            mimeType: prepared.deepgramMimeType,
            sourceLanguage,
            durationSeconds: prepared.durationSeconds,
            signal: gone,
          });

          const durationSeconds = Math.max(prepared.durationSeconds || 0, dg.durationSeconds || 0);
          if (durationSeconds + tripOffsetSec > MAX_DUB_DURATION_SEC + 15) {
            throw badRequest("Media duration exceeds the maximum 2-hour (120 minute) limit.");
          }

          const vadRef = skipVad
            ? null
            : extractVad20sCloneReference({
                wavBuffer: prepared.wav24kBuffer,
                words: dg.words,
                targetDurationSec: 7.5,
              });
          if (vadRef && tripOffsetSec > 0) {
            vadRef.info.startSec = Number((vadRef.info.startSec + tripOffsetSec).toFixed(2));
            vadRef.info.endSec = Number((vadRef.info.endSec + tripOffsetSec).toFixed(2));
          }
          if (vadRef) {
            const cleanedRef = await separateAudioStemsWithGpu(vadRef.wavBuffer, {
              model: "bs_roformer",
              returnVocals: true,
              returnInstrumental: false,
              signal: gone,
            });
            if (cleanedRef.separated && cleanedRef.vocalsWav24k) {
              vadRef.audioBase64 = cleanedRef.vocalsWav24k.toString("base64");
            }
          }

          const alignedWords =
            tripOffsetSec > 0
              ? dg.words.map((w) => ({
                  ...w,
                  start: Number((w.start + tripOffsetSec).toFixed(3)),
                  end: Number((w.end + tripOffsetSec).toFixed(3)),
                }))
              : dg.words;

          const chunked =
            alignedWords.length > 0
              ? await chunkAndTranslateWordsWithOpenRouter({
                  words: alignedWords,
                  sourceLanguage: dg.detectedLanguage || sourceLanguage,
                  targetLanguage,
                  tone,
                  autoTranslate,
                  llm: { logTag: `owner ${ctx.ownerId}`, signal: gone },
                })
              : {
                  detectedLanguage: dg.detectedLanguage,
                  segments: [],
                  modelUsed: dg.modelUsed,
                };

          if (gone.aborted) throw clientGone();
          await charge.capture();
          // Translating exactly these lines again is part of the step just paid for (see noteCoveredLines).
          noteCoveredLines(
            ctx.ownerId,
            chunked.segments.map((s) => s.sourceText),
          );
          sendJson(res, 200, {
            ok: true,
            ownerId: ctx.ownerId,
            detectedLanguage: chunked.detectedLanguage || dg.detectedLanguage,
            durationSeconds: Number(durationSeconds.toFixed(2)),
            wordsCount: dg.words.length,
            deepgramModel: dg.modelUsed,
            llmModel: chunked.modelUsed,
            segments: chunked.segments,
            speakerRef: vadRef
              ? {
                  audioBase64: vadRef.audioBase64,
                  text: vadRef.info.text,
                  startSec: vadRef.info.startSec,
                  endSec: vadRef.info.endSec,
                  durationSec: vadRef.info.durationSec,
                  speaker: vadRef.info.speaker,
                }
              : null,
            credits: charge.credits(),
          });
        } catch (err) {
          void charge.release(gone.aborted ? "client_gone" : "failed");
          throw err;
        }
      },
    );
    return true;
  }

  if (pathname === "/api/video/dub/translate" && method === "POST") {
    await runJobPost(ctx, { family: "dub", limit: { maxBytes: LIMITS.json } }, async (limit) => {
      const body = await readJsonObject(req, limit);
      const rawSegs = Array.isArray(body.segments) ? body.segments : [];
      if (rawSegs.length === 0 || rawSegs.length > 300) {
        throw badRequest("Provide between 1 and 300 timestamped segments to translate.");
      }

      const segments: DubSegment[] = parseDubSegmentsArray(rawSegs).filter((s) => s.sourceText.length > 0);
      if (segments.length === 0) throw badRequest("No dialogue text present to translate.");

      const targetCode =
        typeof body.targetLanguage === "string" && DUB_TARGET_LANGUAGES.some((l) => l.code === body.targetLanguage)
          ? (body.targetLanguage as DubTargetLanguageCode)
          : "hi";
      const sourceCode =
        typeof body.sourceLanguage === "string" && DUB_SOURCE_LANGUAGES.some((l) => l.code === body.sourceLanguage)
          ? (body.sourceLanguage as DubLanguageCode)
          : "auto";
      const tone =
        typeof body.tone === "string" && DUB_TONES.some((t) => t.value === body.tone)
          ? (body.tone as DubTone)
          : "natural";

      // Part of the script step: free for the lines that step was paid for (and a small edit of them), else
      // the new lines are the step and pay for their own length, once.
      const fresh = uncoveredLines(ctx.ownerId, segments);
      const freshChars = fresh.reduce((n, s) => n + s.sourceText.length, 0);
      const coveredChars = segments.reduce((n, s) => n + s.sourceText.length, 0) - freshChars;
      const free = fresh.length === 0 || freshChars <= scriptEditAllowance(coveredChars);
      const freshSec = scriptSeconds(fresh);
      const gone = abortOnDisconnect(res);
      const charge = free
        ? null
        : await reserveRun(ctx, {
            tool: "dub-script",
            amount: dubScriptCost({ durationSec: freshSec }),
            runId: newRunId("dtr"),
            meta: { sec: roundSec(freshSec), lines: fresh.length, of: segments.length },
          });
      try {
        const result = await translateDubSegments({
          segments,
          sourceLanguage: sourceCode,
          targetLanguage: targetCode,
          tone,
          llm: { logTag: `owner ${ctx.ownerId}`, signal: gone },
        });

        if (gone.aborted) throw clientGone();
        if (charge) {
          await charge.capture();
          noteCoveredLines(
            ctx.ownerId,
            fresh.map((s) => s.sourceText),
          );
        }
        sendJson(res, 200, {
          ok: true,
          ownerId: ctx.ownerId,
          detectedLanguage: result.detectedLanguage,
          segments: result.segments,
          modelUsed: result.modelUsed,
          credits: charge ? charge.credits() : { amount: 0, state: "free" },
        });
      } catch (err) {
        void charge?.release(gone.aborted ? "client_gone" : "failed");
        throw err;
      }
    });
    return true;
  }

  if (pathname === "/api/video/dub/jobs") {
    if (method === "GET") {
      const [jobs, pool, storage] = await Promise.all([
        dubManager.listJobsAsync(ctx.ownerId),
        ttsManager.getPoolStatus(statusOptions(ctx, { wakeIfDown: false })),
        storageStatsFor(ctx, ttsManager),
      ]);
      sendJson(res, 200, { jobs, pool, storage });
      return true;
    }

    if (method === "POST") {
      const multipart = isMultipart(req);
      const limit = multipart
        ? { maxBytes: LIMITS.dubMultipart, message: DUB_AUDIO_TOO_LARGE }
        : { maxBytes: LIMITS.dubJobJson, message: "This request is too large. Use shorter voice samples." };
      // The audio is decoded before it can be priced: an account that can't pay one language is refused first.
      await runJobPost(ctx, { family: "dub", limit, minCredits: dubCost({ durationSec: 0, languages: 1 }) }, async (bodyLimit) => {
        let body: Record<string, unknown> = {};
        let sourceAudioBuffer: Buffer | null = null;
        let sourceAudioMimeType = "audio/wav";
        let sourceAudioExt = "wav";

        if (multipart) {
          const form = await readFormData(req, bodyLimit);
          const metaRaw = form.get("payload");
          if (typeof metaRaw === "string" && metaRaw.trim()) {
            body = parseJsonObject(metaRaw, "The dubbing settings are not valid.");
          }
          const audioBlob = form.get("sourceAudio");
          if (audioBlob instanceof Blob && audioBlob.size > 0) {
            if (audioBlob.size > MAX_DUB_AUDIO_BYTES) throw tooLarge("Extracted audio exceeds 160 MB limit.");
            sourceAudioBuffer = Buffer.from(await audioBlob.arrayBuffer());
            sourceAudioMimeType = (audioBlob.type || "audio/wav").slice(0, 100);
            if (audioBlob instanceof File) sourceAudioExt = safeExt(audioBlob.name) || "wav";
          }
        } else {
          body = await readJsonObject(req, bodyLimit);
        }

        const rawSegs = Array.isArray(body.segments) ? body.segments : [];
        if (rawSegs.length > 1800) throw badRequest("Maximum 1,800 segments per dubbing job.");

        const segments = parseDubSegmentsArray(rawSegs);
        if (segments.length === 0 && !sourceAudioBuffer) {
          throw badRequest("Provide transcribed segments or extracted source audio.");
        }

        const sourceLanguage: DubLanguageCode =
          typeof body.sourceLanguage === "string" && DUB_SOURCE_LANGUAGES.some((l) => l.code === body.sourceLanguage)
            ? (body.sourceLanguage as DubLanguageCode)
            : "auto";
        const targetLanguage: DubTargetLanguageCode =
          typeof body.targetLanguage === "string" && DUB_TARGET_LANGUAGES.some((l) => l.code === body.targetLanguage)
            ? (body.targetLanguage as DubTargetLanguageCode)
            : "hi";
        // Several languages from one upload: the first is the main one, the rest share its separation and transcript.
        const targetLanguages: DubTargetLanguageCode[] = [targetLanguage];
        if (Array.isArray(body.targetLanguages)) {
          for (const code of body.targetLanguages.slice(0, 64)) {
            if (
              typeof code === "string" &&
              DUB_TARGET_LANGUAGES.some((l) => l.code === code) &&
              !targetLanguages.includes(code as DubTargetLanguageCode)
            ) {
              targetLanguages.push(code as DubTargetLanguageCode);
            }
          }
        }
        if (targetLanguages.length > MAX_DUB_LANGUAGES_PER_RUN) {
          throw badRequest(`Pick up to ${MAX_DUB_LANGUAGES_PER_RUN} languages at once.`);
        }
        const tone: DubTone =
          typeof body.tone === "string" && DUB_TONES.some((t) => t.value === body.tone)
            ? (body.tone as DubTone)
            : "natural";
        const voiceMode: DubVoiceMode = body.voiceMode === "preset" ? "preset" : "clone";
        const cloneSource: DubCloneSource =
          body.cloneSource === "custom_upload" || body.cloneSource === "saved_voice"
            ? body.cloneSource
            : "auto_vad";
        const allowedVoices = VOICES.map((v) => v.id);
        const voiceId: VoiceId =
          typeof body.voiceId === "string" && allowedVoices.includes(body.voiceId) ? body.voiceId : "aria";

        let customVoice = null;
        if (body.customVoice && typeof body.customVoice === "object") {
          const cv = body.customVoice as Record<string, unknown>;
          if (typeof cv.audioBase64 === "string" && cv.audioBase64.length > 0) {
            if (cv.audioBase64.length > 25 * MB) {
              throw tooLarge("Speaker voice sample is too large (max ~18 MB).");
            }
            customVoice = {
              name: typeof cv.name === "string" ? cv.name.trim().slice(0, 60) || "Speaker voice" : "Speaker voice",
              audioBase64: cv.audioBase64,
              text: typeof cv.text === "string" ? cv.text.trim().slice(0, 800) : "",
            };
          }
        }

        // One voice per speaker, in the order they first talk.
        let speakerVoices: Array<{
          speaker: number;
          source: "auto" | "studio" | "custom";
          voiceId?: VoiceId;
          audioBase64?: string;
          text?: string;
          name?: string;
        }> | null = null;
        if (Array.isArray(body.speakerVoices) && body.speakerVoices.length > 0) {
          speakerVoices = [];
          let bytes = 0;
          for (const raw of body.speakerVoices.slice(0, 12)) {
            if (!raw || typeof raw !== "object") continue;
            const item = raw as Record<string, unknown>;
            const speaker =
              typeof item.speaker === "number" && Number.isFinite(item.speaker)
                ? clampNum(Math.floor(item.speaker), 0, 99)
                : speakerVoices.length;
            const source = item.source === "studio" || item.source === "custom" ? item.source : "auto";
            const audioBase64 = typeof item.audioBase64 === "string" ? item.audioBase64 : "";
            bytes += audioBase64.length;
            const itemVoiceId =
              typeof item.voiceId === "string" && allowedVoices.includes(item.voiceId) ? (item.voiceId as VoiceId) : undefined;
            if (source === "studio" && !itemVoiceId) continue;
            if (source === "custom" && !audioBase64) continue;
            speakerVoices.push({
              speaker,
              source,
              voiceId: itemVoiceId,
              audioBase64: source === "custom" ? audioBase64 : undefined,
              text: typeof item.text === "string" ? item.text.trim().slice(0, 800) : "",
              name: typeof item.name === "string" ? item.name.trim().slice(0, 60) : undefined,
            });
          }
          if (bytes > 40 * MB) {
            throw tooLarge("The speaker voice samples are too large together. Use shorter samples.");
          }
          if (speakerVoices.length === 0) speakerVoices = null;
        }
        // Cloning a voice (from the video or a sample) copies it: 400 VOICE_CONSENT_REQUIRED without
        // `voiceConsent: true` in the payload, before the audio is stored or any credits are held.
        const voiceConsentAt = copiesVoice({ voiceMode, customVoice, speakerVoices })
          ? requireVoiceConsent(body.voiceConsent)
          : null;
        const castNeedsAudio = speakerVoices ? speakerVoices.some((v) => v.source === "auto") : false;
        if (speakerVoices && castNeedsAudio && !sourceAudioBuffer) {
          throw badRequest("Cloning a speaker's own voice needs the file's audio. Try again.");
        }

        if (!speakerVoices && voiceMode === "clone" && !customVoice && !sourceAudioBuffer) {
          throw badRequest(
            "A clean speech sample is needed for voice cloning. Choose a preset voice or re-extract audio.",
          );
        }

        if (typeof body.durationSeconds === "number" && body.durationSeconds > MAX_DUB_DURATION_SEC + 5) {
          throw badRequest("Maximum supported duration is 2 hours (120 minutes).");
        }
        const durationSeconds =
          typeof body.durationSeconds === "number" && Number.isFinite(body.durationSeconds)
            ? Math.min(MAX_DUB_DURATION_SEC, Math.max(1, body.durationSeconds))
            : segments.length > 0
              ? Math.min(MAX_DUB_DURATION_SEC, Math.max(...segments.map((s) => s.endSec), 5))
              : 30;

        const backgroundLevel =
          typeof body.backgroundLevel === "number" && Number.isFinite(body.backgroundLevel)
            ? Math.max(0.05, Math.min(0.85, body.backgroundLevel))
            : 0.55;

        const jobs = await dubManager.enqueueJobs(
          {
            ownerId: ctx.ownerId,
            sourceVideoName: optString(body.sourceVideoName, 120) ?? "media.mp4",
            mediaKind: body.mediaKind === "audio" ? "audio" : "video",
            durationSeconds,
            sourceLanguage,
            targetLanguage,
            voiceMode,
            cloneSource,
            voiceId,
            customVoice,
            speakerVoices,
            voiceConsentAt,
            tone,
            keepBackground: body.keepBackground !== false,
            backgroundLevel,
            syncToTimeline: body.syncToTimeline !== false,
            preferredStudio: preferredStudioFor(ctx, body.preferredStudio),
            segments,
            skipTranslation: body.skipTranslation === true,
            vadReferenceInfo: parseVadReferenceInfo(body.vadReferenceInfo),
            modelUsed: optString(body.modelUsed, 120) ?? null,
            sourceAudioBuffer,
            sourceAudioMimeType,
            sourceAudioExt,
            // A dub sent without audio is measured (and billed) on an earlier dub of the same owner.
            sourceJobId: optString(body.sourceJobId, 64) ?? null,
          },
          targetLanguages,
          dubRunHooks(ctx, voiceConsentAt),
        );

        sendJson(res, 202, { job: jobs[0], jobs });
      });
      return true;
    }
  }

  // Change the words of some lines of a finished dub and voice just those lines again.
  const dubLinesMatch = /^\/api\/video\/dub\/jobs\/([^/]+)\/lines$/.exec(pathname);
  if (dubLinesMatch && method === "POST") {
    const jobId = pathId(dubLinesMatch[1]);
    await runJobPost(ctx, { family: "dub", limit: { maxBytes: LIMITS.json } }, async (limit) => {
      const body = await readJsonObject(req, limit);
      const edits = (Array.isArray(body.edits) ? body.edits : [])
        .filter(
          (e: unknown): e is { id: string; translatedText: string } =>
            Boolean(e) &&
            typeof (e as { id?: unknown }).id === "string" &&
            typeof (e as { translatedText?: unknown }).translatedText === "string",
        )
        .slice(0, 200)
        .map((e) => ({ id: e.id.slice(0, 64), translatedText: e.translatedText.slice(0, 2000) }));
      const result = await dubManager.reviseLines({ jobId, ownerId: ctx.ownerId, edits }, dubRevoiceHooks(ctx));
      if ("error" in result) throw resultError(result.status, result.error);
      sendJson(res, 200, result);
    });
    return true;
  }

  const dubJobMatch = /^\/api\/video\/dub\/jobs\/([^/]+)$/.exec(pathname);
  if (dubJobMatch) {
    const id = pathId(dubJobMatch[1]);

    if (method === "GET") {
      const job = await dubManager.getJobAsync(id, ctx.ownerId);
      if (!job) throw notFound("Dubbing job not found or expired.");
      sendJson(res, 200, { job });
      return true;
    }

    if (method === "DELETE") {
      const ok = await dubManager.deleteJob(id, ctx.ownerId);
      if (!ok) throw notFound("Dubbing job not found.");
      sendJson(res, 200, { ok: true });
      return true;
    }

    // Save the browser-made MP4 of a finished dub to the vault: the owner's completed job, once. Storage only,
    // no paid work: it is covered by the dub's own charge.
    if (method === "POST") {
      await runJobPost(
        ctx,
        { family: "dub", limit: { maxBytes: LIMITS.vaultAttach, message: VAULT_TOO_LARGE }, paid: false },
        async (limit) => {
          const job = await dubManager.getJobAsync(id, ctx.ownerId);
          if (!job) throw notFound("Dubbing job not found for your account.");
          if (job.status !== "completed") throw conflict("This dub isn't finished yet.", "NOT_READY");
          if (job.videoUrl) throw conflict("This dub already has a saved video.", "ALREADY_SAVED");
          if (vaultSavesInProgress.has(id)) throw conflict("This video is already being saved.", "IN_PROGRESS");
          vaultSavesInProgress.add(id);
          try {
            const form = await readFormData(req, limit);
            const entry = form.get("file");
            if (!(entry instanceof Blob)) throw badRequest("Missing video file payload.");
            if (entry.size <= 0 || entry.size > 45 * MB) throw tooLarge(VAULT_TOO_LARGE);
            const buffer = Buffer.from(await entry.arrayBuffer());
            const fileName = optString(form.get("fileName"), 120) ?? `dubbed-${id}.mp4`;
            const mimeType = /^video\/(mp4|webm|quicktime)$/.test(entry.type) ? entry.type : "video/mp4";

            const updated = await dubManager.attachMuxedVideo({
              jobId: id,
              ownerId: ctx.ownerId,
              videoBuffer: buffer,
              fileName,
              mimeType,
            });
            if (!updated) throw notFound("Dubbing job not found for your account.");
            sendJson(res, 200, { job: updated });
          } finally {
            vaultSavesInProgress.delete(id);
          }
        },
      );
      return true;
    }
  }

  return false;
}

// ---------------------------------------------------------------------------------------------------------
// Speech to text
// ---------------------------------------------------------------------------------------------------------

async function handleSttRoute(ctx: RequestCtx): Promise<void> {
  await runJobPost(
    ctx,
    {
      family: "stt",
      limit: { maxBytes: LIMITS.stt, message: "Audio files can be up to 50 MB." },
      inFlight: sttInFlight,
      inFlightMessage: "Wait for your current transcription to finish, then try again.",
      // The upload is encoded before it can be priced: an account that can't pay the smallest price is refused first.
      minCredits: sttCost({ durationSec: 0 }),
    },
    async (limit) => {
      const form = await readFormData(ctx.req, limit);
      // reserve (by the length of our own encode) -> Deepgram -> capture; any error, or the browser going
      // away (Deepgram is then stopped too), releases. Problems come back as thrown ClientErrors.
      const gone = abortOnDisconnect(ctx.res);
      const held: { charge: JobCharge | null } = { charge: null };
      try {
        const result = await transcribeSpeechForm(form, {
          onMeasured: async (sec) => {
            held.charge = await reserveRun(ctx, {
              tool: "stt",
              amount: sttCost({ durationSec: sec }),
              runId: newRunId("stt"),
              meta: { sec: roundSec(sec) },
              usage: { kind: "stt", amount: sec },
            });
          },
          signal: gone,
        });
        if (gone.aborted) throw clientGone();
        await held.charge?.capture();
        sendJson(ctx.res, result.status, held.charge ? { ...result.body, credits: held.charge.credits() } : result.body);
      } catch (err) {
        void held.charge?.release(gone.aborted ? "client_gone" : "failed");
        throw err;
      }
    },
  );
}

// ---------------------------------------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------------------------------------

async function routeRequest(ctx: RequestCtx): Promise<void> {
  const allowed = (ctx.viaFileLink ? fileRequestsPerOwner : requestsPerOwner).take(ctx.ownerId);
  if (!allowed.ok) throw rateLimited("Too many requests. Slow down and try again.", allowed.retryAfterSec);

  const pathname = ctx.url.pathname;
  if (pathname.startsWith("/api/generations/") && (await handleGenerationFileRoute(ctx))) return;
  if (pathname.startsWith("/api/image/upscale/") && (await handleUpscaleRoutes(ctx))) return;
  if (pathname.startsWith("/api/audio/vocal/") && (await handleVocalRoutes(ctx))) return;
  if (pathname.startsWith("/api/audio/tts/") && (await handleTtsRoutes(ctx))) return;
  if (pathname.startsWith("/api/video/dub/") && (await handleDubRoutes(ctx))) return;
  if (pathname === "/api/audio/stt" && ctx.method === "POST") {
    await handleSttRoute(ctx);
    return;
  }
  throw notFound("Worker route not found.");
}

async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  applyBaseHeaders(req, res);
  try {
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    let url: URL;
    try {
      url = new URL(req.url || "/", "http://worker.local");
    } catch {
      throw badRequest("Bad request.");
    }
    if (url.pathname === "/" || url.pathname === "/health" || url.pathname === "/api/health") {
      sendJson(res, 200, { ok: true, service: "frebies-hf-worker", revision: "1.1.0" });
      return;
    }

    if (url.pathname === "/api/session") {
      await handleSessionRoute(req, res);
      return;
    }

    // Everything else needs a signed-in owner.
    const signedIn = authenticateRequest(req, url);
    if (!signedIn) throw authRequired();
    const { ownerId } = signedIn;
    const ctx: RequestCtx = {
      req,
      res,
      url,
      method: req.method || "GET",
      ownerId,
      isAdmin: isAdminOwner(ownerId),
      viaFileLink: signedIn.viaFileLink,
      answered: null,
      releaseUpload: null,
      chargedRun: false,
    };
    await requestContext.run(ctx, () => routeRequest(ctx));
  } catch (err) {
    sendError(res, err);
  }
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => console.error("[hf-worker] request handler failed:", err));
});

server.requestTimeout = 10 * 60_000;
server.headersTimeout = 60_000;
server.keepAliveTimeout = 5_000;

// How paid runs are billed, said once at start-up (in production without a ledger: every paid run answers 503).
console.log(billingStartupLine());

server.listen(PORT, HOST, () => {
  console.log(
    `[frebies-hf-worker] listening on http://${HOST}:${PORT} (origins: ${ALLOWED_ORIGINS.length}, ` +
      `sign-in: ${SIGN_IN_READY ? (CLERK_JWT_KEY ? "local key" : "Clerk API") : "off"})`,
  );
  // Dubs that were still queued when the worker stopped are picked up again, with the credits they had.
  const dubs = getVideoDubManager();
  dubs.setRestoreHooks(({ ownerId, voiceConsentAt }) => dubLaterHooks(ownerId, voiceConsentAt));
  dubs.start().catch((err: unknown) => console.error("[hf-worker] saved dubs could not be loaded:", err));
});
