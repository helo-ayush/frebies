"use client";

/**
 * The page side of the free audio tools' engine: one worker per studio, the checked ffmpeg core,
 * and a private folder for results (OPFS) so a multi-gigabyte WAV never has to sit in memory.
 *
 * Small compressed files are decoded by the browser itself (no download needed for the waveform);
 * WAV files are measured by the worker straight from disk; everything else, and every conversion or
 * trim, goes through ffmpeg reading the visitor's file in place.
 */

import { loadVerifiedFfmpegCore } from "@/components/tool/ffmpeg-core";
import { SampleStats, partialPeaks, toAnalysis, type AudioAnalysis } from "./analysis";
import type { FailureCode, OutputSpec, RunReply, ScanReply, WorkerReply, WorkerRequest } from "./audio.worker";

export type { AudioAnalysis } from "./analysis";

export type FailureKind = FailureCode;

export class AudioCancelled extends Error {
  constructor() {
    super("Cancelled");
  }
}

export class AudioFailure extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
  ) {
    super(message);
  }
}

/** Plain words for each way a job can fail. */
export function failureMessage(error: unknown, action: "read" | "convert" | "trim"): string {
  const kind = error instanceof AudioFailure ? error.kind : "failed";
  switch (kind) {
    case "memory":
      return "This file is too big for this browser to handle. Try it on a computer with more memory, or split it first.";
    case "space":
      return "There isn't enough free space on this device for the result. Free up some space and try again.";
    case "engine":
      return "The audio engine could not be downloaded. Check your connection and try again.";
    case "decode":
      return "This file could not be read in your browser. Try an MP3, WAV, M4A or OGG file.";
    default:
      return action === "read"
        ? "This file could not be read in your browser. Try an MP3, WAV, M4A or OGG file."
        : `The ${action === "trim" ? "trim" : "conversion"} didn't finish. Try again, or pick another format.`;
  }
}

export type Progress = (value: number, label: string) => void;

// ---------------------------------------------------------------- the checked core, once per page

let coreUrls: Promise<{ coreURL: string; wasmURL: string }> | null = null;
const coreListeners = new Set<(value: number) => void>();

function verifiedCore(onProgress?: (value: number) => void) {
  if (onProgress) coreListeners.add(onProgress);
  if (!coreUrls) {
    const attempt = loadVerifiedFfmpegCore((value) => coreListeners.forEach((listener) => listener(value)));
    coreUrls = attempt;
    attempt.catch(() => {
      if (coreUrls === attempt) coreUrls = null;
    });
  }
  const pending = coreUrls;
  return pending.finally(() => {
    if (onProgress) coreListeners.delete(onProgress);
  });
}

// ---------------------------------------------------------------- results kept on disk (OPFS)

const RESULT_DIR = "frebies-audio";
const SESSION = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
let sessionReady: Promise<boolean> | null = null;
let outputCount = 0;

let swept: Promise<void> | null = null;

function lockManager() {
  return (navigator as Navigator & { locks?: LockManager }).locks;
}

/** Deletes results left behind by pages that have closed. Runs once per page, when a studio opens. */
export function sweepOldResults(): Promise<void> {
  if (!swept) {
    swept = (async () => {
      if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return;
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(RESULT_DIR, { create: true });
      await clearStaleResults(dir, lockManager());
    })().catch(() => undefined);
  }
  return swept;
}

/**
 * Before this page keeps its first result: takes a lock for the page's lifetime (other pages see it is
 * still open and leave its results alone) and deletes the page's results when it closes.
 */
function prepareResultFolder(): Promise<boolean> {
  if (sessionReady) return sessionReady;
  sessionReady = (async () => {
    try {
      if (typeof navigator === "undefined" || !navigator.storage?.getDirectory) return false;
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(RESULT_DIR, { create: true });
      const locks = lockManager();
      if (locks) {
        await new Promise<void>((held) => {
          void locks
            .request(`${RESULT_DIR}:${SESSION}`, () => {
              held();
              return new Promise<never>(() => undefined);
            })
            .catch(() => held());
        });
      }
      window.addEventListener("pagehide", (event) => {
        if (!event.persisted) void clearResults(dir, (session) => session === SESSION).catch(() => undefined);
      });
      void sweepOldResults();
      return true;
    } catch {
      return false;
    }
  })();
  return sessionReady;
}

async function clearStaleResults(dir: FileSystemDirectoryHandle, locks?: LockManager) {
  const held = new Set<string>();
  if (locks) {
    const state = await locks.query();
    for (const lock of state.held ?? []) if (lock.name) held.add(lock.name);
  }
  const dayAgo = Date.now() - 24 * 60 * 60 * 1000;
  await clearResults(dir, async (session, handle) => {
    if (session === SESSION) return false;
    if (locks) return !held.has(`${RESULT_DIR}:${session}`);
    const file = await handle.getFile().catch(() => null);
    return !file || file.lastModified < dayAgo;
  });
}

async function clearResults(
  dir: FileSystemDirectoryHandle,
  shouldGo: (session: string, handle: FileSystemFileHandle) => boolean | Promise<boolean>,
) {
  const entries = (dir as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }).entries();
  const doomed: string[] = [];
  for await (const [name, handle] of entries) {
    if (handle.kind === "file" && (await shouldGo(name.split("~")[0], handle as FileSystemFileHandle))) doomed.push(name);
  }
  for (const name of doomed) await dir.removeEntry(name).catch(() => undefined);
}

async function removeResult(name: string, attempts = 3) {
  try {
    const root = await navigator.storage.getDirectory();
    const dir = await root.getDirectoryHandle(RESULT_DIR);
    await dir.removeEntry(name);
  } catch (error) {
    // A stopped worker lets go of its file a moment later; after that the next visit clears it.
    if (attempts > 1 && !(error instanceof DOMException && error.name === "NotFoundError")) {
      window.setTimeout(() => void removeResult(name, attempts - 1), 1500);
    }
  }
}

async function openResult(name: string): Promise<File> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(RESULT_DIR);
  const handle = await dir.getFileHandle(name);
  return handle.getFile();
}

// ---------------------------------------------------------------- small files: the browser's decoder

/** Below this the browser decodes the whole file at once: fast, and the waveform needs no download. */
const SMALL_DECODE_BYTES = 192 * 1024 * 1024;
const SMALL_FILE_BYTES = 64 * 1024 * 1024;

export function probeDuration(url: string, timeoutMs = 8000): Promise<number> {
  return new Promise((resolve) => {
    const probe = new Audio();
    let settled = false;
    const finish = (value: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      probe.removeAttribute("src");
      probe.load();
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(0), timeoutMs);
    probe.preload = "metadata";
    probe.addEventListener("loadedmetadata", () => finish(Number.isFinite(probe.duration) ? probe.duration : 0), { once: true });
    probe.addEventListener("error", () => finish(0), { once: true });
    probe.src = url;
  });
}

async function decodeSmall(file: File, seconds: number, isCancelled: () => boolean): Promise<AudioAnalysis | null> {
  const AudioContextClass =
    window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioContextClass) return null;
  const context = new AudioContextClass();
  try {
    // The browser decodes at the device's rate, two channels or more: only small results stay here.
    if (seconds * context.sampleRate * 2 * 4 > SMALL_DECODE_BYTES) return null;
    const decoded = await context.decodeAudioData(await file.arrayBuffer());
    const channels = decoded.numberOfChannels;
    const length = decoded.length;
    const stats = new SampleStats(channels, decoded.sampleRate, length);
    const data = Array.from({ length: channels }, (_, channel) => decoded.getChannelData(channel));
    const step = 1 << 17;
    const scratch = new Float32Array(step * channels);
    let since = performance.now();
    for (let start = 0; start < length; start += step) {
      const count = Math.min(step, length - start);
      for (let frame = 0, out = 0; frame < count; frame += 1) {
        for (let channel = 0; channel < channels; channel += 1, out += 1) scratch[out] = data[channel][start + frame];
      }
      stats.add(scratch, count);
      if (performance.now() - since > 24) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        if (isCancelled()) return null;
        since = performance.now();
      }
    }
    return toAnalysis(stats.finish(), { codec: "" });
  } catch {
    return null;
  } finally {
    void context.close().catch(() => undefined);
  }
}

function isWav(file: File) {
  return /\.wav$/i.test(file.name) || file.type === "audio/wav" || file.type === "audio/x-wav" || file.type === "audio/wave";
}

export function extensionOf(file: File): string {
  const match = /\.([a-z0-9]{1,5})$/i.exec(file.name);
  return match ? match[1].toLowerCase() : "bin";
}

// ---------------------------------------------------------------- the engine (one per studio)

type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  onProgress?: (reply: Extract<WorkerReply, { type: "progress" }>) => void;
};

export type RunPlan = {
  /** ffmpeg arguments; "@in" and "@out" stand for the source and the result. */
  args: string[];
  /** Extension and type of the result. */
  ext: string;
  mime: string;
  /** Length of the result in seconds, for the progress bar. */
  seconds: number;
  /** Rough size of the result, to pick where it is kept. */
  bytes: number;
};

/** Results up to this size may wait in memory when the private folder has no room for them. */
const MEMORY_RESULT_BYTES = 512 * 1024 * 1024;

/** Where a result of `bytes` can live: the private folder when it has room, else memory if it is small. */
async function resultStore(bytes: number): Promise<OutputSpec["store"]> {
  const disk = await prepareResultFolder();
  if (!disk) return "memory";
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (quota !== undefined && quota - (usage ?? 0) < bytes * 1.1 + 16 * 1024 * 1024 && bytes <= MEMORY_RESULT_BYTES) {
      return "memory";
    }
  } catch {
    // No estimate: try the folder, which says plainly when it is full.
  }
  return "opfs";
}

export type RunOutput = {
  blob: Blob;
  url: string;
  size: number;
  /** Forget the result: revokes its URL and deletes its file. */
  release: () => void;
};

export class AudioEngine {
  private worker: Worker | null = null;
  private loaded = false;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private generation = 0;

  /** Stops whatever is running. The next job starts a fresh worker. */
  cancel() {
    this.generation += 1;
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.loaded = false;
    const pending = [...this.pending.values()];
    this.pending.clear();
    for (const job of pending) job.reject(new AudioCancelled());
  }

  dispose() {
    this.cancel();
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    // Turbopack bundles the worker and starts it as a classic worker (its loader uses importScripts).
    const worker = new Worker(new URL("./audio.worker.ts", import.meta.url));
    worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const reply = event.data;
      const job = this.pending.get(reply.id);
      if (!job) return;
      if (reply.type === "progress") {
        job.onProgress?.(reply);
        return;
      }
      this.pending.delete(reply.id);
      if (reply.type === "done") job.resolve(reply.result);
      else {
        if (reply.broken) this.retireWorker(worker);
        job.reject(new AudioFailure(reply.code, reply.message));
      }
    };
    const crash = (event: Event) => {
      const message = event instanceof ErrorEvent ? event.message : "";
      this.retireWorker(worker);
      const pending = [...this.pending.values()];
      this.pending.clear();
      const kind: FailureKind = /memory|allocation/i.test(message) ? "memory" : "failed";
      for (const job of pending) job.reject(new AudioFailure(kind, message || "The audio worker stopped."));
    };
    worker.onerror = crash;
    worker.onmessageerror = crash;
    this.worker = worker;
    return worker;
  }

  private retireWorker(worker: Worker) {
    if (this.worker !== worker) return;
    worker.terminate();
    this.worker = null;
    this.loaded = false;
  }

  private request<T>(message: WithoutId<WorkerRequest>, onProgress?: Pending["onProgress"], transfer?: Transferable[]): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, { resolve: resolve as (value: unknown) => void, reject, onProgress });
      worker.postMessage({ ...message, id } as WorkerRequest, transfer ?? []);
    });
  }

  private async ensureCore(onProgress?: Progress) {
    if (this.loaded && this.worker) return;
    const generation = this.generation;
    let urls: { coreURL: string; wasmURL: string };
    try {
      onProgress?.(0, "Getting the audio engine");
      urls = await verifiedCore((value) => onProgress?.(value, "Getting the audio engine"));
    } catch {
      throw new AudioFailure("engine", "The audio engine could not be downloaded.");
    }
    if (generation !== this.generation) throw new AudioCancelled();
    onProgress?.(1, "Starting the audio engine");
    await this.request<boolean>({ type: "load", ...urls });
    this.loaded = true;
  }

  /**
   * Measures the file: length, rate, channels, loudest sample, where the sound starts and ends,
   * and the waveform. `onPeaks` gets the waveform as it fills in.
   */
  async analyze(
    file: File,
    { onProgress, onPeaks, estimatedSeconds = 0 }: { onProgress?: Progress; onPeaks?: (peaks: number[]) => void; estimatedSeconds?: number } = {},
  ): Promise<AudioAnalysis> {
    const generation = this.generation;
    const cancelled = () => generation !== this.generation;
    const scanProgress = (reply: Extract<WorkerReply, { type: "progress" }>) => {
      onProgress?.(reply.value, "Reading audio");
      if (reply.bins && onPeaks) onPeaks(partialPeaks(reply.bins, reply.expectedBins ?? reply.bins.length));
    };

    if (isWav(file)) {
      onProgress?.(0, "Reading audio");
      const reply = await this.request<ScanReply>({ type: "scan-wav", file }, scanProgress);
      if (reply) return toAnalysis(reply.scan, { codec: reply.codec, pcm: reply.pcm });
    } else if (file.size <= SMALL_FILE_BYTES && estimatedSeconds > 0) {
      onProgress?.(0, "Reading audio");
      const small = await decodeSmall(file, estimatedSeconds, cancelled);
      if (cancelled()) throw new AudioCancelled();
      if (small) return small;
    }

    await this.ensureCore(onProgress);
    onProgress?.(0, "Reading audio");
    const reply = await this.request<ScanReply>({ type: "scan", file, ext: extensionOf(file) }, scanProgress);
    if (!reply) throw new AudioFailure("decode", "No audio found.");
    return toAnalysis(reply.scan, { codec: reply.codec, pcm: reply.pcm, containerFrames: reply.containerFrames });
  }

  /** Runs ffmpeg on the file. The result lives on disk when the browser allows it. */
  async run(file: File, plan: RunPlan, onProgress?: Progress): Promise<RunOutput> {
    const generation = this.generation;
    await this.ensureCore(onProgress);
    const store = await resultStore(plan.bytes);
    if (generation !== this.generation) throw new AudioCancelled();
    outputCount += 1;
    const output: OutputSpec = {
      store,
      dir: RESULT_DIR,
      name: `${SESSION}~${outputCount}.${plan.ext}`,
    };
    onProgress?.(0, "Working");
    let reply: RunReply;
    try {
      reply = await this.request<RunReply>(
        { type: "run", file, ext: extensionOf(file), args: plan.args, output, seconds: plan.seconds },
        (progress) => onProgress?.(progress.value, "Working"),
      );
    } catch (error) {
      if (output.store === "opfs") void removeResult(output.name);
      throw error;
    }

    if (reply.store === "opfs") {
      let stored: File;
      try {
        stored = await openResult(reply.name);
      } catch {
        void removeResult(reply.name);
        throw new AudioFailure("failed", "The result could not be opened.");
      }
      const blob = stored.type === plan.mime ? stored : stored.slice(0, stored.size, plan.mime);
      const url = URL.createObjectURL(blob);
      let released = false;
      return {
        blob,
        url,
        size: reply.size,
        release: () => {
          if (released) return;
          released = true;
          URL.revokeObjectURL(url);
          // A download that is still copying the file keeps going for a while: delete it later.
          window.setTimeout(() => void removeResult(reply.name), 120_000);
        },
      };
    }

    const blob = new Blob(reply.blocks, { type: plan.mime });
    const url = URL.createObjectURL(blob);
    return { blob, url, size: reply.size, release: () => URL.revokeObjectURL(url) };
  }
}
