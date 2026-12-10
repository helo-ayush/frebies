import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureWavBuffer, isWavBuffer, resolveFfmpegPath, wavInputArgs } from "@/lib/audio/wav-utils";
import { mediaTimeoutMs, probeOwnMediaFile, runMediaTool, safeInputArgs } from "@/lib/media/probe";
import {
  getR2Config,
  r2DeleteObjects,
  r2GetObjectBuffer,
  r2ListObjects,
  r2PutObject,
} from "@/lib/storage/r2-client";
import { MAX_DUB_DURATION_SEC, type DubTargetLanguageCode, type DubTone } from "./dub-types";

/** No edit file is longer than the longest dub (2 hours) plus a little run-on at the end. */
const MAX_EDIT_AUDIO_SEC = MAX_DUB_DURATION_SEC + 30;
/** The lowest byte rate of any WAV kept here (24 kHz mono 16-bit): a file's length is at most size / this. */
const MIN_WAV_BYTES_PER_SEC = 24_000 * 2;

/**
 * What a finished dub keeps so single lines can be changed and voiced again later, without dubbing
 * the whole video again: the voice-only track (every line where it plays), the background bed it was
 * mixed over, the original voice track (for each line's own delivery), and the voices it used.
 */
export type DubEditKit = {
  version: 1;
  jobId: string;
  language: DubTargetLanguageCode;
  tone: DubTone;
  /** "s2pro" lines carry [mood] cues; "indextts" lines are plain. */
  engine: "s2pro" | "indextts";
  title: string;
  voiceLabel: string;
  backgroundLevel: number;
  isInstrumentalStem: boolean;
  hasBed: boolean;
  hasVocals: boolean;
  /** Voice per speaker number (as text, JSON keys are strings). */
  speakerOf: Record<string, string>;
  fallbackSpeakerId: string;
  speakers: Array<{ speakerId: string; audioBase64: string; referenceText: string; own: boolean }>;
  synth: { temperature: number; topP: number; repetitionPenalty: number };
};

/**
 * What has happened to a dub's lines since it was made, kept with its edit files so a restart can't forget
 * it: how many line re-voices have succeeded. Billing reads it: the first few re-voices of a dub are free,
 * and a dub whose state is missing is charged as if those were used.
 */
export type DubEditState = {
  version: 1;
  revoices: number;
};

export type DubEditFiles = {
  kit: DubEditKit;
  /** Voice-only track, 44.1 kHz mono WAV. */
  speechWav: Buffer;
  /** Background bed, WAV, or null when the dub has none. */
  bedWav: Buffer | null;
  /** Original voice track, 24 kHz mono WAV, or null. */
  vocalsWav: Buffer | null;
};

const PREFIX = "dub-edit";

function useObjectStorage(): boolean {
  return getR2Config().configured;
}

function localDir(cacheRoot: string, jobId: string): string {
  return path.join(cacheRoot, "edit", jobId.replace(/[^a-zA-Z0-9_-]/g, ""));
}

async function putFile(cacheRoot: string, jobId: string, name: string, body: Buffer, contentType: string) {
  if (useObjectStorage()) {
    await r2PutObject({ key: `${PREFIX}/${jobId}/${name}`, body, contentType, cacheControl: "private, no-store" });
    return;
  }
  const dir = localDir(cacheRoot, jobId);
  await fsp.mkdir(dir, { recursive: true });
  await fsp.writeFile(path.join(dir, name), body);
}

async function getFile(cacheRoot: string, jobId: string, name: string): Promise<Buffer | null> {
  if (useObjectStorage()) {
    const obj = await r2GetObjectBuffer(`${PREFIX}/${jobId}/${name}`).catch(() => null);
    return obj?.buffer ?? null;
  }
  return await fsp.readFile(path.join(localDir(cacheRoot, jobId), name)).catch(() => null);
}

/** Encodes a WAV file this server wrote with ffmpeg (read as WAV only); returns the encoded bytes. */
async function encode(inPath: string, args: string[], ext: string): Promise<Buffer> {
  const out = `${inPath}.${ext}`;
  try {
    const { size } = await fsp.stat(inPath);
    await runMediaTool("ffmpeg", ["-y", "-hide_banner", "-loglevel", "error", ...wavInputArgs(inPath), ...args, out], {
      timeoutMs: mediaTimeoutMs(size / MIN_WAV_BYTES_PER_SEC),
    });
    return await fsp.readFile(out);
  } finally {
    await fsp.rm(out, { force: true }).catch(() => {});
  }
}

/** Writes a bed or voice track for `encode`, as WAV whatever it came in as. */
async function writeWavFile(filePath: string, body: Buffer): Promise<void> {
  await fsp.writeFile(filePath, isWavBuffer(body) ? body : await ensureWavBuffer(body, { maxDurationSec: MAX_EDIT_AUDIO_SEC }));
}

/**
 * Decodes stored audio back to 16-bit WAV. Even our own stored files are probed first and read with
 * their probed format forced, and never decoded past the longest dub.
 */
async function decode(body: Buffer, ext: string, args: string[] = []): Promise<Buffer> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dubedit-dec-"));
  try {
    const inPath = path.join(dir, `in.${ext}`);
    const outPath = path.join(dir, "out.wav");
    await fsp.writeFile(inPath, body);
    const probe = await probeOwnMediaFile(inPath, { kinds: ["audio"], maxDurationSec: MAX_EDIT_AUDIO_SEC });
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...safeInputArgs(inPath, probe),
        "-vn",
        ...args,
        "-t",
        String(MAX_EDIT_AUDIO_SEC),
        "-c:a",
        "pcm_s16le",
        outPath,
      ],
      { timeoutMs: mediaTimeoutMs(probe.durationSec) },
    );
    return await fsp.readFile(outPath);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Saves a finished dub's edit files. The voice track is lossless (FLAC), the bed and the original
 * voice are compressed: they are only mixed under or listened to, never cut into.
 */
export async function saveDubEditKit(params: {
  cacheRoot: string;
  kit: DubEditKit;
  speechWavPath: string;
  bedWav: Buffer | null;
  vocalsWav: Buffer | null;
}): Promise<void> {
  if (!resolveFfmpegPath()) throw new Error("ffmpeg is needed to keep the edit files.");
  const { cacheRoot, kit } = params;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dubedit-"));
  try {
    const speech = await encode(params.speechWavPath, ["-c:a", "flac", "-compression_level", "5"], "flac");
    await putFile(cacheRoot, kit.jobId, "speech.flac", speech, "audio/flac");
    if (params.bedWav) {
      const bedPath = path.join(dir, "bed.wav");
      await writeWavFile(bedPath, params.bedWav);
      const bed = await encode(bedPath, ["-c:a", "libmp3lame", "-b:a", "256k"], "mp3");
      await putFile(cacheRoot, kit.jobId, "bed.mp3", bed, "audio/mpeg");
    }
    if (params.vocalsWav) {
      const vocPath = path.join(dir, "vocals.wav");
      await writeWavFile(vocPath, params.vocalsWav);
      const voc = await encode(vocPath, ["-ac", "1", "-c:a", "libmp3lame", "-b:a", "64k"], "mp3");
      await putFile(cacheRoot, kit.jobId, "vocals.mp3", voc, "audio/mpeg");
    }
    // A new dub has had no re-voices yet.
    await saveDubEditState(cacheRoot, kit.jobId, { version: 1, revoices: 0 });
    // Written last: a kit only counts once every file it names is there.
    await putFile(cacheRoot, kit.jobId, "kit.json", Buffer.from(JSON.stringify(kit)), "application/json");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function loadDubEditKit(cacheRoot: string, jobId: string): Promise<DubEditFiles | null> {
  if (!resolveFfmpegPath()) return null;
  const kitRaw = await getFile(cacheRoot, jobId, "kit.json");
  if (!kitRaw) return null;
  const kit = JSON.parse(kitRaw.toString("utf8")) as DubEditKit;
  const speech = await getFile(cacheRoot, jobId, "speech.flac");
  if (!speech) return null;
  const [bed, vocals] = await Promise.all([
    kit.hasBed ? getFile(cacheRoot, jobId, "bed.mp3") : Promise.resolve(null),
    kit.hasVocals ? getFile(cacheRoot, jobId, "vocals.mp3") : Promise.resolve(null),
  ]);
  if (kit.hasBed && !bed) return null;
  return {
    kit,
    speechWav: await decode(speech, "flac"),
    // The bed goes back to the 24 kHz stereo it was mixed from, sample for sample.
    bedWav: bed ? await decode(bed, "mp3", ["-ar", "24000", "-ac", "2"]) : null,
    vocalsWav: vocals ? await decode(vocals, "mp3", ["-ar", "24000", "-ac", "1"]) : null,
  };
}

/** Replaces the voice track after an edit (the bed and voices never change). */
export async function saveDubEditSpeech(cacheRoot: string, jobId: string, speechWav: Buffer): Promise<void> {
  if (!resolveFfmpegPath()) throw new Error("ffmpeg is needed to keep the edit files.");
  if (!isWavBuffer(speechWav)) throw new Error("The voice track to keep is not a WAV file.");
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dubedit-"));
  try {
    const wavPath = path.join(dir, "speech.wav");
    await fsp.writeFile(wavPath, speechWav);
    const flac = await encode(wavPath, ["-c:a", "flac", "-compression_level", "5"], "flac");
    await putFile(cacheRoot, jobId, "speech.flac", flac, "audio/flac");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Saves a dub's edit state (see DubEditState). */
export async function saveDubEditState(cacheRoot: string, jobId: string, state: DubEditState): Promise<void> {
  const revoices = Number.isInteger(state.revoices) && state.revoices >= 0 ? state.revoices : 0;
  await putFile(cacheRoot, jobId, "state.json", Buffer.from(JSON.stringify({ version: 1, revoices })), "application/json");
}

/** A dub's edit state, or null when there is none (an older dub, or its files are gone) or it can't be read. */
export async function loadDubEditState(cacheRoot: string, jobId: string): Promise<DubEditState | null> {
  const raw = await getFile(cacheRoot, jobId, "state.json");
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw.toString("utf8")) as { revoices?: unknown };
    const revoices = parsed?.revoices;
    return typeof revoices === "number" && Number.isInteger(revoices) && revoices >= 0 ? { version: 1, revoices } : null;
  } catch {
    return null;
  }
}

export async function deleteDubEditKit(cacheRoot: string, jobId: string): Promise<void> {
  if (useObjectStorage()) {
    const keys = ["kit.json", "speech.flac", "bed.mp3", "vocals.mp3", "state.json"].map((n) => `${PREFIX}/${jobId}/${n}`);
    await r2DeleteObjects(keys).catch(() => {});
    return;
  }
  await fsp.rm(localDir(cacheRoot, jobId), { recursive: true, force: true }).catch(() => {});
}

/**
 * Removes the edit files of dubs that have expired: those not written to for longer than a dub is kept
 * (a deleted dub's files go right away, with the dub). Live dubs are never touched.
 */
export async function pruneDubEditKits(cacheRoot: string, liveJobIds: Set<string>, maxAgeMs: number): Promise<number> {
  const cutoff = Date.now() - maxAgeMs;
  if (useObjectStorage()) {
    const objects = await r2ListObjects(`${PREFIX}/`).catch(() => []);
    const newest = new Map<string, number>();
    for (const o of objects) {
      const id = o.key.split("/")[1] ?? "";
      newest.set(id, Math.max(newest.get(id) ?? 0, o.lastModified));
    }
    const gone = new Set(Array.from(newest.entries()).filter(([id, at]) => !liveJobIds.has(id) && at < cutoff).map(([id]) => id));
    const keys = objects.filter((o) => gone.has(o.key.split("/")[1] ?? "")).map((o) => o.key);
    if (keys.length > 0) await r2DeleteObjects(keys).catch(() => {});
    return gone.size;
  }
  let removed = 0;
  const root = path.join(cacheRoot, "edit");
  const dirs = await fsp.readdir(root).catch(() => [] as string[]);
  for (const d of dirs) {
    if (liveJobIds.has(d)) continue;
    const stat = await fsp.stat(path.join(root, d)).catch(() => null);
    if (stat && stat.mtimeMs >= cutoff) continue;
    await fsp.rm(path.join(root, d), { recursive: true, force: true }).catch(() => {});
    removed += 1;
  }
  return removed;
}
