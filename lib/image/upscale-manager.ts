import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  ALL_UPSCALE_MODELS,
  DEFAULT_UPSCALE_SETTINGS,
  getUpscaleModelMeta,
  UPSCALE_MAX_FILE_BYTES,
  UPSCALE_MAX_INPUT_LONG_EDGE,
  UPSCALE_MAX_INPUT_PIXELS,
  UPSCALE_PROFILES,
  upscaleTarget,
  validateUpscaleRequest,
  type UpscaleContentProfile,
  type UpscaleEngineModel,
  type UpscaleFactor,
  type UpscaleFormat,
  type UpscaleJobSnapshot,
  type UpscaleJobStatus,
  type UpscaleTargetPreset,
  type UpscaleTier,
} from "@/components/tool/upscaler/model";
import { resolveFfmpegPath } from "@/lib/audio/wav-utils";
import { settleStoppedRun, type JobCharge, type JobCredits } from "@/lib/billing/worker-billing";
import {
  buildGpuStudioAuthHeaders,
  ensureGpuStudioReady,
  getGpuStudioBaseUrl,
  getGpuStudioQueueDepth,
  getGpuStudioStatus,
  toPublicGpuStudioStatus,
  withGpuStudioLock,
  type GpuStudioStatusSnapshot,
} from "@/lib/gpu/upscaler-vocal-studio";
import { probeMediaBuffer, probeMediaFile, runMediaTool, safeInputArgs } from "@/lib/media/probe";
import {
  badRequest,
  ClientError,
  isClientError,
  rateLimited,
  tooLarge,
  unavailable,
  unsupportedMedia,
} from "@/lib/security/errors";
import {
  getGenerationStore,
  type GenerationStorageStats,
  type StorageProviderKind,
} from "@/lib/storage/generation-store";
import { isOwnStorageUrl } from "@/lib/storage/r2-client";
import { DEFAULT_GENERATION_TTL_MS } from "@/lib/storage/retention";

export const UPSCALE_TOOL_SLUG = "image/upscaler";
export const UPSCALE_SOURCE_TOOL_SLUG = "image/upscaler-source";
const UPSCALE_MANAGER_REVISION = 4;

/** Active (queued or running) jobs one owner may have at once. */
const MAX_ACTIVE_JOBS_PER_OWNER = 3;
/** Jobs waiting to start across everyone. */
const MAX_QUEUED_JOBS = 50;
/** Server-side pixel caps, on top of validateUpscaleRequest (which is stricter for most inputs). */
const SERVER_MAX_INPUT_PIXELS = 40_000_000;
const SERVER_MAX_OUTPUT_PIXELS_FAST = 64_000_000;
const SERVER_MAX_OUTPUT_PIXELS_BEST = 4096 * 4096; // ~16.7 MP, 4K
const PROBE_TIMEOUT_MS = 15_000;
const GENERIC_JOB_ERROR = "Upscaling failed. Please try again.";
const CANCELED_JOB_ERROR = "Canceled.";
/** Rough seconds per job once the GPU is warm, and the cold-start allowance, for queue estimates. */
const EST_SECONDS_PER_JOB = 10;
const EST_COLD_START_SEC = 120;

const UPSCALE_TIERS: readonly UpscaleTier[] = ["free", "pro"];
const UPSCALE_TARGET_PRESET_IDS: readonly UpscaleTargetPreset[] = ["exact", "1080p", "2k", "4k"];
const UPSCALE_FORMAT_IDS: readonly UpscaleFormat[] = ["png", "jpg", "webp"];

class JobCanceledError extends Error {
  constructor() {
    super(CANCELED_JOB_ERROR);
    this.name = "JobCanceledError";
  }
}

/** Picks a known value, uses the fallback when the field is missing, and rejects anything else. */
function pickEnum<T extends string | number>(value: unknown, allowed: readonly T[], fallback: T, field: string): T {
  if (value === undefined || value === null || value === "") return fallback;
  if ((allowed as readonly unknown[]).includes(value)) return value as T;
  throw badRequest(`Unknown ${field} setting.`, "BAD_SETTING", { field });
}

function pickBoolean(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1" || value === 1) return true;
  if (value === "false" || value === "0" || value === 0) return false;
  throw badRequest(`Unknown ${field} setting.`, "BAD_SETTING", { field });
}

function pickNumber(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.round(n)));
}

/** Message safe to keep on a job: ClientError text as is, anything else becomes the generic line. */
function publicJobError(err: unknown): string {
  if (err instanceof JobCanceledError) return CANCELED_JOB_ERROR;
  if (isClientError(err)) return err.message;
  return GENERIC_JOB_ERROR;
}

/** Older saved errors could hold hosts, paths or upstream text; show those as the generic line. */
function sanitizeStoredJobError(text: string | null | undefined): string | null {
  if (!text) return text ?? null;
  return /https?:|\/\/|\b[\w-]+\.(ai|com|dev|net|io|fun|cn)\b|[A-Za-z]:\\|\/(tmp|app|usr|home|var)\/|ffmpeg|stderr|HTTP \d{3}|\bGPU\b.*\berror\b/i.test(
    text,
  )
    ? GENERIC_JOB_ERROR
    : text;
}

const IMAGE_MIME_BY_DEMUXER: Record<string, string> = {
  png_pipe: "image/png",
  apng: "image/png",
  jpeg_pipe: "image/jpeg",
  jpegls_pipe: "image/jpeg",
  webp_pipe: "image/webp",
  gif: "image/gif",
  gif_pipe: "image/gif",
  bmp_pipe: "image/bmp",
  tiff_pipe: "image/tiff",
};

function imageMimeFromProbe(demuxer: string, buf: Buffer): string {
  const direct = IMAGE_MIME_BY_DEMUXER[demuxer];
  if (direct) return direct;
  // HEIF stills (AVIF, HEIC) come through the mp4 demuxer; their brand says which.
  if (buf.length >= 12 && buf.toString("ascii", 4, 8) === "ftyp") {
    const brand = buf.toString("ascii", 8, 12).toLowerCase();
    if (brand === "avif" || brand === "avis") return "image/avif";
    return "image/heic";
  }
  return "application/octet-stream";
}

/** A job as the worker sends it: the snapshot, plus its credits while this process knows them. */
export type UpscaleJobView = UpscaleJobSnapshot & { credits?: JobCredits };

/** Optional hooks of one upscale job's creation (new jobs and retries). */
export type UpscaleJobHooks = {
  /**
   * Called once the image is measured and every check has passed, before anything is stored or queued, with
   * the job's id and the output it will make (after any size-limit clamp). Returns the run's credits (the
   * worker reserves them here); throw to refuse the job.
   */
  onMeasured?: (measured: {
    jobId: string;
    mode: "fast" | "best";
    outWidth: number;
    outHeight: number;
  }) => Promise<JobCharge | null> | JobCharge | null;
};

export type CreateUpscaleJobInput = {
  ownerId: string;
  sourceFileName: string;
  /** Ignored: the stored type comes from the measured image. */
  sourceMimeType: string;
  imageBuffer: Buffer;
  /** Ignored: the server measures the real size. Kept so callers keep compiling. */
  originalWidth?: number;
  /** Ignored: the server measures the real size. Kept so callers keep compiling. */
  originalHeight?: number;
  tier?: UpscaleTier;
  engineModel?: UpscaleEngineModel;
  profile?: UpscaleContentProfile;
  factor?: UpscaleFactor;
  targetPreset?: UpscaleTargetPreset;
  face?: boolean;
  denoise?: number;
  sharpen?: number;
  colorFix?: boolean;
  format?: UpscaleFormat;
  quality?: number;
  transparency?: boolean;
  backgroundColor?: string;
  metadata?: boolean;
};

type NormalizedUpscaleInput = {
  ownerId: string;
  sourceFileName: string;
  sourceMimeType: string;
  originalWidth: number;
  originalHeight: number;
  tier: UpscaleTier;
  engineModel: UpscaleEngineModel;
  profile: UpscaleContentProfile;
  factor: UpscaleFactor;
  targetPreset: UpscaleTargetPreset;
  face: boolean;
  denoise: number;
  sharpen: number;
  colorFix: boolean;
  format: UpscaleFormat;
  quality: number;
  transparency: boolean;
  backgroundColor: string;
  metadata: boolean;
};

type InternalUpscaleJob = {
  id: string;
  ownerId: string;
  input: NormalizedUpscaleInput;
  tempSourceImagePath: string | null;
  status: UpscaleJobStatus;
  progress: number;
  stageLabel: string;
  createdAt: number;
  completedAt: number | null;
  expiresAt: number;
  ttlMs: number;
  storageProvider: StorageProviderKind | null;
  sourceGenId: string | null;
  originalWidth: number;
  originalHeight: number;
  width: number;
  height: number;
  precision: string;
  timeTakenMs: number | null;
  byteLength: number | null;
  fileName: string;
  error: string | null;
  /** When the job left the queue. */
  startedAt?: number | null;
  /** Set when the image was sent to the GPU studio: from then on, stopping the job no longer gives its credits back. */
  workBegan?: boolean;
  /** Set when the owner deletes the job while it runs; it stops at its next checkpoint. */
  cancelRequested?: boolean;
  /**
   * The run's credits: captured when it is done, released when it fails or is deleted before its work began,
   * captured when it is deleted after that (settleStoppedRun). Never saved to disk.
   */
  charge?: JobCharge | null;
};

type UpscaleStoredMeta = {
  sourceGenId?: string | null;
  sourceFileName?: string;
  originalWidth?: number;
  originalHeight?: number;
  width?: number;
  height?: number;
  factor?: UpscaleFactor;
  targetPreset?: UpscaleTargetPreset;
  tier?: UpscaleTier;
  engineModel?: UpscaleEngineModel;
  modelLabel?: string;
  precision?: string;
  profile?: UpscaleContentProfile;
  format?: UpscaleFormat;
  quality?: number;
  denoise?: number;
  sharpen?: number;
  face?: boolean;
  colorFix?: boolean;
  timeTakenMs?: number | null;
  stageLabel?: string;
};

function sanitizeHexColor(raw: unknown): string {
  if (typeof raw === "string" && /^#[0-9a-fA-F]{6}$/.test(raw.trim())) {
    return raw.trim();
  }
  return "#ffffff";
}

function buildOutputFileName(sourceFileName: string, factor: UpscaleFactor, format: UpscaleFormat): string {
  const stem =
    sourceFileName
      .replace(/\.[^/.]+$/, "")
      .replace(/[^a-zA-Z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "image";
  return `${stem}-${factor}x.${format}`;
}

function mimeForFormat(format: UpscaleFormat): string {
  if (format === "png") return "image/png";
  if (format === "webp") return "image/webp";
  return "image/jpeg";
}

/** Content type of image bytes from their signature (the studio's raw output), JPEG when unsure. */
function detectImageMime(buf: Buffer): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  if (buf.length >= 6 && buf.toString("ascii", 0, 3) === "GIF") return "image/gif";
  return "image/jpeg";
}

async function postProcessUpscaledImage(
  rawBuffer: Buffer,
  options: {
    format: UpscaleFormat;
    quality: number;
    denoise: number;
    sharpen: number;
    transparency: boolean;
    backgroundColor: string;
    metadata: boolean;
  },
): Promise<{ buffer: Buffer; mimeType: string }> {
  const rawMimeType = detectImageMime(rawBuffer);
  const isDefaultJpg =
    options.format === "jpg" &&
    rawMimeType === "image/jpeg" &&
    options.denoise <= 0 &&
    options.sharpen <= 0 &&
    options.quality >= 94 &&
    options.quality <= 96 &&
    options.metadata;

  if (!resolveFfmpegPath() || isDefaultJpg) {
    // Fallback gracefully without re-encoding if ffmpeg binary isn't present or JPEG already matches
    return {
      buffer: rawBuffer,
      mimeType: rawMimeType,
    };
  }

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-upscale-pp-"));
  const inPath = path.join(workDir, "raw.bin");
  const outPath = path.join(workDir, `out.${options.format}`);

  try {
    await fsp.writeFile(inPath, rawBuffer);
    // Read the studio's output only through its probed, allowlisted image demuxer.
    const probe = await probeMediaFile(inPath, {
      kinds: ["image"],
      maxPixels: SERVER_MAX_OUTPUT_PIXELS_FAST,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    const vf: string[] = [];

    if (options.denoise > 0) {
      const luma = Math.max(0.5, (options.denoise / 100) * 3.5);
      const chroma = Math.max(0.5, luma * 0.85);
      vf.push(`hqdn3d=${luma.toFixed(2)}:${chroma.toFixed(2)}:0:0`);
    }

    if (options.sharpen > 0) {
      const amount = Math.min(1.6, Math.max(0.15, (options.sharpen / 100) * 1.4));
      vf.push(`unsharp=5:5:${amount.toFixed(2)}:3:3:0.0`);
    }

    if (options.format === "png" || options.format === "webp") {
      vf.push(options.transparency ? "format=rgba" : "format=rgb24");
    } else {
      vf.push("format=rgb24");
    }

    const args: string[] = ["-y", "-hide_banner", "-loglevel", "error", ...safeInputArgs(inPath, probe), "-frames:v", "1"];
    if (vf.length > 0) {
      args.push("-vf", vf.join(","));
    }

    if (!options.metadata) {
      args.push("-map_metadata", "-1");
    }

    if (options.format === "png") {
      args.push("-compression_level", "6", outPath);
    } else if (options.format === "webp") {
      args.push("-quality", String(Math.round(options.quality)), outPath);
    } else {
      // Map quality 60-100 to ffmpeg MJPEG q:v 8..1
      const qv = Math.max(1, Math.min(12, Math.round(((100 - options.quality) / 40) * 9) + 1));
      args.push("-q:v", String(qv), outPath);
    }

    await runMediaTool("ffmpeg", args, { timeoutMs: 90_000 });
    const outBuf = await fsp.readFile(outPath);
    if (outBuf.length > 128) {
      return {
        buffer: outBuf,
        mimeType: mimeForFormat(options.format),
      };
    }
  } catch (err) {
    // Fall back to raw Studio bytes if post-processing fails
    console.warn("[upscale] post-processing skipped:", err instanceof Error ? err.message : err);
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }

  return {
    buffer: rawBuffer,
    mimeType: rawMimeType,
  };
}

class UpscaleManagerCore {
  public readonly revision = UPSCALE_MANAGER_REVISION;
  private readonly store = getGenerationStore();
  private readonly cacheRoot = path.join(os.tmpdir(), "frebies-upscale-cache");
  private readonly jobs = new Map<string, InternalUpscaleJob>();
  private readonly pendingQueue: string[] = [];
  private readonly pendingSourceUploads = new Map<string, Promise<unknown>>();
  /** Jobs deleted while running: hidden from the owner, kept here until they stop. */
  private readonly canceling = new Map<string, InternalUpscaleJob>();
  private readonly reservedByOwner = new Map<string, number>();
  private reservedTotal = 0;
  private activeJobs = 0;
  private readonly maxConcurrent = 1;
  private initialized = false;
  private initPromise: Promise<void> | null = null;

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
      await this.restoreRecentJobs();
      this.initialized = true;
    })();

    return this.initPromise;
  }

  private async restoreRecentJobs(): Promise<void> {
    const now = Date.now();
    try {
      const files = await fsp.readdir(path.join(this.cacheRoot, "jobs"));
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const full = path.join(this.cacheRoot, "jobs", file);
        try {
          const parsed = JSON.parse(await fsp.readFile(full, "utf8")) as InternalUpscaleJob;
          if (!parsed?.id || parsed.expiresAt <= now) {
            await fsp.unlink(full).catch(() => {});
            continue;
          }
          if (parsed.cancelRequested) {
            await fsp.unlink(full).catch(() => {});
            continue;
          }
          if (parsed.status !== "completed" && parsed.status !== "failed") {
            parsed.status = "failed";
            parsed.error = "Interrupted by worker restart. Click Retry to upscale again.";
            parsed.stageLabel = "Interrupted";
          }
          parsed.error = sanitizeStoredJobError(parsed.error);
          this.jobs.set(parsed.id, parsed);
        } catch {
          await fsp.unlink(full).catch(() => {});
        }
      }
    } catch {
      // Ignore missing temp cache
    }

    const stored = await this.store.listGenerations<UpscaleStoredMeta>({
      toolSlug: UPSCALE_TOOL_SLUG,
      limit: 80,
    });

    for (const rec of stored) {
      if (this.jobs.has(rec.id)) continue;
      const meta = (rec.meta ?? {}) as UpscaleStoredMeta;
      const engineModel: UpscaleEngineModel =
        ALL_UPSCALE_MODELS.some((m) => m.id === meta.engineModel)
          ? (meta.engineModel as UpscaleEngineModel)
          : "ultrasharp_v2_lite";
      const tier: UpscaleTier = meta.tier === "pro" || engineModel === "seedvr2_3b" ? "pro" : "free";
      const factor: UpscaleFactor = meta.factor === 2 ? 2 : 4;
      const format: UpscaleFormat =
        meta.format === "jpg" || meta.format === "webp" || meta.format === "png"
          ? meta.format
          : "png";

      this.jobs.set(rec.id, {
        id: rec.id,
        ownerId: rec.ownerId,
        input: {
          ownerId: rec.ownerId,
          sourceFileName: meta.sourceFileName || rec.fileName,
          sourceMimeType: "image/jpeg",
          originalWidth: meta.originalWidth || 0,
          originalHeight: meta.originalHeight || 0,
          tier,
          engineModel,
          profile: meta.profile || "natural",
          factor,
          targetPreset: meta.targetPreset || "exact",
          face: meta.face ?? true,
          denoise: typeof meta.denoise === "number" ? meta.denoise : 20,
          sharpen: typeof meta.sharpen === "number" ? meta.sharpen : 25,
          colorFix: meta.colorFix ?? true,
          format,
          quality: typeof meta.quality === "number" ? meta.quality : 95,
          transparency: true,
          backgroundColor: "#ffffff",
          metadata: true,
        },
        tempSourceImagePath: null,
        status: "completed",
        progress: 100,
        stageLabel: meta.stageLabel || "Completed",
        createdAt: rec.createdAt,
        completedAt: rec.completedAt,
        expiresAt: rec.expiresAt,
        ttlMs: rec.ttlMs,
        storageProvider: rec.storageProvider,
        sourceGenId: meta.sourceGenId ?? `${rec.id}_src`,
        originalWidth: meta.originalWidth || 0,
        originalHeight: meta.originalHeight || 0,
        width: meta.width || 0,
        height: meta.height || 0,
        precision: meta.precision || getUpscaleModelMeta(engineModel).precision,
        timeTakenMs: meta.timeTakenMs ?? null,
        byteLength: rec.byteLength,
        fileName: rec.fileName,
        error: null,
      });
    }
  }

  private async persistJobState(job: InternalUpscaleJob): Promise<void> {
    try {
      await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
      const target = path.join(this.cacheRoot, "jobs", `${job.id}.json`);
      if (job.status === "completed") {
        await fsp.unlink(target).catch(() => {});
        return;
      }
      const serializable: InternalUpscaleJob = {
        ...job,
        tempSourceImagePath: null,
        charge: undefined,
      };
      await fsp.writeFile(target, JSON.stringify(serializable), "utf8");
    } catch {
      // Non-fatal
    }
  }

  /**
   * Reads width and height straight from PNG, GIF, WebP and JPEG headers (no decoding). For GIF the
   * largest frame extent counts, since decoders grow the canvas to fit frames that overflow it.
   */
  private sniffImageDimensionsFast(buf: Buffer): { width: number; height: number; mimeType: string } | null {
    if (buf.length < 24) return null;
    // PNG
    if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
      if (buf.toString("ascii", 12, 16) !== "IHDR") return null;
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      if (width > 0 && height > 0) return { width, height, mimeType: "image/png" };
      return null;
    }
    // GIF
    if (buf.toString("ascii", 0, 3) === "GIF") {
      let width = buf.readUInt16LE(6);
      let height = buf.readUInt16LE(8);
      const packed = buf[10];
      let pos = 13 + (packed & 0x80 ? 3 * 2 ** ((packed & 0x07) + 1) : 0);
      const skipSubBlocks = () => {
        while (pos < buf.length) {
          const size = buf[pos];
          pos += 1;
          if (size === 0) return;
          pos += size;
        }
      };
      while (pos < buf.length) {
        const block = buf[pos];
        if (block === 0x3b) break;
        if (block === 0x21) {
          pos += 2;
          skipSubBlocks();
          continue;
        }
        if (block !== 0x2c || pos + 10 > buf.length) break;
        const left = buf.readUInt16LE(pos + 1);
        const top = buf.readUInt16LE(pos + 3);
        width = Math.max(width, left + buf.readUInt16LE(pos + 5));
        height = Math.max(height, top + buf.readUInt16LE(pos + 7));
        const framePacked = buf[pos + 9];
        pos += 10 + (framePacked & 0x80 ? 3 * 2 ** ((framePacked & 0x07) + 1) : 0) + 1;
        skipSubBlocks();
      }
      if (width > 0 && height > 0) return { width, height, mimeType: "image/gif" };
      return null;
    }
    // WebP (RIFF....WEBP)
    if (
      buf.length >= 30 &&
      buf.toString("ascii", 0, 4) === "RIFF" &&
      buf.toString("ascii", 8, 12) === "WEBP"
    ) {
      const chunk = buf.toString("ascii", 12, 16);
      if (chunk === "VP8X") {
        const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
        const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
        if (width > 0 && height > 0) return { width, height, mimeType: "image/webp" };
      } else if (chunk === "VP8 " && buf.length >= 30) {
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        if (width > 0 && height > 0) return { width, height, mimeType: "image/webp" };
      } else if (chunk === "VP8L" && buf.length >= 25) {
        const bits = buf.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        if (width > 0 && height > 0) return { width, height, mimeType: "image/webp" };
      }
      return null;
    }
    // JPEG SOF marker scan
    if (buf[0] === 0xff && buf[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < buf.length) {
        if (buf[offset] !== 0xff) break;
        const marker = buf[offset + 1];
        offset += 2;
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) continue;
        if (offset + 2 > buf.length) break;
        const len = buf.readUInt16BE(offset);
        if (len < 2 || offset + len > buf.length) break;
        if (
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf)
        ) {
          const height = buf.readUInt16BE(offset + 3);
          const width = buf.readUInt16BE(offset + 5);
          if (width > 0 && height > 0) return { width, height, mimeType: "image/jpeg" };
          break;
        }
        offset += len;
      }
    }
    return null;
  }

  /**
   * Real image size and type, measured on the server. Client-sent width and height are never used:
   * the header sniffer covers PNG, GIF, WebP and JPEG; anything else goes through ffprobe; if the size
   * still cannot be read the upload is rejected (415).
   */
  private async measureSourceImage(buf: Buffer, nameHint: string): Promise<{ width: number; height: number; mimeType: string }> {
    const sniffed = this.sniffImageDimensionsFast(buf);
    if (sniffed) {
      if (sniffed.width * sniffed.height > SERVER_MAX_INPUT_PIXELS) {
        throw tooLarge("This image is too large. Resize it below 40 megapixels first.");
      }
      return sniffed;
    }
    let probe: Awaited<ReturnType<typeof probeMediaBuffer>>;
    try {
      probe = await probeMediaBuffer(buf, {
        kinds: ["image"],
        maxPixels: SERVER_MAX_INPUT_PIXELS,
        timeoutMs: PROBE_TIMEOUT_MS,
        nameHint,
      });
    } catch (err) {
      if (isClientError(err)) throw err;
      console.warn("[upscale] image probe failed:", err instanceof Error ? err.message : err);
      throw unsupportedMedia("We couldn't read this image. Try a PNG, JPEG or WebP.");
    }
    const width = Math.round(probe.width ?? 0);
    const height = Math.round(probe.height ?? 0);
    if (!(width > 0 && height > 0)) {
      throw unsupportedMedia("We couldn't read this image's size. Try a PNG, JPEG or WebP.");
    }
    return { width, height, mimeType: imageMimeFromProbe(probe.demuxer, buf) };
  }

  private isActiveJob(job: InternalUpscaleJob): boolean {
    return job.status !== "completed" && job.status !== "failed";
  }

  /**
   * Caps: at most MAX_ACTIVE_JOBS_PER_OWNER active (queued or running) jobs per owner and
   * MAX_QUEUED_JOBS waiting jobs overall. Jobs being created right now count through their reserved slot.
   */
  private assertCapacity(ownerId: string): void {
    let ownerActive = this.reservedByOwner.get(ownerId) ?? 0;
    let waiting = this.reservedTotal;
    for (const job of [...this.jobs.values(), ...this.canceling.values()]) {
      if (!this.isActiveJob(job)) continue;
      if (job.ownerId === ownerId) ownerActive += 1;
      if (job.status === "queued" && !job.startedAt) waiting += 1;
    }
    if (ownerActive >= MAX_ACTIVE_JOBS_PER_OWNER) {
      throw rateLimited(
        `You can have ${MAX_ACTIVE_JOBS_PER_OWNER} upscales going at once. Wait for one to finish.`,
        30,
        "TOO_MANY_ACTIVE_JOBS",
      );
    }
    if (waiting >= MAX_QUEUED_JOBS) {
      throw rateLimited("The upscaler is busy right now. Please try again in a few minutes.", 60, "QUEUE_FULL");
    }
  }

  /** Holds a slot (synchronously, right after assertCapacity) until the new job is in the queue. */
  private reserveSlot(ownerId: string): () => void {
    this.reservedByOwner.set(ownerId, (this.reservedByOwner.get(ownerId) ?? 0) + 1);
    this.reservedTotal += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.reservedByOwner.get(ownerId) ?? 1) - 1;
      if (left > 0) this.reservedByOwner.set(ownerId, left);
      else this.reservedByOwner.delete(ownerId);
      this.reservedTotal = Math.max(0, this.reservedTotal - 1);
    };
  }

  /** The one place upscale jobs are created (new jobs and retries). */
  public async enqueueJob(rawInput: CreateUpscaleJobInput, hooks?: UpscaleJobHooks): Promise<UpscaleJobView> {
    await this.ensureInitialized();
    this.assertCapacity(rawInput.ownerId);
    const releaseSlot = this.reserveSlot(rawInput.ownerId);
    try {
      return await this.createJob(rawInput, hooks);
    } finally {
      releaseSlot();
    }
  }

  private async createJob(rawInput: CreateUpscaleJobInput, hooks?: UpscaleJobHooks): Promise<UpscaleJobView> {
    const id = `ups_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const now = Date.now();
    const ttlMs = DEFAULT_GENERATION_TTL_MS;

    // Every enum setting is checked: a missing one takes its default, an unknown one is rejected.
    const tier = pickEnum(rawInput.tier, UPSCALE_TIERS, "free", "tier");
    const requestedModel = pickEnum(
      rawInput.engineModel,
      ALL_UPSCALE_MODELS.map((m) => m.id),
      DEFAULT_UPSCALE_SETTINGS.engineModel,
      "model",
    );
    // The tier decides the engine: Best detail always runs SeedVR2, Fast never does.
    const engineModel: UpscaleEngineModel =
      tier === "pro"
        ? "seedvr2_3b"
        : requestedModel === "seedvr2_3b"
          ? DEFAULT_UPSCALE_SETTINGS.engineModel
          : requestedModel;
    const rawFactor: unknown = rawInput.factor;
    const factor = pickEnum<UpscaleFactor>(
      typeof rawFactor === "string" && rawFactor.trim() !== "" ? Number(rawFactor) : rawFactor,
      [2, 4],
      DEFAULT_UPSCALE_SETTINGS.factor,
      "scale",
    );
    const targetPreset = pickEnum(rawInput.targetPreset, UPSCALE_TARGET_PRESET_IDS, "exact", "size limit");
    const format = pickEnum(rawInput.format, UPSCALE_FORMAT_IDS, DEFAULT_UPSCALE_SETTINGS.format, "format");
    const profile = pickEnum(
      rawInput.profile,
      UPSCALE_PROFILES.map((p) => p.value),
      DEFAULT_UPSCALE_SETTINGS.profile,
      "profile",
    );

    const byteLength = rawInput.imageBuffer.length;
    if (byteLength === 0) {
      throw badRequest("The image file is empty.");
    }
    if (byteLength > UPSCALE_MAX_FILE_BYTES) {
      throw tooLarge("This image is over 25 MB. Please use a smaller file.");
    }

    // Real size and type, measured here. Client-sent width and height are never used.
    const sourceFileName = String(rawInput.sourceFileName ?? "").trim().slice(0, 140) || "image.png";
    const measured = await this.measureSourceImage(rawInput.imageBuffer, sourceFileName);
    const resolvedWidth = measured.width;
    const resolvedHeight = measured.height;

    const validation = validateUpscaleRequest({
      width: resolvedWidth,
      height: resolvedHeight,
      factor,
      targetPreset,
      byteLength,
    });
    if (!validation.ok) {
      const reason = validation.reason || "This image is outside the upscaler's size limits.";
      const extra = {
        exceeds4kCap: Boolean(validation.exceeds4kCap),
        canCapTo4k: Boolean(validation.canCapTo4k),
        canSwitchTo2x: Boolean(validation.canSwitchTo2x),
        outputWidth: validation.outputWidth,
        outputHeight: validation.outputHeight,
      };
      if (validation.exceeds4kCap) throw badRequest(reason, "OUTPUT_TOO_LARGE", extra);
      if (
        resolvedWidth * resolvedHeight > UPSCALE_MAX_INPUT_PIXELS ||
        Math.max(resolvedWidth, resolvedHeight) > UPSCALE_MAX_INPUT_LONG_EDGE
      ) {
        throw tooLarge(reason, extra);
      }
      throw badRequest(reason, "IMAGE_REJECTED", extra);
    }

    const plannedTarget = upscaleTarget(resolvedWidth, resolvedHeight, factor, targetPreset);
    const outputCap = tier === "pro" ? SERVER_MAX_OUTPUT_PIXELS_BEST : SERVER_MAX_OUTPUT_PIXELS_FAST;
    if (plannedTarget.width * plannedTarget.height > outputCap) {
      const twoX = upscaleTarget(resolvedWidth, resolvedHeight, 2, "exact");
      const fourK = upscaleTarget(resolvedWidth, resolvedHeight, factor, "4k");
      throw badRequest(
        tier === "pro"
          ? "Best detail makes images up to 16.7 MP (4K). Switch to 2x or set the 4K size limit."
          : "The result would be too large. Switch to 2x or set the 4K size limit.",
        "OUTPUT_TOO_LARGE",
        {
          exceeds4kCap: true,
          canCapTo4k: targetPreset === "exact" && fourK.width * fourK.height <= outputCap,
          canSwitchTo2x: factor === 4 && twoX.width * twoX.height <= outputCap,
          outputWidth: plannedTarget.width,
          outputHeight: plannedTarget.height,
        },
      );
    }

    const normalized: NormalizedUpscaleInput = {
      ownerId: rawInput.ownerId,
      sourceFileName,
      sourceMimeType: measured.mimeType,
      originalWidth: resolvedWidth,
      originalHeight: resolvedHeight,
      tier,
      engineModel,
      profile,
      factor,
      targetPreset,
      face: pickBoolean(rawInput.face, DEFAULT_UPSCALE_SETTINGS.face, "face"),
      denoise: pickNumber(rawInput.denoise, DEFAULT_UPSCALE_SETTINGS.denoise, 0, 100),
      sharpen: pickNumber(rawInput.sharpen, DEFAULT_UPSCALE_SETTINGS.sharpen, 0, 100),
      colorFix: pickBoolean(rawInput.colorFix, DEFAULT_UPSCALE_SETTINGS.colorFix, "colour fix"),
      format,
      quality: pickNumber(rawInput.quality, DEFAULT_UPSCALE_SETTINGS.quality, 60, 100),
      transparency: pickBoolean(rawInput.transparency, DEFAULT_UPSCALE_SETTINGS.transparency, "transparency"),
      backgroundColor: sanitizeHexColor(rawInput.backgroundColor),
      metadata: pickBoolean(rawInput.metadata, DEFAULT_UPSCALE_SETTINGS.metadata, "metadata"),
    };

    // The run's credits are reserved here: after the image was measured, before anything is stored or queued.
    const charge =
      (await hooks?.onMeasured?.({
        jobId: id,
        mode: tier === "pro" ? "best" : "fast",
        outWidth: plannedTarget.width,
        outHeight: plannedTarget.height,
      })) ?? null;

    // Write local temp file immediately (<5ms) and upload original source to Tigris in parallel with GPU work
    const tempSourceImagePath = path.join(this.cacheRoot, "tmp", `${id}.bin`);
    try {
      await fsp.mkdir(path.join(this.cacheRoot, "tmp"), { recursive: true });
      await fsp.writeFile(tempSourceImagePath, rawInput.imageBuffer);
    } catch (err) {
      void charge?.release("not_queued");
      throw err;
    }

    const sourceGenId = `${id}_src`;
    const sourceUploadPromise = this.store
      .saveArtifact({
        id: sourceGenId,
        toolSlug: UPSCALE_SOURCE_TOOL_SLUG,
        ownerId: normalized.ownerId,
        fileName: normalized.sourceFileName,
        mimeType: normalized.sourceMimeType,
        buffer: rawInput.imageBuffer,
        createdAt: now,
        completedAt: now,
        ttlMs,
        meta: { parentUpscaleJobId: id },
      })
      .catch((err) => {
        console.warn(`[upscale] job ${id}: source copy not stored:`, err instanceof Error ? err.message : err);
        return null;
      });
    this.pendingSourceUploads.set(id, sourceUploadPromise);

    const job: InternalUpscaleJob = {
      id,
      ownerId: normalized.ownerId,
      input: normalized,
      tempSourceImagePath,
      status: "queued",
      progress: 6,
      stageLabel: "Queued for GPU upscaling...",
      createdAt: now,
      completedAt: null,
      expiresAt: now + ttlMs,
      ttlMs,
      storageProvider: null,
      sourceGenId,
      originalWidth: normalized.originalWidth,
      originalHeight: normalized.originalHeight,
      width: plannedTarget.width,
      height: plannedTarget.height,
      precision: getUpscaleModelMeta(engineModel).precision,
      timeTakenMs: null,
      byteLength: null,
      fileName: buildOutputFileName(normalized.sourceFileName, factor, format),
      error: null,
      startedAt: null,
      cancelRequested: false,
      charge,
    };

    this.jobs.set(id, job);
    this.pendingQueue.push(id);
    this.refreshQueueLabels();
    await this.persistJobState(job);
    this.pumpQueue();
    return this.toSnapshot(job);
  }

  private refreshQueueLabels(): void {
    let pos = 1;
    for (const qId of this.pendingQueue) {
      const queuedJob = this.jobs.get(qId);
      if (!queuedJob || queuedJob.status !== "queued") continue;
      queuedJob.stageLabel =
        this.activeJobs > 0 || pos > 1
          ? `Waiting in line (#${pos})...`
          : "Queued for upscaling...";
      pos += 1;
    }
  }

  private pumpQueue(): void {
    while (this.activeJobs < this.maxConcurrent && this.pendingQueue.length > 0) {
      const nextId = this.pendingQueue.shift()!;
      const job = this.jobs.get(nextId);
      if (!job || job.status !== "queued") continue;
      this.activeJobs += 1;
      this.refreshQueueLabels();
      void this.executeJob(job).finally(() => {
        this.activeJobs = Math.max(0, this.activeJobs - 1);
        this.refreshQueueLabels();
        this.pumpQueue();
      });
    }
  }

  private throwIfCanceled(job: InternalUpscaleJob): void {
    if (job.cancelRequested) throw new JobCanceledError();
  }

  private async executeJob(job: InternalUpscaleJob): Promise<void> {
    // Started from here on (set before the first await, so a delete from now on cancels instead).
    job.startedAt = Date.now();
    /** The result is being (or was) stored: removed again if the job does not complete. */
    let saving = false;
    try {
      let sourceBuffer: Buffer | null = null;
      if (job.tempSourceImagePath) {
        sourceBuffer = await fsp.readFile(job.tempSourceImagePath).catch(() => null);
      }
      if (!sourceBuffer && job.sourceGenId) {
        const asset = await this.store.readArtifact(job.sourceGenId, job.ownerId);
        sourceBuffer = asset?.buffer ?? null;
      }
      if (!sourceBuffer) {
        throw new Error("Original image payload could not be loaded.");
      }
      this.throwIfCanceled(job);

      const isPro = job.input.tier === "pro" || job.input.engineModel === "seedvr2_3b";
      const modelMeta = getUpscaleModelMeta(job.input.engineModel);

      job.status = "waiting_for_server";
      job.progress = 14;
      job.stageLabel = isPro
        ? "Checking NVIDIA L20 SeedVR2-3B FP8 engine..."
        : `Preparing ${modelMeta.shortLabel} FP16 on NVIDIA L20...`;

      const gpuSnap = await ensureGpuStudioReady(240_000, { requireProUpscaler: isPro });
      this.throwIfCanceled(job);
      if (gpuSnap.state !== "ready") {
        console.warn(`[upscale] job ${job.id}: GPU studio not ready: ${gpuSnap.lastError ?? gpuSnap.state}`);
        throw unavailable("The upscaler did not start in time. Please try again in a few minutes.");
      }
      if (isPro && !gpuSnap.proUpscalerReady) {
        throw unavailable("The Best detail engine is still starting. Please try again in a minute.");
      }

      job.status = "upscaling";
      job.progress = 45;
      job.stageLabel = `Upscaling ${job.input.factor}× with ${modelMeta.shortLabel}...`;

      const baseUrl = getGpuStudioBaseUrl();
      const headers = {
        "Content-Type": "application/json",
        ...buildGpuStudioAuthHeaders(),
      };

      // Keep request JSON safely under ModelScope API gateway's 32 MB body limit
      let gpuInputBuffer = sourceBuffer;
      let gpuInputMimeType = job.input.sourceMimeType || "image/jpeg";
      if (gpuInputBuffer.length > 18 * 1024 * 1024 && resolveFfmpegPath()) {
        const cmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-upscale-cmp-"));
        const cmpIn = path.join(cmpDir, "in.bin");
        const cmpOut = path.join(cmpDir, "out.jpg");
        try {
          await fsp.writeFile(cmpIn, gpuInputBuffer);
          // ffmpeg only ever reads user files through the probed, allowlisted demuxer.
          const probe = await probeMediaFile(cmpIn, {
            kinds: ["image"],
            maxPixels: SERVER_MAX_INPUT_PIXELS,
            timeoutMs: PROBE_TIMEOUT_MS,
          });
          await runMediaTool(
            "ffmpeg",
            ["-y", "-hide_banner", "-loglevel", "error", ...safeInputArgs(cmpIn, probe), "-frames:v", "1", "-q:v", "2", cmpOut],
            { timeoutMs: 60_000 },
          );
          const compact = await fsp.readFile(cmpOut);
          if (compact.length > 128 && compact.length < gpuInputBuffer.length) {
            gpuInputBuffer = compact;
            gpuInputMimeType = "image/jpeg";
          }
        } catch (err) {
          // Keep original buffer if pre-compression fails
          console.warn(`[upscale] job ${job.id}: pre-compression skipped:`, err instanceof Error ? err.message : err);
        } finally {
          await fsp.rm(cmpDir, { recursive: true, force: true }).catch(() => {});
        }
      }
      this.throwIfCanceled(job);

      const targetResolution =
        job.input.targetPreset !== "exact" ? job.input.targetPreset : null;
      const authHeaders = buildGpuStudioAuthHeaders();
      const targetMimeType = mimeForFormat(job.input.format);
      const outFileName = buildOutputFileName(job.input.sourceFileName, job.input.factor, job.input.format);
      const directTarget = await this.store
        .prepareDirectUploadTarget({
          id: job.id,
          toolSlug: UPSCALE_TOOL_SLUG,
          ownerId: job.ownerId,
          fileName: outFileName,
          mimeType: targetMimeType,
          ttlMs: job.ttlMs,
        })
        .catch(() => null);

      // Fast binary path: multipart upload to /upscale/upload -> direct Tigris S3 PUT (or raw binary fallback)
      // Eliminates +33% base64 bloat AND eliminates downloading/re-uploading 4K PNGs through Compiler2!
      let rawOutputBuffer: Buffer | null = null;
      let directUploadedByteLength = 0;
      let serverPostProcessed = false;
      let serverMimeType = targetMimeType;

      for (let attempt = 1; attempt <= 2; attempt += 1) {
        const binRes = await withGpuStudioLock(
          async () => {
            // Deleted while waiting for the GPU: give the slot straight back.
            this.throwIfCanceled(job);
            job.workBegan = true;
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 180_000);
            try {
              const form = new FormData();
              form.append(
                "file",
                new Blob([new Uint8Array(gpuInputBuffer)], {
                  type: gpuInputMimeType,
                }),
                job.input.sourceFileName || "image.jpg",
              );
              form.append("model", job.input.engineModel);
              form.append("scale", String(job.input.factor));
              if (targetResolution) form.append("target_resolution", targetResolution);
              form.append("output_format", job.input.format);
              form.append("quality", String(job.input.quality));
              form.append("denoise", String(job.input.denoise));
              form.append("sharpen", String(job.input.sharpen));
              // The studio only ever gets an upload URL on our own bucket.
              if (directTarget?.putUrl && isOwnStorageUrl(directTarget.putUrl)) {
                form.append("presigned_put_url", directTarget.putUrl);
              }

              const res = await fetch(`${baseUrl}/upscale/upload`, {
                method: "POST",
                headers: authHeaders,
                body: form,
                cache: "no-store",
                signal: controller.signal,
              });
              if (res.ok) {
                const ct = (res.headers.get("content-type") || "").toLowerCase();
                if (ct.includes("application/json")) {
                  const text = await res.text();
                  return { status: res.status, ok: true, isJson: true, buf: Buffer.alloc(0), text, headers: null };
                }
                const buf = Buffer.from(await res.arrayBuffer());
                return {
                  status: res.status,
                  ok: true,
                  isJson: false,
                  buf,
                  text: "",
                  headers: {
                    contentType: res.headers.get("content-type") || "",
                    origW: res.headers.get("x-original-width") || "",
                    origH: res.headers.get("x-original-height") || "",
                    width: res.headers.get("x-upscale-width") || "",
                    height: res.headers.get("x-upscale-height") || "",
                    precision: res.headers.get("x-upscale-precision") || "",
                    timeMs: res.headers.get("x-time-taken-ms") || "",
                    postprocessed: res.headers.get("x-upscale-postprocessed") || "",
                  },
                };
              }
              const text = await res.text().catch(() => "");
              return { status: res.status, ok: false, isJson: false, buf: Buffer.alloc(0), text, headers: null };
            } finally {
              clearTimeout(timer);
            }
          },
          (pos) => {
            job.stageLabel = `Waiting in line (#${pos})...`;
          },
        );

        if (binRes.ok && binRes.isJson && binRes.text) {
          const j = JSON.parse(binRes.text) as {
            uploaded_direct?: boolean;
            orig_w?: number;
            orig_h?: number;
            width?: number;
            height?: number;
            precision?: string;
            mime_type?: string;
            byte_length?: number;
            time_taken_ms?: number;
          };
          if (j.uploaded_direct && j.byte_length && j.byte_length > 128) {
            if (j.orig_w && j.orig_w > 0) job.originalWidth = j.orig_w;
            if (j.orig_h && j.orig_h > 0) job.originalHeight = j.orig_h;
            if (j.width && j.width > 0) job.width = j.width;
            if (j.height && j.height > 0) job.height = j.height;
            if (j.precision) job.precision = j.precision;
            if (typeof j.time_taken_ms === "number") job.timeTakenMs = j.time_taken_ms;
            if (j.mime_type) serverMimeType = j.mime_type;
            directUploadedByteLength = j.byte_length;
            serverPostProcessed = true;
            break;
          }
        }

        if (binRes.ok && binRes.buf.length > 128) {
          rawOutputBuffer = binRes.buf;
          if (binRes.headers) {
            const ow = Number.parseInt(binRes.headers.origW, 10);
            const oh = Number.parseInt(binRes.headers.origH, 10);
            const w = Number.parseInt(binRes.headers.width, 10);
            const h = Number.parseInt(binRes.headers.height, 10);
            const ms = Number.parseInt(binRes.headers.timeMs, 10);
            if (Number.isFinite(ow) && ow > 0) job.originalWidth = ow;
            if (Number.isFinite(oh) && oh > 0) job.originalHeight = oh;
            if (Number.isFinite(w) && w > 0) job.width = w;
            if (Number.isFinite(h) && h > 0) job.height = h;
            if (binRes.headers.precision) job.precision = binRes.headers.precision;
            if (Number.isFinite(ms) && ms >= 0) job.timeTakenMs = ms;
            if (binRes.headers.contentType.startsWith("image/")) {
              serverMimeType = binRes.headers.contentType.split(";")[0].trim();
            }
            serverPostProcessed = binRes.headers.postprocessed === "1";
          }
          break;
        }

        if (binRes.status === 404 || binRes.status === 405) {
          // Older GPU studio revision without /upscale/upload — fall back to JSON /upscale below
          break;
        }
        if ((binRes.status === 502 || binRes.status === 503 || binRes.status === 504) && attempt === 1) {
          await ensureGpuStudioReady(120_000, { requireProUpscaler: isPro });
          this.throwIfCanceled(job);
          continue;
        }
        throw this.gpuFailure(job, binRes.status, binRes.text);
      }
      this.throwIfCanceled(job);

      if (directUploadedByteLength === 0 && !rawOutputBuffer) {
        const payload = JSON.stringify({
          image_base64: gpuInputBuffer.toString("base64"),
          model: job.input.engineModel,
          scale: job.input.factor,
          target_resolution: targetResolution,
          output_format: job.input.format,
          quality: job.input.quality,
          denoise: job.input.denoise,
          sharpen: job.input.sharpen,
          response_format: "b64_json",
        });

        type GpuUpscaleApiResponse = {
          status?: string;
          model?: string;
          precision?: string;
          width?: number;
          height?: number;
          original_resolution?: string;
          time_taken_ms?: number;
          image_base64?: string;
          detail?: string;
        };
        let rawResText = "";
        let parsed: GpuUpscaleApiResponse | null = null;
        let ok = false;

        for (let attempt = 1; attempt <= 2; attempt += 1) {
          const resObj = await withGpuStudioLock(
            async () => {
              this.throwIfCanceled(job);
              job.workBegan = true;
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 180_000);
              try {
                const res = await fetch(`${baseUrl}/upscale`, {
                  method: "POST",
                  headers,
                  body: payload,
                  cache: "no-store",
                  signal: controller.signal,
                });
                const text = await res.text().catch(() => "");
                return { status: res.status, ok: res.ok, text };
              } finally {
                clearTimeout(timer);
              }
            },
            (pos) => {
              job.stageLabel = `Waiting in line (#${pos})...`;
            },
          );
          rawResText = resObj.text;
          try {
            parsed = rawResText ? (JSON.parse(rawResText) as GpuUpscaleApiResponse) : null;
          } catch {
            parsed = null;
          }
          if (resObj.ok && parsed?.status === "success" && parsed.image_base64) {
            ok = true;
            break;
          }
          if ((resObj.status === 502 || resObj.status === 503 || resObj.status === 504) && attempt === 1) {
            await ensureGpuStudioReady(120_000, { requireProUpscaler: isPro });
            this.throwIfCanceled(job);
            continue;
          }
          throw this.gpuFailure(job, resObj.status, parsed?.detail || rawResText);
        }

        if (!ok || !parsed?.image_base64) {
          throw this.gpuFailure(job, 0, parsed?.detail || "no output image");
        }
        this.throwIfCanceled(job);

        rawOutputBuffer = Buffer.from(parsed.image_base64, "base64");
        if (parsed.original_resolution && parsed.original_resolution.includes("x")) {
          const [ow, oh] = parsed.original_resolution.split("x").map((n) => Number.parseInt(n, 10));
          if (Number.isFinite(ow) && ow > 0) job.originalWidth = ow;
          if (Number.isFinite(oh) && oh > 0) job.originalHeight = oh;
        }
        if (parsed.width) job.width = parsed.width;
        if (parsed.height) job.height = parsed.height;
        if (parsed.precision) job.precision = parsed.precision;
        if (typeof parsed.time_taken_ms === "number") job.timeTakenMs = parsed.time_taken_ms;
      }

      job.status = "post_processing";
      job.progress = 88;
      job.stageLabel = `Saving ${job.input.format.toUpperCase()}...`;

      const completedAt = Date.now();
      const stageLabel = `Ready (${job.width || "?"}×${job.height || "?"} · ${modelMeta.shortLabel})`;

      // Ensure background source upload completed before finalizing Compare/Retry metadata
      const pendingSrc = this.pendingSourceUploads.get(job.id);
      if (pendingSrc) {
        await pendingSrc;
        this.pendingSourceUploads.delete(job.id);
      }
      this.throwIfCanceled(job);

      // The result is not served until the job is done and charged: a delete or a failure from here on can
      // never leave it downloadable.
      this.store.withhold([job.id]);
      saving = true;
      let stored;
      if (directUploadedByteLength > 0 && directTarget) {
        job.fileName = directTarget.safeFileName;
        const finalExt = serverMimeType === "image/png" ? "png" : serverMimeType === "image/webp" ? "webp" : "jpg";
        stored = await this.store.commitDirectArtifact<UpscaleStoredMeta>({
          id: job.id,
          toolSlug: UPSCALE_TOOL_SLUG,
          ownerId: job.ownerId,
          fileName: job.fileName,
          mimeType: serverMimeType,
          byteLength: directUploadedByteLength,
          storageKey: directTarget.storageKey,
          metaKey: directTarget.metaKey,
          createdAt: job.createdAt,
          completedAt,
          ttlMs: job.ttlMs,
          meta: {
            sourceGenId: job.sourceGenId,
            sourceFileName: job.input.sourceFileName,
            originalWidth: job.originalWidth,
            originalHeight: job.originalHeight,
            width: job.width,
            height: job.height,
            factor: job.input.factor,
            targetPreset: job.input.targetPreset,
            tier: job.input.tier,
            engineModel: job.input.engineModel,
            modelLabel: modelMeta.shortLabel,
            precision: job.precision,
            profile: job.input.profile,
            format: finalExt,
            quality: job.input.quality,
            denoise: job.input.denoise,
            sharpen: job.input.sharpen,
            face: job.input.face,
            colorFix: job.input.colorFix,
            timeTakenMs: job.timeTakenMs,
            stageLabel,
          },
        });
      } else {
        const processed = serverPostProcessed
          ? { buffer: rawOutputBuffer!, mimeType: serverMimeType }
          : await postProcessUpscaledImage(rawOutputBuffer!, {
              format: job.input.format,
              quality: job.input.quality,
              denoise: job.input.denoise,
              sharpen: job.input.sharpen,
              transparency: job.input.transparency,
              backgroundColor: job.input.backgroundColor,
              metadata: job.input.metadata,
            });

        const finalExt = processed.mimeType === "image/png"
          ? "png"
          : processed.mimeType === "image/webp"
            ? "webp"
            : "jpg";
        job.fileName = buildOutputFileName(job.input.sourceFileName, job.input.factor, finalExt);

        stored = await this.store.saveArtifact<UpscaleStoredMeta>({
          id: job.id,
          toolSlug: UPSCALE_TOOL_SLUG,
          ownerId: job.ownerId,
          fileName: job.fileName,
          mimeType: processed.mimeType,
          buffer: processed.buffer,
          createdAt: job.createdAt,
          completedAt,
          meta: {
            sourceGenId: job.sourceGenId,
            sourceFileName: job.input.sourceFileName,
            originalWidth: job.originalWidth,
            originalHeight: job.originalHeight,
            width: job.width,
            height: job.height,
            factor: job.input.factor,
            targetPreset: job.input.targetPreset,
            tier: job.input.tier,
            engineModel: job.input.engineModel,
            modelLabel: modelMeta.shortLabel,
            precision: job.precision,
            profile: job.input.profile,
            format: finalExt,
            quality: job.input.quality,
            denoise: job.input.denoise,
            sharpen: job.input.sharpen,
            face: job.input.face,
            colorFix: job.input.colorFix,
            timeTakenMs: job.timeTakenMs,
            stageLabel,
          },
        });
      }

      // Deleted while saving: the result goes too (finishCanceledJob removes the stored files).
      this.throwIfCanceled(job);

      job.storageProvider = stored.record.storageProvider;
      job.expiresAt = stored.record.expiresAt;
      job.ttlMs = stored.record.ttlMs;
      job.byteLength = stored.record.byteLength;
      job.status = "completed";
      job.progress = 100;
      job.completedAt = completedAt;
      job.stageLabel = stageLabel;
      // Served from now on, and kept across a restart from here (the stored record is no longer pending)...
      await this.store.reveal([job.id]);
      // ...then the credits are kept (a capture the ledger no longer takes is logged; the result is delivered anyway).
      void job.charge?.capture();
      await this.persistJobState(job);
    } catch (err) {
      const canceled = err instanceof JobCanceledError || Boolean(job.cancelRequested);
      if (!canceled) {
        // Full detail (hosts, upstream replies, ffmpeg output) stays in the logs only.
        console.error(`[upscale] job ${job.id} failed:`, err instanceof Error ? err.message : err);
      }
      job.status = "failed";
      job.error = canceled ? CANCELED_JOB_ERROR : publicJobError(err);
      job.stageLabel = canceled ? "Canceled" : "Failed";
      job.completedAt = Date.now();
      if (canceled) {
        // Deleted by its owner: charged once the image was sent to the GPU, else everything goes back.
        settleStoppedRun(job.charge, { workBegan: Boolean(job.workBegan) });
      } else {
        // Failed: every credit goes back, and nothing of the result is kept.
        void job.charge?.release("failed");
        if (saving) await this.store.deleteGeneration(job.id, job.ownerId).catch(() => {});
        await this.persistJobState(job);
      }
    } finally {
      if (job.tempSourceImagePath) {
        await fsp.unlink(job.tempSourceImagePath).catch(() => {});
        job.tempSourceImagePath = null;
      }
      if (job.cancelRequested) {
        await this.finishCanceledJob(job);
      }
    }
  }

  /** Error for a failed studio call: plain text for the user, the studio's reply only in the logs. */
  private gpuFailure(job: InternalUpscaleJob, status: number, detail: string): Error {
    console.warn(
      `[upscale] job ${job.id}: studio call failed (HTTP ${status || "none"}): ${String(detail || "").slice(0, 300)}`,
    );
    if (status === 400 || status === 413 || status === 415 || status === 422) {
      return new ClientError(422, "IMAGE_REJECTED", "The upscaler could not read this image. Try a PNG or JPEG.");
    }
    return new Error(`studio call failed (HTTP ${status || "none"})`);
  }

  /**
   * Cleans up after a job that was deleted while running: any saved result first, then its source copy and
   * its state. deleteJob withheld all of them already, so none is served while this runs.
   */
  private async finishCanceledJob(job: InternalUpscaleJob): Promise<void> {
    this.store.withhold([job.id, job.sourceGenId]);
    await this.store.deleteGeneration(job.id, job.ownerId).catch(() => {});
    const pendingSrc = this.pendingSourceUploads.get(job.id);
    if (pendingSrc) {
      await pendingSrc.catch(() => null);
      this.pendingSourceUploads.delete(job.id);
    }
    if (job.sourceGenId) {
      await this.store.deleteGeneration(job.sourceGenId, job.ownerId).catch(() => {});
    }
    await fsp.unlink(path.join(this.cacheRoot, "jobs", `${job.id}.json`)).catch(() => {});
    this.canceling.delete(job.id);
  }

  /** Retry makes a new job (new id, new hold) through enqueueJob, so it passes every check a new upload does. */
  public async retryJob(id: string, ownerId: string, hooks?: UpscaleJobHooks): Promise<UpscaleJobView | null> {
    await this.ensureInitialized();
    const existing = this.jobs.get(id);
    if (!existing || existing.ownerId !== ownerId) return null;
    if (!existing.sourceGenId) return null;
    // Cheap cap check before downloading the source; enqueueJob checks again and holds the slot.
    this.assertCapacity(ownerId);
    const asset = await this.store.readArtifact(existing.sourceGenId, ownerId);
    if (!asset) return null;

    return this.enqueueJob({
      ownerId,
      sourceFileName: existing.input.sourceFileName,
      sourceMimeType: existing.input.sourceMimeType,
      imageBuffer: asset.buffer,
      originalWidth: existing.originalWidth,
      originalHeight: existing.originalHeight,
      tier: existing.input.tier,
      engineModel: existing.input.engineModel,
      profile: existing.input.profile,
      factor: existing.input.factor,
      targetPreset: existing.input.targetPreset,
      face: existing.input.face,
      denoise: existing.input.denoise,
      sharpen: existing.input.sharpen,
      colorFix: existing.input.colorFix,
      format: existing.input.format,
      quality: existing.input.quality,
      transparency: existing.input.transparency,
      backgroundColor: existing.input.backgroundColor,
      metadata: existing.input.metadata,
    }, hooks);
  }

  public async listJobsAsync(ownerId: string): Promise<UpscaleJobView[]> {
    await this.ensureInitialized();
    const now = Date.now();
    return Array.from(this.jobs.values())
      .filter((j) => j.ownerId === ownerId && j.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 40)
      .map((j) => this.toSnapshot(j));
  }

  public async getJobAsync(id: string, ownerId: string): Promise<UpscaleJobView | null> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId || job.expiresAt <= Date.now()) return null;
    return this.toSnapshot(job);
  }

  /**
   * Delete. Its files stop being served at once (withheld before anything is awaited). A queued job that
   * never started is removed outright and gives its credits back. A job that already started gets a cancel
   * flag, disappears from the owner's list, stops at its next checkpoint, and its files are removed then; its
   * credits are kept once the image was sent to the GPU (the Terms: a run stopped after it started is not
   * refunded), and given back if it was still waiting for the GPU.
   */
  public async deleteJob(id: string, ownerId: string): Promise<boolean> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId) return false;
    this.store.withhold([id, job.sourceGenId]);
    const qIdx = this.pendingQueue.indexOf(id);
    if (qIdx !== -1 && job.status === "queued" && !job.startedAt) {
      this.pendingQueue.splice(qIdx, 1);
      // Never started: every credit goes back.
      void job.charge?.release("deleted_while_queued");
    } else if (this.isActiveJob(job)) {
      // Running: it stops at its next checkpoint and is settled then (settleStoppedRun).
      job.cancelRequested = true;
      job.stageLabel = "Canceling...";
      this.jobs.delete(id);
      this.canceling.set(id, job);
      this.refreshQueueLabels();
      await fsp.unlink(path.join(this.cacheRoot, "jobs", `${id}.json`)).catch(() => {});
      return true;
    }
    this.jobs.delete(id);
    this.refreshQueueLabels();
    await fsp.unlink(path.join(this.cacheRoot, "jobs", `${id}.json`)).catch(() => {});
    if (job.tempSourceImagePath) {
      await fsp.unlink(job.tempSourceImagePath).catch(() => {});
    }
    const pendingSrc = this.pendingSourceUploads.get(id);
    if (pendingSrc) {
      // Let a source copy that is still uploading land first, so it can be deleted too.
      await pendingSrc.catch(() => null);
      this.pendingSourceUploads.delete(id);
    }
    if (job.sourceGenId) {
      await this.store.deleteGeneration(job.sourceGenId, ownerId).catch(() => {});
    }
    await this.store.deleteGeneration(id, ownerId).catch(() => {});
    return true;
  }

  /**
   * Studio status. By default only the coarse public view (ready/booting/sleeping, queue length,
   * estimated wait); hardware, loaded models and error text need `detailed: true` (admins only).
   */
  public async getStatusSnapshot(opts?: {
    wakeIfDown?: boolean;
    force?: boolean;
    detailed?: boolean;
  }): Promise<GpuStudioStatusSnapshot> {
    const snap = await getGpuStudioStatus({ wakeIfDown: opts?.wakeIfDown, force: opts?.force });
    const queueLength = this.pendingQueue.length + this.activeJobs;
    const jobsAhead = this.pendingQueue.length + Math.max(this.activeJobs, getGpuStudioQueueDepth());
    const withQueue: GpuStudioStatusSnapshot = {
      ...snap,
      queueLength,
      estimatedWaitSec: (snap.state === "ready" ? 0 : EST_COLD_START_SEC) + jobsAhead * EST_SECONDS_PER_JOB,
    };
    return opts?.detailed ? withQueue : toPublicGpuStudioStatus(withQueue);
  }

  /** Storage numbers; bucket name and bucket-wide totals only with `detailed: true` (admins). */
  public async getStorageStats(ownerId: string, opts?: { detailed?: boolean }): Promise<GenerationStorageStats> {
    return this.store.getStorageStats(ownerId, opts);
  }

  public getCachedStorageStats(ownerId: string, opts?: { detailed?: boolean }): GenerationStorageStats {
    return this.store.getCachedStats(ownerId, opts);
  }

  private toSnapshot(job: InternalUpscaleJob): UpscaleJobView {
    const now = Date.now();
    const elapsedMs = Math.max(0, (job.completedAt ?? now) - job.createdAt);
    const meta = getUpscaleModelMeta(job.input.engineModel);
    return {
      ...(job.charge ? { credits: job.charge.credits() } : {}),
      id: job.id,
      ownerId: job.ownerId,
      status: job.status,
      progress: job.progress,
      stageLabel: job.stageLabel,
      elapsedMs,
      createdAt: job.createdAt,
      completedAt: job.completedAt,
      expiresAt: job.expiresAt,
      ttlMs: job.ttlMs,
      storageProvider: job.storageProvider,
      sourceFileName: job.input.sourceFileName,
      originalWidth: job.originalWidth,
      originalHeight: job.originalHeight,
      width: job.width,
      height: job.height,
      factor: job.input.factor,
      targetPreset: job.input.targetPreset,
      tier: job.input.tier,
      engineModel: job.input.engineModel,
      modelLabel: meta.shortLabel,
      precision: job.precision,
      profile: job.input.profile,
      format: job.input.format,
      quality: job.input.quality,
      denoise: job.input.denoise,
      sharpen: job.input.sharpen,
      face: job.input.face,
      colorFix: job.input.colorFix,
      timeTakenMs: job.timeTakenMs,
      byteLength: job.byteLength,
      fileName: job.fileName,
      outputUrl: job.status === "completed" ? `/api/generations/${encodeURIComponent(job.id)}/file` : null,
      downloadUrl:
        job.status === "completed" ? `/api/generations/${encodeURIComponent(job.id)}/file?download=1` : null,
      sourceUrl: job.sourceGenId ? `/api/generations/${encodeURIComponent(job.sourceGenId)}/file` : null,
      error: job.error,
    };
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __frebiesUpscaleManager: UpscaleManagerCore | undefined;
}

export function getUpscaleManager(): UpscaleManagerCore {
  const cur = globalThis.__frebiesUpscaleManager as (UpscaleManagerCore & { revision?: number }) | undefined;
  if (!cur || cur.revision !== UPSCALE_MANAGER_REVISION) {
    const fresh = new UpscaleManagerCore();
    globalThis.__frebiesUpscaleManager = fresh;
    return fresh;
  }
  return cur;
}
