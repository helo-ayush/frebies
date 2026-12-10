import crypto from "node:crypto";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TtsFormat, TtsLanguage, TtsStyle, VoiceId } from "@/components/tool/audio/tts/model";
import { TTS_MAX_CHARS } from "@/components/tool/audio/tts/model";
import { settleStoppedRun, type JobCharge, type JobCredits } from "@/lib/billing/worker-billing";
import { studioAuthHeaders } from "@/lib/gpu/studio-auth";
import { decodeAudioClip } from "@/lib/media/probe";
import { isAdminOwner } from "@/lib/security/admin";
import {
  authRequired,
  badRequest,
  ClientError,
  forbidden,
  isClientError,
  notFound,
  rateLimited,
  tooLarge,
  unavailable,
  unsupportedMedia,
} from "@/lib/security/errors";
import { isConsentTime, voiceConsentRequired } from "@/lib/security/voice-consent";
import {
  getGenerationStore,
  type GenerationStorageStats,
  type StorageProviderKind,
} from "@/lib/storage/generation-store";
import { DEFAULT_GENERATION_TTL_MS } from "@/lib/storage/retention";
import { loadPoolSettings, type PoolSettings, type StudioConfig } from "./modelscope-config";
import { MAX_SPEECH_CHUNKS, prepareSpeechChunks, type SpeechChunk } from "./tts-text";
import { getPresetVoiceReference, getPresetVoiceReferenceAsync } from "./voice-presets";
import { concatWavSegments, buildWav, ensureWavBuffer, postProcessWav } from "./wav-utils";

export type StudioState = "unknown" | "sleeping" | "waking" | "booting" | "ready" | "error";

export type StudioSnapshot = {
  id: string;
  label: string;
  owner: string;
  repo: string;
  apiUrl: string;
  visibility: string;
  state: StudioState;
  platformStatus: string;
  phase: string;
  activeJobs: number;
  maxConcurrent: number;
  avgLatencyMs: number;
  bootStartedAt: number | null;
  bootElapsedMs: number;
  lastCheckedAt: number | null;
  lastError: string | null;
  totalServed: number;
  totalFailures: number;
  cooldownUntil: number;
};

export type TtsJobStatus =
  | "queued"
  | "waiting_for_server"
  | "synthesizing"
  | "processing_audio"
  | "completed"
  | "failed";

export type TtsJobInput = {
  text: string;
  voice: VoiceId;
  language: TtsLanguage;
  style: TtsStyle;
  speed: number;
  pitch: number;
  format: TtsFormat;
  bitrate: number;
  metadata: boolean;
  paragraphPauses: boolean;
  emphasizeNumbers: boolean;
  temperature?: number;
  topP?: number;
  preferredStudio?: string;
  ownerId?: string;
  customVoice?: {
    name: string;
    audioBase64: string;
    text?: string;
  } | null;
  /**
   * When the person confirmed they have the right to use the custom voice (ISO 8601). Required whenever
   * customVoice is set (lib/security/voice-consent.ts); a retry keeps the first run's.
   */
  voiceConsentAt?: string | null;
};

export type TtsJobSnapshot = {
  id: string;
  ownerId: string;
  status: TtsJobStatus;
  progress: number;
  stageLabel: string;
  assignedStudio: string | null;
  assignedStudioLabel: string | null;
  queuePosition: number | null;
  bootElapsedMs: number;
  elapsedMs: number;
  chunksDone: number;
  chunksTotal: number;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  expiresAt: number | null;
  ttlMs: number;
  storageProvider: StorageProviderKind | null;
  storageKey: string | null;
  audioUrl: string | null;
  downloadUrl: string | null;
  mimeType: string | null;
  byteLength: number | null;
  durationSeconds: number | null;
  peaks: number[];
  format: TtsFormat;
  bitrate: number;
  voiceName: string;
  fileName: string;
  textPreview: string;
  charCount: number;
  error: string | null;
  /** The run's credits, while this worker process knows them. */
  credits?: JobCredits;
};

export type PoolStatusSnapshot = {
  poolState: "ready" | "booting" | "sleeping" | "degraded" | "unconfigured";
  configured: boolean;
  readyCount: number;
  bootingCount: number;
  sleepingCount: number;
  totalActiveJobs: number;
  queuedJobsCount: number;
  bootElapsedMs: number;
  bootPhase: string | null;
  bootingStudioLabel: string | null;
  wakeTriggered: boolean;
  studios: StudioSnapshot[];
  checkedAt: number;
  /** Jobs queued or running. */
  queueLength?: number;
  /** Rough seconds until a new job would start. */
  estimatedWaitSec?: number;
};

type InternalStudio = StudioSnapshot & {
  config: StudioConfig;
  lastWakeAt: number;
  wakeInFlight: Promise<void> | null;
  consecutiveFailures: number;
};

type InternalJob = {
  id: string;
  ownerId: string;
  input: TtsJobInput;
  status: TtsJobStatus;
  progress: number;
  stageLabel: string;
  assignedStudio: string | null;
  assignedStudioLabel: string | null;
  bootStartedAt: number | null;
  chunksDone: number;
  chunksTotal: number;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  expiresAt: number | null;
  ttlMs: number;
  storageProvider: StorageProviderKind | null;
  storageKey: string | null;
  audioFilePath: string | null;
  mimeType: string | null;
  byteLength: number | null;
  durationSeconds: number | null;
  peaks: number[];
  outputFormat: TtsFormat;
  voiceName: string;
  fileName: string;
  textPreviewOverride?: string;
  charCountOverride?: number;
  error: string | null;
  attempts: number;
  /** When the job last joined the queue. It fails if it is still in line after MAX_QUEUE_WAIT_MS. */
  queuedAt?: number;
  /**
   * Since when it has waited with no voice server ready (null while one is ready and it waits its turn).
   * Only that time counts against MAX_SCHEDULE_WAIT_MS.
   */
  serverWaitSince?: number | null;
  /** Times it went back to waiting because every voice server dropped out before its first part. */
  requeues?: number;
  /** Its custom voice clip on disk (sha256 of the bytes). The clip is not kept in memory. */
  voiceClipId?: string | null;
  /** Set when the owner deletes the job while it runs. */
  cancelRequested?: boolean;
  /**
   * The run's credits: captured when it is done; released when it fails, never starts, or is deleted while
   * it waits; captured when it is deleted while a voice server works on it (settleStoppedRun). Never saved to disk.
   */
  charge?: JobCharge | null;
};

type TtsStoredMeta = {
  voice?: VoiceId;
  voiceName?: string;
  language?: TtsLanguage;
  style?: TtsStyle;
  speed?: number;
  pitch?: number;
  format?: TtsFormat;
  bitrate?: number;
  peaks?: number[];
  textPreview?: string;
  charCount?: number;
  chunksTotal?: number;
  chunksDone?: number;
  assignedStudio?: string | null;
  assignedStudioLabel?: string | null;
  startedAt?: number | null;
  stageLabel?: string;
  /** For a custom voice: when its use was confirmed (the consent record, kept with the result). */
  voiceConsentAt?: string;
};

const JOB_TTL_MS = DEFAULT_GENERATION_TTL_MS;
const HEALTH_CACHE_MS = 6_000;
const BOOT_POLL_INTERVAL_MS = 5_000;
const WAKE_DEBOUNCE_MS = 180_000;
const FAILOVER_REQUEST_TIMEOUT_MS = 75_000;
const STUDIO_REQUEST_TIMEOUT_MS = 120_000;
const STREAM_HEADERS_TIMEOUT_MS = 90_000;
const STREAM_IDLE_TIMEOUT_MS = 45_000;
const STREAM_TOTAL_TIMEOUT_MS = 150_000;
const DRAMA3_PCM_SAMPLE_RATE = 44100;
const MANAGER_REVISION = 9;

/** Optional hooks of one TTS job's admission (new jobs and retries). */
export type TtsAdmitHooks = {
  /**
   * Called with the script's length in characters once every check has passed, before the job is queued or
   * any voice server is asked, and awaited: it returns the run's credits (the worker reserves them here);
   * throw to refuse the job. `customVoice` is true when a cloned or uploaded voice clip is used, and then
   * `voiceConsentAt` is when its use was confirmed.
   */
  onAdmit?: (
    chars: number,
    info: { jobId: string; customVoice: boolean; voiceConsentAt: string | null },
  ) => Promise<JobCharge | null | void> | JobCharge | null | void;
};

/** Active (queued or running) jobs one owner may have at once. */
const MAX_ACTIVE_JOBS_PER_OWNER = 3;
/** Jobs waiting to start across everyone. */
const MAX_QUEUED_JOBS = 50;
/** A job that waits this long with no voice server ready fails instead of waiting forever. */
const MAX_SCHEDULE_WAIT_MS = 15 * 60_000;
/** A job still in line this long (behind others, on servers that are up) fails too. */
const MAX_QUEUE_WAIT_MS = 2 * 60 * 60_000;
/** Times a job may go back to waiting after every voice server dropped out before its first part. */
const MAX_REQUEUES = 3;
/** Forced pool checks closer together than this share the last result. */
const FORCE_MIN_INTERVAL_MS = 2_000;
/** Custom voice clips: decoded size and length the probe must find. */
const MAX_VOICE_CLIP_BYTES = 10 * 1024 * 1024;
const MIN_VOICE_CLIP_SEC = 3;
const MAX_VOICE_CLIP_SEC = 60;
/** Rough seconds per chunk and for a cold start, for queue estimates (measured about 10-12 s and 116 s). */
const EST_SEC_PER_CHUNK = 11;
const EST_COLD_START_SEC = 120;

const GENERIC_JOB_ERROR = "Voice generation failed. Please try again.";
const TIMEOUT_JOB_ERROR = "The voice server took too long. Please try again.";
const CLIP_REJECTED_JOB_ERROR = "This voice clip could not be used. Try a different clip.";
const SCHEDULE_TIMEOUT_ERROR = "Could not start in time. Please try again in a few minutes.";
const CANCELED_JOB_ERROR = "Canceled.";
const VOICE_CLIP_GONE_ERROR = "Your voice clip is no longer here. Add it again and generate.";
const KEPT_JOB_ERRORS = new Set([
  GENERIC_JOB_ERROR,
  TIMEOUT_JOB_ERROR,
  CLIP_REJECTED_JOB_ERROR,
  SCHEDULE_TIMEOUT_ERROR,
  CANCELED_JOB_ERROR,
  VOICE_CLIP_GONE_ERROR,
]);

type ReferencePayload = {
  voiceTag: string;
  audioBuffer: Buffer;
  audioBase64: string;
  text?: string;
};

type SynthesisSampling = {
  temperature?: number;
  topP?: number;
  maxNewTokens?: number;
};

function formatStudioHttpError(studioLabel: string, status: number, rawDetail: string): string {
  const trimmed = rawDetail.trim();
  const looksLikeHtml = trimmed.startsWith("<") || /<html/i.test(trimmed);
  if (status === 504 || /504 Gateway Time-out/i.test(trimmed)) {
    return `Voice server ${studioLabel} timed out behind gateway (HTTP 504).`;
  }
  if (status === 502 || status === 503) {
    return `Voice server ${studioLabel} was temporarily unavailable (HTTP ${status}).`;
  }
  if (looksLikeHtml) {
    return `Voice server ${studioLabel} returned an unexpected gateway error (HTTP ${status}).`;
  }
  if (trimmed.startsWith("{")) {
    try {
      const parsed = JSON.parse(trimmed) as { detail?: unknown; error?: unknown };
      const msg =
        typeof parsed.detail === "string"
          ? parsed.detail
          : typeof parsed.error === "string"
            ? parsed.error
            : "";
      if (msg) return `${studioLabel}: ${msg.slice(0, 220)}`;
    } catch {
      // Fall through to plain excerpt
    }
  }
  return `${studioLabel} returned HTTP ${status}${trimmed ? `: ${trimmed.slice(0, 200)}` : ""}`;
}

function detectAudioFileInfo(buf: Buffer): { ext: string; mime: string } {
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WAVE") {
    return { ext: "wav", mime: "audio/wav" };
  }
  if (
    (buf.length >= 3 && buf.toString("ascii", 0, 3) === "ID3") ||
    (buf.length >= 2 && buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)
  ) {
    return { ext: "mp3", mime: "audio/mpeg" };
  }
  if (buf.length >= 4 && buf.toString("ascii", 0, 4) === "OggS") {
    return { ext: "ogg", mime: "audio/ogg" };
  }
  if (buf.length >= 4 && buf.toString("ascii", 0, 4) === "fLaC") {
    return { ext: "flac", mime: "audio/flac" };
  }
  if (buf.length >= 8 && buf.toString("ascii", 4, 8) === "ftyp") {
    return { ext: "m4a", mime: "audio/mp4" };
  }
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return { ext: "webm", mime: "audio/webm" };
  }
  return { ext: "wav", mime: "audio/wav" };
}

class JobCanceledError extends Error {
  constructor() {
    super(CANCELED_JOB_ERROR);
    this.name = "JobCanceledError";
  }
}

type StudioFailure = Error & { isTimeout?: boolean; studioRejected?: boolean; statusCode?: number };

/** A part that failed on every voice server. The message (studio names, replies) is for the logs only. */
function chunkFailure(
  message: string,
  info: { code: number; isTimeout: boolean; clientRejected: boolean },
): StudioFailure {
  const err: StudioFailure = new Error(message);
  err.statusCode = info.code;
  err.isTimeout = info.isTimeout;
  err.studioRejected = info.clientRejected;
  return err;
}

const voiceClipGone = () => new ClientError(410, "VOICE_CLIP_EXPIRED", VOICE_CLIP_GONE_ERROR);

/** Message safe to keep on a job: ClientError text as is, anything else a plain line. */
function publicJobError(err: unknown, usedCustomVoice: boolean): string {
  if (err instanceof JobCanceledError) return CANCELED_JOB_ERROR;
  if (isClientError(err)) return err.message;
  const failure = err as StudioFailure | null;
  if (failure?.studioRejected && usedCustomVoice) return CLIP_REJECTED_JOB_ERROR;
  if (failure?.isTimeout) return TIMEOUT_JOB_ERROR;
  return GENERIC_JOB_ERROR;
}

/** Saved errors from older versions could hold studio names, hosts or upstream text: only known lines stay. */
function sanitizeStoredJobError(text: string | null | undefined): string | null {
  if (!text) return null;
  return KEPT_JOB_ERRORS.has(text) ? text : GENERIC_JOB_ERROR;
}

/** Pool status for everyone: counts and a coarse phase, without studio names, URLs or error text. */
function toPublicPoolSnapshot(snap: PoolStatusSnapshot): PoolStatusSnapshot {
  return {
    ...snap,
    bootPhase: snap.bootingCount > 0 ? "Getting things ready..." : null,
    bootingStudioLabel: null,
    studios: [],
  };
}

class TtsManagementCore {
  public readonly revision = MANAGER_REVISION;
  private settings: PoolSettings;
  private studios: InternalStudio[];
  private jobs = new Map<string, InternalJob>();
  private studioVoiceIds = new Map<string, string>();
  private voiceRegisterInFlight = new Map<string, Promise<string | null>>();
  private readonly store = getGenerationStore();
  private cacheRoot: string;
  private refreshPromise: Promise<PoolStatusSnapshot> | null = null;
  private lastRefreshAt = 0;
  private bootTimer: ReturnType<typeof setInterval> | null = null;
  private pumpScheduled = false;
  private initPromise: Promise<void> | null = null;
  private lastStoreSyncByOwner = new Map<string, number>();
  /** Jobs deleted while running: they stop at their next checkpoint, then their files are removed. */
  private readonly canceling = new Map<string, InternalJob>();
  /** Slots held by jobs being created right now (see assertCapacity). */
  private readonly reservedByOwner = new Map<string, number>();
  private reservedTotal = 0;
  /** Voice clips written for jobs that are not in the queue yet, so clip cleanup leaves them alone. */
  private readonly clipsInAdmission = new Map<string, number>();

  constructor() {
    this.settings = loadPoolSettings();
    this.cacheRoot = path.join(os.tmpdir(), "frebies-tts-cache");
    this.store.onRemoved((removedIds) => {
      for (const id of removedIds) {
        const job = this.jobs.get(id);
        // Evicted while it still held credits: they go back (whatever settles first wins).
        if (job && this.isActiveJob(job)) void job.charge?.release("evicted");
        this.jobs.delete(id);
        void fsp.unlink(path.join(this.cacheRoot, "jobs", `${id}.json`)).catch(() => {});
      }
    });
    this.studios = this.settings.studios.map((config) => ({
      config,
      id: config.id,
      label: config.label,
      owner: config.owner,
      repo: config.repo,
      apiUrl: config.apiUrl,
      visibility: "unknown",
      state: "unknown",
      platformStatus: "Unknown",
      phase: "Checking server status...",
      activeJobs: 0,
      maxConcurrent: this.settings.maxConcurrentPerStudio,
      avgLatencyMs: 6500,
      bootStartedAt: null,
      bootElapsedMs: 0,
      lastCheckedAt: null,
      lastError: null,
      totalServed: 0,
      totalFailures: 0,
      cooldownUntil: 0,
      lastWakeAt: 0,
      wakeInFlight: null,
      consecutiveFailures: 0,
    }));
  }

  private effectiveTtlMs(): number {
    return this.store.getCachedStats().ttlMs || JOB_TTL_MS;
  }

  private async ensureCacheDirs(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = (async () => {
        await fsp.mkdir(path.join(this.cacheRoot, "jobs"), { recursive: true });
        await fsp.mkdir(path.join(this.cacheRoot, "audio"), { recursive: true });
        await fsp.mkdir(path.join(this.cacheRoot, "clips"), { recursive: true });
        await this.store.ensureInitialized();
        await this.cleanupExpiredJobs();
        await this.hydrateRecentJobs();
        await this.removeUnusedVoiceClips();
      })();
    }
    return this.initPromise;
  }

  private async syncCompletedFromStore(ownerId?: string, force = false): Promise<void> {
    const cacheKey = ownerId ?? "__all__";
    const now = Date.now();
    const lastSync = this.lastStoreSyncByOwner.get(cacheKey) ?? 0;
    if (!force && now - lastSync < 2500) {
      return;
    }
    this.lastStoreSyncByOwner.set(cacheKey, now);

    try {
      const stored = await this.store.listGenerations<TtsStoredMeta>({
        toolSlug: "audio/text-to-speech",
        ownerId,
        limit: ownerId ? 60 : 200,
      });

      for (const rec of stored) {
        if (rec.expiresAt <= now) continue;
        const existing = this.jobs.get(rec.id);
        if (existing && existing.status === "completed") continue;
        const meta = rec.meta ?? {};
        const format: TtsFormat = meta.format === "wav" ? "wav" : "mp3";
        const voiceName = meta.voiceName || "Aria";
        const preview = meta.textPreview || rec.fileName;

        const hydrated: InternalJob = {
          id: rec.id,
          ownerId: rec.ownerId,
          input: {
            text: preview,
            voice: meta.voice ?? "aria",
            language: meta.language ?? "en-US",
            style: meta.style ?? "narration",
            speed: meta.speed ?? 1,
            pitch: meta.pitch ?? 1,
            format,
            bitrate: meta.bitrate ?? 192,
            metadata: true,
            paragraphPauses: true,
            emphasizeNumbers: false,
            ownerId: rec.ownerId,
          },
          status: "completed",
          progress: 100,
          stageLabel: meta.stageLabel || "Ready",
          assignedStudio: meta.assignedStudio ?? null,
          assignedStudioLabel: meta.assignedStudioLabel ?? null,
          bootStartedAt: null,
          chunksDone: meta.chunksDone ?? 1,
          chunksTotal: meta.chunksTotal ?? 1,
          createdAt: rec.createdAt,
          startedAt: meta.startedAt ?? rec.createdAt,
          completedAt: rec.completedAt,
          expiresAt: rec.expiresAt,
          ttlMs: rec.ttlMs,
          storageProvider: rec.storageProvider,
          storageKey: rec.storageKey,
          audioFilePath: null,
          mimeType: rec.mimeType,
          byteLength: rec.byteLength,
          durationSeconds: rec.durationSeconds ?? null,
          peaks: Array.isArray(meta.peaks) ? meta.peaks : [],
          outputFormat: format,
          voiceName,
          fileName: rec.fileName,
          textPreviewOverride: preview,
          charCountOverride: meta.charCount ?? preview.length,
          error: null,
          attempts: 1,
        };
        this.jobs.set(rec.id, hydrated);
      }
    } catch {
      // Ignore remote store hydration failure on transient errors
    }
  }

  private async hydrateRecentJobs(): Promise<void> {
    const ttlMs = this.effectiveTtlMs();
    const now = Date.now();
    const cutoff = now - ttlMs;

    // 1) Hydrate completed generations persisted in Tigris / R2 (or local GenerationStore fallback)
    await this.syncCompletedFromStore(undefined, true);

    // 2) Hydrate recent failed jobs from local transient metadata so "Try again" survives restarts
    try {
      const files = await fsp.readdir(path.join(this.cacheRoot, "jobs"));
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const full = path.join(this.cacheRoot, "jobs", file);
        try {
          const raw = await fsp.readFile(full, "utf-8");
          const parsed = JSON.parse(raw) as InternalJob;
          if (!parsed?.id || this.jobs.has(parsed.id) || (parsed.createdAt ?? 0) < cutoff) continue;
          // Only signed-in owners exist: a job saved without one is left out.
          const ownerId = parsed.ownerId || parsed.input?.ownerId || "";
          if (!ownerId.startsWith("user:")) continue;
          if (parsed.status === "failed") {
            this.jobs.set(parsed.id, {
              ...parsed,
              ownerId,
              expiresAt: parsed.expiresAt ?? parsed.createdAt + ttlMs,
              ttlMs: parsed.ttlMs ?? ttlMs,
              storageProvider: parsed.storageProvider ?? null,
              storageKey: parsed.storageKey ?? null,
              error: sanitizeStoredJobError(parsed.error),
              cancelRequested: false,
            });
          }
        } catch {
          // Skip corrupt or stale job entries
        }
      }
    } catch {
      // Ignore cache read error
    }
  }

  private pruneInMemoryExpiredJobs(): void {
    const now = Date.now();
    const defaultTtl = this.effectiveTtlMs();
    for (const [id, job] of this.jobs.entries()) {
      const exp = job.expiresAt ?? job.createdAt + defaultTtl;
      if ((job.status === "completed" || job.status === "failed") && exp <= now) {
        this.jobs.delete(id);
        void fsp.unlink(path.join(this.cacheRoot, "jobs", `${id}.json`)).catch(() => {});
        void this.releaseVoiceClipOf(job);
      }
    }
  }

  private async cleanupExpiredJobs(): Promise<void> {
    const now = Date.now();
    const cutoff = now - this.effectiveTtlMs();
    this.pruneInMemoryExpiredJobs();

    try {
      const files = await fsp.readdir(path.join(this.cacheRoot, "jobs"));
      for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const full = path.join(this.cacheRoot, "jobs", file);
        const stat = await fsp.stat(full).catch(() => null);
        if (stat && stat.mtimeMs < cutoff) {
          await fsp.unlink(full).catch(() => {});
        }
      }
    } catch {
      // Ignore cleanup read errors on fresh dir
    }

    // Legacy local audio files older than TTL
    try {
      const audioFiles = await fsp.readdir(path.join(this.cacheRoot, "audio"));
      for (const file of audioFiles) {
        const full = path.join(this.cacheRoot, "audio", file);
        const stat = await fsp.stat(full).catch(() => null);
        if (stat && stat.mtimeMs < cutoff) {
          await fsp.unlink(full).catch(() => {});
        }
      }
    } catch {
      // Ignore
    }
  }

  private async persistJobMetadata(job: InternalJob): Promise<void> {
    try {
      await this.ensureCacheDirs();
      const target = path.join(this.cacheRoot, "jobs", `${job.id}.json`);
      if (job.status === "completed" && job.storageKey) {
        await fsp.unlink(target).catch(() => {});
        return;
      }
      const { audioBase64: _drop, ...safeCustom } = job.input.customVoice || { name: "", audioBase64: "" };
      const record = {
        ...job,
        charge: undefined,
        input: {
          ...job.input,
          customVoice: job.input.customVoice ? safeCustom : null,
        },
      };
      await fsp.writeFile(target, JSON.stringify(record), "utf-8");
    } catch {
      // Non-fatal metadata persistence failure
    }
  }

  /** Headers for our studio app hosts (health, voices, synthesis): the ModelScope token plus the studio key. */
  private studioHeaders(extra?: Record<string, string>): Record<string, string> {
    const headers: Record<string, string> = { ...(extra ?? {}) };
    if (this.settings.token) {
      headers.Authorization = `Bearer ${this.settings.token}`;
    }
    return { ...headers, ...studioAuthHeaders() };
  }

  /** Headers for ModelScope's own control plane (studio status, deploy). The studio key is not sent there. */
  private openApiHeaders(): Record<string, string> {
    return this.settings.token ? { Authorization: `Bearer ${this.settings.token}` } : {};
  }

  private async fetchWithTimeout(
    url: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal, cache: "no-store" });
    } finally {
      clearTimeout(timer);
    }
  }

  private async probeSingleStudio(studio: InternalStudio, wakeIfDown: boolean): Promise<boolean> {
    const now = Date.now();
    let wakeTriggered = false;
    let healthHandled = false;

    // 1. Direct container /health probe first
    try {
      const res = await this.fetchWithTimeout(
        `${studio.apiUrl}/health`,
        { method: "GET", headers: this.studioHeaders() },
        12_000,
      );

      if (res.ok) {
        const data = (await res.json()) as {
          status?: string;
          ready?: boolean;
          engine?: string;
          phase?: string;
          warmup?: { ready?: boolean; phase?: string; error?: string | null };
          error?: string | null;
        };
        const st = (data.status || "").toLowerCase();
        const isEngineReady =
          st === "ready" || data.ready === true || (st === "online" && data.warmup?.ready === true);
        const isEngineError = st === "failed" || (st === "online" && Boolean(data.warmup?.error));
        const isEngineBooting = st === "booting" || (st === "online" && !isEngineReady && !isEngineError);

        studio.lastCheckedAt = now;
        studio.lastError = null;

        if (isEngineReady) {
          studio.state = "ready";
          studio.platformStatus = "Running";
          studio.phase = studio.cooldownUntil > now ? "Getting things ready..." : "Ready";
          studio.bootStartedAt = null;
          studio.bootElapsedMs = 0;
          healthHandled = true;
        } else if (isEngineBooting) {
          studio.state = "booting";
          studio.platformStatus = studio.platformStatus === "Unknown" ? "Deploying" : studio.platformStatus;
          studio.phase = "Getting things ready...";
          if (!studio.bootStartedAt) studio.bootStartedAt = now;
          studio.bootElapsedMs = now - studio.bootStartedAt;
          healthHandled = true;
        } else if (isEngineError) {
          studio.state = "error";
          studio.platformStatus = "Failed";
          studio.phase = "Startup failed";
          studio.lastError = data.warmup?.error || data.error || data.phase || "Studio reported failed health";
          studio.bootStartedAt = null;
          healthHandled = false; // Check OpenAPI & consider recovery wake if requested
        }
      }
    } catch {
      // Container might be sleeping, starting up, or unreachable — inspect OpenAPI below
    }

    if (healthHandled) {
      return false;
    }

    // 2. ModelScope OpenAPI lifecycle check (when /health didn't report ready/booting)
    if (!this.settings.token) {
      studio.lastCheckedAt = now;
      studio.state = "error";
      studio.phase = "MODELSCOPE_API_TOKEN missing in environment";
      studio.lastError = "Set MODELSCOPE_API_TOKEN in .env.local";
      return false;
    }

    try {
      const metaRes = await this.fetchWithTimeout(
        `${this.settings.openApiEndpoint}/openapi/v1/studios/${studio.owner}/${studio.repo}`,
        { method: "GET", headers: this.openApiHeaders() },
        10_000,
      );

      if (metaRes.ok) {
        const json = (await metaRes.json()) as {
          data?: { status?: string; visibility?: string; runtime?: { status?: string } };
        };
        const data = json.data;
        const pStatus = data?.runtime?.status || data?.status || "Unknown";
        studio.visibility = data?.visibility || studio.visibility;
        studio.platformStatus = pStatus;
        studio.lastCheckedAt = now;

        const norm = pStatus.toLowerCase();
        if (norm === "building" || norm === "deploying" || norm === "starting" || norm === "initializing") {
          studio.state = "booting";
          if (!studio.bootStartedAt) studio.bootStartedAt = now;
          studio.bootElapsedMs = now - studio.bootStartedAt;
          studio.phase =
            norm === "building"
              ? "Preparing studio image..."
              : "Deploying container & loading model into VRAM...";
          return false;
        }

        if (norm === "running") {
          // Running in platform control plane, wait for port 7860 /health
          if (!studio.bootStartedAt) studio.bootStartedAt = now;
          studio.state = "booting";
          studio.bootElapsedMs = now - studio.bootStartedAt;
          studio.phase = "Starting speech runtime on GPU...";
          return false;
        }

        if (norm === "sleeping" || norm === "stopped" || norm === "offline" || norm.includes("fail")) {
          const canTriggerWake = wakeIfDown && now - studio.lastWakeAt > WAKE_DEBOUNCE_MS;
          if (canTriggerWake) {
            wakeTriggered = await this.triggerWakeStudio(studio);
          } else if (now - studio.lastWakeAt <= WAKE_DEBOUNCE_MS && studio.state === "booting") {
            studio.bootElapsedMs = studio.bootStartedAt ? now - studio.bootStartedAt : 0;
          } else {
            studio.state = norm.includes("fail") ? "error" : "sleeping";
            studio.bootStartedAt = null;
            studio.bootElapsedMs = 0;
            studio.phase = norm.includes("fail") ? `Studio ${pStatus}` : "Sleeping (auto-wakes on visit or request)";
          }
          return wakeTriggered;
        }
      }
    } catch (err) {
      studio.lastCheckedAt = now;
      studio.lastError = err instanceof Error ? err.message : "Failed to query ModelScope status";
    }

    return wakeTriggered;
  }

  /**
   * Force-redeploys one studio, which cuts off every job running on it. Admins only: pass the caller as
   * `guard.ownerId`. Without an admin caller this throws 403 (it fails closed).
   */
  public async restartStudio(studioId: string, guard?: { ownerId?: string | null }): Promise<PoolStatusSnapshot> {
    if (!isAdminOwner(guard?.ownerId)) {
      throw forbidden("Only admins can restart a voice server.");
    }
    await this.ensureCacheDirs();
    const target = this.studios.find((s) => s.id === studioId);
    if (!target) throw notFound("No voice server has that id.");
    await this.triggerWakeStudio(target, true);
    this.ensureBootMonitor();
    // The caller is an admin, so the detailed view.
    return this.buildPoolSnapshot(true);
  }

  private async triggerWakeStudio(studio: InternalStudio, forceDeploy = false): Promise<boolean> {
    if (studio.wakeInFlight) {
      await studio.wakeInFlight;
      return true;
    }

    const run = async () => {
      const now = Date.now();

      // Safety guard 1: Never call /deploy if the container's /health endpoint is already responding
      // (unless forceDeploy was explicitly requested via manual restart).
      if (!forceDeploy) {
        try {
          const healthRes = await this.fetchWithTimeout(
            `${studio.apiUrl}/health`,
            { method: "GET", headers: this.studioHeaders() },
            5_000,
          );
          if (healthRes.ok) {
            const payload = (await healthRes.json()) as { status?: string; phase?: string };
            const st = (payload.status || "").toLowerCase();
            if (st === "ready") {
              studio.state = "ready";
              studio.platformStatus = "Running";
              studio.phase = "Ready";
              studio.bootStartedAt = null;
              studio.bootElapsedMs = 0;
              return;
            }
            if (st === "booting") {
              studio.state = "booting";
              studio.platformStatus = "Running";
              studio.phase = payload.phase || "Loading model into VRAM";
              if (!studio.bootStartedAt) studio.bootStartedAt = now;
              studio.bootElapsedMs = now - studio.bootStartedAt;
              return;
            }
          }
        } catch {
          // Container not reachable directly; inspect OpenAPI status next
        }
      }

      // Safety guard 2: Check ModelScope OpenAPI status before firing /deploy.
      // Calling POST /deploy on a studio that is already Running, Building, or Deploying
      // destroys the live container and forces a full rebuild/redeploy loop.
      if (this.settings.token) {
        try {
          const metaRes = await this.fetchWithTimeout(
            `${this.settings.openApiEndpoint}/openapi/v1/studios/${studio.owner}/${studio.repo}`,
            { method: "GET", headers: this.openApiHeaders() },
            8_000,
          );
          if (metaRes.ok) {
            const json = (await metaRes.json()) as {
              data?: { status?: string; runtime?: { status?: string } };
            };
            const pStatus = json.data?.runtime?.status || json.data?.status || "";
            const norm = pStatus.toLowerCase();
            if (
              norm === "building" ||
              norm === "deploying" ||
              norm === "starting" ||
              norm === "initializing" ||
              (!forceDeploy && norm === "running")
            ) {
              studio.platformStatus = pStatus || "Running";
              studio.state = "booting";
              if (!studio.bootStartedAt) studio.bootStartedAt = now;
              studio.bootElapsedMs = now - studio.bootStartedAt;
              studio.phase =
                norm === "building"
                  ? "Preparing studio image..."
                  : "Starting speech runtime on GPU...";
              return;
            }
          }
        } catch {
          // Proceed if metadata check fails
        }
      }

      studio.lastWakeAt = now;
      studio.state = "waking";
      studio.bootStartedAt = forceDeploy ? now : studio.bootStartedAt || now;
      studio.bootElapsedMs = now - studio.bootStartedAt;
      studio.phase = forceDeploy
        ? "Restarting ModelScope runtime via /deploy..."
        : "Waking ModelScope server from sleep...";
      studio.lastError = null;
      if (forceDeploy) {
        studio.cooldownUntil = now + 90_000;
        studio.consecutiveFailures = 0;
      }

      // Step 2: ModelScope OpenAPI deploy/restart trigger (only when truly sleeping/stopped/failed)
      if (!this.settings.token) return;
      try {
        const res = await this.fetchWithTimeout(
          `${this.settings.openApiEndpoint}/openapi/v1/studios/${studio.owner}/${studio.repo}/deploy`,
          { method: "POST", headers: this.openApiHeaders() },
          15_000,
        );
        if (res.ok) {
          const data = (await res.json()) as { data?: { status?: string } };
          studio.state = "booting";
          studio.platformStatus = data.data?.status || "Deploying";
          studio.phase = "Server wake triggered — starting ModelScope runtime...";
          studio.bootElapsedMs = Date.now() - (studio.bootStartedAt || now);
        } else {
          const text = await res.text().catch(() => "");
          studio.state = "error";
          studio.lastError = `Wake trigger failed (HTTP ${res.status}): ${text.slice(0, 160)}`;
          studio.phase = studio.lastError;
        }
      } catch (err) {
        studio.state = "error";
        studio.lastError = err instanceof Error ? err.message : "Failed to trigger ModelScope wake";
        studio.phase = studio.lastError;
      }
    };

    studio.wakeInFlight = run().finally(() => {
      studio.wakeInFlight = null;
      this.ensureBootMonitor();
    });

    await studio.wakeInFlight;
    return true;
  }

  /** Last known pool status without probing. Studio details only with `detailed: true` (admins). */
  public getCachedPoolSnapshot(opts?: { detailed?: boolean }): PoolStatusSnapshot {
    const snap = this.buildPoolSnapshot(false);
    return opts?.detailed ? snap : toPublicPoolSnapshot(snap);
  }

  /**
   * Pool status. By default the coarse public view (ready/booting/sleeping counts, queue length, estimated
   * wait). Studio names, URLs, phases and error text need `detailed: true` (admins only).
   */
  public async getPoolStatus(options?: {
    wakeIfDown?: boolean;
    force?: boolean;
    detailed?: boolean;
  }): Promise<PoolStatusSnapshot> {
    // A status check wakes one sleeping server at most, never the whole pool (MODELSCOPE_WAKE_ALL_ON_VISIT
    // applies to queued jobs only), so page visits can't keep every GPU awake.
    const snap = await this.refreshPool({ ...options, wakeAll: false });
    return options?.detailed ? snap : toPublicPoolSnapshot(snap);
  }

  /** Probes the studios (shared by concurrent callers) and returns the detailed snapshot. */
  private async refreshPool(options?: {
    wakeIfDown?: boolean;
    force?: boolean;
    /** false: wake at most one studio even when the settings say wake all. */
    wakeAll?: boolean;
  }): Promise<PoolStatusSnapshot> {
    await this.ensureCacheDirs();
    const wakeIfDown = Boolean(options?.wakeIfDown);
    const force = Boolean(options?.force);
    const now = Date.now();

    const needsWakeScan =
      wakeIfDown &&
      this.studios.some(
        (s) => (s.state === "sleeping" || s.state === "unknown") && now - s.lastWakeAt > WAKE_DEBOUNCE_MS,
      );

    // Forced checks still share a result that is only a moment old, so they cannot be used to flood the studios.
    const cacheMs = force ? FORCE_MIN_INTERVAL_MS : HEALTH_CACHE_MS;
    if (!needsWakeScan && now - this.lastRefreshAt < cacheMs && this.studios.some((s) => s.lastCheckedAt)) {
      return this.buildPoolSnapshot(false);
    }

    if (this.refreshPromise) {
      return this.refreshPromise;
    }

    this.refreshPromise = (async () => {
      let anyWakeTriggered = false;
      const shouldWakeAll = wakeIfDown && this.settings.wakeAllOnVisit && options?.wakeAll !== false;

      if (shouldWakeAll) {
        const results = await Promise.all(
          this.studios.map((s) => this.probeSingleStudio(s, true)),
        );
        anyWakeTriggered = results.some(Boolean);
      } else {
        // Probe all first without waking; if none ready/booting and wakeIfDown, wake first sleeping studio
        await Promise.all(this.studios.map((s) => this.probeSingleStudio(s, false)));
        const hasReadyOrBooting = this.studios.some((s) => s.state === "ready" || s.state === "booting" || s.state === "waking");
        if (wakeIfDown && !hasReadyOrBooting) {
          const target = this.studios.find((s) => s.state === "sleeping" || s.state === "unknown");
          if (target) {
            anyWakeTriggered = await this.probeSingleStudio(target, true);
          }
        }
      }

      this.lastRefreshAt = Date.now();
      this.ensureBootMonitor();
      this.schedulePump();
      return this.buildPoolSnapshot(anyWakeTriggered);
    })().finally(() => {
      this.refreshPromise = null;
    });

    return this.refreshPromise;
  }

  private buildPoolSnapshot(wakeTriggered: boolean): PoolStatusSnapshot {
    const now = Date.now();
    const snapshots: StudioSnapshot[] = this.studios.map((s) => {
      const bootElapsedMs =
        (s.state === "booting" || s.state === "waking") && s.bootStartedAt
          ? Math.max(0, now - s.bootStartedAt)
          : 0;
      const {
        config: _c,
        lastWakeAt: _lw,
        wakeInFlight: _wif,
        consecutiveFailures: _cf,
        ...rest
      } = s;
      return {
        ...rest,
        bootElapsedMs,
      };
    });

    const readyCount = snapshots.filter((s) => s.state === "ready").length;
    const bootingStudios = snapshots.filter((s) => s.state === "booting" || s.state === "waking");
    const bootingCount = bootingStudios.length;
    const sleepingCount = snapshots.filter((s) => s.state === "sleeping").length;
    const totalActiveJobs = snapshots.reduce((sum, s) => sum + s.activeJobs, 0);

    let queuedJobsCount = 0;
    for (const j of this.jobs.values()) {
      if (j.status === "queued" || j.status === "waiting_for_server") {
        queuedJobsCount += 1;
      }
    }

    let poolState: PoolStatusSnapshot["poolState"] = "unconfigured";
    if (snapshots.length === 0) {
      poolState = "unconfigured";
    } else if (readyCount > 0) {
      poolState = "ready";
    } else if (bootingCount > 0) {
      poolState = "booting";
    } else if (sleepingCount > 0) {
      poolState = "sleeping";
    } else {
      poolState = "degraded";
    }

    const earliestBoot = bootingStudios
      .filter((s) => s.bootStartedAt !== null)
      .sort((a, b) => (a.bootStartedAt ?? 0) - (b.bootStartedAt ?? 0))[0];

    let queueLength = 0;
    let pendingChunks = 0;
    for (const j of [...this.jobs.values(), ...this.canceling.values()]) {
      if (!this.isActiveJob(j)) continue;
      queueLength += 1;
      pendingChunks += Math.max(1, j.chunksTotal - j.chunksDone);
    }
    const readyLanes = snapshots.filter((s) => s.state === "ready").reduce((sum, s) => sum + s.maxConcurrent, 0);
    const lanes = Math.max(1, readyLanes || snapshots.reduce((sum, s) => sum + s.maxConcurrent, 0));
    const estimatedWaitSec = Math.round(
      (readyCount > 0 ? 0 : EST_COLD_START_SEC) + (pendingChunks * EST_SEC_PER_CHUNK) / lanes,
    );

    return {
      poolState,
      configured: snapshots.length > 0 && Boolean(this.settings.token),
      readyCount,
      bootingCount,
      sleepingCount,
      totalActiveJobs,
      queuedJobsCount,
      bootElapsedMs: earliestBoot?.bootElapsedMs ?? 0,
      bootPhase: earliestBoot?.phase ?? null,
      bootingStudioLabel: earliestBoot?.label ?? null,
      wakeTriggered,
      studios: snapshots,
      checkedAt: now,
      queueLength,
      estimatedWaitSec,
    };
  }

  private ensureBootMonitor(): void {
    const hasPendingJobs = Array.from(this.jobs.values()).some(
      (j) => j.status === "queued" || j.status === "waiting_for_server",
    );
    const hasBootingStudios = this.studios.some((s) => s.state === "booting" || s.state === "waking");

    if (!hasPendingJobs && !hasBootingStudios) {
      if (this.bootTimer) {
        clearInterval(this.bootTimer);
        this.bootTimer = null;
      }
      return;
    }

    if (!this.bootTimer) {
      this.bootTimer = setInterval(() => {
        const stillNeedsMonitor =
          Array.from(this.jobs.values()).some(
            (j) => j.status === "queued" || j.status === "waiting_for_server",
          ) || this.studios.some((s) => s.state === "booting" || s.state === "waking");

        if (!stillNeedsMonitor) {
          if (this.bootTimer) {
            clearInterval(this.bootTimer);
            this.bootTimer = null;
          }
          return;
        }

        const wakePending = Array.from(this.jobs.values()).some((j) => j.status === "waiting_for_server");
        void this.refreshPool({ wakeIfDown: wakePending, force: true })
          .catch(() => null)
          .then(() => {
            this.schedulePump();
          });
      }, BOOT_POLL_INTERVAL_MS);
    }
  }

  /**
   * Thinking Layer: pick the healthy studio with the smallest active queue.
   * Ties break on fewer recent errors, then lower historical latency EMA.
   * Technical callers may optionally pin a specific studio id.
   */
  private pickLeastQueueStudio(preferredStudioId?: string | null): InternalStudio | null {
    const now = Date.now();
    const candidates = this.studios.filter(
      (s) =>
        s.state === "ready" &&
        s.cooldownUntil <= now &&
        s.activeJobs < s.maxConcurrent,
    );

    if (candidates.length === 0) return null;

    if (preferredStudioId && preferredStudioId !== "auto") {
      const pinned = candidates.find((s) => s.id === preferredStudioId);
      return pinned ?? null;
    }

    candidates.sort((a, b) => {
      if (a.activeJobs !== b.activeJobs) return a.activeJobs - b.activeJobs;
      if (a.consecutiveFailures !== b.consecutiveFailures) {
        return a.consecutiveFailures - b.consecutiveFailures;
      }
      return a.avgLatencyMs - b.avgLatencyMs;
    });

    return candidates[0];
  }

  /** A preferred studio is used only when it is one of ours; anything else means "auto". */
  private configuredStudioId(value: string | null | undefined): string | null {
    if (!value || value === "auto") return null;
    return this.studios.some((s) => s.id === value) ? value : null;
  }

  private isActiveJob(job: InternalJob): boolean {
    return job.status !== "completed" && job.status !== "failed";
  }

  /**
   * Caps: at most MAX_ACTIVE_JOBS_PER_OWNER active (queued or running) jobs per owner and MAX_QUEUED_JOBS
   * waiting jobs overall. Jobs being created right now count through their reserved slot.
   */
  private assertCapacity(ownerId: string): void {
    let ownerActive = this.reservedByOwner.get(ownerId) ?? 0;
    let waiting = this.reservedTotal;
    for (const job of [...this.jobs.values(), ...this.canceling.values()]) {
      if (!this.isActiveJob(job)) continue;
      if (job.ownerId === ownerId) ownerActive += 1;
      if (job.status === "queued" || job.status === "waiting_for_server") waiting += 1;
    }
    if (ownerActive >= MAX_ACTIVE_JOBS_PER_OWNER) {
      throw rateLimited(
        `You can have ${MAX_ACTIVE_JOBS_PER_OWNER} voiceovers going at once. Wait for one to finish.`,
        30,
        "TOO_MANY_ACTIVE_JOBS",
      );
    }
    if (waiting >= MAX_QUEUED_JOBS) {
      throw rateLimited("Text to speech is busy right now. Please try again in a few minutes.", 60, "QUEUE_FULL");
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

  /** Splits the script and rejects empty or oversized ones (every chunk is one GPU request). */
  private prepareChunksChecked(input: TtsJobInput): SpeechChunk[] {
    if (typeof input.text !== "string" || !input.text.trim()) {
      throw badRequest("Please provide script text to synthesize.");
    }
    if (input.text.length > TTS_MAX_CHARS) {
      throw badRequest(`Script exceeds ${TTS_MAX_CHARS.toLocaleString()} character limit.`);
    }
    const chunks = prepareSpeechChunks(input.text, {
      style: input.style,
      paragraphPauses: input.paragraphPauses,
      emphasizeNumbers: input.emphasizeNumbers,
    });
    if (chunks.length === 0) {
      throw badRequest("Please provide script text to synthesize.");
    }
    if (chunks.length > MAX_SPEECH_CHUNKS) {
      throw badRequest("This script has too many short lines. Join some lines and try again.", "TOO_MANY_PARTS");
    }
    return chunks;
  }

  /**
   * Custom voice clip check: at most 10 MB as sent, and real audio of 3 to 60 seconds, measured by the
   * samples it decodes to (never by its header or the client). Returns our own decode of it, a 44.1 kHz mono
   * WAV of at most 60 seconds: that is what gets stored and sent to the voice server, never the upload.
   */
  private async checkVoiceClip(audioBase64: string): Promise<Buffer> {
    const clean = audioBase64.replace(/^data:[^,]*,/, "");
    // Base64 takes 4 characters per 3 bytes, so a clip far over the cap is refused before decoding.
    if (clean.length > MAX_VOICE_CLIP_BYTES * 1.4 + 1024) {
      throw tooLarge("The voice clip is too large. Use one under 10 MB.");
    }
    const clip = Buffer.from(clean, "base64");
    if (clip.length === 0) throw badRequest("The voice clip is empty.");
    if (clip.length > MAX_VOICE_CLIP_BYTES) {
      throw tooLarge("The voice clip is too large. Use one under 10 MB.");
    }
    let decoded;
    try {
      decoded = await decodeAudioClip(clip, {
        maxSec: MAX_VOICE_CLIP_SEC,
        sampleRate: 44_100,
        timeoutMs: 30_000,
        nameHint: "voice-clip",
      });
    } catch (err) {
      if (isClientError(err) || (err as { reason?: string }).reason === "missing") throw err;
      console.warn(`[tts] voice clip could not be decoded: ${err instanceof Error ? err.message.slice(0, 300) : err}`);
      throw unsupportedMedia("Use an audio file for the voice clip.");
    }
    if (decoded.probe.hasVideo) {
      throw unsupportedMedia("Use an audio file for the voice clip.");
    }
    if (decoded.durationSec < MIN_VOICE_CLIP_SEC) {
      throw badRequest(
        `The voice clip is too short. Use ${MIN_VOICE_CLIP_SEC} to ${MAX_VOICE_CLIP_SEC} seconds of speech.`,
        "CLIP_TOO_SHORT",
      );
    }
    return decoded.wav;
  }

  private voiceClipPath(id: string): string {
    return path.join(this.cacheRoot, "clips", `${id}.bin`);
  }

  private async readVoiceClip(id: string): Promise<Buffer | null> {
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    return fsp.readFile(this.voiceClipPath(id)).catch(() => null);
  }

  /** True when the stored clip is still on disk; refreshes its time so cleanup keeps it. */
  private async touchVoiceClip(id: string): Promise<boolean> {
    if (!/^[a-f0-9]{64}$/.test(id)) return false;
    const now = new Date();
    return fsp
      .utimes(this.voiceClipPath(id), now, now)
      .then(() => true)
      .catch(() => false);
  }

  private holdVoiceClip(id: string): void {
    this.clipsInAdmission.set(id, (this.clipsInAdmission.get(id) ?? 0) + 1);
  }

  private unholdVoiceClip(id: string): void {
    const left = (this.clipsInAdmission.get(id) ?? 1) - 1;
    if (left > 0) this.clipsInAdmission.set(id, left);
    else this.clipsInAdmission.delete(id);
  }

  /**
   * Deletes a job's stored clip once nothing needs it: no other queued, running or failed (retryable) job
   * uses the same clip, and no job with it is being created right now.
   */
  private async releaseVoiceClipOf(job: InternalJob): Promise<void> {
    const id = job.voiceClipId;
    if (!id || this.clipsInAdmission.has(id)) return;
    for (const other of [...this.jobs.values(), ...this.canceling.values()]) {
      if (other === job || other.voiceClipId !== id) continue;
      if (this.isActiveJob(other) || other.status === "failed") return;
    }
    await fsp.unlink(this.voiceClipPath(id)).catch(() => {});
  }

  /** Deletes a clip written for a request that was refused, unless a job or another admission still uses it. */
  private async dropClipIfUnused(id: string): Promise<void> {
    // This request's own hold on the clip is still counted here.
    if ((this.clipsInAdmission.get(id) ?? 0) > 1) return;
    for (const other of [...this.jobs.values(), ...this.canceling.values()]) {
      if (other.voiceClipId === id && (this.isActiveJob(other) || other.status === "failed")) return;
    }
    await fsp.unlink(this.voiceClipPath(id)).catch(() => {});
  }

  /** At start-up: clips no restored job uses (left from jobs lost in a restart) are deleted. */
  private async removeUnusedVoiceClips(): Promise<void> {
    const used = new Set<string>();
    for (const job of this.jobs.values()) {
      if (job.voiceClipId) used.add(job.voiceClipId);
    }
    const files = await fsp.readdir(path.join(this.cacheRoot, "clips")).catch(() => [] as string[]);
    for (const file of files) {
      const id = file.replace(/\.bin$/, "");
      if (!used.has(id) && !this.clipsInAdmission.has(id)) {
        await fsp.unlink(path.join(this.cacheRoot, "clips", file)).catch(() => {});
      }
    }
  }

  /** New job from the TTS route. Goes through admitJob, like retries. */
  public async enqueueJob(input: TtsJobInput, hooks?: TtsAdmitHooks): Promise<TtsJobSnapshot> {
    return this.admitJob(input, undefined, hooks);
  }

  /**
   * The one place TTS jobs are created (new jobs and retries): sign-in, owner and queue caps, script checks,
   * the voice clip check, then the queue. A retry passes the stored clip of the job it repeats.
   */
  private async admitJob(
    input: TtsJobInput,
    retry?: { voiceClipId: string | null },
    hooks?: TtsAdmitHooks,
  ): Promise<TtsJobSnapshot> {
    await this.ensureCacheDirs();
    const ownerId = input.ownerId?.trim();
    if (!ownerId) {
      throw authRequired("Please sign in to queue voice synthesis.");
    }
    if (this.studios.length === 0) {
      throw unavailable("Text to speech is not available right now.");
    }
    // Copying a voice needs the person's word that they may, before the clip is stored or anything is held.
    const voiceConsentAt = input.customVoice ? (isConsentTime(input.voiceConsentAt) ? input.voiceConsentAt : null) : null;
    if (input.customVoice && !voiceConsentAt) throw voiceConsentRequired();
    this.assertCapacity(ownerId);
    const releaseSlot = this.reserveSlot(ownerId);
    let heldClipId: string | null = null;
    try {
      const chunks = this.prepareChunksChecked(input);

      let voiceClipId: string | null = null;
      let customVoice: TtsJobInput["customVoice"] = null;
      if (input.customVoice) {
        if (retry) {
          // Never fall back to another voice: without the clip the retry is refused.
          const id = retry.voiceClipId;
          if (!id) throw voiceClipGone();
          this.holdVoiceClip(id);
          heldClipId = id;
          if (!(await this.touchVoiceClip(id))) throw voiceClipGone();
          voiceClipId = id;
        } else {
          if (!input.customVoice.audioBase64) throw badRequest("The voice clip is empty.");
          const clip = await this.checkVoiceClip(input.customVoice.audioBase64);
          const id = crypto.createHash("sha256").update(clip).digest("hex");
          this.holdVoiceClip(id);
          heldClipId = id;
          // The clip waits on disk, not in memory, until the job runs.
          await fsp.writeFile(this.voiceClipPath(id), clip);
          voiceClipId = id;
        }
        customVoice = {
          name: (input.customVoice.name || "").trim().slice(0, 48) || "Custom voice",
          audioBase64: "",
          ...(input.customVoice.text ? { text: input.customVoice.text.slice(0, 500) } : {}),
        };
      }

      // Everything is checked: the caller may still refuse the job (a daily allowance, say), and reserves its
      // credits here, before the job is queued or any voice server is asked.
      const id = `tts_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
      let charge: JobCharge | null;
      try {
        charge =
          (await hooks?.onAdmit?.(input.text.length, { jobId: id, customVoice: Boolean(customVoice), voiceConsentAt })) ?? null;
      } catch (err) {
        // Refused (not enough credits, say): a clip written just now for this request goes again, unless
        // another job or another request being admitted uses the same clip.
        if (!retry && voiceClipId) await this.dropClipIfUnused(voiceClipId);
        throw err;
      }

      try {
        return await this.createJob(
          {
            ...input,
            ownerId,
            customVoice,
            voiceConsentAt,
            preferredStudio: this.configuredStudioId(input.preferredStudio) ?? "auto",
          },
          ownerId,
          chunks.length,
          voiceClipId,
          releaseSlot,
          { id, charge },
        );
      } catch (err) {
        void charge?.release("not_queued");
        throw err;
      }
    } finally {
      if (heldClipId) this.unholdVoiceClip(heldClipId);
      releaseSlot();
    }
  }

  /** Builds the job and puts it in the queue; `onQueued` hands the reserved slot over to the queued job. */
  private async createJob(
    input: TtsJobInput,
    ownerId: string,
    chunksTotal: number,
    voiceClipId: string | null,
    onQueued: () => void,
    run: { id: string; charge: JobCharge | null },
  ): Promise<TtsJobSnapshot> {
    const id = run.id;
    const now = Date.now();
    const voiceRef = input.customVoice ? null : getPresetVoiceReference(input.voice);
    const voiceName = input.customVoice?.name?.trim() || voiceRef?.name || input.voice;
    const ext = input.format === "wav" ? "wav" : "mp3";
    const fileName = `frebies-${voiceName.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${id.slice(-6)}.${ext}`;

    // Fast-path: if pool has already been probed, don't block POST on OpenAPI latency
    const hasPriorProbe = this.studios.some((s) => s.lastCheckedAt !== null);
    let pool: PoolStatusSnapshot;
    if (!hasPriorProbe) {
      pool = await this.refreshPool({ wakeIfDown: true });
    } else {
      pool = this.buildPoolSnapshot(false);
      if (now - this.lastRefreshAt >= HEALTH_CACHE_MS || pool.readyCount === 0) {
        void this.refreshPool({ wakeIfDown: true }).catch(() => null);
      }
    }

    const preferredId = this.configuredStudioId(input.preferredStudio);
    const hasReadySlot = this.pickLeastQueueStudio(preferredId) !== null;
    const isBooting = pool.readyCount === 0;
    const pinnedTarget = preferredId ? this.studios.find((s) => s.id === preferredId) : null;
    const pinnedNotReady = Boolean(pinnedTarget && pinnedTarget.state !== "ready");

    const ttlMs = this.effectiveTtlMs();

    const job: InternalJob = {
      id,
      ownerId,
      input: { ...input, ownerId },
      status: hasReadySlot ? "queued" : isBooting || pinnedNotReady ? "waiting_for_server" : "queued",
      progress: hasReadySlot ? 5 : 2,
      stageLabel: hasReadySlot
        ? "Waiting in line..."
        : isBooting || pinnedNotReady
          ? "Getting things ready..."
          : "Waiting in line...",
      assignedStudio: null,
      assignedStudioLabel: null,
      bootStartedAt:
        isBooting || pinnedNotReady
          ? pinnedTarget?.bootStartedAt ?? this.studios.find((s) => s.bootStartedAt !== null)?.bootStartedAt ?? now
          : null,
      chunksDone: 0,
      chunksTotal,
      createdAt: now,
      startedAt: null,
      completedAt: null,
      expiresAt: now + ttlMs,
      ttlMs,
      storageProvider: null,
      storageKey: null,
      audioFilePath: null,
      mimeType: null,
      byteLength: null,
      durationSeconds: null,
      peaks: [],
      outputFormat: input.format,
      voiceName,
      fileName,
      error: null,
      attempts: 0,
      queuedAt: now,
      requeues: 0,
      voiceClipId,
      cancelRequested: false,
      charge: run.charge,
    };

    this.jobs.set(id, job);
    onQueued();
    await this.persistJobMetadata(job);
    this.ensureBootMonitor();
    this.pumpQueue();

    return this.toJobSnapshot(job);
  }

  private schedulePump(): void {
    if (this.pumpScheduled) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this.pumpQueue();
    });
  }

  /** A job that could not start in time (see pumpQueue) fails with a plain message instead of waiting on. */
  private failUnscheduledJob(job: InternalJob): void {
    const now = Date.now();
    const noServerMin = job.serverWaitSince ? Math.round((now - job.serverWaitSince) / 60_000) : 0;
    console.warn(`[tts] job ${job.id} could not start in time (${noServerMin} min with no voice server ready)`);
    job.serverWaitSince = null;
    job.status = "failed";
    job.error = SCHEDULE_TIMEOUT_ERROR;
    job.stageLabel = "Failed";
    job.bootStartedAt = null;
    job.assignedStudio = null;
    job.assignedStudioLabel = null;
    job.completedAt = now;
    job.expiresAt = now + this.effectiveTtlMs();
    // It never ran: every credit goes back.
    void job.charge?.release("not_started_in_time");
    void this.persistJobMetadata(job);
  }

  private pumpQueue(): void {
    const now = Date.now();
    const pendingJobs: InternalJob[] = [];
    for (const job of this.jobs.values()) {
      if (job.status !== "queued" && job.status !== "waiting_for_server") continue;
      // Only time with no voice server ready counts against MAX_SCHEDULE_WAIT_MS: a job waiting its turn
      // behind others on a server that is up is not failed for that, unless the line itself is that slow.
      const noServerMs = job.serverWaitSince ? now - job.serverWaitSince : 0;
      if (noServerMs > MAX_SCHEDULE_WAIT_MS || now - (job.queuedAt ?? job.createdAt) > MAX_QUEUE_WAIT_MS) {
        this.failUnscheduledJob(job);
        continue;
      }
      pendingJobs.push(job);
    }
    pendingJobs.sort((a, b) => a.createdAt - b.createdAt);

    if (pendingJobs.length === 0) {
      this.ensureBootMonitor();
      return;
    }

    // Proactively wake sleeping standby studio when multiple jobs arrive
    const activeTotal = this.studios.reduce((sum, s) => sum + s.activeJobs, 0);
    if (pendingJobs.length + activeTotal >= 2) {
      const sleeping = this.studios.find(
        (s) => s.state === "sleeping" && Date.now() - s.lastWakeAt > WAKE_DEBOUNCE_MS,
      );
      if (sleeping) {
        void this.probeSingleStudio(sleeping, true);
      }
    }

    for (const job of pendingJobs) {
      const preferredId = this.configuredStudioId(job.input.preferredStudio);
      const studio = this.pickLeastQueueStudio(preferredId);
      if (!studio) {
        // Ensure booting state stays reflected cleanly for queued user tasks
        const target = preferredId ? this.studios.find((s) => s.id === preferredId) : null;
        const anyReady = target ? target.state === "ready" : this.studios.some((s) => s.state === "ready");
        if (!anyReady) {
          job.status = "waiting_for_server";
          job.serverWaitSince = job.serverWaitSince ?? now;
          const booting = target ?? this.studios.find((s) => s.state === "booting" || s.state === "waking");
          if (booting && (booting.state === "booting" || booting.state === "waking")) {
            if (!job.bootStartedAt && booting.bootStartedAt) {
              job.bootStartedAt = booting.bootStartedAt;
            }
            job.stageLabel = "Getting things ready...";
          } else {
            job.stageLabel = "Getting things ready...";
            void this.refreshPool({ wakeIfDown: true, force: true }).catch(() => null);
          }
        } else {
          job.status = "queued";
          job.serverWaitSince = null;
          job.stageLabel = "Waiting in line...";
        }
        continue;
      }

      // Claim studio slot immediately before dispatching async work
      studio.activeJobs += 1;
      job.assignedStudio = studio.id;
      job.assignedStudioLabel = studio.label;
      job.serverWaitSince = null;
      job.status = "synthesizing";
      job.startedAt = job.startedAt ?? Date.now();
      job.progress = Math.max(job.progress, 8);
      job.stageLabel = "Generating audio...";
      void this.executeJob(job, studio);
    }

    this.ensureBootMonitor();
  }

  private async resolveStudioVoiceId(
    studio: InternalStudio,
    reference: ReferencePayload,
  ): Promise<string | null> {
    const cacheKey = `${studio.id}::${reference.voiceTag}`;
    const cached = this.studioVoiceIds.get(cacheKey);
    if (cached) return cached;

    const pending = this.voiceRegisterInFlight.get(cacheKey);
    if (pending) return pending;

    const task = (async (): Promise<string | null> => {
      try {
        // AudioEngine (Fish Audio Drama 3 FP8) registers speakers via /v1/speakers/register
        if (studio.repo.toLowerCase() === "audioengine") {
          const regRes = await this.fetchWithTimeout(
            `${studio.apiUrl}/v1/speakers/register`,
            {
              method: "POST",
              headers: this.studioHeaders({ "Content-Type": "application/json" }),
              body: JSON.stringify({
                speaker_id: reference.voiceTag,
                audio_base64: reference.audioBase64,
                reference_text: reference.text || "",
              }),
            },
            45_000,
          );
          if (regRes.ok) {
            const regJson = (await regRes.json()) as { speaker_id?: string };
            if (regJson.speaker_id) {
              this.studioVoiceIds.set(cacheKey, regJson.speaker_id);
              return regJson.speaker_id;
            }
          }
          return null;
        }

        const listRes = await this.fetchWithTimeout(
          `${studio.apiUrl}/v1/voices`,
          { method: "GET", headers: this.studioHeaders() },
          10_000,
        );
        if (listRes.status === 404 || listRes.status === 405) {
          return null;
        }
        if (listRes.ok) {
          const listJson = (await listRes.json()) as {
            voices?: Array<{ id?: string; name?: string }>;
          };
          const found = listJson.voices?.find(
            (v) => v.id && v.name === reference.voiceTag,
          );
          if (found?.id) {
            this.studioVoiceIds.set(cacheKey, found.id);
            return found.id;
          }
        }

        const audioInfo = detectAudioFileInfo(reference.audioBuffer);
        const form = new FormData();
        form.append(
          "audio",
          new Blob([new Uint8Array(reference.audioBuffer)], { type: audioInfo.mime }),
          `${reference.voiceTag}.${audioInfo.ext}`,
        );
        form.append("text", reference.text || "");
        form.append("name", reference.voiceTag);

        const uploadRes = await this.fetchWithTimeout(
          `${studio.apiUrl}/v1/voices`,
          { method: "POST", headers: this.studioHeaders(), body: form },
          120_000,
        );
        if (!uploadRes.ok) {
          return null;
        }
        const created = (await uploadRes.json()) as { id?: string };
        if (created.id) {
          this.studioVoiceIds.set(cacheKey, created.id);
          return created.id;
        }
        return null;
      } catch {
        return null;
      }
    })().finally(() => {
      this.voiceRegisterInFlight.delete(cacheKey);
    });

    this.voiceRegisterInFlight.set(cacheKey, task);
    return task;
  }

  private hasReadyCandidate(preferredStudioId?: string | null): boolean {
    const now = Date.now();
    return this.studios.some((s) => {
      if (preferredStudioId && preferredStudioId !== "auto" && s.id !== preferredStudioId) {
        return false;
      }
      return s.state === "ready" && s.cooldownUntil <= now;
    });
  }

  private async readTtsAudioResponse(
    res: Response,
    studioLabel: string,
    onActivity: () => void,
  ): Promise<Buffer> {
    const ctype = (res.headers.get("content-type") || "").toLowerCase();
    if (!ctype.includes("text/event-stream") || !res.body) {
      const arr = await res.arrayBuffer();
      const buf = Buffer.from(arr);
      if (buf.length < 44) {
        throw new Error(`Studio ${studioLabel} returned empty audio payload`);
      }
      return buf;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    const pcmChunks: Buffer[] = [];
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (value && value.byteLength > 0) {
          onActivity();
          buffer += decoder.decode(value, { stream: true });
          let nl = buffer.indexOf("\n");
          while (nl !== -1) {
            const line = buffer.slice(0, nl).trim();
            buffer = buffer.slice(nl + 1);
            if (line.startsWith("data:")) {
              const rawJson = line.slice(5).trim();
              if (rawJson && rawJson !== "[DONE]") {
                let obj: Record<string, unknown> | null = null;
                try {
                  obj = JSON.parse(rawJson) as Record<string, unknown>;
                } catch {
                  obj = null;
                }
                if (obj) {
                  if (obj.error) {
                    throw new Error(`${studioLabel} stream error: ${String(obj.error).slice(0, 200)}`);
                  }
                  if (obj.type === "speech.audio.delta" && typeof obj.audio === "string") {
                    const chunk = Buffer.from(obj.audio, "base64");
                    if (chunk.length > 0) {
                      pcmChunks.push(chunk);
                    }
                  }
                }
              }
            }
            nl = buffer.indexOf("\n");
          }
        }
        if (done) break;
      }
    } finally {
      reader.cancel().catch(() => {});
    }

    if (pcmChunks.length === 0) {
      throw new Error(`Studio ${studioLabel} returned an empty audio stream`);
    }

    const pcmBuf = Buffer.concat(pcmChunks);
    if (pcmBuf.length < 32) {
      throw new Error(`Studio ${studioLabel} returned truncated audio stream`);
    }
    return buildWav(pcmBuf, DRAMA3_PCM_SAMPLE_RATE, 1, 16, 1);
  }

  private async callStudioTts(
    studio: InternalStudio,
    text: string,
    reference: ReferencePayload | null,
    sampling: SynthesisSampling = {},
  ): Promise<Buffer> {
    const started = Date.now();
    const referenceId = reference ? await this.resolveStudioVoiceId(studio, reference) : null;
    const isAudioEngine = studio.repo.toLowerCase() === "audioengine";

    if (isAudioEngine) {
      const temperature =
        typeof sampling.temperature === "number"
          ? Math.min(1.0, Math.max(0.2, sampling.temperature))
          : 0.72;
      const topP =
        typeof sampling.topP === "number"
          ? Math.min(1.0, Math.max(0.3, sampling.topP))
          : 0.75;
      const maxNewTokens =
        typeof sampling.maxNewTokens === "number"
          ? Math.min(1500, Math.max(360, Math.round(sampling.maxNewTokens)))
          : 1024;

      const sendDrama3 = async (useSpkId: string | null): Promise<Buffer> => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), STUDIO_REQUEST_TIMEOUT_MS);
        try {
          const res = await fetch(`${studio.apiUrl}/v1/drama3/synthesize`, {
            method: "POST",
            headers: this.studioHeaders({ "Content-Type": "application/json" }),
            body: JSON.stringify({
              text,
              speaker_id: useSpkId || undefined,
              ...(!useSpkId && reference?.audioBase64
                ? { speaker_audio_base64: reference.audioBase64 }
                : {}),
              ...(reference?.text ? { reference_text: reference.text } : {}),
              temperature,
              top_p: topP,
              repetition_penalty: 1.2,
              max_new_tokens: maxNewTokens,
              single_chunk: text.length <= 420,
              response_format: "flac",
            }),
            signal: controller.signal,
            cache: "no-store",
          });
          if (!res.ok) {
            const detail = await res.text().catch(() => "");
            const err = new Error(formatStudioHttpError(studio.label, res.status, detail));
            (err as Error & { statusCode?: number }).statusCode = res.status;
            throw err;
          }
          const rawAudio = Buffer.from(await res.arrayBuffer());
          if (rawAudio.length <= 44) {
            throw new Error("Voice engine returned empty audio.");
          }
          return await ensureWavBuffer(rawAudio);
        } catch (err) {
          if (err instanceof Error && err.name === "AbortError") {
            const timedOut = new Error("Audio generation timed out.");
            (timedOut as Error & { statusCode?: number; isTimeout?: boolean }).statusCode = 504;
            (timedOut as Error & { isTimeout?: boolean }).isTimeout = true;
            throw timedOut;
          }
          throw err;
        } finally {
          clearTimeout(timer);
        }
      };

      let wavBuf: Buffer;
      try {
        wavBuf = await sendDrama3(referenceId);
      } catch (err) {
        const code = (err as Error & { statusCode?: number }).statusCode;
        if (code === 404 && reference && referenceId) {
          this.studioVoiceIds.delete(`${studio.id}::${reference.voiceTag}`);
          wavBuf = await sendDrama3(null);
        } else {
          throw err;
        }
      }

      const latency = Date.now() - started;
      studio.avgLatencyMs = Math.round(studio.avgLatencyMs * 0.7 + latency * 0.3);
      studio.consecutiveFailures = 0;
      studio.totalServed += 1;
      return wavBuf;
    }

    const sendAttempt = async (useRefId: string | null, useStream: boolean): Promise<Buffer> => {
      const temperature =
        typeof sampling.temperature === "number"
          ? Math.min(1.2, Math.max(0.2, sampling.temperature))
          : 0.72;
      const topP =
        typeof sampling.topP === "number"
          ? Math.min(1.0, Math.max(0.3, sampling.topP))
          : 0.8;

      const payload: Record<string, unknown> = {
        text,
        format: "wav",
        temperature,
        top_p: topP,
        ...(typeof sampling.maxNewTokens === "number"
          ? { max_new_tokens: Math.min(1024, Math.max(200, Math.round(sampling.maxNewTokens))) }
          : {}),
        ...(useStream ? { stream: true, stream_format: "sse" } : {}),
      };
      if (useRefId) {
        payload.reference_id = useRefId;
      } else if (reference?.audioBase64) {
        payload.references = [
          {
            audio_base64: reference.audioBase64,
            ...(reference.text ? { text: reference.text } : {}),
          },
        ];
      }

      const hasHealthyPeer = this.studios.some(
        (s) => s.id !== studio.id && s.state === "ready" && s.cooldownUntil <= Date.now(),
      );
      const bufferedTimeoutMs = hasHealthyPeer ? FAILOVER_REQUEST_TIMEOUT_MS : STUDIO_REQUEST_TIMEOUT_MS;

      const controller = new AbortController();
      let timeoutReason = "Request timed out";
      let stepTimer: ReturnType<typeof setTimeout> | null = null;
      const resetStepTimer = (ms: number, reason: string) => {
        if (stepTimer) clearTimeout(stepTimer);
        stepTimer = setTimeout(() => {
          timeoutReason = reason;
          controller.abort();
        }, ms);
      };

      const totalTimer = setTimeout(() => {
        timeoutReason = `${studio.label} exceeded ${Math.round(STREAM_TOTAL_TIMEOUT_MS / 1000)}s limit`;
        controller.abort();
      }, useStream ? STREAM_TOTAL_TIMEOUT_MS : bufferedTimeoutMs);

      resetStepTimer(
        useStream ? STREAM_HEADERS_TIMEOUT_MS : bufferedTimeoutMs,
        `${studio.label} timed out waiting for audio response`,
      );

      try {
        const res = await fetch(`${studio.apiUrl}/v1/tts`, {
          method: "POST",
          headers: this.studioHeaders({ "Content-Type": "application/json" }),
          body: JSON.stringify(payload),
          signal: controller.signal,
          cache: "no-store",
        });

        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          const err = new Error(formatStudioHttpError(studio.label, res.status, detail));
          (err as Error & { statusCode?: number }).statusCode = res.status;
          throw err;
        }

        const ctype = (res.headers.get("content-type") || "").toLowerCase();
        if (ctype.includes("text/event-stream")) {
          resetStepTimer(STREAM_IDLE_TIMEOUT_MS, `${studio.label} audio stream stalled`);
        } else {
          resetStepTimer(bufferedTimeoutMs, `${studio.label} timed out receiving audio`);
        }

        return await this.readTtsAudioResponse(res, studio.label, () => {
          resetStepTimer(STREAM_IDLE_TIMEOUT_MS, `${studio.label} audio stream stalled`);
        });
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          const timedOut = new Error(timeoutReason);
          (timedOut as Error & { statusCode?: number; isTimeout?: boolean }).statusCode = 504;
          (timedOut as Error & { isTimeout?: boolean }).isTimeout = true;
          throw timedOut;
        }
        throw err;
      } finally {
        if (stepTimer) clearTimeout(stepTimer);
        clearTimeout(totalTimer);
      }
    };

    let buf: Buffer;
    let usedRefId = referenceId;
    try {
      buf = await sendAttempt(usedRefId, true);
    } catch (err) {
      const code = (err as Error & { statusCode?: number }).statusCode;
      if (code === 404 && reference && usedRefId) {
        this.studioVoiceIds.delete(`${studio.id}::${reference.voiceTag}`);
        usedRefId = null;
        buf = await sendAttempt(null, true);
      } else if (code === 400 || code === 501) {
        // Fallback to buffered WAV if backend rejects SSE stream flag
        buf = await sendAttempt(usedRefId, false);
      } else {
        throw err;
      }
    }

    const latency = Date.now() - started;
    studio.avgLatencyMs = Math.round(studio.avgLatencyMs * 0.7 + latency * 0.3);
    studio.consecutiveFailures = 0;
    studio.totalServed += 1;
    return buf;
  }

  private handleStudioChunkFailure(studio: InternalStudio, err: unknown): {
    code: number;
    msg: string;
    isTimeout: boolean;
    clientRejected: boolean;
  } {
    const code = (err as Error & { statusCode?: number }).statusCode ?? 502;
    const rawMsg = err instanceof Error ? err.message : "";
    const isTimeout =
      Boolean((err as Error & { isTimeout?: boolean }).isTimeout) ||
      code === 504 ||
      code === 408 ||
      (err instanceof Error && err.name === "AbortError") ||
      /aborted|timed out|stalled/i.test(rawMsg);
    const msg = isTimeout ? rawMsg || `Request to ${studio.label} timed out` : rawMsg;
    const isSleepingSubdomain = code === 400 && /InvalidArgument|Subdomain/i.test(rawMsg);
    const clientRejected = code >= 400 && code < 500 && code !== 408 && code !== 429 && !isSleepingSubdomain;

    if (clientRejected) {
      return { code, msg: msg || "Studio rejected request", isTimeout, clientRejected };
    }

    studio.consecutiveFailures += 1;
    studio.totalFailures += 1;
    studio.lastError = msg || "Studio failure";

    if (code === 503 || code === 502 || code === 504 || isTimeout || isSleepingSubdomain) {
      const backoffMs = studio.consecutiveFailures >= 2 ? 60_000 : 25_000;
      studio.cooldownUntil = Date.now() + backoffMs;
      if (isSleepingSubdomain) {
        studio.state = "sleeping";
        studio.bootStartedAt = null;
        if (Date.now() - studio.lastWakeAt > WAKE_DEBOUNCE_MS) {
          void this.triggerWakeStudio(studio, false);
        }
      } else {
        // Do NOT call triggerWakeStudio(..., true) on inference timeouts — firing /deploy
        // on a busy or warming studio kills the live container and causes a redeploy loop.
        // Instead, place the studio on temporary routing cooldown and probe /health.
        studio.phase = "Cooling down after timeout — routing traffic to healthy backup";
        void this.probeSingleStudio(studio, false);
      }
    }

    return { code, msg, isTimeout, clientRejected: false };
  }

  private async resolveReferencePayload(
    voice: VoiceId,
    customVoice?: { name?: string; audioBase64: string; text?: string } | null,
  ): Promise<ReferencePayload | null> {
    const presetRef = customVoice ? null : await getPresetVoiceReferenceAsync(voice);
    if (customVoice?.audioBase64) {
      const cleanB64 = customVoice.audioBase64.replace(/^data:[^,]+,/, "");
      const audioBuffer = Buffer.from(cleanB64, "base64");
      const text = customVoice.text?.trim() || undefined;
      const hash = crypto
        .createHash("sha256")
        .update(audioBuffer)
        .update(text || "")
        .digest("hex")
        .slice(0, 12);
      return {
        voiceTag: `frebies-custom-${hash}`,
        audioBuffer,
        audioBase64: cleanB64,
        text,
      };
    }
    if (presetRef) {
      return {
        voiceTag: `frebies-${presetRef.id}-${presetRef.contentHash}`,
        audioBuffer: presetRef.audioBuffer,
        audioBase64: presetRef.audioBase64,
        text: presetRef.text,
      };
    }
    return null;
  }

  /**
   * Run parallel segment synthesis across healthy ModelScope Drama 3 studios with
   * automatic failover. Caller must pass `initialStudio` with `activeJobs` already claimed.
   */
  private async synthesizeChunksWithPool(options: {
    chunks: { text: string; maxNewTokens?: number }[];
    refPayload: ReferencePayload | null;
    preferredId: string | null;
    initialStudio: InternalStudio;
    style: TtsStyle;
    temperature?: number;
    topP?: number;
    onStageLabel: (label: string) => void;
    onAssignedStudio: (studio: InternalStudio) => void;
    onChunkDone: (done: number, total: number, activeLabels: string[]) => void;
    onAttempt?: () => void;
    /** Checked before every part: true stops the run with a JobCanceledError. */
    shouldStop?: () => boolean;
  }): Promise<{ ok: true; wavs: Buffer[] } | { ok: false; requeueWaiting: true }> {
    const { chunks, refPayload, preferredId, initialStudio, style } = options;
    const maxPoolConcurrency = Math.max(
      1,
      this.studios.reduce((sum, s) => sum + s.maxConcurrent, 0),
    );
    const targetWorkers = Math.min(chunks.length, maxPoolConcurrency);

    const startingStudios: InternalStudio[] = [initialStudio];
    while (startingStudios.length < targetWorkers) {
      const extra = this.pickLeastQueueStudio(preferredId);
      if (!extra) break;
      extra.activeJobs += 1;
      startingStudios.push(extra);
    }

    const segmentWavs: (Buffer | null)[] = new Array(chunks.length).fill(null);
    const workerStudios = new Map<number, string>();
    let nextChunkIdx = 0;
    let completedChunks = 0;
    let fatalError: Error | null = null;
    let shouldRequeueWaiting = false;

    const updateParallelStageLabel = () => {
      const activeLabels = Array.from(new Set(workerStudios.values()));
      options.onChunkDone(completedChunks, chunks.length, activeLabels);
      if (chunks.length === 1) {
        options.onStageLabel("Generating audio...");
      } else {
        options.onStageLabel(`Generating audio (${completedChunks}/${chunks.length})...`);
      }
    };

    const runWorker = async (workerId: number, firstStudio: InternalStudio) => {
      let heldStudio: InternalStudio | null = firstStudio;
      try {
        while (!fatalError && !shouldRequeueWaiting) {
          if (options.shouldStop?.()) {
            fatalError = new JobCanceledError();
            break;
          }
          const myIdx = nextChunkIdx;
          if (myIdx >= chunks.length) break;
          nextChunkIdx += 1;

          const chunk = chunks[myIdx];
          let chunkRetries = 0;
          const maxChunkRetries = Math.max(1, this.studios.length);

          while (!fatalError && !shouldRequeueWaiting) {
            if (!heldStudio) break;
            workerStudios.set(workerId, heldStudio.label);
            updateParallelStageLabel();

            try {
              const baseTemp = options.temperature ?? 0.72;
              const moodTemp =
                style === "cheerful"
                  ? Math.min(1.0, Math.max(baseTemp, 0.84))
                  : style === "narration"
                    ? Math.min(baseTemp, 0.65)
                    : baseTemp;
              const wav = await this.callStudioTts(heldStudio, chunk.text, refPayload, {
                temperature: moodTemp,
                topP: options.topP,
                maxNewTokens: chunk.maxNewTokens,
              });
              segmentWavs[myIdx] = wav;
              completedChunks += 1;
              options.onAssignedStudio(heldStudio);
              updateParallelStageLabel();
              break;
            } catch (err) {
              const failedStudio = heldStudio;
              const info = this.handleStudioChunkFailure(failedStudio, err);
              failedStudio.activeJobs = Math.max(0, failedStudio.activeJobs - 1);
              heldStudio = null;
              workerStudios.delete(workerId);

              if (info.clientRejected) {
                fatalError = chunkFailure(info.msg || "Studio rejected request", info);
                return;
              }

              options.onAttempt?.();
              chunkRetries += 1;
              if (chunkRetries > maxChunkRetries) {
                fatalError = chunkFailure(info.msg || "Synthesis failed after failover retries", info);
                return;
              }

              let fallback = this.pickLeastQueueStudio(preferredId);
              if (!fallback && this.hasReadyCandidate(preferredId)) {
                for (
                  let waitStep = 0;
                  waitStep < 24 && !fallback && !fatalError && !shouldRequeueWaiting && !options.shouldStop?.();
                  waitStep += 1
                ) {
                  if (!this.hasReadyCandidate(preferredId)) break;
                  await new Promise((resolve) => setTimeout(resolve, 1200));
                  fallback = this.pickLeastQueueStudio(preferredId);
                }
              }

              if (fallback) {
                fallback.activeJobs += 1;
                heldStudio = fallback;
                options.onAssignedStudio(fallback);
                options.onStageLabel(`Retrying part ${myIdx + 1}...`);
                continue;
              }

              if (completedChunks === 0) {
                shouldRequeueWaiting = true;
                return;
              }

              fatalError = chunkFailure(info.msg || "Voice servers became unavailable mid-generation", info);
              return;
            }
          }
        }
      } finally {
        workerStudios.delete(workerId);
        if (heldStudio) {
          heldStudio.activeJobs = Math.max(0, heldStudio.activeJobs - 1);
          heldStudio = null;
        }
      }
    };

    await Promise.all(startingStudios.map((studio, i) => runWorker(i, studio)));

    if (shouldRequeueWaiting && !fatalError) {
      return { ok: false, requeueWaiting: true };
    }
    if (fatalError) {
      throw fatalError;
    }

    const wavs = chunks.map((_, idx) => {
      const wav = segmentWavs[idx];
      if (!wav) {
        throw new Error(`Missing synthesized segment ${idx + 1} of ${chunks.length}`);
      }
      return wav;
    });
    return { ok: true, wavs };
  }

  /**
   * Public pooled synthesis helper reused by sibling AI workflows (such as Video Dubbing).
   * Automatically wakes sleeping studios and waits until a slot becomes available.
   */
  public async synthesizeSegmentPool(options: {
    segments: { text: string; maxNewTokens?: number }[];
    voice: VoiceId;
    customVoice?: { name?: string; audioBase64: string; text?: string } | null;
    preferredStudio?: string;
    style?: TtsStyle;
    temperature?: number;
    topP?: number;
    maxWaitMs?: number;
    onWaiting?: (bootingLabel: string | null, phase: string | null) => void;
    onProgress?: (done: number, total: number, studioLabel: string | null) => void;
    onStageLabel?: (label: string) => void;
  }): Promise<{ wavs: Buffer[]; studioLabel: string | null }> {
    await this.ensureCacheDirs();
    const preferredId = this.configuredStudioId(options.preferredStudio);
    const refPayload = await this.resolveReferencePayload(options.voice, options.customVoice);
    const maxWaitMs = options.maxWaitMs ?? 480_000;
    const deadline = Date.now() + maxWaitMs;

    // Callers show these callbacks to their users, so they get plain words, never studio names or phases.
    while (Date.now() < deadline) {
      await this.refreshPool({ wakeIfDown: true, force: true });
      const studio = this.pickLeastQueueStudio(preferredId);

      if (!studio) {
        options.onWaiting?.(null, "starting");
        await new Promise((resolve) => setTimeout(resolve, 6_000));
        continue;
      }

      studio.activeJobs += 1;
      let passedToPool = false;

      try {
        passedToPool = true;
        const result = await this.synthesizeChunksWithPool({
          chunks: options.segments,
          refPayload,
          preferredId,
          initialStudio: studio,
          style: options.style ?? "neutral",
          temperature: options.temperature,
          topP: options.topP,
          onStageLabel: (label) => options.onStageLabel?.(label),
          onAssignedStudio: () => {},
          onChunkDone: (done, total) => {
            options.onProgress?.(done, total, null);
          },
        });

        if (result.ok) {
          return { wavs: result.wavs, studioLabel: null };
        }
        options.onWaiting?.(null, "restarting");
        await new Promise((resolve) => setTimeout(resolve, 5_000));
      } finally {
        if (!passedToPool) {
          studio.activeJobs = Math.max(0, studio.activeJobs - 1);
        }
        this.schedulePump();
      }
    }

    throw new Error("Timed out waiting for a healthy ModelScope voice studio.");
  }

  private throwIfCanceled(job: InternalJob): void {
    if (job.cancelRequested) throw new JobCanceledError();
  }

  private async executeJob(job: InternalJob, initialStudio: InternalStudio): Promise<void> {
    let initialOwnedByCaller = true;
    /** The audio is being (or was) stored: removed again if the job does not complete. */
    let saving = false;

    try {
      this.throwIfCanceled(job);
      const chunks = prepareSpeechChunks(job.input.text, {
        style: job.input.style,
        paragraphPauses: job.input.paragraphPauses,
        emphasizeNumbers: job.input.emphasizeNumbers,
      });

      // The custom voice clip waited on disk; it is read back only now. Without it the job stops
      // instead of quietly using another voice.
      let customVoice: { name?: string; audioBase64: string; text?: string } | null = null;
      if (job.input.customVoice) {
        const clip = job.voiceClipId ? await this.readVoiceClip(job.voiceClipId) : null;
        if (!clip) throw voiceClipGone();
        customVoice = {
          name: job.input.customVoice.name,
          audioBase64: clip.toString("base64"),
          text: job.input.customVoice.text,
        };
      }
      const refPayload = await this.resolveReferencePayload(job.input.voice, customVoice);
      const preferredId = this.configuredStudioId(job.input.preferredStudio);

      initialOwnedByCaller = false;
      const poolResult = await this.synthesizeChunksWithPool({
        chunks,
        refPayload,
        preferredId,
        initialStudio,
        style: job.input.style,
        temperature: job.input.temperature,
        topP: job.input.topP,
        onStageLabel: (label) => {
          job.stageLabel = label;
        },
        onAssignedStudio: (studio) => {
          job.assignedStudio = studio.id;
          job.assignedStudioLabel = studio.label;
        },
        onChunkDone: (done, total) => {
          job.chunksDone = done;
          job.progress = 10 + Math.round((done / Math.max(1, total)) * 75);
        },
        onAttempt: () => {
          job.attempts += 1;
        },
        shouldStop: () => Boolean(job.cancelRequested),
      });

      if (!poolResult.ok) {
        this.throwIfCanceled(job);
        job.requeues = (job.requeues ?? 0) + 1;
        if (job.requeues > MAX_REQUEUES) {
          throw new Error(`voice servers dropped out ${job.requeues} times before the first part`);
        }
        job.status = "waiting_for_server";
        job.queuedAt = Date.now();
        job.serverWaitSince = null;
        job.progress = 5;
        job.chunksDone = 0;
        job.assignedStudio = null;
        job.assignedStudioLabel = null;
        job.stageLabel = "Getting things ready...";
        await this.persistJobMetadata(job);
        void this.refreshPool({ wakeIfDown: true, force: true }).catch(() => null);
        return;
      }
      this.throwIfCanceled(job);

      const wavSegments = chunks.map((chunk, idx) => ({
        wav: poolResult.wavs[idx],
        pauseAfterMs: chunk.pauseAfterMs,
      }));

      job.status = "processing_audio";
      job.progress = 88;
      job.stageLabel =
        job.input.format === "mp3"
          ? `Finishing MP3 (${job.input.bitrate} kbps)...`
          : "Finishing audio...";

      const stitched = concatWavSegments(wavSegments);
      const finalAudio = await postProcessWav(stitched.wav, stitched.sampleRate, {
        format: job.input.format,
        bitrate: job.input.bitrate,
        speed: job.input.speed,
        pitch: job.input.pitch,
        metadata: job.input.metadata,
        // Synthetic speech: the file says so in its comment and description, whatever `metadata` is.
        aiSpeechLabel: true,
        voiceName: job.voiceName,
        title: job.input.text.slice(0, 64).trim() || "frebies voiceover",
      });
      this.throwIfCanceled(job);

      const finalExt = finalAudio.format === "wav" ? "wav" : "mp3";
      job.outputFormat = finalAudio.format;
      job.fileName = job.fileName.replace(/\.(mp3|wav)$/i, `.${finalExt}`);
      const completedAt = Date.now();
      const durationSeconds = Number(finalAudio.durationSeconds.toFixed(2));
      const textPreview = job.input.text.replace(/\s+/g, " ").trim().slice(0, 96);
      const completedStageLabel = "Ready";

      job.stageLabel = "Saving audio...";
      // Not served until the job is done and charged: a delete or a failure from here on leaves nothing to fetch.
      this.store.withhold([job.id]);
      saving = true;
      const stored = await this.store.saveArtifact<TtsStoredMeta>({
        id: job.id,
        toolSlug: "audio/text-to-speech",
        ownerId: job.ownerId,
        fileName: job.fileName,
        mimeType: finalAudio.mimeType,
        buffer: finalAudio.buffer,
        createdAt: job.createdAt,
        completedAt,
        durationSeconds,
        meta: {
          voice: job.input.voice,
          voiceName: job.voiceName,
          language: job.input.language,
          style: job.input.style,
          speed: job.input.speed,
          pitch: job.input.pitch,
          format: finalAudio.format,
          bitrate: job.input.bitrate,
          peaks: finalAudio.peaks,
          textPreview,
          charCount: job.input.text.length,
          chunksTotal: job.chunksTotal,
          chunksDone: job.chunksDone,
          assignedStudio: job.assignedStudio,
          assignedStudioLabel: job.assignedStudioLabel,
          startedAt: job.startedAt,
          stageLabel: completedStageLabel,
          ...(job.input.customVoice && job.input.voiceConsentAt ? { voiceConsentAt: job.input.voiceConsentAt } : {}),
        },
      });

      // Deleted while saving: the saved file goes too (finishCanceledJob removes it).
      this.throwIfCanceled(job);

      job.storageProvider = stored.record.storageProvider;
      job.storageKey = stored.record.storageKey;
      job.expiresAt = stored.record.expiresAt;
      job.ttlMs = stored.record.ttlMs;
      job.audioFilePath = null;
      job.mimeType = stored.record.mimeType;
      job.byteLength = stored.record.byteLength;
      job.durationSeconds = durationSeconds;
      job.peaks = finalAudio.peaks;
      job.textPreviewOverride = textPreview;
      job.charCountOverride = job.input.text.length;
      job.status = "completed";
      job.progress = 100;
      job.completedAt = completedAt;
      job.stageLabel = completedStageLabel;
      // Served from now on, and kept across a restart from here (the stored record is no longer pending)...
      await this.store.reveal([job.id]);
      // ...then the credits are kept (a capture the ledger no longer takes is logged; the audio is delivered anyway).
      void job.charge?.capture();
      await this.persistJobMetadata(job);
    } catch (err) {
      const canceled = err instanceof JobCanceledError || Boolean(job.cancelRequested);
      if (!canceled) {
        // Full detail (studio names, upstream replies, ffmpeg output) stays in the logs only.
        console.error(`[tts] job ${job.id} failed:`, err instanceof Error ? err.message : err);
      }
      job.status = "failed";
      job.error = canceled ? CANCELED_JOB_ERROR : publicJobError(err, Boolean(job.input.customVoice));
      job.stageLabel = canceled ? "Canceled" : "Failed";
      job.completedAt = Date.now();
      job.expiresAt = job.completedAt + this.effectiveTtlMs();
      if (canceled) {
        // Deleted by its owner while a voice server worked on it: charged (the Terms), see settleStoppedRun.
        settleStoppedRun(job.charge, { workBegan: true });
      } else {
        // Failed: every credit goes back, and nothing of it is kept.
        void job.charge?.release("failed");
        if (saving) await this.store.deleteGeneration(job.id, job.ownerId).catch(() => false);
        await this.persistJobMetadata(job);
      }
    } finally {
      if (initialOwnedByCaller) {
        initialStudio.activeJobs = Math.max(0, initialStudio.activeJobs - 1);
      }
      if (job.cancelRequested) {
        await this.finishCanceledJob(job);
      } else if (job.status === "completed") {
        await this.releaseVoiceClipOf(job);
      }
      this.schedulePump();
    }
  }

  /** Cleans up after a job that was deleted while running: any saved audio, its state, its clip. */
  private async finishCanceledJob(job: InternalJob): Promise<void> {
    await this.store.deleteGeneration(job.id, job.ownerId).catch(() => false);
    await fsp.unlink(path.join(this.cacheRoot, "jobs", `${job.id}.json`)).catch(() => {});
    this.canceling.delete(job.id);
    await this.releaseVoiceClipOf(job);
  }

  /**
   * Retry makes a new job (new id) through admitJob, so it passes every check a new request does. Only a
   * failed job can be retried; an active one comes back as it is. A custom voice keeps the first run's
   * consent; a job saved without one (made before consent was asked) needs `voiceConsentAt` from the retry.
   */
  public async retryJob(
    jobId: string,
    ownerId?: string,
    hooks?: TtsAdmitHooks,
    opts: { voiceConsentAt?: string | null } = {},
  ): Promise<TtsJobSnapshot | null> {
    await this.ensureCacheDirs();
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (ownerId !== undefined && job.ownerId !== ownerId) return null;
    if (this.isActiveJob(job)) {
      return this.toJobSnapshot(job);
    }
    if (job.status !== "failed") {
      throw badRequest("Only a failed voiceover can be tried again.", "NOT_RETRYABLE");
    }
    const voiceConsentAt = isConsentTime(job.input.voiceConsentAt) ? job.input.voiceConsentAt : (opts.voiceConsentAt ?? null);
    return this.admitJob(
      { ...job.input, ownerId: job.ownerId, voiceConsentAt },
      { voiceClipId: job.voiceClipId ?? null },
      hooks,
    );
  }

  /**
   * Delete. Its audio stops being served at once (withheld before anything is awaited). A job that is not
   * running (queued, waiting, done or failed) is removed outright; one that was still waiting gives its
   * credits back. A running job gets a cancel flag, leaves the owner's list, stops at its next checkpoint, and
   * its files are removed then; its credits are kept (the Terms: a run stopped after it started is not refunded).
   */
  public async deleteJob(jobId: string, ownerId?: string): Promise<boolean> {
    const job = this.jobs.get(jobId);
    if (job) {
      if (ownerId !== undefined && job.ownerId !== ownerId) return false;
      this.store.withhold([jobId]);
      if (job.status === "synthesizing" || job.status === "processing_audio") {
        // Running: it stops at its next checkpoint and is settled then (settleStoppedRun).
        job.cancelRequested = true;
        job.stageLabel = "Canceling...";
        this.jobs.delete(jobId);
        this.canceling.set(jobId, job);
        await fsp.unlink(path.join(this.cacheRoot, "jobs", `${jobId}.json`)).catch(() => {});
        this.schedulePump();
        return true;
      }
      // Waiting in line (or for a voice server): it never ran, so every credit goes back.
      if (this.isActiveJob(job)) void job.charge?.release("deleted_while_queued");
      this.jobs.delete(jobId);
      if (job.audioFilePath) {
        await fsp.unlink(job.audioFilePath).catch(() => {});
      }
      await fsp.unlink(path.join(this.cacheRoot, "jobs", `${jobId}.json`)).catch(() => {});
      await this.store.deleteGeneration(jobId, ownerId).catch(() => false);
      await this.releaseVoiceClipOf(job);
      this.schedulePump();
      return true;
    }

    return this.store.deleteGeneration(jobId, ownerId);
  }

  public getJob(jobId: string, ownerId?: string): TtsJobSnapshot | null {
    this.pruneInMemoryExpiredJobs();
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (ownerId !== undefined && job.ownerId !== ownerId) return null;
    return this.toJobSnapshot(job);
  }

  public async getJobAsync(jobId: string, ownerId?: string): Promise<TtsJobSnapshot | null> {
    await this.ensureCacheDirs();
    const local = this.getJob(jobId, ownerId);
    if (local && (local.status === "completed" || local.status === "failed")) {
      return local;
    }
    await this.syncCompletedFromStore(ownerId, true);
    return this.getJob(jobId, ownerId);
  }

  public async waitForJob(jobId: string, timeoutMs = 285_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const job = this.jobs.get(jobId);
      if (!job || job.status === "completed" || job.status === "failed") {
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 450));
    }
  }

  public async listJobsAsync(ownerId?: string): Promise<TtsJobSnapshot[]> {
    await this.ensureCacheDirs();
    await this.syncCompletedFromStore(ownerId);
    return this.listJobs(ownerId);
  }

  public listJobs(ownerId?: string): TtsJobSnapshot[] {
    this.pruneInMemoryExpiredJobs();
    return Array.from(this.jobs.values())
      .filter((j) => ownerId === undefined || j.ownerId === ownerId)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 60)
      .map((j) => this.toJobSnapshot(j));
  }

  /** Storage numbers; bucket name and bucket-wide totals only with `detailed: true` (admins). */
  public async getStorageStats(ownerId?: string, opts?: { detailed?: boolean }): Promise<GenerationStorageStats> {
    await this.ensureCacheDirs();
    return this.store.getStorageStats(ownerId, opts);
  }

  public getCachedStorageStats(ownerId?: string, opts?: { detailed?: boolean }): GenerationStorageStats {
    return this.store.getCachedStats(ownerId, opts);
  }

  public async readJobAudio(
    jobId: string,
    ownerId?: string,
  ): Promise<{
    buffer: Buffer;
    mimeType: string;
    fileName: string;
    expiresAt: number;
  } | null> {
    await this.ensureCacheDirs();
    const fromStore = await this.store.readArtifact(jobId, ownerId);
    if (fromStore) {
      return {
        buffer: fromStore.buffer,
        mimeType: fromStore.record.mimeType || "audio/mpeg",
        fileName: fromStore.record.fileName,
        expiresAt: fromStore.record.expiresAt,
      };
    }

    // Backwards-compatible legacy local file read if not yet migrated
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "completed" || !job.audioFilePath) return null;
    if (ownerId !== undefined && job.ownerId !== ownerId) return null;
    try {
      const buffer = await fsp.readFile(job.audioFilePath);
      return {
        buffer,
        mimeType: job.mimeType || "audio/mpeg",
        fileName: job.fileName,
        expiresAt: job.expiresAt ?? job.createdAt + this.effectiveTtlMs(),
      };
    } catch {
      return null;
    }
  }

  public async getSignedJobAudioUrl(
    jobId: string,
    opts?: { ownerId?: string; download?: boolean },
  ): Promise<string | null> {
    await this.ensureCacheDirs();
    return this.store.getSignedDownloadUrl(jobId, {
      ownerId: opts?.ownerId,
      download: opts?.download,
      expiresInSeconds: 3600,
    });
  }

  private toJobSnapshot(job: InternalJob): TtsJobSnapshot {
    const now = Date.now();
    const pendingOrder = Array.from(this.jobs.values())
      .filter((j) => j.status === "queued" || j.status === "waiting_for_server")
      .sort((a, b) => a.createdAt - b.createdAt);
    const idx = pendingOrder.findIndex((j) => j.id === job.id);
    const queuePosition = idx >= 0 ? idx + 1 : null;

    let bootElapsedMs = 0;
    if (job.status === "waiting_for_server") {
      const activeBoot = this.studios.find((s) => s.bootStartedAt !== null)?.bootStartedAt ?? job.bootStartedAt;
      if (activeBoot) bootElapsedMs = Math.max(0, now - activeBoot);
    }

    const elapsedMs = (job.completedAt ?? now) - job.createdAt;
    const textPreview = job.textPreviewOverride ?? job.input.text.replace(/\s+/g, " ").trim().slice(0, 96);
    const charCount = job.charCountOverride ?? job.input.text.length;
    const ttlMs = job.ttlMs || this.effectiveTtlMs();
    const expiresAt = job.expiresAt ?? (job.completedAt ?? job.createdAt) + ttlMs;

    return {
      id: job.id,
      ownerId: job.ownerId,
      status: job.status,
      progress: job.progress,
      stageLabel: job.stageLabel,
      // Studio ids and labels are ModelScope owner/repo names: kept off job snapshots.
      assignedStudio: null,
      assignedStudioLabel: null,
      queuePosition,
      bootElapsedMs,
      elapsedMs: Math.max(0, elapsedMs),
      chunksDone: job.chunksDone,
      chunksTotal: job.chunksTotal,
      createdAt: job.createdAt,
      startedAt: job.startedAt,
      completedAt: job.completedAt,
      expiresAt,
      ttlMs,
      storageProvider: job.storageProvider,
      storageKey: job.storageKey,
      audioUrl: job.status === "completed" ? `/api/audio/tts/jobs/${job.id}/audio` : null,
      downloadUrl: job.status === "completed" ? `/api/audio/tts/jobs/${job.id}/audio?download=1` : null,
      mimeType: job.mimeType,
      byteLength: job.byteLength,
      durationSeconds: job.durationSeconds,
      peaks: job.peaks,
      format: job.outputFormat,
      bitrate: job.input.bitrate,
      voiceName: job.voiceName,
      fileName: job.fileName,
      textPreview,
      charCount,
      error: job.error,
      ...(job.charge ? { credits: job.charge.credits() } : {}),
    };
  }
}

declare global {
  // eslint-disable-next-line no-var
  var __frebiesTtsManager: TtsManagementCore | undefined;
}

export function getTtsManager(): TtsManagementCore {
  const current = globalThis.__frebiesTtsManager as (TtsManagementCore & { revision?: number }) | undefined;
  if (!current || current.revision !== MANAGER_REVISION) {
    const fresh = new TtsManagementCore();
    globalThis.__frebiesTtsManager = fresh;
    return fresh;
  }
  return current;
}
