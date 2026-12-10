/**
 * Safe ways to look at and decode media this server did not make itself.
 *
 * ffmpeg guesses a file's format from its bytes and its name, and some of those "formats" are not media:
 * playlists (hls, dash), lists of other files (concat), image sequences (image2), filter graphs (lavfi),
 * text renderers (tty), subtitles and raw data. They can make ffmpeg open other files, wait forever or burn
 * CPU. So an untrusted file is probed here first: ffprobe may read only the local file, and only through an
 * allowlist of plain media containers. ffmpeg then reads it with that exact demuxer forced
 * (`safeInputArgs`) and never guesses again.
 *
 * Both tools run through `runMediaTool`: no shell, a clean environment without the worker's API keys, and
 * a hard time limit that kills the process.
 */
import { execFile, spawnSync } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { isClientError, tooLarge, unsupportedMedia } from "@/lib/security/errors";

export type MediaKind = "audio" | "video" | "image";

export interface ProbeResult {
  /** ffprobe's own name for the container, e.g. "mov,mp4,m4a,3gp,3g2,mj2". */
  formatName: string;
  /** The allowlisted demuxer ffmpeg must be forced to (`-f`) when it reads the file. */
  demuxer: string;
  /** Length in seconds; 0 for a still image. */
  durationSec: number;
  hasAudio: boolean;
  /** A real picture stream. Cover art inside a music file does not count. */
  hasVideo: boolean;
  width?: number;
  height?: number;
}

export interface ProbeOptions {
  /** What the caller takes. The file must be one of these. */
  kinds: MediaKind[];
  maxDurationSec?: number;
  maxPixels?: number;
  timeoutMs?: number;
}

type MediaBinary = "ffmpeg" | "ffprobe";

type DemuxerRule = {
  /** Name passed to `-f`. */
  demuxer: string;
  /** Names ffprobe may report for it (the first one of its comma list is matched). */
  names: readonly string[];
  kinds: readonly MediaKind[];
};

/**
 * The only containers ffmpeg may open. Anything else is rejected, including hls, dash, concat, image2 and
 * image2pipe, lavfi, tty, every subtitle format and raw data.
 */
const DEMUXERS: readonly DemuxerRule[] = [
  { demuxer: "mp3", names: ["mp3"], kinds: ["audio"] },
  { demuxer: "wav", names: ["wav"], kinds: ["audio"] },
  { demuxer: "flac", names: ["flac"], kinds: ["audio"] },
  { demuxer: "ogg", names: ["ogg"], kinds: ["audio"] },
  { demuxer: "aac", names: ["aac"], kinds: ["audio"] },
  { demuxer: "aiff", names: ["aiff"], kinds: ["audio"] },
  { demuxer: "caf", names: ["caf"], kinds: ["audio"] },
  // MP4 and friends; also HEIC/AVIF stills where this ffmpeg reads them.
  { demuxer: "mov", names: ["mov", "mp4", "m4a", "3gp", "3g2", "mj2"], kinds: ["audio", "video", "image"] },
  { demuxer: "matroska", names: ["matroska", "webm"], kinds: ["audio", "video"] },
  { demuxer: "avi", names: ["avi"], kinds: ["video"] },
  { demuxer: "mpegts", names: ["mpegts"], kinds: ["video"] },
  { demuxer: "png_pipe", names: ["png_pipe"], kinds: ["image"] },
  { demuxer: "jpeg_pipe", names: ["jpeg_pipe"], kinds: ["image"] },
  { demuxer: "webp_pipe", names: ["webp_pipe"], kinds: ["image"] },
  { demuxer: "gif", names: ["gif"], kinds: ["image"] },
  { demuxer: "bmp_pipe", names: ["bmp_pipe"], kinds: ["image"] },
  { demuxer: "tiff_pipe", names: ["tiff_pipe"], kinds: ["image"] },
];

const ALLOWED_DEMUXERS = new Set(DEMUXERS.map((rule) => rule.demuxer));

/** Brands of HEIF stills (HEIC, AVIF), which ffmpeg reads through its mp4 demuxer. */
const STILL_IMAGE_BRANDS = new Set(["avif", "heic", "heix", "heim", "heis", "mif1"]);

const DEFAULT_PROBE_TIMEOUT_MS = 20_000;
const DEFAULT_TOOL_TIMEOUT_MS = 120_000;
/** No ffmpeg or ffprobe run lasts longer than this, whatever a caller asks for. */
const MAX_TOOL_TIMEOUT_MS = 30 * 60_000;
const DEFAULT_MAX_BUFFER = 32 * 1024 * 1024;

const CHILD_ENV_KEYS = ["PATH", "HOME", "TMPDIR", "TEMP", "TMP", "LANG"] as const;

/**
 * The environment for ffmpeg and ffprobe: only PATH, HOME, the temp folder and LANG, plus `extra`.
 * Never the worker's own environment, which holds every API key.
 */
export function safeChildEnv(extra?: Record<string, string>): NodeJS.ProcessEnv {
  const env: Record<string, string> = {};
  for (const key of CHILD_ENV_KEYS) {
    const value = process.env[key];
    if (typeof value === "string" && value) env[key] = value;
  }
  // Windows needs these two to start any program at all; they hold no secrets.
  if (process.platform === "win32") {
    for (const key of ["SystemRoot", "WINDIR"]) {
      const value = process.env[key];
      if (typeof value === "string" && value) env[key] = value;
    }
  }
  if (extra) {
    for (const [key, value] of Object.entries(extra)) {
      if (typeof value === "string") env[key] = value;
    }
  }
  return env as NodeJS.ProcessEnv;
}

// ---------------------------------------------------------------------------------------------------------
// Finding the binaries
// ---------------------------------------------------------------------------------------------------------

const binaryCache = new Map<MediaBinary, string | null>();
let ffmpegStaticChecked = false;
let ffmpegStaticPath: string | null = null;

function exeName(bin: MediaBinary): string {
  return process.platform === "win32" ? `${bin}.exe` : bin;
}

function bundledFfmpegStatic(): string | null {
  if (!ffmpegStaticChecked) {
    ffmpegStaticChecked = true;
    try {
      const req = createRequire(import.meta.url);
      const mod = req("ffmpeg-static");
      if (typeof mod === "string" && mod.trim()) ffmpegStaticPath = mod.trim();
    } catch {
      // Optional dependency (not installed on the worker image).
    }
  }
  if (ffmpegStaticPath && fs.existsSync(/*turbopackIgnore: true*/ ffmpegStaticPath)) return ffmpegStaticPath;
  const fallbacks = [
    path.join(process.cwd(), "node_modules", "ffmpeg-static", exeName("ffmpeg")),
    "/var/task/node_modules/ffmpeg-static/ffmpeg",
  ];
  for (const cand of fallbacks) {
    if (fs.existsSync(/*turbopackIgnore: true*/ cand)) return cand;
  }
  return null;
}

function isRunnable(candidate: string, bin: MediaBinary): boolean {
  try {
    if (candidate !== bin && !fs.existsSync(/*turbopackIgnore: true*/ candidate)) return false;
    const res = spawnSync(candidate, ["-version"], {
      stdio: "ignore",
      timeout: 4000,
      env: safeChildEnv(),
      windowsHide: true,
    });
    return !res.error && res.status === 0;
  } catch {
    return false;
  }
}

/**
 * Where ffmpeg or ffprobe lives: FFMPEG_PATH / FFPROBE_PATH first (ffprobe also next to FFMPEG_PATH, where
 * Debian's ffmpeg package puts it), then the bundled ffmpeg-static, then the usual places. Cached.
 */
export function resolveMediaBinary(bin: MediaBinary): string | null {
  if (binaryCache.has(bin)) return binaryCache.get(bin) ?? null;
  const exe = exeName(bin);
  const candidates: Array<string | null | undefined> = [
    (bin === "ffmpeg" ? process.env.FFMPEG_PATH : process.env.FFPROBE_PATH)?.trim(),
  ];
  if (bin === "ffprobe") {
    const ffmpegEnv = process.env.FFMPEG_PATH?.trim();
    if (ffmpegEnv) candidates.push(path.join(path.dirname(ffmpegEnv), exe));
    const ffmpeg = resolveMediaBinary("ffmpeg");
    if (ffmpeg && ffmpeg !== "ffmpeg") candidates.push(path.join(path.dirname(ffmpeg), exe));
  } else {
    candidates.push(bundledFfmpegStatic());
  }
  candidates.push(`/usr/bin/${bin}`, `/usr/local/bin/${bin}`, `C:\\ffmpeg\\bin\\${exe}`, bin);

  for (const cand of candidates) {
    if (cand && isRunnable(cand, bin)) {
      binaryCache.set(bin, cand);
      return cand;
    }
  }
  binaryCache.set(bin, null);
  return null;
}

/** Forgets where a binary was found (for example after it vanished), so the next call looks again. */
export function resetMediaBinary(bin?: MediaBinary): void {
  if (bin) binaryCache.delete(bin);
  else binaryCache.clear();
}

// ---------------------------------------------------------------------------------------------------------
// Running them
// ---------------------------------------------------------------------------------------------------------

type MediaToolFailure = "missing" | "timeout" | "failed";

function toolError(bin: MediaBinary, reason: MediaToolFailure, message: string, code?: string): Error {
  return Object.assign(new Error(message), { tool: bin, reason, code });
}

function clampTimeout(ms: number | undefined): number {
  const value = typeof ms === "number" && Number.isFinite(ms) ? ms : DEFAULT_TOOL_TIMEOUT_MS;
  return Math.round(Math.min(MAX_TOOL_TIMEOUT_MS, Math.max(1000, value)));
}

/**
 * A time limit for one ffmpeg run, scaled to the media's length: 30 s plus `perSecMs` per second of media
 * (0.1 s by default, so at least 10x faster than real time), never more than `ceilingMs` (15 minutes by
 * default, 30 minutes at most).
 */
export function mediaTimeoutMs(durationSec: number, perSecMs = 100, ceilingMs = 15 * 60_000): number {
  const sec = Number.isFinite(durationSec) && durationSec > 0 ? durationSec : 0;
  const ceiling = Math.min(MAX_TOOL_TIMEOUT_MS, Number.isFinite(ceilingMs) && ceilingMs > 0 ? ceilingMs : 15 * 60_000);
  return Math.round(Math.min(ceiling, 30_000 + sec * perSecMs));
}

/**
 * Runs ffmpeg or ffprobe: execFile without a shell, with `safeChildEnv()`, killed when the time limit is up.
 * Throws a plain Error carrying stderr on failure. That text is for server logs only, never for users.
 */
export async function runMediaTool(
  bin: MediaBinary,
  args: string[],
  opts: { timeoutMs?: number; maxBuffer?: number; input?: Buffer } = {},
): Promise<{ stdout: Buffer; stderr: string }> {
  const exe = resolveMediaBinary(bin);
  if (!exe) throw toolError(bin, "missing", `${bin} is not available on this server.`);
  const timeoutMs = clampTimeout(opts.timeoutMs);
  // Without input of its own, ffmpeg must not sit reading keyboard commands from stdin.
  const finalArgs = bin === "ffmpeg" && !opts.input && !args.includes("-nostdin") ? ["-nostdin", ...args] : args;

  return await new Promise((resolve, reject) => {
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const child = execFile(
      exe,
      finalArgs,
      {
        env: safeChildEnv(),
        encoding: "buffer",
        maxBuffer: opts.maxBuffer ?? DEFAULT_MAX_BUFFER,
        windowsHide: true,
        shell: false,
      },
      (err, stdout, stderr) => {
        if (timer) clearTimeout(timer);
        const errText = stderr.toString("utf8");
        if (!err) {
          resolve({ stdout, stderr: errText });
          return;
        }
        const code = err.code;
        const detail = errText.trim().slice(-2000) || err.message;
        if (timedOut) {
          reject(toolError(bin, "timeout", `${bin} timed out after ${Math.round(timeoutMs / 1000)} s: ${detail}`));
        } else if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
          reject(toolError(bin, "failed", `${bin} printed more output than allowed: ${detail}`, code));
        } else if (typeof code === "string") {
          reject(toolError(bin, code === "ENOENT" ? "missing" : "failed", `${bin} could not start (${code})`, code));
        } else {
          reject(toolError(bin, "failed", `${bin} failed (exit ${code ?? err.signal ?? "?"}): ${detail}`));
        }
      },
    );
    timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdin?.on("error", () => {
      // The tool may exit before reading all of its input.
    });
    if (opts.input) child.stdin?.end(opts.input);
    else child.stdin?.end();
  });
}

// ---------------------------------------------------------------------------------------------------------
// Sniffing and probing
// ---------------------------------------------------------------------------------------------------------

function ascii(bytes: Uint8Array, from: number, to: number): string {
  let out = "";
  for (let i = from; i < Math.min(to, bytes.length); i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

/**
 * A file extension picked from the file's own first bytes, never from its name: "mp3", "wav", "mp4",
 * "png" and so on, or "bin" when the bytes match nothing known.
 */
export function sniffMediaExtension(data: Uint8Array): string {
  const b = data;
  if (b.length < 4) return "bin";
  const head4 = ascii(b, 0, 4);
  if (head4 === "RIFF" && b.length >= 12) {
    const kind = ascii(b, 8, 12);
    if (kind === "WAVE") return "wav";
    if (kind === "AVI ") return "avi";
    if (kind === "WEBP") return "webp";
  }
  if (head4 === "RF64" && ascii(b, 8, 12) === "WAVE") return "wav";
  if (head4 === "fLaC") return "flac";
  if (head4 === "OggS") return "ogg";
  if (head4 === "caff") return "caf";
  if (head4 === "FORM" && ["AIFF", "AIFC"].includes(ascii(b, 8, 12))) return "aiff";
  if (ascii(b, 4, 8) === "ftyp" && b.length >= 12) {
    const brand = ascii(b, 8, 12).toLowerCase();
    if (brand === "avif" || brand === "avis") return "avif";
    if (["heic", "heix", "heim", "heis", "hevc", "hevx", "mif1", "msf1"].includes(brand)) return "heic";
    if (brand === "qt  ") return "mov";
    if (brand.startsWith("m4a") || brand === "m4b ") return "m4a";
    return "mp4";
  }
  if (["moov", "mdat", "free", "wide", "skip"].includes(ascii(b, 4, 8))) return "mov";
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "mkv";
  if (b[0] === 0x89 && ascii(b, 1, 4) === "PNG") return "png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpg";
  if (ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a") return "gif";
  if (head4 === "II*\0" || head4 === "MM\0*") return "tif";
  if (
    ascii(b, 0, 2) === "BM" &&
    b.length >= 18 &&
    b[6] === 0 &&
    b[7] === 0 &&
    b[8] === 0 &&
    b[9] === 0 &&
    [12, 40, 52, 56, 64, 108, 124].includes(b[14] | (b[15] << 8) | (b[16] << 16) | (b[17] << 24))
  ) {
    return "bmp";
  }
  if (ascii(b, 0, 3) === "ID3") return "mp3";
  if (b[0] === 0x47 && b.length > 376 && b[188] === 0x47 && b[376] === 0x47) return "ts";
  // ADTS AAC: 12-bit sync and layer 00. MPEG audio: 11-bit sync and a non-zero layer.
  if (b[0] === 0xff && (b[1] & 0xf6) === 0xf0) return "aac";
  if (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0) return "mp3";
  return "bin";
}

/** Still images are read by their own signature: with an image extension ffprobe would pick image2. */
function imageDemuxerFor(head: Uint8Array): string | null {
  switch (sniffMediaExtension(head)) {
    case "png":
      return "png_pipe";
    case "jpg":
      return "jpeg_pipe";
    case "webp":
      return "webp_pipe";
    case "gif":
      return "gif";
    case "bmp":
      return "bmp_pipe";
    case "tif":
      return "tiff_pipe";
    default:
      return null;
  }
}

async function readHead(filePath: string, bytes = 64): Promise<Buffer> {
  const fh = await fsp.open(filePath, "r");
  try {
    const buf = Buffer.alloc(bytes);
    const { bytesRead } = await fh.read(buf, 0, bytes, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

function ruleFor(formatName: string): DemuxerRule | undefined {
  const first = formatName.split(",")[0]?.trim();
  return first ? DEMUXERS.find((rule) => rule.names.includes(first)) : undefined;
}

function toSeconds(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  return Number.isFinite(n) ? n : Number.NaN;
}

function positiveInt(value: unknown): number | undefined {
  const n = typeof value === "number" ? value : Number.NaN;
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

function describeLimit(sec: number): string {
  const minutes = Math.floor(sec / 60);
  if (minutes >= 120 && minutes % 60 === 0) return `${minutes / 60} hours`;
  if (minutes >= 1) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `${Math.max(1, Math.floor(sec))} seconds`;
}

type FfprobeStream = {
  codec_type?: string;
  codec_name?: string;
  duration?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
};

type FfprobeOutput = {
  streams?: FfprobeStream[];
  format?: { format_name?: string; duration?: string; tags?: Record<string, string> };
};

/**
 * Length from packet times, for files whose header carries none (a browser recording, for example).
 * Reads packets only, nothing is decoded.
 */
async function measureByPackets(filePath: string, demuxer: string, stream: string, timeoutMs: number): Promise<number> {
  try {
    const { stdout } = await runMediaTool(
      "ffprobe",
      [
        "-v", "error", "-hide_banner",
        "-protocol_whitelist", "file",
        "-f", demuxer,
        "-select_streams", stream,
        "-show_entries", "packet=pts_time,duration_time",
        "-of", "csv=p=0",
        "-i", filePath,
      ],
      { timeoutMs, maxBuffer: 64 * 1024 * 1024 },
    );
    let first = Number.POSITIVE_INFINITY;
    let last = 0;
    for (const line of stdout.toString("utf8").split(/\r?\n/)) {
      const [ptsText, durText] = line.split(",");
      if (!ptsText?.trim()) continue;
      const pts = Number(ptsText);
      if (!Number.isFinite(pts)) continue;
      const dur = Number(durText);
      first = Math.min(first, pts);
      last = Math.max(last, pts + (Number.isFinite(dur) && dur > 0 ? dur : 0));
    }
    return Number.isFinite(first) && last > first ? last - first : 0;
  } catch {
    return 0;
  }
}

/**
 * Probes a local file with ffprobe (JSON, local file protocol only, allowlisted demuxers only) and checks it
 * against `opts`.
 *
 * Throws ClientError 415 MEDIA_REJECTED for anything that is not a plain media file of an accepted kind, or
 * whose length can't be read; 413 TOO_LARGE when it is longer than `maxDurationSec` or has more than
 * `maxPixels`. Throws a plain Error only when ffprobe itself is missing.
 */
export async function probeMediaFile(filePath: string, opts: ProbeOptions): Promise<ProbeResult> {
  const kinds = Array.from(new Set(opts.kinds ?? []));
  if (kinds.length === 0) throw new Error("probeMediaFile needs at least one media kind.");
  const rules = DEMUXERS.filter((rule) => rule.kinds.some((kind) => kinds.includes(kind)));
  const timeoutMs = opts.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;

  const forced = kinds.includes("image") ? imageDemuxerFor(await readHead(filePath)) : null;
  const formatArgs = forced
    ? ["-f", forced]
    : ["-format_whitelist", Array.from(new Set(rules.flatMap((rule) => rule.names))).join(",")];

  let probed: FfprobeOutput;
  try {
    const { stdout } = await runMediaTool(
      "ffprobe",
      [
        "-v", "error", "-hide_banner",
        "-protocol_whitelist", "file",
        ...formatArgs,
        "-show_format", "-show_streams",
        "-of", "json",
        "-i", filePath,
      ],
      { timeoutMs, maxBuffer: 8 * 1024 * 1024 },
    );
    probed = JSON.parse(stdout.toString("utf8")) as FfprobeOutput;
  } catch (err) {
    if ((err as { reason?: string }).reason === "missing") throw err;
    console.warn(`[media] probe rejected a file: ${err instanceof Error ? err.message.slice(0, 400) : String(err)}`);
    throw unsupportedMedia("This file type isn't supported.");
  }

  const formatName = String(probed.format?.format_name ?? "");
  const rule = ruleFor(formatName);
  if (!rule || !rules.includes(rule)) {
    console.warn(`[media] probe rejected format "${formatName.slice(0, 80)}"`);
    throw unsupportedMedia("This file type isn't supported.");
  }

  const streams = Array.isArray(probed.streams) ? probed.streams : [];
  const audio = streams.filter((s) => s.codec_type === "audio" && s.codec_name);
  const video = streams.filter((s) => s.codec_type === "video" && s.codec_name && !s.disposition?.attached_pic);
  const hasAudio = audio.length > 0;
  const hasVideo = video.length > 0;
  const width = positiveInt(video[0]?.width);
  const height = positiveInt(video[0]?.height);

  const brand = String(probed.format?.tags?.major_brand ?? "").trim().toLowerCase();
  const isStill =
    rule.kinds.includes("image") &&
    (rule.demuxer !== "mov" || STILL_IMAGE_BRANDS.has(brand)) &&
    video.length === 1 &&
    !hasAudio;

  let kind: MediaKind | null = null;
  if (isStill && kinds.includes("image")) kind = "image";
  else if (hasVideo && rule.kinds.includes("video") && kinds.includes("video")) kind = "video";
  else if (hasAudio && rule.kinds.includes("audio") && kinds.includes("audio")) kind = "audio";
  if (!kind) {
    throw unsupportedMedia(
      hasAudio || hasVideo ? "This file type isn't supported." : "No audio or video was found in this file.",
    );
  }

  if (kind === "image" && !(width && height)) throw unsupportedMedia("This image can't be read.");
  if (
    kind !== "audio" &&
    typeof opts.maxPixels === "number" &&
    width &&
    height &&
    width * height > opts.maxPixels
  ) {
    throw tooLarge(kind === "image" ? "This image is too large." : "This video's picture is too large.", {
      maxPixels: opts.maxPixels,
      width,
      height,
    });
  }

  let durationSec = 0;
  if (kind !== "image") {
    const lengths = [probed.format?.duration, ...audio.map((s) => s.duration), ...video.map((s) => s.duration)]
      .map(toSeconds)
      .filter((n) => n > 0);
    durationSec = lengths.length > 0 ? Math.max(...lengths) : 0;
    if (!(durationSec > 0)) {
      durationSec = await measureByPackets(filePath, rule.demuxer, hasAudio ? "a:0" : "v:0", timeoutMs);
    }
    if (!(durationSec > 0) || !Number.isFinite(durationSec)) {
      throw unsupportedMedia("We couldn't read how long this file is.");
    }
    if (typeof opts.maxDurationSec === "number" && durationSec > opts.maxDurationSec) {
      throw tooLarge(`This file is longer than ${describeLimit(opts.maxDurationSec)}.`, {
        maxDurationSec: opts.maxDurationSec,
        durationSec: Math.round(durationSec * 100) / 100,
      });
    }
  }

  return {
    formatName,
    demuxer: rule.demuxer,
    durationSec,
    hasAudio,
    hasVideo,
    ...(width ? { width } : {}),
    ...(height ? { height } : {}),
  };
}

/**
 * Probes a file this server made itself or got from its own GPU servers. Anything wrong with such a file
 * is the server's problem, not the user's, so a rejection comes back as a plain Error (logged, shown only
 * as a generic failure) instead of a ClientError that would blame the user's upload.
 */
export async function probeOwnMediaFile(filePath: string, opts: ProbeOptions): Promise<ProbeResult> {
  try {
    return await probeMediaFile(filePath, opts);
  } catch (err) {
    if (isClientError(err)) throw new Error(`Server-side media failed the probe (${err.status} ${err.code}): ${err.message}`);
    throw err;
  }
}

/**
 * Probes bytes held in memory (see probeMediaFile). They go to a temp file whose extension comes from the
 * bytes themselves; `nameHint` only labels that file and never chooses its extension.
 */
export async function probeMediaBuffer(
  data: Buffer | Uint8Array,
  opts: ProbeOptions & { nameHint?: string },
): Promise<ProbeResult> {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  if (bytes.length === 0) throw unsupportedMedia("The file is empty.");
  const label =
    String(opts.nameHint ?? "")
      .replace(/\.[^.]*$/, "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "")
      .slice(0, 32) || "media";
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-probe-"));
  try {
    const filePath = path.join(dir, `${label}.${sniffMediaExtension(bytes)}`);
    await fsp.writeFile(filePath, bytes);
    return await probeMediaFile(filePath, opts);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * ffmpeg input arguments for a probed file: local file protocol only, and the probed demuxer forced so
 * ffmpeg never guesses the format again. Put them where `-i <file>` would go.
 */
export function safeInputArgs(filePath: string, probe: Pick<ProbeResult, "demuxer">): string[] {
  if (!ALLOWED_DEMUXERS.has(probe.demuxer)) throw unsupportedMedia("This file type isn't supported.");
  return ["-protocol_whitelist", "file", "-f", probe.demuxer, "-i", filePath];
}

// ---------------------------------------------------------------------------------------------------------
// Real lengths
//
// A container's header, and its timestamps, can say 10 seconds for a file that plays 40 minutes. The probe
// reads the header, so anything that sends a file on (to a GPU server, say) or bills by length measures the
// decoded audio as well. `asetpts=N/SR/TB` gives the decoded audio timestamps from the sample count, so `-t`
// stops after that many seconds of samples; `-fs` and the output buffer stop it too.
// ---------------------------------------------------------------------------------------------------------

/** Samples per second of the measuring decode (8-bit mono): 30 minutes is under 2 MB. */
const MEASURE_RATE = 1000;

/**
 * How long a probed file's first audio track really plays, in seconds, from the samples it decodes to.
 * The decode stops just past `maxSec`, so a file that lies about its length costs no more than that to
 * measure. A result above `maxSec` means the audio is longer than `maxSec`.
 */
export async function measureDecodedAudioSec(
  filePath: string,
  probe: Pick<ProbeResult, "demuxer">,
  opts: { maxSec: number; timeoutMs?: number },
): Promise<number> {
  const capSec = Math.max(1, Math.ceil(opts.maxSec)) + 1;
  const capBytes = capSec * MEASURE_RATE;
  try {
    const { stdout } = await runMediaTool(
      "ffmpeg",
      [
        "-hide_banner", "-loglevel", "error",
        ...safeInputArgs(filePath, probe),
        "-map", "0:a:0", "-vn", "-sn", "-dn",
        "-af", "asetpts=N/SR/TB",
        "-ac", "1", "-ar", String(MEASURE_RATE), "-c:a", "pcm_u8",
        "-t", String(capSec), "-fs", String(capBytes + 4096),
        "-f", "u8", "pipe:1",
      ],
      { timeoutMs: opts.timeoutMs ?? mediaTimeoutMs(capSec, 50), maxBuffer: capBytes + 64 * 1024 },
    );
    return stdout.length / MEASURE_RATE;
  } catch (err) {
    // More samples than the cap holds: longer than the limit.
    if ((err as { code?: string }).code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") return capSec;
    throw err;
  }
}

/** Bytes of sound in a WAV that ffmpeg wrote: its data chunk, never more than the file holds. */
function wavDataBytes(wav: Buffer): number {
  let offset = 12;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === "data") return Math.min(size, wav.length - offset - 8);
    offset += 8 + size + (size % 2);
  }
  return 0;
}

/**
 * Decodes an untrusted audio clip held in memory (a voice sample, say) to a new mono 16-bit WAV at
 * `sampleRate`, after the probe. The WAV never holds more than `maxSec` (plus half a second), and
 * `durationSec` is its real length: a clip that plays longer than `maxSec` is a 413, whatever its header
 * says. Send the WAV on, never the upload.
 */
export async function decodeAudioClip(
  data: Buffer,
  opts: { maxSec: number; sampleRate: number; timeoutMs?: number; nameHint?: string },
): Promise<{ wav: Buffer; durationSec: number; probe: ProbeResult }> {
  if (data.length === 0) throw unsupportedMedia("The file is empty.");
  const label =
    String(opts.nameHint ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "")
      .slice(0, 32) || "clip";
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-clip-"));
  try {
    const inPath = path.join(dir, `${label}.${sniffMediaExtension(data)}`);
    const outPath = path.join(dir, "decoded.wav");
    await fsp.writeFile(inPath, data);
    const probe = await probeMediaFile(inPath, {
      kinds: ["audio"],
      maxDurationSec: opts.maxSec,
      timeoutMs: opts.timeoutMs,
    });
    if (!probe.hasAudio) throw unsupportedMedia("No audio was found in this file.");
    const rate = Math.round(opts.sampleRate);
    const capSec = opts.maxSec + 0.5;
    await runMediaTool(
      "ffmpeg",
      [
        "-y", "-hide_banner", "-loglevel", "error",
        ...safeInputArgs(inPath, probe),
        "-map", "0:a:0", "-vn", "-sn", "-dn",
        "-af", "asetpts=N/SR/TB",
        "-ac", "1", "-ar", String(rate), "-c:a", "pcm_s16le",
        "-t", capSec.toFixed(3), "-fs", String(Math.ceil(capSec * rate * 2) + 4096),
        "-map_metadata", "-1", "-bitexact",
        "-f", "wav", outPath,
      ],
      { timeoutMs: opts.timeoutMs ?? mediaTimeoutMs(capSec) },
    );
    const wav = await fsp.readFile(outPath);
    const durationSec = wavDataBytes(wav) / (rate * 2);
    if (!(durationSec > 0)) throw unsupportedMedia("No audio could be decoded from this file.");
    if (durationSec > opts.maxSec + 0.25) {
      throw tooLarge(`This file is longer than ${describeLimit(opts.maxSec)}.`, { maxDurationSec: opts.maxSec });
    }
    return { wav, durationSec, probe };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
