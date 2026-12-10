import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_VOCAL_SETTINGS,
  getVocalEngineMeta,
  VOCAL_ENGINE_MODELS,
  type VocalBitrate,
  type VocalChannelMode,
  type VocalEngineModel,
  type VocalJobSnapshot,
  type VocalJobStatus,
  type VocalOutputFormat,
  type VocalSampleRate,
  type VocalStemOutputMode,
} from "@/components/tool/audio/vocal/model";
import {
  buildWav,
  computeWavPeaks,
  ensureWavBuffer,
  parseWav,
  resolveFfmpegPath,
} from "@/lib/audio/wav-utils";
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
import {
  measureDecodedAudioSec,
  probeMediaFile,
  runMediaTool,
  safeInputArgs,
  type ProbeResult,
} from "@/lib/media/probe";
import {
  badRequest,
  ClientError,
  isClientError,
  rateLimited,
  tooLarge,
  unavailable,
  unsupportedMedia,
} from "@/lib/security/errors";
import { ConcurrencyLimiter } from "@/lib/security/rate-limit";
import {
  getGenerationStore,
  type GenerationStorageStats,
  type StorageProviderKind,
} from "@/lib/storage/generation-store";
import { isOwnStorageUrl } from "@/lib/storage/r2-client";
import { DEFAULT_GENERATION_TTL_MS } from "@/lib/storage/retention";

export const VOCAL_TOOL_SLUG = "audio/vocal-remover";
export const VOCAL_INST_TOOL_SLUG = "audio/vocal-inst";
export const VOCAL_SOURCE_TOOL_SLUG = "audio/vocal-source";
const VOCAL_MANAGER_REVISION = 4;
const CHUNK_SECONDS = 240; // 4-minute slices for reliable GPU separation

/** Active (queued or running) jobs one owner may have at once. */
const MAX_ACTIVE_JOBS_PER_OWNER = 3;
/** Jobs waiting to start across everyone. */
const MAX_QUEUED_JOBS = 50;
/** Longest source accepted (the tool promises up to 30 minutes). */
const MAX_SOURCE_DURATION_SEC = 30 * 60;
const PROBE_TIMEOUT_MS = 20_000;
const GENERIC_JOB_ERROR = "Vocal separation failed. Please try again.";
const CANCELED_JOB_ERROR = "Canceled.";
/** Rough GPU seconds per second of audio, per-job overhead and cold start, for queue estimates. */
const EST_SEC_PER_AUDIO_SEC = 0.3;
const EST_JOB_OVERHEAD_SEC = 8;
const EST_COLD_START_SEC = 120;

const VOCAL_STEM_MODES: readonly VocalStemOutputMode[] = ["both", "vocals", "instrumental"];
const VOCAL_SAMPLE_RATES: readonly VocalSampleRate[] = [44100, 48000, 24000];
const VOCAL_CHANNEL_MODES: readonly VocalChannelMode[] = ["stereo", "mono"];
const VOCAL_FORMATS: readonly VocalOutputFormat[] = ["mp3", "wav"];
const VOCAL_BITRATES: readonly VocalBitrate[] = [192, 256, 320];

class JobCanceledError extends Error {
  constructor() {
    super(CANCELED_JOB_ERROR);
    this.name = "JobCanceledError";
  }
}

/** Picks a known value, uses the fallback when the field is missing, and rejects anything else. */
function pickEnum<T extends string | number>(value: unknown, allowed: readonly T[], fallback: T, field: string): T {
  if (value === undefined || value === null || value === "") return fallback;
  const candidate =
    typeof value === "string" && typeof allowed[0] === "number" && value.trim() !== "" ? Number(value) : value;
  if ((allowed as readonly unknown[]).includes(candidate)) return candidate as T;
  throw badRequest(`Unknown ${field} setting.`, "BAD_SETTING", { field });
}

function pickBoolean(value: unknown, fallback: boolean, field: string): boolean {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "boolean") return value;
  if (value === "true" || value === "1" || value === 1) return true;
  if (value === "false" || value === "0" || value === 0) return false;
  throw badRequest(`Unknown ${field} setting.`, "BAD_SETTING", { field });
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
  return /https?:|\/\/|\b[\w-]+\.(ai|com|dev|net|io|fun|cn)\b|[A-Za-z]:\\|\/(tmp|app|usr|home|var)\/|ffmpeg|stderr|HTTP \d{3}|GPU Studio/i.test(
    text,
  )
    ? GENERIC_JOB_ERROR
    : text;
}

/** Content type for the stored source copy, from what the probe found (never from the client). */
function sourceMimeFromProbe(probe: ProbeResult): string {
  switch (probe.demuxer) {
    case "mp3":
      return "audio/mpeg";
    case "wav":
      return "audio/wav";
    case "flac":
      return "audio/flac";
    case "ogg":
      return "audio/ogg";
    case "aac":
      return "audio/aac";
    case "mov":
      return probe.hasVideo ? "video/mp4" : "audio/mp4";
    case "matroska":
      return probe.hasVideo ? "video/webm" : "audio/webm";
    default:
      return "application/octet-stream";
  }
}

/** Decode time limit, scaled to the track length. */
function decodeTimeoutMs(durationSec: number): number {
  return Math.round(Math.min(15 * 60_000, 120_000 + Math.max(0, durationSec) * 100));
}

/** Uploads having their real length measured at once: one per owner, three in all (each is a full decode). */
const measuring = new ConcurrencyLimiter(1, 3);

/** Largest file the GPU studio is sent in one request (its gateway takes 32 MB with the form around it). */
const FAST_PATH_MAX_BYTES = 22 * 1024 * 1024;

/**
 * The upload's first audio track alone, copied (not re-encoded) into a new Matroska file with no metadata,
 * for the GPU studio. The studio's ffmpeg guesses formats and has no time limit, so it never gets the upload
 * itself: only packets of the track whose decoded length was measured at enqueue.
 */
async function remuxAudioForStudio(source: Buffer, demuxer: string | undefined, durationSec: number): Promise<Buffer> {
  if (!demuxer) throw new Error("The source's demuxer is not known.");
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-vocal-mux-"));
  const inPath = path.join(workDir, "input.bin");
  const outPath = path.join(workDir, "audio.mka");
  try {
    await fsp.writeFile(inPath, source);
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...safeInputArgs(inPath, { demuxer }),
        "-map",
        "0:a:0",
        "-vn",
        "-sn",
        "-dn",
        "-c:a",
        "copy",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-t",
        String(Math.ceil(durationSec) + 1),
        "-fs",
        String(source.length + 1024 * 1024),
        "-f",
        "matroska",
        outPath,
      ],
      { timeoutMs: 60_000 },
    );
    return await fsp.readFile(outPath);
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** A job as the worker sends it: the snapshot, plus its credits while this process knows them. */
export type VocalJobView = VocalJobSnapshot & { credits?: JobCredits };

/** Optional hooks of one vocal job's creation (new jobs and retries). */
export type VocalJobHooks = {
  /**
   * Called with the decoded length (seconds) once it is measured, before anything is stored or queued, and
   * awaited: it returns the run's credits (the worker reserves them here); throw to refuse the job. Also
   * called with `refused: true` and the 30-minute limit for a file that plays longer than its header said,
   * just before that file is refused (the decode it cost counts toward the daily allowance, nothing is held).
   */
  onMeasured?: (
    durationSec: number,
    info: { jobId: string; refused?: boolean },
  ) => Promise<JobCharge | null | void> | JobCharge | null | void;
};

export type CreateVocalJobInput = {
  ownerId: string;
  sourceFileName: string;
  sourceMimeType: string;
  audioBuffer: Buffer;
  engineModel?: VocalEngineModel;
  stems?: VocalStemOutputMode;
  sampleRate?: VocalSampleRate;
  channelMode?: VocalChannelMode;
  debleed?: boolean;
  normalize?: boolean;
  keepBacking?: boolean;
  format?: VocalOutputFormat;
  bitrate?: VocalBitrate;
  metadata?: boolean;
};

type NormalizedVocalInput = {
  ownerId: string;
  sourceFileName: string;
  sourceMimeType: string;
  /** Demuxer the probe picked at enqueue; ffmpeg reads the source only through it. */
  sourceDemuxer?: string;
  engineModel: VocalEngineModel;
  stems: VocalStemOutputMode;
  sampleRate: VocalSampleRate;
  channelMode: VocalChannelMode;
  debleed: boolean;
  normalize: boolean;
  keepBacking: boolean;
  format: VocalOutputFormat;
  bitrate: VocalBitrate;
  metadata: boolean;
};

type InternalVocalJob = {
  id: string;
  ownerId: string;
  input: NormalizedVocalInput;
  tempSourceAudioPath: string | null;
  status: VocalJobStatus;
  progress: number;
  stageLabel: string;
  createdAt: number;
  completedAt: number | null;
  expiresAt: number;
  ttlMs: number;
  storageProvider: StorageProviderKind | null;
  sourceGenId: string | null;
  vocalsGenId: string | null;
  instrumentalGenId: string | null;
  durationSec: number;
  chunkCount: number;
  vocalsFileName: string | null;
  vocalsByteLength: number | null;
  vocalsPeaks: number[];
  instrumentalFileName: string | null;
  instrumentalByteLength: number | null;
  instrumentalPeaks: number[];
  error: string | null;
  /** When the job left the queue. */
  startedAt?: number | null;
  /** Set when the audio was sent to the GPU studio: from then on, stopping the job no longer gives its credits back. */
  workBegan?: boolean;
  /** Set when the owner deletes the job while it runs; it stops at its next checkpoint. */
  cancelRequested?: boolean;
  /**
   * The run's credits: captured when it is done, released when it fails or is deleted before its work began,
   * captured when it is deleted after that (settleStoppedRun). Never saved to disk.
   */
  charge?: JobCharge | null;
};

type VocalStoredMeta = {
  sourceGenId?: string | null;
  vocalsGenId?: string | null;
  instrumentalGenId?: string | null;
  sourceFileName?: string;
  durationSec?: number;
  chunkCount?: number;
  engineModel?: VocalEngineModel;
  modelLabel?: string;
  stems?: VocalStemOutputMode;
  sampleRate?: VocalSampleRate;
  channelMode?: VocalChannelMode;
  debleed?: boolean;
  normalize?: boolean;
  keepBacking?: boolean;
  format?: VocalOutputFormat;
  bitrate?: VocalBitrate;
  vocalsFileName?: string | null;
  vocalsByteLength?: number | null;
  vocalsPeaks?: number[];
  instrumentalFileName?: string | null;
  instrumentalByteLength?: number | null;
  instrumentalPeaks?: number[];
  stageLabel?: string;
};

function sanitizeStemBase(fileName: string): string {
  return (
    fileName
      .replace(/\.[^/.]+$/, "")
      .replace(/[^a-zA-Z0-9-_]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 44) || "track"
  );
}

function buildStemFileName(
  sourceFileName: string,
  suffix: "vocals" | "instrumental",
  format: VocalOutputFormat,
): string {
  return `${sanitizeStemBase(sourceFileName)}_${suffix}.${format}`;
}

function peakNormalizePcm16(pcmBuffer: Buffer, targetDbfs = -1.0): Buffer {
  if (pcmBuffer.length < 2) return pcmBuffer;
  const totalSamples = Math.floor(pcmBuffer.length / 2);
  let maxAbs = 0;
  for (let i = 0; i < totalSamples; i++) {
    const val = Math.abs(pcmBuffer.readInt16LE(i * 2));
    if (val > maxAbs) maxAbs = val;
  }
  if (maxAbs < 64) return pcmBuffer;

  const targetAmplitude = Math.pow(10, targetDbfs / 20) * 32767;
  const gain = targetAmplitude / maxAbs;
  if (Math.abs(gain - 1) < 0.03) return pcmBuffer;

  const out = Buffer.allocUnsafe(pcmBuffer.length);
  for (let i = 0; i < totalSamples; i++) {
    const scaled = Math.round(pcmBuffer.readInt16LE(i * 2) * gain);
    out.writeInt16LE(Math.max(-32768, Math.min(32767, scaled)), i * 2);
  }
  return out;
}

async function decodeToWorkingWav(
  sourceBuffer: Buffer,
  sampleRate: VocalSampleRate,
  channelMode: VocalChannelMode,
  source: { demuxer?: string; durationSec: number },
): Promise<Buffer> {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw new Error("ffmpeg binary not available to decode audio.");
  }
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-vocal-dec-"));
  const inPath = path.join(workDir, "input.bin");
  const outPath = path.join(workDir, "decoded.wav");
  try {
    await fsp.writeFile(inPath, sourceBuffer);
    // The upload is read only through the demuxer the probe allowed (probed again if not known).
    const probe = source.demuxer
      ? { demuxer: source.demuxer }
      : await probeMediaFile(inPath, {
          kinds: ["audio", "video"],
          maxDurationSec: MAX_SOURCE_DURATION_SEC,
          timeoutMs: PROBE_TIMEOUT_MS,
        });
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...safeInputArgs(inPath, probe),
        "-map",
        "0:a:0",
        "-vn",
        "-acodec",
        "pcm_s16le",
        "-ar",
        String(sampleRate),
        "-ac",
        channelMode === "mono" ? "1" : "2",
        // Cut by sample count, not by the file's own timestamps; -fs stops it at the same length anyway.
        "-af",
        "asetpts=N/SR/TB",
        "-t",
        String(MAX_SOURCE_DURATION_SEC),
        "-fs",
        String(MAX_SOURCE_DURATION_SEC * sampleRate * (channelMode === "mono" ? 2 : 4) + 1024 * 1024),
        outPath,
      ],
      { timeoutMs: decodeTimeoutMs(source.durationSec) },
    );
    return await fsp.readFile(outPath);
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

async function applyHighpassAndEncode(
  pcmData: Buffer,
  sampleRate: number,
  numChannels: number,
  options: {
    applyDebleedHighpass: boolean;
    highpassHz: number;
    normalize: boolean;
    format: VocalOutputFormat;
    bitrate: VocalBitrate;
    metadata: boolean;
    title: string;
  },
): Promise<{ buffer: Buffer; mimeType: string; peaks: number[] }> {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) {
    throw new Error("ffmpeg binary not available for audio encoding.");
  }

  let processedPcm = pcmData;
  if (options.applyDebleedHighpass) {
    const hpWorkDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-vocal-hp-"));
    const hpIn = path.join(hpWorkDir, "in.wav");
    const hpOut = path.join(hpWorkDir, "hp.wav");
    try {
      await fsp.writeFile(hpIn, buildWav(processedPcm, sampleRate, numChannels, 16, 1));
      await runMediaTool(
        "ffmpeg",
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          ...safeInputArgs(hpIn, { demuxer: "wav" }),
          "-af",
          `highpass=f=${options.highpassHz}`,
          "-acodec",
          "pcm_s16le",
          "-ar",
          String(sampleRate),
          "-ac",
          String(numChannels),
          hpOut,
        ],
        { timeoutMs: 90_000 },
      );
      const hpWav = await fsp.readFile(hpOut);
      processedPcm = parseWav(hpWav).pcmData;
    } finally {
      await fsp.rm(hpWorkDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  if (options.normalize) {
    processedPcm = peakNormalizePcm16(processedPcm, -1.0);
  }

  const peaks = computeWavPeaks(processedPcm, 16, numChannels, 80);
  const wavBuffer = buildWav(processedPcm, sampleRate, numChannels, 16, 1);

  if (options.format === "wav" && !options.metadata) {
    return {
      buffer: wavBuffer,
      mimeType: "audio/wav",
      peaks,
    };
  }

  const encWorkDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-vocal-enc-"));
  const encIn = path.join(encWorkDir, "master.wav");
  const encOut = path.join(encWorkDir, `out.${options.format}`);
  try {
    await fsp.writeFile(encIn, wavBuffer);
    const args: string[] = ["-y", "-hide_banner", "-loglevel", "error", ...safeInputArgs(encIn, { demuxer: "wav" })];
    if (options.metadata) {
      args.push("-metadata", `title=${options.title}`, "-metadata", "artist=frebies Vocal Studio");
    } else {
      args.push("-map_metadata", "-1");
    }
    if (options.format === "mp3") {
      args.push("-c:a", "libmp3lame", "-b:a", `${options.bitrate}k`, encOut);
    } else {
      args.push("-c:a", "pcm_s16le", encOut);
    }
    await runMediaTool("ffmpeg", args, { timeoutMs: 120_000 });
    const outBuf = await fsp.readFile(encOut);
    return {
      buffer: outBuf,
      mimeType: options.format === "mp3" ? "audio/mpeg" : "audio/wav",
      peaks,
    };
  } finally {
    await fsp.rm(encWorkDir, { recursive: true, force: true }).catch(() => {});
  }
}

class VocalManagerCore {
  public readonly revision = VOCAL_MANAGER_REVISION;
  private readonly store = getGenerationStore();
  private readonly cacheRoot = path.join(os.tmpdir(), "frebies-vocal-cache");
  private readonly jobs = new Map<string, InternalVocalJob>();
  private readonly pendingQueue: string[] = [];
  private readonly pendingSourceUploads = new Map<string, Promise<unknown>>();
  /** Jobs deleted while running: hidden from the owner, kept here until they stop. */
  private readonly canceling = new Map<string, InternalVocalJob>();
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
          const parsed = JSON.parse(await fsp.readFile(full, "utf8")) as InternalVocalJob;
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
            parsed.error = "Interrupted by worker restart. Click Retry to separate again.";
            parsed.stageLabel = "Interrupted";
          }
          parsed.error = sanitizeStoredJobError(parsed.error);
          this.jobs.set(parsed.id, parsed);
        } catch {
          await fsp.unlink(full).catch(() => {});
        }
      }
    } catch {
      // Ignore missing temp directory
    }

    const stored = await this.store.listGenerations<VocalStoredMeta>({
      toolSlug: VOCAL_TOOL_SLUG,
      limit: 80,
    });

    for (const rec of stored) {
      if (this.jobs.has(rec.id)) continue;
      const meta = (rec.meta ?? {}) as VocalStoredMeta;
      const engineModel: VocalEngineModel = VOCAL_ENGINE_MODELS.some((m) => m.id === meta.engineModel)
        ? (meta.engineModel as VocalEngineModel)
        : "bs_roformer";
      const stems: VocalStemOutputMode =
        meta.stems === "vocals" || meta.stems === "instrumental" || meta.stems === "both"
          ? meta.stems
          : "both";
      const sampleRate: VocalSampleRate =
        meta.sampleRate === 24000 || meta.sampleRate === 48000 || meta.sampleRate === 44100
          ? meta.sampleRate
          : 44100;
      const channelMode: VocalChannelMode = meta.channelMode === "mono" ? "mono" : "stereo";
      const format: VocalOutputFormat = meta.format === "wav" ? "wav" : "mp3";
      const bitrate: VocalBitrate =
        meta.bitrate === 192 || meta.bitrate === 256 || meta.bitrate === 320 ? meta.bitrate : 320;

      this.jobs.set(rec.id, {
        id: rec.id,
        ownerId: rec.ownerId,
        input: {
          ownerId: rec.ownerId,
          sourceFileName: meta.sourceFileName || rec.fileName,
          sourceMimeType: rec.mimeType,
          engineModel,
          stems,
          sampleRate,
          channelMode,
          debleed: meta.debleed ?? DEFAULT_VOCAL_SETTINGS.debleed,
          normalize: meta.normalize ?? DEFAULT_VOCAL_SETTINGS.normalize,
          keepBacking: meta.keepBacking ?? DEFAULT_VOCAL_SETTINGS.keepBacking,
          format,
          bitrate,
          metadata: DEFAULT_VOCAL_SETTINGS.metadata,
        },
        tempSourceAudioPath: null,
        status: "completed",
        progress: 100,
        stageLabel: meta.stageLabel || "Completed",
        createdAt: rec.createdAt,
        completedAt: rec.completedAt,
        expiresAt: rec.expiresAt,
        ttlMs: rec.ttlMs,
        storageProvider: rec.storageProvider,
        sourceGenId: meta.sourceGenId ?? `${rec.id}_src`,
        vocalsGenId: meta.vocalsGenId ?? (stems === "instrumental" ? null : rec.id),
        instrumentalGenId:
          meta.instrumentalGenId ??
          (stems === "both" ? `${rec.id}_inst` : stems === "instrumental" ? rec.id : null),
        durationSec: meta.durationSec ?? 0,
        chunkCount: meta.chunkCount ?? 1,
        vocalsFileName: meta.vocalsFileName ?? null,
        vocalsByteLength: meta.vocalsByteLength ?? null,
        vocalsPeaks: Array.isArray(meta.vocalsPeaks) ? meta.vocalsPeaks : [],
        instrumentalFileName: meta.instrumentalFileName ?? null,
        instrumentalByteLength: meta.instrumentalByteLength ?? null,
        instrumentalPeaks: Array.isArray(meta.instrumentalPeaks) ? meta.instrumentalPeaks : [],
        error: null,
      });
    }
  }

  private async persistJobState(job: InternalVocalJob): Promise<void> {
    await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
    const serializable: InternalVocalJob = {
      ...job,
      tempSourceAudioPath: null,
      charge: undefined,
    };
    await fsp
      .writeFile(path.join(this.cacheRoot, "jobs", `${job.id}.json`), JSON.stringify(serializable))
      .catch(() => {});
  }

  private isActiveJob(job: InternalVocalJob): boolean {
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
        `You can have ${MAX_ACTIVE_JOBS_PER_OWNER} separations going at once. Wait for one to finish.`,
        30,
        "TOO_MANY_ACTIVE_JOBS",
      );
    }
    if (waiting >= MAX_QUEUED_JOBS) {
      throw rateLimited("The vocal remover is busy right now. Please try again in a few minutes.", 60, "QUEUE_FULL");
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

  /** The one place vocal jobs are created (new jobs and retries). */
  public async enqueueJob(rawInput: CreateVocalJobInput, hooks?: VocalJobHooks): Promise<VocalJobView> {
    await this.ensureInitialized();
    this.assertCapacity(rawInput.ownerId);
    const releaseSlot = this.reserveSlot(rawInput.ownerId);
    try {
      return await this.createJob(rawInput, hooks);
    } finally {
      releaseSlot();
    }
  }

  private async createJob(rawInput: CreateVocalJobInput, hooks?: VocalJobHooks): Promise<VocalJobView> {
    const id = `voc_${crypto.randomBytes(6).toString("hex")}`;
    const now = Date.now();
    const ttlMs = DEFAULT_GENERATION_TTL_MS;

    // Every enum setting is checked: a missing one takes its default, an unknown one is rejected.
    const engineModel = pickEnum(
      rawInput.engineModel,
      VOCAL_ENGINE_MODELS.map((m) => m.id),
      DEFAULT_VOCAL_SETTINGS.engineModel,
      "model",
    );
    const stems = pickEnum(rawInput.stems, VOCAL_STEM_MODES, DEFAULT_VOCAL_SETTINGS.stems, "stems");
    const sampleRate = pickEnum(rawInput.sampleRate, VOCAL_SAMPLE_RATES, DEFAULT_VOCAL_SETTINGS.sampleRate, "sample rate");
    const channelMode = pickEnum(rawInput.channelMode, VOCAL_CHANNEL_MODES, DEFAULT_VOCAL_SETTINGS.channelMode, "channels");
    const format = pickEnum(rawInput.format, VOCAL_FORMATS, DEFAULT_VOCAL_SETTINGS.format, "format");
    const bitrate = pickEnum(rawInput.bitrate, VOCAL_BITRATES, DEFAULT_VOCAL_SETTINGS.bitrate, "bitrate");
    // The yes/no settings too, before anything is measured or reserved.
    const debleed = pickBoolean(rawInput.debleed, DEFAULT_VOCAL_SETTINGS.debleed, "de-bleed");
    const normalize = pickBoolean(rawInput.normalize, DEFAULT_VOCAL_SETTINGS.normalize, "normalize");
    const keepBacking = pickBoolean(rawInput.keepBacking, DEFAULT_VOCAL_SETTINGS.keepBacking, "backing vocals");
    const metadata = pickBoolean(rawInput.metadata, DEFAULT_VOCAL_SETTINGS.metadata, "metadata");

    if (rawInput.audioBuffer.length === 0) {
      throw badRequest("The audio file is empty.");
    }

    const sourceFileName = String(rawInput.sourceFileName ?? "").trim().slice(0, 140) || "audio-track.mp3";

    // Probe before queueing: only plain audio or video files with sound, at most 30 minutes long.
    // The measured length is stored on the job before it is queued.
    await fsp.mkdir(path.join(this.cacheRoot, "tmp"), { recursive: true });
    const tempSourceAudioPath = path.join(this.cacheRoot, "tmp", `${id}.bin`);
    await fsp.writeFile(tempSourceAudioPath, rawInput.audioBuffer);
    let probe: ProbeResult;
    try {
      probe = await probeMediaFile(tempSourceAudioPath, {
        kinds: ["audio", "video"],
        maxDurationSec: MAX_SOURCE_DURATION_SEC,
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      if (!probe.hasAudio) {
        throw unsupportedMedia("This file has no audio track.");
      }
    } catch (err) {
      await fsp.unlink(tempSourceAudioPath).catch(() => {});
      if (isClientError(err)) throw err;
      console.warn("[vocal] source probe failed:", err instanceof Error ? err.message : err);
      throw unsupportedMedia("We couldn't read this file. Try an MP3, WAV or M4A.");
    }

    // The header's length can be a lie, so the samples that really decode are counted as well (the decode
    // stops just past the limit). That count is the job's length.
    const releaseMeasure = measuring.tryAcquire(rawInput.ownerId);
    if (!releaseMeasure) {
      await fsp.unlink(tempSourceAudioPath).catch(() => {});
      if (measuring.inUse(rawInput.ownerId) > 0) {
        throw rateLimited("Your last upload is still being checked. Try again in a moment.", 10);
      }
      throw new ClientError(503, "BUSY", "The vocal remover is busy right now. Try again in a minute.", {
        retryAfterSec: 15,
      });
    }
    let decodedSec: number;
    try {
      decodedSec = await measureDecodedAudioSec(tempSourceAudioPath, probe, { maxSec: MAX_SOURCE_DURATION_SEC });
    } catch (err) {
      await fsp.unlink(tempSourceAudioPath).catch(() => {});
      if (isClientError(err)) throw err;
      console.warn("[vocal] source decode failed:", err instanceof Error ? err.message : err);
      throw unsupportedMedia("We couldn't read this file. Try an MP3, WAV or M4A.");
    } finally {
      releaseMeasure();
    }
    if (decodedSec > MAX_SOURCE_DURATION_SEC) {
      await fsp.unlink(tempSourceAudioPath).catch(() => {});
      // It plays longer than its header said: measuring it cost a full decode, so it counts (no credits).
      try {
        await hooks?.onMeasured?.(MAX_SOURCE_DURATION_SEC, { jobId: id, refused: true });
      } catch {
        // Over the allowance already; refused either way.
      }
      console.warn(`[vocal] ${rawInput.ownerId}: header said ${probe.durationSec.toFixed(1)} s, audio plays longer than the limit`);
      throw tooLarge("This file is longer than 30 minutes.", { maxDurationSec: MAX_SOURCE_DURATION_SEC });
    }
    if (!(decodedSec >= 0.1)) {
      await fsp.unlink(tempSourceAudioPath).catch(() => {});
      throw unsupportedMedia("No audio could be decoded from this file.");
    }
    const durationSec = Math.max(0.1, Math.round(decodedSec * 10) / 10);
    // The run's credits are reserved here: after the decoded length is known, before anything is stored or queued.
    let charge: JobCharge | null = null;
    try {
      charge = (await hooks?.onMeasured?.(durationSec, { jobId: id })) ?? null;
    } catch (err) {
      await fsp.unlink(tempSourceAudioPath).catch(() => {});
      throw err;
    }

    const normalized: NormalizedVocalInput = {
      ownerId: rawInput.ownerId,
      sourceFileName,
      sourceMimeType: sourceMimeFromProbe(probe),
      sourceDemuxer: probe.demuxer,
      engineModel,
      stems,
      sampleRate,
      channelMode,
      debleed,
      normalize,
      keepBacking,
      format,
      bitrate,
      metadata,
    };

    const sourceGenId = `${id}_src`;
    const sourceUploadPromise = this.store
      .saveArtifact({
        id: sourceGenId,
        toolSlug: VOCAL_SOURCE_TOOL_SLUG,
        ownerId: normalized.ownerId,
        fileName: normalized.sourceFileName,
        mimeType: normalized.sourceMimeType,
        buffer: rawInput.audioBuffer,
        createdAt: now,
        completedAt: now,
        ttlMs,
        meta: { parentVocalJobId: id },
      })
      .catch((err) => {
        console.warn(`[vocal] job ${id}: source copy not stored:`, err instanceof Error ? err.message : err);
        return null;
      });
    this.pendingSourceUploads.set(id, sourceUploadPromise);

    const job: InternalVocalJob = {
      id,
      ownerId: normalized.ownerId,
      input: normalized,
      tempSourceAudioPath,
      status: "queued",
      progress: 5,
      stageLabel: "Queued for GPU stem separation...",
      createdAt: now,
      completedAt: null,
      expiresAt: now + ttlMs,
      ttlMs,
      storageProvider: null,
      sourceGenId,
      vocalsGenId: stems === "instrumental" ? null : id,
      instrumentalGenId: stems === "both" ? `${id}_inst` : stems === "instrumental" ? id : null,
      durationSec,
      chunkCount: 1,
      vocalsFileName:
        stems === "instrumental" ? null : buildStemFileName(normalized.sourceFileName, "vocals", format),
      vocalsByteLength: null,
      vocalsPeaks: [],
      instrumentalFileName:
        stems === "vocals" ? null : buildStemFileName(normalized.sourceFileName, "instrumental", format),
      instrumentalByteLength: null,
      instrumentalPeaks: [],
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
          : "Queued for stem separation...";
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

  private throwIfCanceled(job: InternalVocalJob): void {
    if (job.cancelRequested) throw new JobCanceledError();
  }

  /** The ids a job's stems are stored under (the vocals under the job's own id, the instrumental under `_inst`). */
  private outputIdsOf(job: InternalVocalJob): string[] {
    return Array.from(new Set([job.id, job.vocalsGenId, job.instrumentalGenId].filter((x): x is string => Boolean(x))));
  }

  private async executeJob(job: InternalVocalJob): Promise<void> {
    // Started from here on (set before the first await, so a delete from now on cancels instead).
    job.startedAt = Date.now();
    /** The stems are being (or were) stored: removed again if the job does not complete. */
    let saving = false;
    try {
      let sourceBuffer: Buffer | null = null;
      if (job.tempSourceAudioPath) {
        sourceBuffer = await fsp.readFile(job.tempSourceAudioPath).catch(() => null);
      }
      if (!sourceBuffer && job.sourceGenId) {
        const asset = await this.store.readArtifact(job.sourceGenId, job.ownerId);
        sourceBuffer = asset?.buffer ?? null;
      }
      if (!sourceBuffer) {
        throw new Error("Original audio file could not be loaded.");
      }
      this.throwIfCanceled(job);

      const modelMeta = getVocalEngineMeta(job.input.engineModel);
      const returnVocals = job.input.stems !== "instrumental";
      const returnInstrumental = job.input.stems !== "vocals";
      const baseUrl = getGpuStudioBaseUrl();
      const authHeaders = buildGpuStudioAuthHeaders();
      const highpassHz = job.input.keepBacking ? 70 : 95;
      const titleBase = sanitizeStemBase(job.input.sourceFileName);

      job.status = "waiting_for_server";
      job.progress = 15;
      job.stageLabel = `Getting ${modelMeta.shortLabel} ready...`;

      const gpuSnap = await ensureGpuStudioReady(240_000, { requireProUpscaler: false });
      this.throwIfCanceled(job);
      if (gpuSnap.state !== "ready") {
        console.warn(`[vocal] job ${job.id}: GPU studio not ready: ${gpuSnap.lastError ?? gpuSnap.state}`);
        throw unavailable("The vocal remover did not start in time. Please try again in a few minutes.");
      }

      // Fast single-pass path: send compressed source directly via multipart to /separate/upload
      // and let the L20 host encode final MP3 (or lossless FLAC for WAV) + compute peaks in parallel.
      // Eliminates 4x uncompressed base64 WAV round-trips AND slow 2-vCPU FFmpeg encoding on Compiler2!
      let vocalsOut: { buffer: Buffer; mimeType: string; peaks: number[] } | null = null;
      let instOut: { buffer: Buffer; mimeType: string; peaks: number[] } | null = null;
      let usedFastSinglePass = false;

      const wantDirectMp3 = job.input.format === "mp3";
      const remoteFormat = wantDirectMp3 ? "mp3" : "flac";
      // The studio gets a clean copy of the measured audio track, never the upload; if that copy can't be
      // made, the job takes the chunked path below (decoded here, with the same length cap).
      const studioUpload =
        sourceBuffer.length <= FAST_PATH_MAX_BYTES
          ? await remuxAudioForStudio(sourceBuffer, job.input.sourceDemuxer, job.durationSec).catch((err) => {
              console.warn(
                `[vocal] job ${job.id}: no clean copy for the fast path, using chunks:`,
                err instanceof Error ? err.message.slice(0, 300) : err,
              );
              return null;
            })
          : null;
      const canTryFastSinglePass = Boolean(studioUpload && studioUpload.length <= FAST_PATH_MAX_BYTES);
      let directVocalsTarget: Awaited<ReturnType<typeof this.store.prepareDirectUploadTarget>> = null;
      let directInstTarget: Awaited<ReturnType<typeof this.store.prepareDirectUploadTarget>> = null;
      let directVocalsByteLength = 0;
      let directInstByteLength = 0;

      if (canTryFastSinglePass) {
        try {
          if (wantDirectMp3) {
            const primaryIsInstOnly = job.input.stems === "instrumental";
            const [vTgt, iTgt] = await Promise.all([
              returnVocals && job.vocalsGenId && job.vocalsFileName
                ? this.store.prepareDirectUploadTarget({
                    id: job.vocalsGenId,
                    toolSlug: VOCAL_TOOL_SLUG,
                    ownerId: job.ownerId,
                    fileName: job.vocalsFileName,
                    mimeType: "audio/mpeg",
                    ttlMs: job.ttlMs,
                  }).catch(() => null)
                : Promise.resolve(null),
              returnInstrumental && job.instrumentalGenId && job.instrumentalFileName
                ? this.store.prepareDirectUploadTarget({
                    id: job.instrumentalGenId,
                    toolSlug: primaryIsInstOnly ? VOCAL_TOOL_SLUG : VOCAL_INST_TOOL_SLUG,
                    ownerId: job.ownerId,
                    fileName: job.instrumentalFileName,
                    mimeType: "audio/mpeg",
                    ttlMs: job.ttlMs,
                  }).catch(() => null)
                : Promise.resolve(null),
            ]);
            directVocalsTarget = vTgt;
            directInstTarget = iTgt;
          }

          job.status = "separating";
          job.progress = 32;
          job.stageLabel = `Separating stems with ${modelMeta.shortLabel}...`;

          const fastRes = await withGpuStudioLock(
            async () => {
              // Deleted while waiting for the GPU: give the slot straight back.
              this.throwIfCanceled(job);
              job.workBegan = true;
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 300_000);
              try {
                const form = new FormData();
                form.append("file", new Blob([new Uint8Array(studioUpload!)], { type: "audio/x-matroska" }), "audio.mka");
                form.append("model", job.input.engineModel);
                form.append("sample_rate", String(job.input.sampleRate));
                form.append("mono", job.input.channelMode === "mono" ? "true" : "false");
                form.append("return_vocals", returnVocals ? "true" : "false");
                form.append("return_instrumental", returnInstrumental ? "true" : "false");
                form.append("output_format", remoteFormat);
                form.append("bitrate", String(job.input.bitrate));
                form.append("apply_debleed_highpass", job.input.debleed ? "true" : "false");
                form.append("highpass_hz", String(highpassHz));
                form.append("normalize", job.input.normalize ? "true" : "false");
                form.append("compute_peaks", "true");
                form.append("title_base", titleBase);
                form.append("metadata", job.input.metadata ? "true" : "false");
                // The studio only ever gets upload URLs on our own bucket.
                if (directVocalsTarget?.putUrl && isOwnStorageUrl(directVocalsTarget.putUrl)) {
                  form.append("vocals_put_url", directVocalsTarget.putUrl);
                }
                if (directInstTarget?.putUrl && isOwnStorageUrl(directInstTarget.putUrl)) {
                  form.append("instrumental_put_url", directInstTarget.putUrl);
                }

                const res = await fetch(`${baseUrl}/separate/upload`, {
                  method: "POST",
                  headers: authHeaders,
                  body: form,
                  signal: controller.signal,
                  cache: "no-store",
                });
                const text = await res.text();
                return { status: res.status, text };
              } finally {
                clearTimeout(timer);
              }
            },
            (pos) => {
              job.stageLabel = `Waiting in line (#${pos})...`;
            },
          );

          if (fastRes.status >= 200 && fastRes.status < 300) {
            const payload = JSON.parse(fastRes.text) as {
              duration_sec?: number;
              output_format?: string;
              vocals_base64?: string | null;
              instrumental_base64?: string | null;
              vocals_uploaded_direct?: boolean;
              instrumental_uploaded_direct?: boolean;
              vocals_byte_length?: number;
              instrumental_byte_length?: number;
              vocals_peaks?: number[] | null;
              instrumental_peaks?: number[] | null;
            };
            const hasV = !returnVocals || Boolean(payload.vocals_uploaded_direct && payload.vocals_byte_length) || Boolean(payload.vocals_base64);
            const hasI = !returnInstrumental || Boolean(payload.instrumental_uploaded_direct && payload.instrumental_byte_length) || Boolean(payload.instrumental_base64);
            if (hasV && hasI) {
              // durationSec stays the length measured at enqueue; the studio's figure is only a fallback.
              if (!(job.durationSec > 0) && typeof payload.duration_sec === "number" && payload.duration_sec > 0) {
                job.durationSec = Math.round(payload.duration_sec * 10) / 10;
              }
              job.chunkCount = 1;
              job.status = "post_processing";
              job.progress = 88;
              job.stageLabel = `Saving ${job.input.format.toUpperCase()} stems...`;

              if (payload.vocals_uploaded_direct && payload.vocals_byte_length) {
                directVocalsByteLength = payload.vocals_byte_length;
                vocalsOut = {
                  buffer: Buffer.alloc(0),
                  mimeType: "audio/mpeg",
                  peaks: Array.isArray(payload.vocals_peaks) ? payload.vocals_peaks : [],
                };
              }
              if (payload.instrumental_uploaded_direct && payload.instrumental_byte_length) {
                directInstByteLength = payload.instrumental_byte_length;
                instOut = {
                  buffer: Buffer.alloc(0),
                  mimeType: "audio/mpeg",
                  peaks: Array.isArray(payload.instrumental_peaks) ? payload.instrumental_peaks : [],
                };
              }

              const rawV = !payload.vocals_uploaded_direct && returnVocals && payload.vocals_base64
                ? Buffer.from(payload.vocals_base64, "base64")
                : null;
              const rawI = !payload.instrumental_uploaded_direct && returnInstrumental && payload.instrumental_base64
                ? Buffer.from(payload.instrumental_base64, "base64")
                : null;

              const [finalV, finalI] = await Promise.all([
                rawV
                  ? wantDirectMp3
                    ? Promise.resolve(rawV)
                    : ensureWavBuffer(rawV)
                  : Promise.resolve(null),
                rawI
                  ? wantDirectMp3
                    ? Promise.resolve(rawI)
                    : ensureWavBuffer(rawI)
                  : Promise.resolve(null),
              ]);

              if (finalV) {
                vocalsOut = {
                  buffer: finalV,
                  mimeType: wantDirectMp3 ? "audio/mpeg" : "audio/wav",
                  peaks: Array.isArray(payload.vocals_peaks) ? payload.vocals_peaks : [],
                };
              }
              if (finalI) {
                instOut = {
                  buffer: finalI,
                  mimeType: wantDirectMp3 ? "audio/mpeg" : "audio/wav",
                  peaks: Array.isArray(payload.instrumental_peaks) ? payload.instrumental_peaks : [],
                };
              }
              usedFastSinglePass = true;
            }
          }
        } catch (err) {
          if (err instanceof JobCanceledError) throw err;
          // Fall back cleanly to chunked WAV path below (e.g. if single response exceeded 32 MB gateway limit)
          console.warn(`[vocal] job ${job.id}: fast path failed, using chunks:`, err instanceof Error ? err.message : err);
          usedFastSinglePass = false;
        }
      }
      this.throwIfCanceled(job);

      if (!usedFastSinglePass) {
        job.status = "extracting";
        job.progress = 18;
        job.stageLabel = `Decoding ${job.input.sampleRate / 1000} kHz ${job.input.channelMode} audio...`;

        const workingWav = await decodeToWorkingWav(sourceBuffer, job.input.sampleRate, job.input.channelMode, {
          demuxer: job.input.sourceDemuxer,
          durationSec: job.durationSec,
        });
        this.throwIfCanceled(job);
        const parsed = parseWav(workingWav);
        const bytesPerSec = parsed.sampleRate * parsed.numChannels * 2;
        const durationSec = bytesPerSec > 0 ? parsed.pcmData.length / bytesPerSec : 0;
        // durationSec stays the length measured at enqueue; the decoded length is only a fallback.
        if (!(job.durationSec > 0)) job.durationSec = Math.round(durationSec * 10) / 10;

        // Cap each WAV chunk so request AND dual-stem JSON payloads stay safely under
        // ModelScope API gateway's 32 MB (33,554,432 byte) body limit even at 48 kHz Stereo.
        const frameAlign = Math.max(2, parsed.numChannels * 2);
        const maxRawChunkBytes =
          job.input.stems === "both" ? 8 * 1024 * 1024 : 14 * 1024 * 1024;
        const rawChunkBytes = Math.min(CHUNK_SECONDS * bytesPerSec, maxRawChunkBytes);
        const chunkBytes = Math.max(frameAlign, Math.floor(rawChunkBytes / frameAlign) * frameAlign);
        const totalChunks = Math.max(1, Math.ceil(parsed.pcmData.length / chunkBytes));
        job.chunkCount = totalChunks;

        const headers = {
          "Content-Type": "application/json",
          ...authHeaders,
        };

        const vocalPcmParts: Buffer[] = [];
        const instPcmParts: Buffer[] = [];

        for (let i = 0; i < totalChunks; i++) {
          const startByte = i * chunkBytes;
          const endByte = Math.min(parsed.pcmData.length, (i + 1) * chunkBytes);
          const alignedEnd = Math.floor(endByte / frameAlign) * frameAlign;
          if (alignedEnd <= startByte) continue;

          job.status = "separating";
          const pctBase = 26 + Math.round((i / totalChunks) * 54);
          job.progress = pctBase;
          job.stageLabel =
            totalChunks > 1
              ? `Separating stems (${modelMeta.shortLabel}) · chunk ${i + 1}/${totalChunks}...`
              : `Separating stems with ${modelMeta.shortLabel}...`;

          const chunkWav = buildWav(
            parsed.pcmData.subarray(startByte, alignedEnd),
            parsed.sampleRate,
            parsed.numChannels,
            16,
            1,
          );

          this.throwIfCanceled(job);
          const sepResult = await withGpuStudioLock(
            async () => {
              this.throwIfCanceled(job);
              job.workBegan = true;
              const controller = new AbortController();
              const timer = setTimeout(() => controller.abort(), 300_000);
              try {
                const res = await fetch(`${baseUrl}/separate`, {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    audio_base64: chunkWav.toString("base64"),
                    model: job.input.engineModel,
                    sample_rate: parsed.sampleRate,
                    mono: job.input.channelMode === "mono",
                    return_vocals: returnVocals,
                    return_instrumental: returnInstrumental,
                    output_format: "flac",
                  }),
                  signal: controller.signal,
                  cache: "no-store",
                });
                const text = await res.text();
                return { status: res.status, text };
              } finally {
                clearTimeout(timer);
              }
            },
            (pos) => {
              job.stageLabel = `Waiting in line (#${pos})...`;
            },
          );
          const httpStatus = sepResult.status;
          const rawText = sepResult.text;

          if (httpStatus < 200 || httpStatus >= 300) {
            throw this.gpuFailure(job, httpStatus, rawText);
          }

          const payload = JSON.parse(rawText) as {
            vocals_base64?: string;
            instrumental_base64?: string;
            detail?: string;
            error?: string;
          };

          if (returnVocals) {
            if (!payload.vocals_base64) {
              throw new Error(payload.detail || payload.error || "GPU Studio returned empty vocals stem.");
            }
            const vWav = await ensureWavBuffer(Buffer.from(payload.vocals_base64, "base64"));
            vocalPcmParts.push(parseWav(vWav).pcmData);
          }

          if (returnInstrumental) {
            if (!payload.instrumental_base64) {
              throw new Error(
                payload.detail || payload.error || "GPU Studio returned empty instrumental stem.",
              );
            }
            const iWav = await ensureWavBuffer(Buffer.from(payload.instrumental_base64, "base64"));
            instPcmParts.push(parseWav(iWav).pcmData);
          }
        }

        job.status = "post_processing";
        job.progress = 85;
        job.stageLabel = `Applying DSP & encoding ${job.input.format.toUpperCase()} stems...`;

        const [vEncoded, iEncoded] = await Promise.all([
          returnVocals
            ? applyHighpassAndEncode(Buffer.concat(vocalPcmParts), parsed.sampleRate, parsed.numChannels, {
                applyDebleedHighpass: job.input.debleed,
                highpassHz,
                normalize: job.input.normalize,
                format: job.input.format,
                bitrate: job.input.bitrate,
                metadata: job.input.metadata,
                title: `${titleBase} (Vocals)`,
              })
            : Promise.resolve(null),
          returnInstrumental
            ? applyHighpassAndEncode(Buffer.concat(instPcmParts), parsed.sampleRate, parsed.numChannels, {
                applyDebleedHighpass: false,
                highpassHz,
                normalize: job.input.normalize,
                format: job.input.format,
                bitrate: job.input.bitrate,
                metadata: job.input.metadata,
                title: `${titleBase} (Instrumental)`,
              })
            : Promise.resolve(null),
        ]);
        vocalsOut = vEncoded;
        instOut = iEncoded;
      }

      const pendingSrc = this.pendingSourceUploads.get(job.id);
      if (pendingSrc) {
        await pendingSrc;
        this.pendingSourceUploads.delete(job.id);
      }
      this.throwIfCanceled(job);

      // Neither stem is served until the job is done and charged: the first one saved can't be fetched while
      // the second is still saving, and a delete or a failure from here on leaves nothing downloadable.
      this.store.withhold(this.outputIdsOf(job));
      saving = true;

      const completedAt = Date.now();
      const stageLabel = `Ready (${modelMeta.shortLabel} · ${job.input.sampleRate / 1000} kHz ${job.input.format.toUpperCase()})`;

      job.vocalsByteLength = directVocalsByteLength > 0 ? directVocalsByteLength : vocalsOut?.buffer.length ?? null;
      job.vocalsPeaks = vocalsOut?.peaks ?? [];
      job.instrumentalByteLength = directInstByteLength > 0 ? directInstByteLength : instOut?.buffer.length ?? null;
      job.instrumentalPeaks = instOut?.peaks ?? [];

      const commonMeta: VocalStoredMeta = {
        sourceGenId: job.sourceGenId,
        vocalsGenId: job.vocalsGenId,
        instrumentalGenId: job.instrumentalGenId,
        sourceFileName: job.input.sourceFileName,
        durationSec: job.durationSec,
        chunkCount: job.chunkCount,
        engineModel: job.input.engineModel,
        modelLabel: modelMeta.shortLabel,
        stems: job.input.stems,
        sampleRate: job.input.sampleRate,
        channelMode: job.input.channelMode,
        debleed: job.input.debleed,
        normalize: job.input.normalize,
        keepBacking: job.input.keepBacking,
        format: job.input.format,
        bitrate: job.input.bitrate,
        vocalsFileName: job.vocalsFileName,
        vocalsByteLength: job.vocalsByteLength,
        vocalsPeaks: job.vocalsPeaks,
        instrumentalFileName: job.instrumentalFileName,
        instrumentalByteLength: job.instrumentalByteLength,
        instrumentalPeaks: job.instrumentalPeaks,
        stageLabel,
      };

      const primaryIsInstrumentalOnly = job.input.stems === "instrumental";
      const primaryBuffer = primaryIsInstrumentalOnly ? instOut!.buffer : vocalsOut!.buffer;
      const primaryMime = primaryIsInstrumentalOnly ? instOut!.mimeType : vocalsOut!.mimeType;
      const primaryFileName = primaryIsInstrumentalOnly
        ? job.instrumentalFileName!
        : job.vocalsFileName!;
      const primaryDirectTarget = primaryIsInstrumentalOnly ? directInstTarget : directVocalsTarget;
      const primaryDirectBytes = primaryIsInstrumentalOnly ? directInstByteLength : directVocalsByteLength;

      const [storedPrimary] = await Promise.all([
        primaryDirectBytes > 0 && primaryDirectTarget
          ? this.store.commitDirectArtifact<VocalStoredMeta>({
              id: job.id,
              toolSlug: VOCAL_TOOL_SLUG,
              ownerId: job.ownerId,
              fileName: primaryDirectTarget.safeFileName,
              mimeType: primaryMime,
              byteLength: primaryDirectBytes,
              storageKey: primaryDirectTarget.storageKey,
              metaKey: primaryDirectTarget.metaKey,
              createdAt: job.createdAt,
              completedAt,
              ttlMs: job.ttlMs,
              meta: commonMeta,
            })
          : this.store.saveArtifact<VocalStoredMeta>({
              id: job.id,
              toolSlug: VOCAL_TOOL_SLUG,
              ownerId: job.ownerId,
              fileName: primaryFileName,
              mimeType: primaryMime,
              buffer: primaryBuffer,
              createdAt: job.createdAt,
              completedAt,
              ttlMs: job.ttlMs,
              meta: commonMeta,
            }),
        job.input.stems === "both" && instOut && job.instrumentalGenId && job.instrumentalFileName
          ? directInstByteLength > 0 && directInstTarget
            ? this.store.commitDirectArtifact({
                id: job.instrumentalGenId,
                toolSlug: VOCAL_INST_TOOL_SLUG,
                ownerId: job.ownerId,
                fileName: directInstTarget.safeFileName,
                mimeType: instOut.mimeType,
                byteLength: directInstByteLength,
                storageKey: directInstTarget.storageKey,
                metaKey: directInstTarget.metaKey,
                createdAt: job.createdAt,
                completedAt,
                ttlMs: job.ttlMs,
                meta: { parentVocalJobId: job.id },
              })
            : this.store.saveArtifact({
                id: job.instrumentalGenId,
                toolSlug: VOCAL_INST_TOOL_SLUG,
                ownerId: job.ownerId,
                fileName: job.instrumentalFileName,
                mimeType: instOut.mimeType,
                buffer: instOut.buffer,
                createdAt: job.createdAt,
                completedAt,
                ttlMs: job.ttlMs,
                meta: { parentVocalJobId: job.id },
              })
          : Promise.resolve(null),
      ]);

      // Deleted while saving: the results go too (finishCanceledJob removes the stored files).
      this.throwIfCanceled(job);

      job.storageProvider = storedPrimary.record.storageProvider;
      job.expiresAt = storedPrimary.record.expiresAt;
      job.ttlMs = storedPrimary.record.ttlMs;
      job.status = "completed";
      job.progress = 100;
      job.completedAt = completedAt;
      job.stageLabel = stageLabel;
      // Served from now on, and kept across a restart from here (the stored records are no longer pending)...
      await this.store.reveal(this.outputIdsOf(job));
      // ...then the credits are kept (a capture the ledger no longer takes is logged; the stems are delivered anyway).
      void job.charge?.capture();
      // A delete that came in meanwhile already removed the job and its state: it is not written back.
      if (this.jobs.get(job.id) === job) await this.persistJobState(job);
    } catch (err) {
      const canceled = err instanceof JobCanceledError || Boolean(job.cancelRequested);
      if (!canceled) {
        // Full detail (hosts, upstream replies, ffmpeg output) stays in the logs only.
        console.error(`[vocal] job ${job.id} failed:`, err instanceof Error ? err.message : err);
      }
      job.status = "failed";
      job.error = canceled ? CANCELED_JOB_ERROR : publicJobError(err);
      job.stageLabel = canceled ? "Canceled" : "Failed";
      job.completedAt = Date.now();
      if (canceled) {
        // Deleted by its owner: charged once the audio was sent to the GPU, else everything goes back.
        settleStoppedRun(job.charge, { workBegan: Boolean(job.workBegan) });
      } else {
        // Failed: every credit goes back, and no stem of it is kept (one may have been saved already).
        void job.charge?.release("failed");
        if (saving) {
          for (const id of this.outputIdsOf(job)) await this.store.deleteGeneration(id, job.ownerId).catch(() => {});
        }
        await this.persistJobState(job);
      }
    } finally {
      if (job.tempSourceAudioPath) {
        await fsp.unlink(job.tempSourceAudioPath).catch(() => {});
        job.tempSourceAudioPath = null;
      }
      if (job.cancelRequested) {
        await this.finishCanceledJob(job);
      }
    }
  }

  /** Error for a failed studio call: plain text for the user, the studio's reply only in the logs. */
  private gpuFailure(job: InternalVocalJob, status: number, detail: string): Error {
    console.warn(
      `[vocal] job ${job.id}: studio call failed (HTTP ${status || "none"}): ${String(detail || "").slice(0, 300)}`,
    );
    if (status === 400 || status === 413 || status === 415 || status === 422) {
      return new ClientError(422, "MEDIA_REJECTED", "The vocal remover could not read this audio. Try an MP3 or WAV.");
    }
    return new Error(`studio call failed (HTTP ${status || "none"})`);
  }

  /**
   * Cleans up after a job that was deleted while running: any saved stems first, then its source copy and its
   * state. deleteJob withheld all of them already, so none is served while this runs.
   */
  private async finishCanceledJob(job: InternalVocalJob): Promise<void> {
    const outputs = this.outputIdsOf(job);
    this.store.withhold([...outputs, job.sourceGenId]);
    for (const id of outputs) await this.store.deleteGeneration(id, job.ownerId).catch(() => {});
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
  public async retryJob(id: string, ownerId: string, hooks?: VocalJobHooks): Promise<VocalJobView | null> {
    await this.ensureInitialized();
    const existing = this.jobs.get(id);
    if (!existing || existing.ownerId !== ownerId || !existing.sourceGenId) return null;
    // Cheap cap check before downloading the source; enqueueJob checks again and holds the slot.
    this.assertCapacity(ownerId);
    const asset = await this.store.readArtifact(existing.sourceGenId, ownerId);
    if (!asset) return null;

    return this.enqueueJob({
      ownerId,
      sourceFileName: existing.input.sourceFileName,
      sourceMimeType: existing.input.sourceMimeType,
      audioBuffer: asset.buffer,
      engineModel: existing.input.engineModel,
      stems: existing.input.stems,
      sampleRate: existing.input.sampleRate,
      channelMode: existing.input.channelMode,
      debleed: existing.input.debleed,
      normalize: existing.input.normalize,
      keepBacking: existing.input.keepBacking,
      format: existing.input.format,
      bitrate: existing.input.bitrate,
      metadata: existing.input.metadata,
    }, hooks);
  }

  public async listJobsAsync(ownerId: string): Promise<VocalJobView[]> {
    await this.ensureInitialized();
    const now = Date.now();
    return Array.from(this.jobs.values())
      .filter((j) => j.ownerId === ownerId && j.expiresAt > now)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 40)
      .map((j) => this.toSnapshot(j));
  }

  public async getJobAsync(id: string, ownerId: string): Promise<VocalJobView | null> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId || job.expiresAt <= Date.now()) return null;
    return this.toSnapshot(job);
  }

  /**
   * Delete. Its files stop being served at once (withheld before anything is awaited). A queued job that
   * never started is removed outright and gives its credits back. A job that already started gets a cancel
   * flag, disappears from the owner's list, stops at its next checkpoint, and its files are removed then; its
   * credits are kept once the audio was sent to the GPU (the Terms: a run stopped after it started is not
   * refunded), and given back if it was still waiting for the GPU.
   */
  public async deleteJob(id: string, ownerId: string): Promise<boolean> {
    await this.ensureInitialized();
    const job = this.jobs.get(id);
    if (!job || job.ownerId !== ownerId) return false;
    this.store.withhold([...this.outputIdsOf(job), job.sourceGenId]);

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
    if (job.tempSourceAudioPath) {
      await fsp.unlink(job.tempSourceAudioPath).catch(() => {});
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
    if (job.instrumentalGenId && job.instrumentalGenId !== id) {
      await this.store.deleteGeneration(job.instrumentalGenId, ownerId).catch(() => {});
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
    let queueLength = 0;
    let workSec = 0;
    for (const job of [...this.jobs.values(), ...this.canceling.values()]) {
      if (!this.isActiveJob(job)) continue;
      queueLength += 1;
      workSec += EST_JOB_OVERHEAD_SEC + Math.max(0, job.durationSec) * EST_SEC_PER_AUDIO_SEC;
    }
    // Other tools' work on the shared GPU (upscales, dub separation) adds a little more.
    workSec += Math.max(0, getGpuStudioQueueDepth() - this.activeJobs) * EST_JOB_OVERHEAD_SEC;
    const withQueue: GpuStudioStatusSnapshot = {
      ...snap,
      queueLength,
      estimatedWaitSec: Math.round((snap.state === "ready" ? 0 : EST_COLD_START_SEC) + workSec),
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

  private toSnapshot(job: InternalVocalJob): VocalJobView {
    const now = Date.now();
    const elapsedMs = Math.max(0, (job.completedAt ?? now) - job.createdAt);
    const meta = getVocalEngineMeta(job.input.engineModel);
    const completed = job.status === "completed";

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
      durationSec: job.durationSec,
      chunkCount: job.chunkCount,
      engineModel: job.input.engineModel,
      modelLabel: meta.shortLabel,
      stems: job.input.stems,
      sampleRate: job.input.sampleRate,
      channelMode: job.input.channelMode,
      debleed: job.input.debleed,
      normalize: job.input.normalize,
      format: job.input.format,
      bitrate: job.input.bitrate,
      vocalsUrl:
        completed && job.vocalsGenId
          ? `/api/generations/${encodeURIComponent(job.vocalsGenId)}/file`
          : null,
      vocalsDownloadUrl:
        completed && job.vocalsGenId
          ? `/api/generations/${encodeURIComponent(job.vocalsGenId)}/file?download=1`
          : null,
      vocalsFileName: job.vocalsFileName,
      vocalsByteLength: job.vocalsByteLength,
      vocalsPeaks: job.vocalsPeaks,
      instrumentalUrl:
        completed && job.instrumentalGenId
          ? `/api/generations/${encodeURIComponent(job.instrumentalGenId)}/file`
          : null,
      instrumentalDownloadUrl:
        completed && job.instrumentalGenId
          ? `/api/generations/${encodeURIComponent(job.instrumentalGenId)}/file?download=1`
          : null,
      instrumentalFileName: job.instrumentalFileName,
      instrumentalByteLength: job.instrumentalByteLength,
      instrumentalPeaks: job.instrumentalPeaks,
      error: job.error,
    };
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __frebiesVocalManager: VocalManagerCore | undefined;
}

export function getVocalManager(): VocalManagerCore {
  const cur = globalThis.__frebiesVocalManager as (VocalManagerCore & { revision?: number }) | undefined;
  if (!cur || cur.revision !== VOCAL_MANAGER_REVISION) {
    const fresh = new VocalManagerCore();
    globalThis.__frebiesVocalManager = fresh;
    return fresh;
  }
  return cur;
}
