/**
 * HTTP helpers for the media worker:
 * - request bodies read under a per-route byte limit (checked against Content-Length first, then while the
 *   bytes stream in), turned into JSON or FormData only after they are complete;
 * - safe headers for stored files, which are user uploads and must never render as a page;
 * - replay of job-creating requests that carry an Idempotency-Key.
 */
import type { IncomingMessage } from "node:http";
import { ClientError, badRequest, tooLarge } from "@/lib/security/errors";

export const KB = 1024;
export const MB = 1024 * KB;

/** Bodies over this size count as large uploads; the worker lets only a few of them in at once. */
export const LARGE_BODY_BYTES = 10 * MB;

export interface BodyLimit {
  /** Largest body this route accepts, in bytes. */
  maxBytes: number;
  /** Plain message for the 413 answer. */
  message?: string;
  /** Called once as soon as the body is known to be over LARGE_BODY_BYTES. Throw to refuse it. */
  onLarge?: () => void;
}

/** An upload that sends nothing for this long is dropped with a 408, so a stalled one can't keep its place. */
const UPLOAD_STALL_MS = 30_000;
/**
 * A large upload must average at least this after its first 30 seconds, or it is dropped with a 408: a
 * trickle would otherwise hold one of the few large-upload places for the whole request timeout.
 */
const LARGE_UPLOAD_MIN_BYTES_PER_SEC = 32 * KB;
const UPLOAD_GRACE_MS = 30_000;

const tooSlowError = (): ClientError =>
  new ClientError(408, "UPLOAD_TOO_SLOW", "The upload is too slow. Check your connection and try again.");

const sizeLabel = (bytes: number): string =>
  bytes >= MB ? `${Math.round(bytes / MB)} MB` : `${Math.max(1, Math.round(bytes / KB))} KB`;

const tooLargeError = (limit: BodyLimit): ClientError =>
  tooLarge(limit.message || `This request is too large. The limit is ${sizeLabel(limit.maxBytes)}.`, {
    maxBytes: limit.maxBytes,
  });

/** The Content-Length the client declared, or null when it sent none (a chunked body). */
export function declaredLength(req: IncomingMessage): number | null {
  const raw = req.headers["content-length"];
  if (raw === undefined) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** True when the request still has body bytes nobody has read (the connection should not be reused). */
export function hasUnreadBody(req: IncomingMessage): boolean {
  if (req.complete || req.readableEnded) return false;
  const length = declaredLength(req);
  return length === null ? req.headers["transfer-encoding"] !== undefined : length > 0;
}

/** Throws 413 right away when the declared size is over the limit, before any byte is read. */
export function rejectDeclaredTooLarge(req: IncomingMessage, limit: BodyLimit): void {
  const length = declaredLength(req);
  if (length !== null && length > limit.maxBytes) throw tooLargeError(limit);
}

/**
 * Reads the whole body as chunks, never holding more than `limit.maxBytes`. Past the limit it stops
 * reading and throws 413; the answer then closes the connection, which drops the rest of the upload.
 * A body that stalls for 30 s, or a large one that trickles in, is dropped the same way with a 408.
 */
function collectBody(req: IncomingMessage, limit: BodyLimit, keep = true): Promise<Buffer[]> {
  rejectDeclaredTooLarge(req, limit);
  let largeSeen = false;
  const noteSize = (size: number) => {
    if (!largeSeen && size > LARGE_BODY_BYTES) {
      largeSeen = true;
      limit.onLarge?.();
    }
  };
  noteSize(declaredLength(req) ?? 0);
  if (req.readableEnded) return Promise.resolve([]);

  return new Promise<Buffer[]>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const startedAt = Date.now();
    let lastDataAt = startedAt;

    const watch = setInterval(() => {
      const now = Date.now();
      const slowLarge =
        largeSeen &&
        now - startedAt > UPLOAD_GRACE_MS &&
        size < ((now - startedAt - UPLOAD_GRACE_MS) / 1000) * LARGE_UPLOAD_MIN_BYTES_PER_SEC;
      if (now - lastDataAt > UPLOAD_STALL_MS || slowLarge) fail(tooSlowError());
    }, 5_000);
    watch.unref?.();

    const cleanup = () => {
      clearInterval(watch);
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("close", onClose);
    };
    const fail = (err: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      chunks.length = 0;
      req.pause();
      reject(err);
    };
    const onData = (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      lastDataAt = Date.now();
      size += buf.length;
      if (size > limit.maxBytes) {
        fail(tooLargeError(limit));
        return;
      }
      try {
        noteSize(size);
      } catch (err) {
        fail(err);
        return;
      }
      if (keep) chunks.push(buf);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(chunks);
    };
    const interrupted = () => new ClientError(400, "UPLOAD_INTERRUPTED", "The upload was interrupted. Try again.");
    const onError = () => fail(interrupted());
    const onClose = () => fail(interrupted());

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("close", onClose);
  });
}

/** The whole body as one Buffer, within the limit. */
export async function readBody(req: IncomingMessage, limit: BodyLimit): Promise<Buffer> {
  const chunks = await collectBody(req, limit);
  return chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
}

/**
 * Reads the rest of the body and throws it away, under the same limits as readBody (size, stalls, the
 * large-upload places). For a request refused before its upload was read: a browser that is still sending
 * often gets an answer sent mid-upload as a dropped connection, so the answer goes out once the upload is in.
 */
export async function discardBody(req: IncomingMessage, limit: BodyLimit): Promise<void> {
  await collectBody(req, limit, false);
}

/** Parses text that must hold a JSON object; anything else is a 400 with `message`. */
export function parseJsonObject(text: string, message = "The request body must be a JSON object."): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw badRequest(message, "BAD_JSON");
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw badRequest(message, "BAD_JSON");
  return value as Record<string, unknown>;
}

/** A JSON object body within the limit. An empty body counts as `{}`. */
export async function readJsonObject(req: IncomingMessage, limit: BodyLimit): Promise<Record<string, unknown>> {
  const text = (await readBody(req, limit)).toString("utf8").trim();
  if (!text) return {};
  return parseJsonObject(text);
}

export function isMultipart(req: IncomingMessage): boolean {
  return /^multipart\/form-data\s*;/i.test(String(req.headers["content-type"] || ""));
}

/** Hands the collected chunks to the FormData parser one by one, letting go of each as it is taken. */
function streamOfChunks(chunks: Buffer[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      const chunk = chunks[index];
      chunks[index] = EMPTY;
      index += 1;
      controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
    },
  });
}
const EMPTY = Buffer.alloc(0);

/** A multipart/form-data body within the limit, parsed only after all of it has arrived. */
export async function readFormData(req: IncomingMessage, limit: BodyLimit): Promise<FormData> {
  const contentType = String(req.headers["content-type"] || "");
  if (!isMultipart(req) || !/boundary=/i.test(contentType)) {
    throw badRequest("Send the file as multipart/form-data.", "BAD_UPLOAD");
  }
  const chunks = await collectBody(req, limit);
  try {
    const request = new Request("http://worker.local/upload", {
      method: "POST",
      headers: { "content-type": contentType },
      body: streamOfChunks(chunks),
      duplex: "half",
    } as RequestInit);
    return await request.formData();
  } catch {
    throw badRequest("The upload could not be read. Try again.", "BAD_UPLOAD");
  }
}

// ---------------------------------------------------------------------------------------------------------
// Stored files
// ---------------------------------------------------------------------------------------------------------

/** Types a stored file may be served as. Anything else is sent as a download of application/octet-stream. */
const SERVABLE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
  "image/bmp",
  "image/tiff",
  "image/heic",
  "image/heif",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "audio/mpeg",
  "audio/wav",
  "audio/x-wav",
  "audio/wave",
  "audio/vnd.wave",
  "audio/flac",
  "audio/x-flac",
  "audio/ogg",
  "audio/opus",
  "audio/aac",
  "audio/x-aac",
  "audio/mp4",
  "audio/x-m4a",
  "audio/webm",
  "audio/aiff",
  "audio/x-aiff",
  "audio/3gpp",
  "video/mp4",
  "video/webm",
  "video/ogg",
  "video/quicktime",
  "video/x-matroska",
  "video/x-m4v",
  "video/3gpp",
  "video/mpeg",
  "application/json",
  "application/zip",
]);

const TYPE_ALIASES: Record<string, string> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "audio/mp3": "audio/mpeg",
  "audio/x-mp3": "audio/mpeg",
  "audio/mpeg3": "audio/mpeg",
  "audio/m4a": "audio/mp4",
  "application/x-zip-compressed": "application/zip",
  "application/x-zip": "application/zip",
};

const SUBTITLE_TYPES = new Set(["text/vtt", "text/srt", "text/x-srt", "application/x-subrip"]);

/** `inline` or `attachment` with an ASCII file name plus the exact UTF-8 one (RFC 6266). */
export function contentDisposition(kind: "inline" | "attachment", fileName: string): string {
  const clean = fileName.replace(/[\u0000-\u001f\u007f"\\/]/g, "").trim().slice(0, 150) || "file";
  const ascii = clean.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(clean).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

/**
 * Headers for sending stored bytes. Only types on the allowlist go out as themselves (subtitles as plain
 * text); everything else, HTML and SVG included, becomes an application/octet-stream download. The
 * sandbox CSP stops anything that still gets opened from running script on this worker's origin.
 */
export function fileResponseHeaders(opts: {
  mimeType: string | null | undefined;
  fileName: string | null | undefined;
  download?: boolean;
}): Record<string, string> {
  const fileName = String(opts.fileName || "file");
  const base = String(opts.mimeType || "")
    .split(";")[0]
    .trim()
    .toLowerCase();
  const normalized = TYPE_ALIASES[base] ?? base;
  let contentType: string | null = SERVABLE_TYPES.has(normalized) ? normalized : null;
  if (
    !contentType &&
    (SUBTITLE_TYPES.has(normalized) ||
      (/\.(srt|vtt)$/i.test(fileName) && (!normalized || normalized === "text/plain" || normalized === "application/octet-stream")))
  ) {
    contentType = "text/plain; charset=utf-8";
  }
  const inline = Boolean(contentType) && !opts.download;
  return {
    "Content-Type": contentType ?? "application/octet-stream",
    "Content-Disposition": contentDisposition(inline ? "inline" : "attachment", fileName),
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "X-Content-Type-Options": "nosniff",
  };
}

// ---------------------------------------------------------------------------------------------------------
// Idempotency
// ---------------------------------------------------------------------------------------------------------

const IDEMPOTENCY_KEY = /^[A-Za-z0-9_-]{8,80}$/;

/** The request's Idempotency-Key, null when it sent none, or a 400 when it is malformed. */
export function readIdempotencyKey(req: IncomingMessage): string | null {
  const raw = req.headers["idempotency-key"];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim() ?? "";
  if (!value) return null;
  if (!IDEMPOTENCY_KEY.test(value)) {
    throw badRequest("Idempotency-Key must be 8 to 80 letters, digits, - or _.", "BAD_IDEMPOTENCY_KEY");
  }
  return value;
}

type PendingEntry = { state: "pending"; at: number };
type DoneEntry = { state: "done"; at: number; status: number; body: string; size: number };

export type IdempotencyBegin =
  | { kind: "new" }
  | { kind: "pending" }
  | { kind: "done"; status: number; body: string };

export interface IdempotencyStoreOptions {
  /** How long a finished answer is kept. */
  ttlMs: number;
  /** A request still marked running after this long is treated as abandoned. */
  pendingTtlMs: number;
  maxEntries: number;
  /** Total size of kept answers (characters of JSON). */
  maxBytes: number;
  /** Answers bigger than this are not kept; a repeat then runs again. */
  maxEntryBytes: number;
}

/**
 * Remembers the first successful answer to each (owner, route, key) so a repeat gets that answer back
 * instead of starting a second job. Kept in memory with a size cap; the oldest answers go first.
 */
export class IdempotencyStore {
  private readonly entries = new Map<string, PendingEntry | DoneEntry>();
  private bytes = 0;
  private lastSweep = 0;

  constructor(
    private readonly opts: IdempotencyStoreOptions = {
      ttlMs: 24 * 60 * 60 * 1000,
      pendingTtlMs: 30 * 60 * 1000,
      maxEntries: 5000,
      maxBytes: 64 * MB,
      maxEntryBytes: 2 * MB,
    },
  ) {}

  private expired(entry: PendingEntry | DoneEntry, now: number): boolean {
    return now - entry.at > (entry.state === "pending" ? this.opts.pendingTtlMs : this.opts.ttlMs);
  }

  private remove(scope: string): void {
    const entry = this.entries.get(scope);
    if (!entry) return;
    if (entry.state === "done") this.bytes -= entry.size;
    this.entries.delete(scope);
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [scope, entry] of this.entries) if (this.expired(entry, now)) this.remove(scope);
  }

  /** Keeps the store under its caps by dropping the oldest finished answers (never running ones). */
  private trim(): void {
    if (this.entries.size <= this.opts.maxEntries && this.bytes <= this.opts.maxBytes) return;
    for (const [scope, entry] of this.entries) {
      if (this.entries.size <= this.opts.maxEntries && this.bytes <= this.opts.maxBytes) break;
      if (entry.state === "done") this.remove(scope);
    }
  }

  /** Marks `scope` as running, or says it already ran (with its answer) or is still running. */
  begin(scope: string, now = Date.now()): IdempotencyBegin {
    this.sweep(now);
    const entry = this.entries.get(scope);
    if (entry && !this.expired(entry, now)) {
      return entry.state === "done" ? { kind: "done", status: entry.status, body: entry.body } : { kind: "pending" };
    }
    this.remove(scope);
    this.entries.set(scope, { state: "pending", at: now });
    this.trim();
    return { kind: "new" };
  }

  /** Keeps the answer of a request that finished well. */
  complete(scope: string, status: number, body: string, now = Date.now()): void {
    const entry = this.entries.get(scope);
    if (!entry || entry.state !== "pending") return;
    this.remove(scope);
    if (body.length > this.opts.maxEntryBytes) return;
    this.entries.set(scope, { state: "done", at: now, status, body, size: body.length });
    this.bytes += body.length;
    this.trim();
  }

  /** Forgets a request that failed, so the same key can be tried again. */
  abandon(scope: string): void {
    if (this.entries.get(scope)?.state === "pending") this.remove(scope);
  }
}
