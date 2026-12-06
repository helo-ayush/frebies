import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveFfmpegPath } from "@/lib/audio/wav-utils";
import {
  getR2Config,
  r2DeleteObjects,
  r2GetObjectBuffer,
  r2ListObjects,
  r2PutObject,
} from "@/lib/storage/r2-client";
import type { DubTargetLanguageCode, DubTone } from "./dub-types";

const execFileAsync = promisify(execFile);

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

/** Encodes a WAV file with ffmpeg; returns the encoded bytes. */
async function encode(ffmpeg: string, inPath: string, args: string[], ext: string): Promise<Buffer> {
  const out = `${inPath}.${ext}`;
  try {
    await execFileAsync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-i", inPath, ...args, out], {
      maxBuffer: 16 * 1024 * 1024,
    });
    return await fsp.readFile(out);
  } finally {
    await fsp.rm(out, { force: true }).catch(() => {});
  }
}

/** Decodes stored audio back to 16-bit WAV. */
async function decode(ffmpeg: string, body: Buffer, ext: string, args: string[] = []): Promise<Buffer> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dubedit-dec-"));
  try {
    const inPath = path.join(dir, `in.${ext}`);
    const outPath = path.join(dir, "out.wav");
    await fsp.writeFile(inPath, body);
    await execFileAsync(ffmpeg, ["-y", "-hide_banner", "-loglevel", "error", "-i", inPath, ...args, "-c:a", "pcm_s16le", outPath]);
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
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) throw new Error("ffmpeg is needed to keep the edit files.");
  const { cacheRoot, kit } = params;
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dubedit-"));
  try {
    const speech = await encode(ffmpeg, params.speechWavPath, ["-c:a", "flac", "-compression_level", "5"], "flac");
    await putFile(cacheRoot, kit.jobId, "speech.flac", speech, "audio/flac");
    if (params.bedWav) {
      const bedPath = path.join(dir, "bed.wav");
      await fsp.writeFile(bedPath, params.bedWav);
      const bed = await encode(ffmpeg, bedPath, ["-c:a", "libmp3lame", "-b:a", "256k"], "mp3");
      await putFile(cacheRoot, kit.jobId, "bed.mp3", bed, "audio/mpeg");
    }
    if (params.vocalsWav) {
      const vocPath = path.join(dir, "vocals.wav");
      await fsp.writeFile(vocPath, params.vocalsWav);
      const voc = await encode(ffmpeg, vocPath, ["-ac", "1", "-c:a", "libmp3lame", "-b:a", "64k"], "mp3");
      await putFile(cacheRoot, kit.jobId, "vocals.mp3", voc, "audio/mpeg");
    }
    // Written last: a kit only counts once every file it names is there.
    await putFile(cacheRoot, kit.jobId, "kit.json", Buffer.from(JSON.stringify(kit)), "application/json");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function loadDubEditKit(cacheRoot: string, jobId: string): Promise<DubEditFiles | null> {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) return null;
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
    speechWav: await decode(ffmpeg, speech, "flac"),
    // The bed goes back to the 24 kHz stereo it was mixed from, sample for sample.
    bedWav: bed ? await decode(ffmpeg, bed, "mp3", ["-ar", "24000", "-ac", "2"]) : null,
    vocalsWav: vocals ? await decode(ffmpeg, vocals, "mp3", ["-ar", "24000", "-ac", "1"]) : null,
  };
}

/** Replaces the voice track after an edit (the bed and voices never change). */
export async function saveDubEditSpeech(cacheRoot: string, jobId: string, speechWav: Buffer): Promise<void> {
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg) throw new Error("ffmpeg is needed to keep the edit files.");
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dubedit-"));
  try {
    const wavPath = path.join(dir, "speech.wav");
    await fsp.writeFile(wavPath, speechWav);
    const flac = await encode(ffmpeg, wavPath, ["-c:a", "flac", "-compression_level", "5"], "flac");
    await putFile(cacheRoot, jobId, "speech.flac", flac, "audio/flac");
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function deleteDubEditKit(cacheRoot: string, jobId: string): Promise<void> {
  if (useObjectStorage()) {
    const keys = ["kit.json", "speech.flac", "bed.mp3", "vocals.mp3"].map((n) => `${PREFIX}/${jobId}/${n}`);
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
