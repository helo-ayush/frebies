/**
 * The free audio tools' worker. Everything heavy happens here, away from the page:
 *  - "scan-wav": measures a PCM WAV a few MB at a time, straight from the file. No engine needed.
 *  - "load": starts the ffmpeg core the page has already downloaded and checked (blob: URLs).
 *  - "scan": measures any other file by decoding it with ffmpeg, a slice at a time.
 *  - "run": converts or trims with ffmpeg.
 *
 * Files are never copied into memory: ffmpeg reads the visitor's File through WORKERFS (slices on
 * demand), and writes its output through a device straight into the origin's private file system
 * (OPFS) when the browser has one, or into 4 MB blocks when it has not.
 */

import { SampleStats, parseWav, pcmToFloat, type ScanResult } from "./analysis";

// ---------------------------------------------------------------- types

type LogLine = { type: string; message: string };

type DeviceOps = {
  open?: (stream: Stream) => void;
  close?: (stream: Stream) => void;
  read: (stream: Stream, buffer: Int8Array, offset: number, length: number, position: number) => number;
  write: (stream: Stream, buffer: Int8Array, offset: number, length: number, position: number) => number;
  llseek: (stream: Stream, offset: number, whence: number) => number;
};

type Stream = { position: number };

type EmscriptenFs = {
  mkdir(path: string): void;
  mount(type: unknown, options: unknown, mountpoint: string): void;
  unmount(mountpoint: string): void;
  filesystems: Record<string, unknown>;
  makedev(major: number, minor: number): number;
  registerDevice(device: number, ops: DeviceOps): void;
  mkdev(path: string, mode: number, device: number): void;
  ErrnoError: new (errno: number) => Error;
};

type FfmpegCore = {
  FS: EmscriptenFs;
  exec(...args: string[]): number;
  ffprobe(...args: string[]): number;
  setLogger(logger: (line: LogLine) => void): void;
  setProgress(handler: (event: { progress: number; time: number }) => void): void;
  setTimeout(timeout: number): void;
  reset(): void;
};

type SyncHandle = {
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  truncate(size: number): void;
  flush(): void;
  close(): void;
};

export type OutputSpec = { store: "opfs" | "memory"; dir: string; name: string };

export type WorkerRequest =
  | { id: number; type: "scan-wav"; file: Blob }
  | { id: number; type: "load"; coreURL: string; wasmURL: string }
  | { id: number; type: "scan"; file: Blob; ext: string }
  | { id: number; type: "run"; file: Blob; ext: string; args: string[]; output: OutputSpec; seconds: number };

export type ScanReply = {
  scan: ScanResult;
  codec: string;
  pcm?: { bits: number; float: boolean };
  /** Length the container states, in frames, when it has one (it may drop encoder padding). */
  containerFrames?: number;
} | null;

export type RunReply =
  | { store: "opfs"; dir: string; name: string; size: number }
  | { store: "memory"; blocks: ArrayBuffer[]; size: number };

export type FailureCode = "memory" | "space" | "decode" | "engine" | "failed";

export type WorkerReply =
  | { id: number; type: "progress"; value: number; bins?: number[]; expectedBins?: number }
  | { id: number; type: "done"; result: unknown }
  | { id: number; type: "error"; code: FailureCode; message: string; broken?: boolean };

declare const FileReaderSync: { new (): { readAsArrayBuffer(blob: Blob): ArrayBuffer } };

const scope = self as unknown as {
  postMessage(message: WorkerReply, transfer?: Transferable[]): void;
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
};

// ---------------------------------------------------------------- state

const SCAN_DEVICE = { major: 99, minor: 1, path: "/out/scan" };
const RUN_DEVICE = { major: 99, minor: 2, path: "/out/result" };
const PROGRESS_EVERY_MS = 200;

let core: FfmpegCore | null = null;
let broken = false;
let mountCount = 0;
const logs: string[] = [];
let stdout: string[] | null = null;
let onTime: ((seconds: number) => void) | null = null;

function post(message: WorkerReply, transfer?: Transferable[]) {
  scope.postMessage(message, transfer);
}

class Failure extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
  ) {
    super(message);
  }
}

// ---------------------------------------------------------------- byte stores (run output)

const BLOCK = 4 * 1024 * 1024;

interface ByteStore {
  readonly kind: "opfs" | "memory";
  size: number;
  write(bytes: Uint8Array, at: number): void;
  read(bytes: Uint8Array, at: number): number;
}

class MemoryStore implements ByteStore {
  readonly kind = "memory";
  size = 0;
  private blocks: Uint8Array[] = [];

  write(bytes: Uint8Array, at: number) {
    let done = 0;
    while (done < bytes.length) {
      const position = at + done;
      const index = Math.floor(position / BLOCK);
      const offset = position - index * BLOCK;
      while (this.blocks.length <= index) this.blocks.push(new Uint8Array(BLOCK));
      const count = Math.min(BLOCK - offset, bytes.length - done);
      this.blocks[index].set(bytes.subarray(done, done + count), offset);
      done += count;
    }
    this.size = Math.max(this.size, at + bytes.length);
  }

  read(bytes: Uint8Array, at: number) {
    const total = Math.max(0, Math.min(bytes.length, this.size - at));
    let done = 0;
    while (done < total) {
      const position = at + done;
      const index = Math.floor(position / BLOCK);
      const offset = position - index * BLOCK;
      const count = Math.min(BLOCK - offset, total - done);
      const block = this.blocks[index];
      if (block) bytes.set(block.subarray(offset, offset + count), done);
      else bytes.fill(0, done, done + count);
      done += count;
    }
    return total;
  }

  take(): ArrayBuffer[] {
    const count = Math.ceil(this.size / BLOCK);
    const out: ArrayBuffer[] = [];
    for (let index = 0; index < count; index += 1) {
      const block = this.blocks[index] ?? new Uint8Array(BLOCK);
      const used = Math.min(BLOCK, this.size - index * BLOCK);
      out.push(used === BLOCK ? (block.buffer as ArrayBuffer) : block.slice(0, used).buffer);
    }
    this.blocks = [];
    return out;
  }
}

class OpfsStore implements ByteStore {
  readonly kind = "opfs";
  size = 0;
  constructor(private handle: SyncHandle) {}

  write(bytes: Uint8Array, at: number) {
    let done = 0;
    while (done < bytes.length) {
      const count = this.handle.write(bytes.subarray(done), { at: at + done });
      if (count <= 0) throw new Error("The result could not be written.");
      done += count;
    }
    this.size = Math.max(this.size, at + bytes.length);
  }

  read(bytes: Uint8Array, at: number) {
    if (at >= this.size) return 0;
    return this.handle.read(bytes.subarray(0, Math.min(bytes.length, this.size - at)), { at });
  }

  close() {
    try {
      this.handle.flush();
    } finally {
      this.handle.close();
    }
  }

  abandon() {
    try {
      this.handle.close();
    } catch {
      // already closed
    }
  }
}

async function openStore(spec: OutputSpec): Promise<ByteStore> {
  if (spec.store === "opfs") {
    try {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle(spec.dir, { create: true });
      const file = await dir.getFileHandle(spec.name, { create: true });
      const handle = await (file as unknown as { createSyncAccessHandle(): Promise<SyncHandle> }).createSyncAccessHandle();
      handle.truncate(0);
      return new OpfsStore(handle);
    } catch {
      // No private file system here (old browser, private window): keep the result in memory.
    }
  }
  return new MemoryStore();
}

// ---------------------------------------------------------------- ffmpeg plumbing

function requireCore(): FfmpegCore {
  if (!core || broken) throw new Failure("engine", "The audio engine stopped. Try again.");
  return core;
}

async function loadCore(coreURL: string, wasmURL: string) {
  if (core) return;
  const imported = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ coreURL)) as {
    default: (module: Record<string, unknown>) => Promise<FfmpegCore>;
  };
  const instance = await imported.default({
    // The core finds its wasm through this, the same way @ffmpeg/ffmpeg's own worker passes it.
    mainScriptUrlOrBlob: `${coreURL}#${btoa(JSON.stringify({ wasmURL, workerURL: "" }))}`,
  });
  instance.setLogger(({ type, message }) => {
    if (type === "stdout" && stdout) {
      stdout.push(message);
      return;
    }
    logs.push(message);
    if (logs.length > 80) logs.shift();
  });
  instance.setProgress(({ time }) => {
    // `time` is the output position in microseconds.
    if (onTime && Number.isFinite(time) && time > 0) onTime(time / 1_000_000);
  });
  instance.FS.mkdir("/out");
  instance.FS.mkdev(SCAN_DEVICE.path, 0o666, instance.FS.makedev(SCAN_DEVICE.major, SCAN_DEVICE.minor));
  instance.FS.mkdev(RUN_DEVICE.path, 0o666, instance.FS.makedev(RUN_DEVICE.major, RUN_DEVICE.minor));
  readInWindows(instance.FS.filesystems.WORKERFS as WorkerFs);
  core = instance;
}

type WorkerFs = {
  stream_ops: {
    read: (stream: Stream & { node: { contents: Blob; size: number } }, buffer: Int8Array, offset: number, length: number, position: number) => number;
  };
};

/** Bytes fetched per read of the visitor's file: ffmpeg asks for 32 KB at a time, which is slow on big files. */
const READ_WINDOW = 4 * 1024 * 1024;

/**
 * WORKERFS reads the File in the exact pieces ffmpeg asks for. Each piece is a round trip to the
 * browser, so a 1.5 GB WAV took tens of thousands of them. Reading 4 MB at a time and handing ffmpeg
 * its pieces from that window keeps memory flat and the reads few.
 */
function readInWindows(workerfs: WorkerFs) {
  const reader = new FileReaderSync();
  const windows = new WeakMap<object, { start: number; bytes: Int8Array }>();
  workerfs.stream_ops.read = (stream, buffer, offset, length, position) => {
    const { contents, size } = stream.node;
    if (position >= size || length <= 0) return 0;
    let window = windows.get(stream);
    if (!window || position < window.start || position + Math.min(length, size - position) > window.start + window.bytes.length) {
      const end = Math.min(size, position + Math.max(length, READ_WINDOW));
      // Same element type as the heap, so the copy below is a plain memory copy.
      window = { start: position, bytes: new Int8Array(reader.readAsArrayBuffer(contents.slice(position, end))) };
      windows.set(stream, window);
    }
    const from = position - window.start;
    const count = Math.min(length, window.bytes.length - from);
    buffer.set(window.bytes.subarray(from, from + count), offset);
    return count;
  };
}

/** Makes the file readable by ffmpeg at a plain path without copying it. */
function mountInput(file: Blob, ext: string) {
  const fs = requireCore().FS;
  mountCount += 1;
  const dir = `/in${mountCount}`;
  const name = `source.${/^[a-z0-9]{1,5}$/.test(ext) ? ext : "bin"}`;
  fs.mkdir(dir);
  fs.mount(fs.filesystems.WORKERFS, { blobs: [{ name, data: file }] }, dir);
  return {
    path: `file:${dir}/${name}`,
    release() {
      try {
        fs.unmount(dir);
      } catch {
        // best effort
      }
    },
  };
}

function exec(args: string[]): number {
  const instance = requireCore();
  logs.length = 0;
  instance.setTimeout(-1);
  try {
    return instance.exec(...args);
  } catch (error) {
    broken = true;
    throw error;
  } finally {
    instance.reset();
  }
}

function heapView(buffer: Int8Array, offset: number, length: number): Uint8Array {
  return new Uint8Array(buffer.buffer, buffer.byteOffset + offset, length);
}

function seekOps(size: () => number) {
  return (stream: Stream, offset: number, whence: number) => {
    let position = offset;
    if (whence === 1) position += stream.position;
    else if (whence === 2) position += size();
    if (position < 0) throw new (requireCore().FS.ErrnoError)(28);
    return position;
  };
}

/** What ffmpeg says about the first audio stream. */
function probe(path: string) {
  const instance = requireCore();
  stdout = [];
  let text = "";
  try {
    instance.setTimeout(-1);
    const code = instance.ffprobe(
      "-v", "error", "-print_format", "json", "-show_format", "-show_streams", "-select_streams", "a:0", path,
    );
    instance.reset();
    text = stdout.join("\n");
    if (code !== 0 && !text) return null;
  } catch (error) {
    broken = true;
    throw error;
  } finally {
    stdout = null;
  }
  try {
    const json = JSON.parse(text) as {
      streams?: { codec_name?: string; sample_rate?: string; channels?: number; duration?: string; sample_fmt?: string }[];
      format?: { duration?: string };
    };
    const stream = json.streams?.[0];
    const sampleRate = Number(stream?.sample_rate);
    const channels = Number(stream?.channels);
    if (!stream || !sampleRate || !channels) return null;
    const duration = Number(stream.duration) || Number(json.format?.duration) || 0;
    return { codec: stream.codec_name ?? "", sampleRate, channels, duration };
  } catch {
    return null;
  }
}

function classify(error: unknown, fallback: FailureCode = "failed"): Failure {
  if (error instanceof Failure) return error;
  const name = error instanceof DOMException ? error.name : error instanceof Error ? error.name : "";
  const text = `${error instanceof Error ? error.message : String(error ?? "")} ${logs.slice(-12).join(" ")}`;
  if (name === "QuotaExceededError" || /quota|no space left|ENOSPC/i.test(text)) {
    return new Failure("space", "There is not enough free space on this device for the result.");
  }
  if (error instanceof RangeError || /out of memory|cannot allocate memory|allocation failed|\bOOM\b|enlarge memory/i.test(text)) {
    return new Failure("memory", "This file is too big for this browser to handle.");
  }
  const detail = logs
    .filter((line) => /error|invalid|failed|not found|unsupported/i.test(line))
    .slice(-2)
    .join(" ")
    .trim();
  return new Failure(fallback, detail || (error instanceof Error ? error.message : "Something went wrong."));
}

// ---------------------------------------------------------------- jobs

function progressThrottle() {
  let last = 0;
  return (force = false) => {
    const now = Date.now();
    if (!force && now - last < PROGRESS_EVERY_MS) return false;
    last = now;
    return true;
  };
}

function scanWav(id: number, file: Blob): ScanReply {
  const reader = new FileReaderSync();
  const read = (offset: number, length: number) =>
    new Uint8Array(reader.readAsArrayBuffer(file.slice(offset, offset + length)));
  const layout = parseWav(read, file.size);
  if (!layout) return null;
  const totalBytes = Math.floor(layout.dataBytes / layout.blockAlign) * layout.blockAlign;
  const frames = totalBytes / layout.blockAlign;
  const stats = new SampleStats(layout.channels, layout.sampleRate, frames);
  const expectedBins = Math.ceil(frames / stats.binFrames);
  const chunk = layout.blockAlign * Math.max(1, Math.floor((4 * 1024 * 1024) / layout.blockAlign));
  const scratch = new Float32Array(chunk / layout.bytesPerSample);
  const due = progressThrottle();
  for (let position = 0; position < totalBytes; position += chunk) {
    const bytes = read(layout.dataOffset + position, Math.min(chunk, totalBytes - position));
    const usable = bytes.length - (bytes.length % layout.blockAlign);
    if (usable <= 0) break;
    stats.add(pcmToFloat(bytes.subarray(0, usable), layout, scratch), usable / layout.blockAlign);
    if (due()) post({ id, type: "progress", value: stats.frame / frames, bins: stats.partialBins(), expectedBins });
  }
  const kind = layout.float ? `f${layout.bytesPerSample * 8}` : layout.bytesPerSample === 1 ? "u8" : `s${layout.bytesPerSample * 8}`;
  return {
    scan: stats.finish(),
    codec: `pcm_${kind}${layout.bytesPerSample === 1 ? "" : "le"}`,
    pcm: { bits: layout.bytesPerSample * 8, float: layout.float },
  };
}

function scanWithFfmpeg(id: number, file: Blob, ext: string): ScanReply {
  const instance = requireCore();
  const input = mountInput(file, ext);
  try {
    const info = probe(input.path);
    if (!info) throw new Failure("decode", "This file has no audio this browser can read.");
    const estimated = Math.max(1, Math.round(info.duration * info.sampleRate));
    const stats = new SampleStats(info.channels, info.sampleRate, estimated);
    const expectedBins = Math.ceil(estimated / stats.binFrames);
    const frameBytes = 4 * info.channels;
    let carry = new Uint8Array(0);
    let scratch = new Uint8Array(0);
    let written = 0;
    const due = progressThrottle();

    instance.FS.registerDevice(instance.FS.makedev(SCAN_DEVICE.major, SCAN_DEVICE.minor), {
      read: () => 0,
      write: (_stream, buffer, offset, length) => {
        const total = carry.length + length;
        if (scratch.length < total) scratch = new Uint8Array(Math.max(total, 1 << 20));
        scratch.set(carry, 0);
        scratch.set(heapView(buffer, offset, length), carry.length);
        const frames = Math.floor(total / frameBytes);
        if (frames > 0) stats.add(new Float32Array(scratch.buffer, 0, frames * info.channels), frames);
        carry = scratch.slice(frames * frameBytes, total);
        written += length;
        if (due()) {
          post({ id, type: "progress", value: Math.min(1, stats.frame / estimated), bins: stats.partialBins(), expectedBins });
        }
        return length;
      },
      llseek: seekOps(() => written),
    });

    const code = exec([
      "-hide_banner", "-loglevel", "error",
      "-i", input.path,
      "-map", "0:a:0", "-vn", "-sn", "-dn",
      "-ac", String(info.channels), "-ar", String(info.sampleRate),
      "-c:a", "pcm_f32le", "-f", "f32le", `file:${SCAN_DEVICE.path}`,
    ]);
    if (code !== 0 || stats.frame === 0) throw classify(null, "decode");
    return { scan: stats.finish(), codec: info.codec, containerFrames: Math.round(info.duration * info.sampleRate) };
  } finally {
    input.release();
  }
}

async function run(id: number, request: Extract<WorkerRequest, { type: "run" }>): Promise<{ reply: RunReply; transfer: Transferable[] }> {
  const instance = requireCore();
  const store = await openStore(request.output);
  const input = mountInput(request.file, request.ext);
  let storeError: unknown = null;
  const due = progressThrottle();

  instance.FS.registerDevice(instance.FS.makedev(RUN_DEVICE.major, RUN_DEVICE.minor), {
    read: (_stream, buffer, offset, length, position) => {
      try {
        return store.read(heapView(buffer, offset, length), position);
      } catch (error) {
        storeError = error;
        throw new (instance.FS.ErrnoError)(29);
      }
    },
    write: (_stream, buffer, offset, length, position) => {
      try {
        store.write(heapView(buffer, offset, length), position);
        return length;
      } catch (error) {
        storeError = error;
        const quota = error instanceof DOMException && error.name === "QuotaExceededError";
        throw new (instance.FS.ErrnoError)(quota ? 51 : 29);
      }
    },
    llseek: seekOps(() => store.size),
  });

  onTime = (seconds) => {
    if (request.seconds > 0 && due()) post({ id, type: "progress", value: Math.min(1, seconds / request.seconds) });
  };

  const args = request.args.map((arg) => (arg === "@in" ? input.path : arg === "@out" ? `file:${RUN_DEVICE.path}` : arg));
  try {
    const code = exec(args);
    if (storeError) throw classify(storeError);
    if (code !== 0) throw classify(null);
    if (store instanceof OpfsStore) {
      store.close();
      return {
        reply: { store: "opfs", dir: request.output.dir, name: request.output.name, size: store.size },
        transfer: [],
      };
    }
    const blocks = (store as MemoryStore).take();
    return { reply: { store: "memory", blocks, size: store.size }, transfer: blocks };
  } catch (error) {
    if (store instanceof OpfsStore) store.abandon();
    throw classify(storeError ?? error);
  } finally {
    onTime = null;
    input.release();
  }
}

// ---------------------------------------------------------------- messages

let queue: Promise<void> = Promise.resolve();

scope.onmessage = (event) => {
  const request = event.data;
  queue = queue.then(() => handle(request));
};

async function handle(request: WorkerRequest) {
  try {
    switch (request.type) {
      case "scan-wav": {
        post({ id: request.id, type: "done", result: scanWav(request.id, request.file) });
        return;
      }
      case "load": {
        try {
          await loadCore(request.coreURL, request.wasmURL);
        } catch (error) {
          throw new Failure("engine", error instanceof Error ? error.message : "The audio engine could not start.");
        }
        post({ id: request.id, type: "done", result: true });
        return;
      }
      case "scan": {
        post({ id: request.id, type: "done", result: scanWithFfmpeg(request.id, request.file, request.ext) });
        return;
      }
      case "run": {
        const { reply, transfer } = await run(request.id, request);
        post({ id: request.id, type: "done", result: reply }, transfer);
        return;
      }
    }
  } catch (error) {
    const failure = classify(error, request.type === "scan" || request.type === "scan-wav" ? "decode" : "failed");
    post({ id: request.id, type: "error", code: failure.code, message: failure.message, broken });
  }
}
