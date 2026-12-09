import { AsyncLocalStorage } from "node:async_hooks";
import crypto from "node:crypto";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { Readable } from "node:stream";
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
import { transcribeSpeechForm } from "@/lib/audio/stt-deepgram";
import { getTtsManager, type TtsJobInput } from "@/lib/audio/tts-manager";
import { getVocalManager, type CreateVocalJobInput } from "@/lib/audio/vocal-manager";
import { getUpscaleManager, type CreateUpscaleJobInput } from "@/lib/image/upscale-manager";
import { getGenerationStore } from "@/lib/storage/generation-store";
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
import { getVideoDubManager } from "@/lib/video/dub-manager";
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
  type DubCloneSource,
  type DubLanguageCode,
  type DubSegment,
  type DubTargetLanguageCode,
  type DubTone,
  type DubVoiceMode,
  type VadReferenceInfo,
} from "@/lib/video/dub-types";
import { extractVad20sCloneReference } from "@/lib/video/dub-vad";

const PORT = Number.parseInt(process.env.PORT || "7860", 10) || 7860;
const WORKER_SECRET = process.env.WORKER_SECRET || "frebies_hf_worker_secret_2026_9f8a7b6c5d4e";

const CLERK_SECRET_KEY = (process.env.CLERK_SECRET_KEY || "").trim();
/** Sites allowed to sign in here (the Clerk token's `azp`), comma-separated. Empty accepts any. */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((s) => s.trim().replace(/\/+$/, ""))
  .filter(Boolean);
const SESSION_TTL_MS = 6 * 60 * 60 * 1000;
const FILE_LINK_TTL_MS = 6 * 60 * 60 * 1000;

function signText(text: string): string {
  return crypto.createHmac("sha256", WORKER_SECRET).update(text).digest("hex");
}

/** The worker's own short-lived token for one owner (the browser sends it as `x-worker-token`). */
function mintSessionToken(ownerId: string): { token: string; expiresAt: number } {
  const encodedOwner = Buffer.from(ownerId, "utf8").toString("base64url");
  const expiresAt = Date.now() + SESSION_TTL_MS;
  return { token: `${encodedOwner}.${expiresAt}.${signText(`${encodedOwner}.${expiresAt}`)}`, expiresAt };
}

/** A link token that opens one file path only, so audio players and downloads need no headers. */
function mintFileToken(ownerId: string, pathname: string): string {
  const encodedOwner = Buffer.from(ownerId, "utf8").toString("base64url");
  const exp = Date.now() + FILE_LINK_TTL_MS;
  return `${encodedOwner}.${exp}.${signText(`file:${pathname}:${encodedOwner}.${exp}`)}`;
}

function readFileToken(token: string, pathname: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [encodedOwner, expStr, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp <= Date.now()) return null;
  if (!safeTimingEqual(sig, signText(`file:${pathname}:${encodedOwner}.${expStr}`))) return null;
  const ownerId = Buffer.from(encodedOwner, "base64url").toString("utf8").trim();
  return ownerId || null;
}

/** Who the current request is for, and the address the browser reached this worker at. */
const requestContext = new AsyncLocalStorage<{ ownerId: string; base: string }>();

function publicBase(req: IncomingMessage): string {
  const fixed = (process.env.PUBLIC_URL || "").trim().replace(/\/+$/, "");
  if (fixed) return fixed;
  const host = headerStr(req, "x-forwarded-host") || headerStr(req, "host") || `127.0.0.1:${PORT}`;
  const local = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host);
  const proto = headerStr(req, "x-forwarded-proto") || (local ? "http" : "https");
  return `${proto.split(",")[0].trim()}://${host}`;
}

/** File paths in JSON answers become full links to this worker that open without headers. */
const FILE_PATH_IN_JSON = /"(\/api\/(?:generations\/[^"/?]+\/file|audio\/tts\/jobs\/[^"/?]+\/audio))(\?[^"]*)?"/g;

function withFileLinks(body: string): string {
  const ctx = requestContext.getStore();
  if (!ctx || !ctx.ownerId || !body.includes('"/api/')) return body;
  return body.replace(FILE_PATH_IN_JSON, (_m, pathname: string, query: string | undefined) => {
    const sep = query ? `${query}&` : "?";
    return `"${ctx.base}${pathname}${sep}ft=${mintFileToken(ctx.ownerId, pathname)}"`;
  });
}

type WorkerAuthContext = {
  authorized: boolean;
  ownerId: string;
  isAuthenticated: boolean;
};

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers":
    "Content-Type, Authorization, x-worker-secret, x-worker-token, x-owner-id, x-owner-authenticated",
  "Access-Control-Expose-Headers": "Content-Disposition, Content-Length, Content-Type",
  "Access-Control-Max-Age": "86400",
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = withFileLinks(JSON.stringify(payload));
  res.writeHead(status, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": String(Buffer.byteLength(body)),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendRedirect(res: ServerResponse, location: string): void {
  res.writeHead(302, {
    ...CORS_HEADERS,
    Location: location,
    "Cache-Control": "no-store",
  });
  res.end();
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function headerStr(req: IncomingMessage, name: string): string {
  const raw = req.headers[name.toLowerCase()];
  if (Array.isArray(raw)) return raw[0] ?? "";
  return typeof raw === "string" ? raw : "";
}

function authenticateRequest(req: IncomingMessage, url?: URL): WorkerAuthContext {
  const fileToken = url?.searchParams.get("ft");
  if (fileToken && req.method === "GET") {
    const ownerId = readFileToken(fileToken, url!.pathname);
    if (ownerId) return { authorized: true, ownerId, isAuthenticated: ownerId.startsWith("user:") };
  }

  const secret = headerStr(req, "x-worker-secret").trim();
  if (secret && safeTimingEqual(secret, WORKER_SECRET)) {
    const ownerId = headerStr(req, "x-owner-id").trim();
    const isAuth = headerStr(req, "x-owner-authenticated").trim() === "1" && Boolean(ownerId);
    return {
      authorized: true,
      ownerId: ownerId || "guest:anonymous",
      isAuthenticated: isAuth,
    };
  }

  const token = headerStr(req, "x-worker-token").trim();
  if (token) {
    const parts = token.split(".");
    if (parts.length === 3) {
      const [encodedOwner, expStr, sigHex] = parts;
      const exp = Number(expStr);
      if (Number.isFinite(exp) && exp > Date.now()) {
        const expectedHex = crypto
          .createHmac("sha256", WORKER_SECRET)
          .update(`${encodedOwner}.${expStr}`)
          .digest("hex");
        if (safeTimingEqual(sigHex, expectedHex)) {
          try {
            const ownerId = Buffer.from(encodedOwner, "base64url").toString("utf8").trim();
            if (ownerId) {
              return {
                authorized: true,
                ownerId,
                isAuthenticated: ownerId.startsWith("user:"),
              };
            }
          } catch {
            // Invalid base64url token
          }
        }
      }
    }
  }

  return { authorized: false, ownerId: "", isAuthenticated: false };
}

function toWebRequest(req: IncomingMessage, url: URL): Request {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (Array.isArray(v)) {
      v.forEach((item) => headers.append(k, item));
    } else if (typeof v === "string") {
      headers.set(k, v);
    }
  }
  const hasBody = req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS";
  return new Request(url.toString(), {
    method: req.method || "GET",
    headers,
    body: hasBody ? (Readable.toWeb(req) as unknown as BodyInit) : undefined,
    ...(hasBody ? { duplex: "half" } : {}),
  } as RequestInit);
}

async function readTextBody(req: IncomingMessage, maxBytes = 65 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("Request body exceeds maximum allowed size.");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = (await readTextBody(req)).trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function pickValid<T extends string>(val: unknown, allowed: readonly T[], fallback: T): T {
  return typeof val === "string" && allowed.includes(val as T) ? (val as T) : fallback;
}

function parseDubSegmentsArray(rawSegs: unknown[]): DubSegment[] {
  return rawSegs
    .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === "object"))
    .map((s, idx) => ({
      id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : `seg_${idx + 1}`,
      startSec:
        typeof s.startSec === "number" && Number.isFinite(s.startSec)
          ? Math.max(0, s.startSec)
          : idx * 4,
      endSec:
        typeof s.endSec === "number" && Number.isFinite(s.endSec)
          ? Math.max(0.35, s.endSec)
          : idx * 4 + 3.5,
      sourceText: typeof s.sourceText === "string" ? s.sourceText.trim().slice(0, 1000) : "",
      translatedText:
        typeof s.translatedText === "string" ? s.translatedText.trim().slice(0, 1200) : "",
      speaker: typeof s.speaker === "number" ? s.speaker : undefined,
      speakerLabel: typeof s.speakerLabel === "string" ? s.speakerLabel.trim().slice(0, 80) : undefined,
      emotion: typeof s.emotion === "string" ? s.emotion.trim().slice(0, 40) : undefined,
      emoVector: Array.isArray(s.emoVector) ? s.emoVector.filter((v): v is number => typeof v === "number") : undefined,
      audioDirection: typeof s.audioDirection === "string" ? s.audioDirection.trim().slice(0, 120) : undefined,
      audioEvents: Array.isArray(s.audioEvents)
        ? s.audioEvents.map((e) => String(e || "").trim()).filter(Boolean)
        : undefined,
      arousal:
        s.arousal === "low" || s.arousal === "medium" || s.arousal === "high"
          ? (s.arousal as "low" | "medium" | "high")
          : undefined,
      loudnessDb: typeof s.loudnessDb === "number" && Number.isFinite(s.loudnessDb) ? s.loudnessDb : undefined,
    }))
    .filter((s) => s.sourceText.length > 0 || s.translatedText.length > 0);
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

/** Sends a whole file, or the byte range the browser asked for (audio players seek this way). */
function sendFileBuffer(req: IncomingMessage, res: ServerResponse, buffer: Buffer, headers: Record<string, string>): void {
  const total = buffer.length;
  const range = /^bytes=(\d*)-(\d*)$/.exec(headerStr(req, "range").trim());
  const base = { ...CORS_HEADERS, ...headers, "Accept-Ranges": "bytes" };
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

/**
 * POST /api/session: the browser trades its Clerk sign-in (Authorization: Bearer <session token>)
 * for this worker's own token. Without a sign-in it gets a guest token for its own guest id.
 */
async function handleSessionRoute(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJsonBody(req).catch(() => ({}) as Record<string, unknown>);
  const bearer = headerStr(req, "authorization").replace(/^Bearer\s+/i, "").trim();
  if (bearer) {
    if (!CLERK_SECRET_KEY) {
      sendJson(res, 503, { error: "Sign-in is not set up on this server." });
      return;
    }
    try {
      const claims = await verifyToken(bearer, {
        secretKey: CLERK_SECRET_KEY,
        ...(ALLOWED_ORIGINS.length > 0 ? { authorizedParties: ALLOWED_ORIGINS } : {}),
      });
      const userId = typeof claims.sub === "string" ? claims.sub : "";
      if (!userId) throw new Error("no user");
      const ownerId = `user:${userId}`;
      sendJson(res, 200, { ...mintSessionToken(ownerId), ownerId, isAuthenticated: true });
    } catch {
      sendJson(res, 401, { error: "Your sign-in could not be checked. Sign in again.", code: "AUTH_REQUIRED" });
    }
    return;
  }
  const asked = typeof body.guestId === "string" ? body.guestId.trim() : "";
  const guestId = /^[a-zA-Z0-9_-]{8,64}$/.test(asked) ? asked : crypto.randomBytes(12).toString("base64url");
  const ownerId = `guest:${guestId}`;
  sendJson(res, 200, { ...mintSessionToken(ownerId), ownerId, guestId, isAuthenticated: false });
}

async function handleGenerationFileRoute(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  auth: WorkerAuthContext,
): Promise<boolean> {
  if (req.method !== "GET") return false;
  const match = url.pathname.match(/^\/api\/generations\/([^/]+)\/file$/);
  if (!match) return false;

  const id = decodeURIComponent(match[1]);
  const asset = await getGenerationStore().readArtifact(id, auth.ownerId);
  if (!asset) {
    sendJson(res, 404, { error: "Generation artifact not found or expired." });
    return true;
  }

  const safeName = (asset.record.fileName || `${id}.bin`).replace(/["\r\n]/g, "");
  const isDownload = url.searchParams.get("download") === "1";
  const headers: Record<string, string> = {
    "Content-Type": asset.record.mimeType || "application/octet-stream",
    "Cache-Control": "private, max-age=3600",
  };
  if (isDownload) {
    headers["Content-Disposition"] = `attachment; filename="${safeName}"`;
  }
  sendFileBuffer(req, res, asset.buffer, headers);
  return true;
}

async function parseUpscaleJobPayload(
  req: IncomingMessage,
  url: URL,
  ownerId: string,
): Promise<CreateUpscaleJobInput> {
  const ctype = headerStr(req, "content-type");
  if (ctype.includes("multipart/form-data")) {
    const webReq = toWebRequest(req, url);
    const form = await webReq.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw new Error("Please attach an image file to upscale.");
    }
    const imageBuffer = Buffer.from(await file.arrayBuffer());
    if (!imageBuffer.length) throw new Error("Uploaded image file is empty.");
    if (imageBuffer.length > 25 * 1024 * 1024) {
      throw new Error("Uploaded image exceeds the 25 MB limit.");
    }

    const rawSettings = form.get("settings");
    let settingsObj: Record<string, unknown> = {};
    if (typeof rawSettings === "string" && rawSettings.trim()) {
      try {
        settingsObj = JSON.parse(rawSettings) as Record<string, unknown>;
      } catch {
        settingsObj = {};
      }
    }
    const pick = (k: string) => form.get(k) ?? settingsObj[k];
    const factorNum = parseOptNum(pick("factor"));

    return {
      ownerId,
      sourceFileName: file.name || "image.png",
      sourceMimeType: file.type || "image/png",
      imageBuffer,
      originalWidth: parseOptNum(pick("originalWidth")),
      originalHeight: parseOptNum(pick("originalHeight")),
      tier: pick("tier") as UpscaleTier | undefined,
      engineModel: pick("engineModel") as UpscaleEngineModel | undefined,
      profile: pick("profile") as UpscaleContentProfile | undefined,
      factor: factorNum === 2 || factorNum === 4 ? (factorNum as UpscaleFactor) : undefined,
      targetPreset: pick("targetPreset") as UpscaleTargetPreset | undefined,
      face: parseOptBool(pick("face")),
      denoise: parseOptNum(pick("denoise")),
      sharpen: parseOptNum(pick("sharpen")),
      colorFix: parseOptBool(pick("colorFix")),
      format: pick("format") as UpscaleFormat | undefined,
      quality: parseOptNum(pick("quality")),
      transparency: parseOptBool(pick("transparency")),
      backgroundColor: typeof pick("backgroundColor") === "string" ? String(pick("backgroundColor")) : undefined,
      metadata: parseOptBool(pick("metadata")),
    };
  }

  const body = await readJsonBody(req);
  const b64Raw = String(body.imageBase64 ?? body.image_base64 ?? "");
  const cleanB64 = b64Raw.includes(",") ? b64Raw.split(",").pop() || "" : b64Raw;
  if (!cleanB64) throw new Error("Missing image payload.");
  const imageBuffer = Buffer.from(cleanB64, "base64");
  if (!imageBuffer.length) throw new Error("Decoded image payload is empty.");
  if (imageBuffer.length > 25 * 1024 * 1024) {
    throw new Error("Uploaded image exceeds the 25 MB limit.");
  }
  const factorNum = parseOptNum(body.factor);

  return {
    ownerId,
    sourceFileName: String(body.sourceFileName || "image.png"),
    sourceMimeType: String(body.sourceMimeType || "image/png"),
    imageBuffer,
    originalWidth: parseOptNum(body.originalWidth),
    originalHeight: parseOptNum(body.originalHeight),
    tier: body.tier as UpscaleTier | undefined,
    engineModel: body.engineModel as UpscaleEngineModel | undefined,
    profile: body.profile as UpscaleContentProfile | undefined,
    factor: factorNum === 2 || factorNum === 4 ? (factorNum as UpscaleFactor) : undefined,
    targetPreset: body.targetPreset as UpscaleTargetPreset | undefined,
    face: parseOptBool(body.face),
    denoise: parseOptNum(body.denoise),
    sharpen: parseOptNum(body.sharpen),
    colorFix: parseOptBool(body.colorFix),
    format: body.format as UpscaleFormat | undefined,
    quality: parseOptNum(body.quality),
    transparency: parseOptBool(body.transparency),
    backgroundColor: typeof body.backgroundColor === "string" ? body.backgroundColor : undefined,
    metadata: parseOptBool(body.metadata),
  };
}

async function handleUpscaleRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  auth: WorkerAuthContext,
): Promise<boolean> {
  const manager = getUpscaleManager();

  if (url.pathname === "/api/image/upscale/status") {
    if (req.method === "GET") {
      const wake = url.searchParams.get("wake") === "1";
      const force = url.searchParams.get("force") === "1";
      const [status, storage] = await Promise.all([
        manager.getStatusSnapshot({ wakeIfDown: wake, force }),
        auth.isAuthenticated
          ? manager.getStorageStats(auth.ownerId)
          : Promise.resolve(manager.getCachedStorageStats(auth.ownerId)),
      ]);
      sendJson(res, 200, { status, storage });
      return true;
    }
    if (req.method === "POST") {
      if (!auth.isAuthenticated) {
        sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
        return true;
      }
      const [status, storage] = await Promise.all([
        manager.getStatusSnapshot({ wakeIfDown: true, force: true }),
        manager.getStorageStats(auth.ownerId),
      ]);
      sendJson(res, 200, { status, storage });
      return true;
    }
  }

  if (url.pathname === "/api/image/upscale/jobs") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    if (req.method === "GET") {
      const [jobs, storage, status] = await Promise.all([
        manager.listJobsAsync(auth.ownerId),
        manager.getStorageStats(auth.ownerId),
        manager.getStatusSnapshot(),
      ]);
      sendJson(res, 200, { jobs, storage, status });
      return true;
    }
    if (req.method === "POST") {
      try {
        const input = await parseUpscaleJobPayload(req, url, auth.ownerId);
        const job = await manager.enqueueJob(input);
        sendJson(res, 202, { job });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to enqueue upscale job.";
        sendJson(res, 400, { error: message });
      }
      return true;
    }
  }

  const jobMatch = url.pathname.match(/^\/api\/image\/upscale\/jobs\/([^/]+)$/);
  if (jobMatch) {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    const id = decodeURIComponent(jobMatch[1]);
    if (req.method === "GET") {
      const job = await manager.getJobAsync(id, auth.ownerId);
      if (!job) {
        sendJson(res, 404, { error: "Upscale job not found or expired." });
        return true;
      }
      sendJson(res, 200, { job });
      return true;
    }
    if (req.method === "POST") {
      const job = await manager.retryJob(id, auth.ownerId);
      if (!job) {
        sendJson(res, 404, { error: "Source image unavailable or job not found for retry." });
        return true;
      }
      sendJson(res, 202, { job });
      return true;
    }
    if (req.method === "DELETE") {
      const deleted = await manager.deleteJob(id, auth.ownerId);
      if (!deleted) {
        sendJson(res, 404, { error: "Cannot delete running or missing upscale job." });
        return true;
      }
      sendJson(res, 200, { deleted: true });
      return true;
    }
  }

  return false;
}

async function parseVocalJobPayload(
  req: IncomingMessage,
  url: URL,
  ownerId: string,
): Promise<CreateVocalJobInput> {
  const ctype = headerStr(req, "content-type");
  if (ctype.includes("multipart/form-data")) {
    const webReq = toWebRequest(req, url);
    const form = await webReq.formData();
    const file = form.get("file");
    if (!file || typeof file === "string") {
      throw new Error("Please attach an audio or video file to separate.");
    }
    const audioBuffer = Buffer.from(await file.arrayBuffer());
    if (!audioBuffer.length) throw new Error("Uploaded audio file is empty.");
    if (audioBuffer.length > 60 * 1024 * 1024) {
      throw new Error("Uploaded audio exceeds the 60 MB limit.");
    }

    const rawSettings = form.get("settings");
    let settingsObj: Record<string, unknown> = {};
    if (typeof rawSettings === "string" && rawSettings.trim()) {
      try {
        settingsObj = JSON.parse(rawSettings) as Record<string, unknown>;
      } catch {
        settingsObj = {};
      }
    }
    const pick = (k: string) => form.get(k) ?? settingsObj[k];
    const sr = parseOptNum(pick("sampleRate"));
    const br = parseOptNum(pick("bitrate"));

    return {
      ownerId,
      sourceFileName: file.name || "audio-track.mp3",
      sourceMimeType: file.type || "audio/mpeg",
      audioBuffer,
      engineModel: pick("engineModel") as VocalEngineModel | undefined,
      stems: pick("stems") as VocalStemOutputMode | undefined,
      sampleRate: sr === 24000 || sr === 44100 || sr === 48000 ? (sr as VocalSampleRate) : undefined,
      channelMode: pick("channelMode") as VocalChannelMode | undefined,
      debleed: parseOptBool(pick("debleed")),
      normalize: parseOptBool(pick("normalize")),
      keepBacking: parseOptBool(pick("keepBacking")),
      format: pick("format") as VocalOutputFormat | undefined,
      bitrate: br === 192 || br === 256 || br === 320 ? (br as VocalBitrate) : undefined,
      metadata: parseOptBool(pick("metadata")),
    };
  }

  const body = await readJsonBody(req);
  const b64Raw = String(body.audioBase64 ?? body.audio_base64 ?? "");
  const cleanB64 = b64Raw.includes(",") ? b64Raw.split(",").pop() || "" : b64Raw;
  if (!cleanB64) throw new Error("Missing audio payload.");
  const audioBuffer = Buffer.from(cleanB64, "base64");
  if (!audioBuffer.length) throw new Error("Decoded audio payload is empty.");
  if (audioBuffer.length > 60 * 1024 * 1024) {
    throw new Error("Uploaded audio exceeds the 60 MB limit.");
  }
  const sr = parseOptNum(body.sampleRate);
  const br = parseOptNum(body.bitrate);

  return {
    ownerId,
    sourceFileName: String(body.sourceFileName || "audio-track.mp3"),
    sourceMimeType: String(body.sourceMimeType || "audio/mpeg"),
    audioBuffer,
    engineModel: body.engineModel as VocalEngineModel | undefined,
    stems: body.stems as VocalStemOutputMode | undefined,
    sampleRate: sr === 24000 || sr === 44100 || sr === 48000 ? (sr as VocalSampleRate) : undefined,
    channelMode: body.channelMode as VocalChannelMode | undefined,
    debleed: parseOptBool(body.debleed),
    normalize: parseOptBool(body.normalize),
    keepBacking: parseOptBool(body.keepBacking),
    format: body.format as VocalOutputFormat | undefined,
    bitrate: br === 192 || br === 256 || br === 320 ? (br as VocalBitrate) : undefined,
    metadata: parseOptBool(body.metadata),
  };
}

async function handleVocalRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  auth: WorkerAuthContext,
): Promise<boolean> {
  const manager = getVocalManager();

  if (url.pathname === "/api/audio/vocal/status") {
    if (req.method === "GET") {
      const wake = url.searchParams.get("wake") === "1";
      const force = url.searchParams.get("force") === "1";
      const [status, storage] = await Promise.all([
        manager.getStatusSnapshot({ wakeIfDown: wake, force }),
        auth.isAuthenticated
          ? manager.getStorageStats(auth.ownerId)
          : Promise.resolve(manager.getCachedStorageStats(auth.ownerId)),
      ]);
      sendJson(res, 200, { status, storage });
      return true;
    }
    if (req.method === "POST") {
      if (!auth.isAuthenticated) {
        sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
        return true;
      }
      const [status, storage] = await Promise.all([
        manager.getStatusSnapshot({ wakeIfDown: true, force: true }),
        manager.getStorageStats(auth.ownerId),
      ]);
      sendJson(res, 200, { status, storage });
      return true;
    }
  }

  if (url.pathname === "/api/audio/vocal/jobs") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    if (req.method === "GET") {
      const [jobs, storage, status] = await Promise.all([
        manager.listJobsAsync(auth.ownerId),
        manager.getStorageStats(auth.ownerId),
        manager.getStatusSnapshot(),
      ]);
      sendJson(res, 200, { jobs, storage, status });
      return true;
    }
    if (req.method === "POST") {
      try {
        const input = await parseVocalJobPayload(req, url, auth.ownerId);
        const job = await manager.enqueueJob(input);
        sendJson(res, 202, { job });
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to enqueue vocal separation job.";
        sendJson(res, 400, { error: message });
      }
      return true;
    }
  }

  const jobMatch = url.pathname.match(/^\/api\/audio\/vocal\/jobs\/([^/]+)$/);
  if (jobMatch) {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    const id = decodeURIComponent(jobMatch[1]);
    if (req.method === "GET") {
      const job = await manager.getJobAsync(id, auth.ownerId);
      if (!job) {
        sendJson(res, 404, { error: "Vocal job not found or expired." });
        return true;
      }
      sendJson(res, 200, { job });
      return true;
    }
    if (req.method === "POST") {
      const job = await manager.retryJob(id, auth.ownerId);
      if (!job) {
        sendJson(res, 404, { error: "Source audio unavailable or job not found for retry." });
        return true;
      }
      sendJson(res, 202, { job });
      return true;
    }
    if (req.method === "DELETE") {
      const deleted = await manager.deleteJob(id, auth.ownerId);
      if (!deleted) {
        sendJson(res, 404, { error: "Cannot delete running or missing vocal separation job." });
        return true;
      }
      sendJson(res, 200, { deleted: true });
      return true;
    }
  }

  return false;
}

async function handleTtsRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  auth: WorkerAuthContext,
): Promise<boolean> {
  const pathname = url.pathname;
  const method = req.method || "GET";
  const manager = getTtsManager();

  if (pathname === "/api/audio/tts/status") {
    if (method === "GET") {
      const wake = url.searchParams.get("wake");
      const force = url.searchParams.get("force");
      const pool = await manager.getPoolStatus({
        wakeIfDown: auth.isAuthenticated && (wake === "1" || wake === "true"),
        force: auth.isAuthenticated && (force === "1" || force === "true"),
      });
      if (!auth.isAuthenticated) {
        sendJson(res, 200, { pool, jobs: [], storage: null, requiresAuth: true });
        return true;
      }
      const [storage, jobs] = await Promise.all([
        manager.getStorageStats(auth.ownerId),
        manager.listJobsAsync(auth.ownerId),
      ]);
      sendJson(res, 200, { pool, jobs, storage, requiresAuth: false });
      return true;
    }

    if (method === "POST") {
      if (!auth.isAuthenticated) {
        sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
        return true;
      }
      let studioId: string | null = null;
      try {
        const text = (await readTextBody(req, 1024 * 1024)).trim();
        if (text) {
          const body = JSON.parse(text) as { studioId?: unknown };
          if (typeof body.studioId === "string" && body.studioId.trim()) {
            studioId = body.studioId.trim();
          }
        }
      } catch {
        // Ignore malformed empty wake body
      }
      const pool = studioId
        ? await manager.restartStudio(studioId)
        : await manager.getPoolStatus({ wakeIfDown: true, force: true });
      const [storage, jobs] = await Promise.all([
        manager.getStorageStats(auth.ownerId),
        manager.listJobsAsync(auth.ownerId),
      ]);
      sendJson(res, 200, { pool, jobs, storage });
      return true;
    }
  }

  if (pathname === "/api/audio/tts/jobs") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }

    if (method === "GET") {
      const [jobs, pool, storage] = await Promise.all([
        manager.listJobsAsync(auth.ownerId),
        manager.getPoolStatus({ wakeIfDown: false }),
        manager.getStorageStats(auth.ownerId),
      ]);
      sendJson(res, 200, { jobs, pool, storage });
      return true;
    }

    if (method === "POST") {
      try {
        const body = await readJsonBody(req);
        const rawText = typeof body.text === "string" ? body.text.trim() : "";
        if (!rawText) {
          sendJson(res, 400, { error: "Please enter a script to synthesize." });
          return true;
        }
        if (rawText.length > TTS_MAX_CHARS) {
          sendJson(res, 400, { error: `Script exceeds ${TTS_MAX_CHARS.toLocaleString()} character limit.` });
          return true;
        }

        const voice = pickValid(body.voice, VOICES.map((v) => v.id) as VoiceId[], DEFAULT_TTS_SETTINGS.voice);
        const language = pickValid(body.language, TTS_LANGUAGES.map((l) => l.value) as TtsLanguage[], DEFAULT_TTS_SETTINGS.language);
        const style = pickValid(body.style, TTS_STYLES.map((s) => s.value) as TtsStyle[], DEFAULT_TTS_SETTINGS.style);
        const format = pickValid(body.format, ["mp3", "wav"] as TtsFormat[], DEFAULT_TTS_SETTINGS.format);
        const speedNum = typeof body.speed === "number" ? body.speed : DEFAULT_TTS_SETTINGS.speed;
        const pitchNum = typeof body.pitch === "number" ? body.pitch : DEFAULT_TTS_SETTINGS.pitch;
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
        const preferredStudio =
          typeof body.preferredStudio === "string" && body.preferredStudio.trim()
            ? body.preferredStudio.trim()
            : DEFAULT_TTS_SETTINGS.preferredStudio;

        let customVoice: TtsJobInput["customVoice"] = null;
        if (body.customVoice && typeof body.customVoice === "object") {
          const cv = body.customVoice as Record<string, unknown>;
          if (typeof cv.audioBase64 === "string" && cv.audioBase64.length > 0) {
            if (cv.audioBase64.length > 20 * 1024 * 1024) {
              sendJson(res, 400, { error: "Reference voice clip is too large (max ~14 MB)." });
              return true;
            }
            customVoice = {
              name: typeof cv.name === "string" && cv.name.trim() ? cv.name.trim().slice(0, 48) : "Custom voice",
              audioBase64: cv.audioBase64,
              text: typeof cv.text === "string" ? cv.text.trim().slice(0, 500) : undefined,
            };
          }
        }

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
          preferredStudio,
          ownerId: auth.ownerId,
          customVoice,
        });

        sendJson(res, 202, {
          job,
          pool: manager.getCachedPoolSnapshot(),
          storage: manager.getCachedStorageStats(auth.ownerId),
        });
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to queue voice generation.";
        sendJson(res, 500, { error: message });
        return true;
      }
    }
  }

  const audioMatch = /^\/api\/audio\/tts\/jobs\/([^/]+)\/audio$/.exec(pathname);
  if (audioMatch && method === "GET") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    const id = decodeURIComponent(audioMatch[1]);
    const download = url.searchParams.get("download") === "1";
    const preferSigned = url.searchParams.get("signed") === "1";
    const wantJson = url.searchParams.get("json") === "1";

    if (preferSigned) {
      const signedUrl = await manager.getSignedJobAudioUrl(id, {
        ownerId: auth.ownerId,
        download,
      });
      if (signedUrl) {
        if (wantJson) {
          sendJson(res, 200, { signedUrl });
        } else {
          sendRedirect(res, signedUrl);
        }
        return true;
      }
    }

    const asset = await manager.readJobAudio(id, auth.ownerId);
    if (!asset) {
      sendJson(res, 404, { error: "Audio file not ready, evicted, or expired." });
      return true;
    }

    const remainingSeconds = Math.max(0, Math.floor((asset.expiresAt - Date.now()) / 1000));
    const disposition = download ? "attachment" : "inline";
    sendFileBuffer(req, res, asset.buffer, {
      "Content-Type": asset.mimeType,
      "Content-Disposition": `${disposition}; filename="${asset.fileName}"`,
      "Cache-Control": `private, max-age=${remainingSeconds}`,
    });
    return true;
  }

  const jobMatch = /^\/api\/audio\/tts\/jobs\/([^/]+)$/.exec(pathname);
  if (jobMatch) {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    const id = decodeURIComponent(jobMatch[1]);

    if (method === "GET") {
      const job = await manager.getJobAsync(id, auth.ownerId);
      if (!job) {
        sendJson(res, 404, { error: "Generation job not found or expired." });
        return true;
      }
      sendJson(res, 200, {
        job,
        pool: manager.getCachedPoolSnapshot(),
        storage: manager.getCachedStorageStats(auth.ownerId),
      });
      return true;
    }

    if (method === "POST") {
      const job = await manager.retryJob(id, auth.ownerId);
      if (!job) {
        sendJson(res, 404, { error: "Generation job not found or expired." });
        return true;
      }
      sendJson(res, 200, {
        job,
        pool: manager.getCachedPoolSnapshot(),
        storage: manager.getCachedStorageStats(auth.ownerId),
      });
      return true;
    }

    if (method === "DELETE") {
      const deleted = await manager.deleteJob(id, auth.ownerId);
      if (!deleted) {
        sendJson(res, 400, { error: "Cannot delete an active job or unknown generation." });
        return true;
      }
      sendJson(res, 200, {
        deleted: true,
        pool: manager.getCachedPoolSnapshot(),
        storage: await manager.getStorageStats(auth.ownerId),
      });
      return true;
    }
  }

  return false;
}

async function handleDubRoutes(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  auth: WorkerAuthContext,
): Promise<boolean> {
  const pathname = url.pathname;
  const method = req.method || "GET";
  const ttsManager = getTtsManager();
  const dubManager = getVideoDubManager();

  if (pathname === "/api/video/dub/status") {
    if (method === "GET") {
      const wake = url.searchParams.get("wake");
      const force = url.searchParams.get("force");
      const pool = await ttsManager.getPoolStatus({
        wakeIfDown: auth.isAuthenticated && (wake === "1" || wake === "true"),
        force: auth.isAuthenticated && (force === "1" || force === "true"),
      });
      if (!auth.isAuthenticated) {
        sendJson(res, 200, { pool, jobs: [], storage: null, requiresAuth: true });
        return true;
      }
      const [jobs, storage] = await Promise.all([
        dubManager.listJobsAsync(auth.ownerId),
        ttsManager.getStorageStats(auth.ownerId),
      ]);
      sendJson(res, 200, { pool, jobs, storage, requiresAuth: false });
      return true;
    }

    if (method === "POST") {
      if (!auth.isAuthenticated) {
        sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
        return true;
      }
      const pool = await ttsManager.getPoolStatus({ wakeIfDown: true, force: true });
      sendJson(res, 200, { pool });
      return true;
    }
  }

  if (pathname === "/api/video/dub/transcribe" && method === "POST") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    try {
      const webReq = toWebRequest(req, url);
      const form = await webReq.formData();
      const audioField = form.get("audio");
      if (!(audioField instanceof Blob) || audioField.size === 0) {
        sendJson(res, 400, { error: "Extracted audio payload is required for Deepgram transcription." });
        return true;
      }
      if (audioField.size > 160 * 1024 * 1024) {
        sendJson(res, 400, { error: "Uploaded audio exceeds 160 MB limit." });
        return true;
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
      const rawTripOffset = form.get("tripOffsetSec");
      const tripOffsetSec =
        typeof rawTripOffset === "string" && Number.isFinite(Number(rawTripOffset))
          ? Math.max(0, Number(rawTripOffset))
          : 0;
      const skipVad = form.get("skipVad") === "true";
      const fileNameField = audioField instanceof File ? audioField.name : "extracted.wav";
      const extHint = fileNameField.split(".").pop()?.toLowerCase();

      const rawBuffer = Buffer.from(await audioField.arrayBuffer());
      const prepared = await prepareAudioForDeepgramAndVad(
        rawBuffer,
        audioField.type || "audio/wav",
        extHint,
      );

      if (prepared.durationSeconds + tripOffsetSec > MAX_DUB_DURATION_SEC + 15) {
        sendJson(res, 400, { error: "Media duration exceeds the maximum 2-hour (120 minute) limit." });
        return true;
      }

      const dg = await transcribeAudioWithDeepgram({
        audioBuffer: prepared.deepgramPayload,
        mimeType: prepared.deepgramMimeType,
        sourceLanguage,
        durationSeconds: prepared.durationSeconds,
      });

      const durationSeconds = Math.max(prepared.durationSeconds || 0, dg.durationSeconds || 0);
      if (durationSeconds + tripOffsetSec > MAX_DUB_DURATION_SEC + 15) {
        sendJson(res, 400, { error: "Media duration exceeds the maximum 2-hour (120 minute) limit." });
        return true;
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
            })
          : {
              detectedLanguage: dg.detectedLanguage,
              segments: [],
              modelUsed: dg.modelUsed,
            };

      sendJson(res, 200, {
        ok: true,
        ownerId: auth.ownerId,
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
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Deepgram transcription failed.";
      sendJson(res, 500, { error: message });
      return true;
    }
  }

  if (pathname === "/api/video/dub/translate" && method === "POST") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const rawSegs = Array.isArray(body.segments) ? body.segments : [];
      if (rawSegs.length === 0 || rawSegs.length > 300) {
        sendJson(res, 400, { error: "Provide between 1 and 300 timestamped segments to translate." });
        return true;
      }

      const segments: DubSegment[] = parseDubSegmentsArray(rawSegs).filter((s) => s.sourceText.length > 0);

      if (segments.length === 0) {
        sendJson(res, 400, { error: "No dialogue text present to translate." });
        return true;
      }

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

      const result = await translateDubSegments({
        segments,
        sourceLanguage: sourceCode,
        targetLanguage: targetCode,
        tone,
      });

      sendJson(res, 200, {
        ok: true,
        ownerId: auth.ownerId,
        detectedLanguage: result.detectedLanguage,
        segments: result.segments,
        modelUsed: result.modelUsed,
      });
      return true;
    } catch (err) {
      const message = err instanceof Error ? err.message : "Translation failed";
      sendJson(res, 500, { error: message });
      return true;
    }
  }

  if (pathname === "/api/video/dub/jobs") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }

    if (method === "GET") {
      const [jobs, pool, storage] = await Promise.all([
        dubManager.listJobsAsync(auth.ownerId),
        ttsManager.getPoolStatus({ wakeIfDown: false }),
        ttsManager.getStorageStats(auth.ownerId),
      ]);
      sendJson(res, 200, { jobs, pool, storage });
      return true;
    }

    if (method === "POST") {
      try {
        const contentType = headerStr(req, "content-type");
        let body: Record<string, unknown> = {};
        let sourceAudioBuffer: Buffer | null = null;
        let sourceAudioMimeType = "audio/wav";
        let sourceAudioExt = "wav";

        if (contentType.includes("multipart/form-data")) {
          const webReq = toWebRequest(req, url);
          const form = await webReq.formData();
          const metaRaw = form.get("payload");
          if (typeof metaRaw === "string" && metaRaw.trim()) {
            body = JSON.parse(metaRaw) as Record<string, unknown>;
          }
          const audioBlob = form.get("sourceAudio");
          if (audioBlob instanceof Blob && audioBlob.size > 0) {
            if (audioBlob.size > 160 * 1024 * 1024) {
              sendJson(res, 400, { error: "Extracted audio exceeds 160 MB limit." });
              return true;
            }
            sourceAudioBuffer = Buffer.from(await audioBlob.arrayBuffer());
            sourceAudioMimeType = audioBlob.type || "audio/wav";
            if (audioBlob instanceof File && audioBlob.name.includes(".")) {
              sourceAudioExt = audioBlob.name.split(".").pop()?.toLowerCase() || "wav";
            }
          }
        } else {
          body = await readJsonBody(req);
        }

        const rawSegs = Array.isArray(body.segments) ? body.segments : [];
        if (rawSegs.length > 1800) {
          sendJson(res, 400, { error: "Maximum 1,800 segments per dubbing job." });
          return true;
        }

        const segments = parseDubSegmentsArray(rawSegs);
        if (segments.length === 0 && !sourceAudioBuffer) {
          sendJson(res, 400, { error: "Provide transcribed segments or extracted source audio." });
          return true;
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
          for (const code of body.targetLanguages) {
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
          sendJson(res, 400, { error: `Pick up to ${MAX_DUB_LANGUAGES_PER_RUN} languages at once.` });
          return true;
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
            if (cv.audioBase64.length > 25 * 1024 * 1024) {
              sendJson(res, 400, { error: "Speaker voice sample is too large (max ~18 MB)." });
              return true;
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
            const speaker = typeof item.speaker === "number" && Number.isFinite(item.speaker) ? Math.max(0, Math.floor(item.speaker)) : speakerVoices.length;
            const source = item.source === "studio" || item.source === "custom" ? item.source : "auto";
            const audioBase64 = typeof item.audioBase64 === "string" ? item.audioBase64 : "";
            bytes += audioBase64.length;
            const voiceId =
              typeof item.voiceId === "string" && allowedVoices.includes(item.voiceId) ? (item.voiceId as VoiceId) : undefined;
            if (source === "studio" && !voiceId) continue;
            if (source === "custom" && !audioBase64) continue;
            speakerVoices.push({
              speaker,
              source,
              voiceId,
              audioBase64: source === "custom" ? audioBase64 : undefined,
              text: typeof item.text === "string" ? item.text.trim().slice(0, 800) : "",
              name: typeof item.name === "string" ? item.name.trim().slice(0, 60) : undefined,
            });
          }
          if (bytes > 40 * 1024 * 1024) {
            sendJson(res, 400, { error: "The speaker voice samples are too large together. Use shorter samples." });
            return true;
          }
          if (speakerVoices.length === 0) speakerVoices = null;
        }
        const castNeedsAudio = speakerVoices ? speakerVoices.some((v) => v.source === "auto") : false;
        if (speakerVoices && castNeedsAudio && !sourceAudioBuffer) {
          sendJson(res, 400, { error: "Cloning a speaker's own voice needs the file's audio. Try again." });
          return true;
        }

        if (!speakerVoices && voiceMode === "clone" && !customVoice && !sourceAudioBuffer) {
          sendJson(res, 400, {
            error: "A clean speech sample is needed for voice cloning. Choose a preset voice or re-extract audio.",
          });
          return true;
        }

        const durationSeconds =
          typeof body.durationSeconds === "number" && Number.isFinite(body.durationSeconds)
            ? Math.min(MAX_DUB_DURATION_SEC, Math.max(1, body.durationSeconds))
            : segments.length > 0
              ? Math.min(MAX_DUB_DURATION_SEC, Math.max(...segments.map((s) => s.endSec), 5))
              : 30;

        if (typeof body.durationSeconds === "number" && body.durationSeconds > MAX_DUB_DURATION_SEC + 5) {
          sendJson(res, 400, { error: "Maximum supported duration is 2 hours (120 minutes)." });
          return true;
        }

        const backgroundLevel =
          typeof body.backgroundLevel === "number" && Number.isFinite(body.backgroundLevel)
            ? Math.max(0.05, Math.min(0.85, body.backgroundLevel))
            : 0.55;
        const vadReferenceInfo =
          body.vadReferenceInfo && typeof body.vadReferenceInfo === "object"
            ? (body.vadReferenceInfo as VadReferenceInfo)
            : null;

        const jobs = await dubManager.enqueueJobs({
          ownerId: auth.ownerId,
          sourceVideoName:
            typeof body.sourceVideoName === "string" && body.sourceVideoName.trim()
              ? body.sourceVideoName.trim().slice(0, 120)
              : "media.mp4",
          mediaKind: body.mediaKind === "audio" ? "audio" : "video",
          durationSeconds,
          sourceLanguage,
          targetLanguage,
          voiceMode,
          cloneSource,
          voiceId,
          customVoice,
          speakerVoices,
          tone,
          keepBackground: body.keepBackground !== false,
          backgroundLevel,
          syncToTimeline: body.syncToTimeline !== false,
          preferredStudio:
            typeof body.preferredStudio === "string" && body.preferredStudio.trim()
              ? body.preferredStudio.trim()
              : "auto",
          segments,
          skipTranslation: body.skipTranslation === true,
          vadReferenceInfo,
          modelUsed: typeof body.modelUsed === "string" ? body.modelUsed : null,
          sourceAudioBuffer,
          sourceAudioMimeType,
          sourceAudioExt,
        }, targetLanguages);

        sendJson(res, 202, { job: jobs[0], jobs });
        return true;
      } catch (err) {
        const message = err instanceof Error ? err.message : "Failed to queue video dubbing job";
        sendJson(res, 400, { error: message });
        return true;
      }
    }
  }

  // Change the words of some lines of a finished dub and voice just those lines again.
  const dubLinesMatch = /^\/api\/video\/dub\/jobs\/([^/]+)\/lines$/.exec(pathname);
  if (dubLinesMatch && method === "POST") {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    try {
      const body = await readJsonBody(req);
      const edits = (Array.isArray(body.edits) ? body.edits : [])
        .filter(
          (e: unknown): e is { id: string; translatedText: string } =>
            Boolean(e) &&
            typeof (e as { id?: unknown }).id === "string" &&
            typeof (e as { translatedText?: unknown }).translatedText === "string",
        )
        .slice(0, 200);
      const result = await dubManager.reviseLines({
        jobId: decodeURIComponent(dubLinesMatch[1]),
        ownerId: auth.ownerId,
        edits,
      });
      if ("error" in result) {
        sendJson(res, result.status, { error: result.error });
        return true;
      }
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 400, { error: err instanceof Error ? err.message : "Could not change the lines." });
    }
    return true;
  }

  const dubJobMatch = /^\/api\/video\/dub\/jobs\/([^/]+)$/.exec(pathname);
  if (dubJobMatch) {
    if (!auth.isAuthenticated) {
      sendJson(res, 401, { error: "Sign in to access this studio feature.", code: "AUTH_REQUIRED" });
      return true;
    }
    const id = decodeURIComponent(dubJobMatch[1]);

    if (method === "GET") {
      const job = await dubManager.getJobAsync(id, auth.ownerId);
      if (!job) {
        sendJson(res, 404, { error: "Dubbing job not found or expired." });
        return true;
      }
      sendJson(res, 200, { job });
      return true;
    }

    if (method === "DELETE") {
      const ok = await dubManager.deleteJob(id, auth.ownerId);
      if (!ok) {
        sendJson(res, 404, { error: "Dubbing job not found." });
        return true;
      }
      sendJson(res, 200, { ok: true });
      return true;
    }

    if (method === "POST") {
      try {
        const webReq = toWebRequest(req, url);
        const form = await webReq.formData();
        const entry = form.get("file");
        if (!(entry instanceof Blob)) {
          sendJson(res, 400, { error: "Missing video file payload." });
          return true;
        }
        if (entry.size <= 0 || entry.size > 45 * 1024 * 1024) {
          sendJson(res, 400, {
            error: "Cloud vault MP4 archive accepts files up to 45 MB (larger MP4s download directly from browser).",
          });
          return true;
        }
        const buffer = Buffer.from(await entry.arrayBuffer());
        const nameRaw = form.get("fileName");
        const fileName =
          typeof nameRaw === "string" && nameRaw.trim() ? nameRaw.trim().slice(0, 120) : `dubbed-${id}.mp4`;

        const updated = await dubManager.attachMuxedVideo({
          jobId: id,
          ownerId: auth.ownerId,
          videoBuffer: buffer,
          fileName,
          mimeType: entry.type || "video/mp4",
        });

        if (!updated) {
          sendJson(res, 404, { error: "Dubbing job not found for your account." });
          return true;
        }
        sendJson(res, 200, { job: updated });
        return true;
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Could not attach dubbed video";
        sendJson(res, 400, { error: msg });
        return true;
      }
    }
  }

  return false;
}

const server = http.createServer(async (req, res) => {
  req.setTimeout(0);

  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }

  const host = req.headers.host || `127.0.0.1:${PORT}`;
  const url = new URL(req.url || "/", `http://${host}`);

  if (url.pathname === "/" || url.pathname === "/health" || url.pathname === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      service: "frebies-hf-worker",
      revision: "1.0.0",
      uptimeSeconds: Math.round(process.uptime()),
    });
    return;
  }

  if (url.pathname === "/api/session" && req.method === "POST") {
    await handleSessionRoute(req, res).catch((err) => {
      console.error("[hf-worker] session error:", err);
      if (!res.headersSent) sendJson(res, 500, { error: "Could not start a session." });
    });
    return;
  }

  const auth = authenticateRequest(req, url);
  if (!auth.authorized) {
    sendJson(res, 401, { error: "Unauthorized worker access." });
    return;
  }

  await requestContext.run({ ownerId: auth.ownerId, base: publicBase(req) }, async () => {
  try {
    if (url.pathname.startsWith("/api/generations/")) {
      const handled = await handleGenerationFileRoute(req, res, url, auth);
      if (handled) return;
    }
    if (url.pathname.startsWith("/api/image/upscale/")) {
      const handled = await handleUpscaleRoutes(req, res, url, auth);
      if (handled) return;
    }
    if (url.pathname.startsWith("/api/audio/vocal/")) {
      const handled = await handleVocalRoutes(req, res, url, auth);
      if (handled) return;
    }
    if (url.pathname.startsWith("/api/audio/tts/")) {
      const handled = await handleTtsRoutes(req, res, url, auth);
      if (handled) return;
    }
    if (url.pathname.startsWith("/api/video/dub/")) {
      const handled = await handleDubRoutes(req, res, url, auth);
      if (handled) return;
    }
    if (url.pathname === "/api/audio/stt" && req.method === "POST") {
      const result = await transcribeSpeechForm(await toWebRequest(req, url).formData());
      sendJson(res, result.status, result.body);
      return;
    }
    sendJson(res, 404, { error: "Worker route not found." });
  } catch (err) {
    console.error("[hf-worker] unhandled error:", err);
    if (!res.headersSent) {
      const message = err instanceof Error ? err.message : "Internal worker error";
      sendJson(res, 500, { error: message });
    }
  }
  });
});

server.requestTimeout = 0;
server.headersTimeout = 120_000;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`[frebies-hf-worker] listening on http://0.0.0.0:${PORT}`);
});
