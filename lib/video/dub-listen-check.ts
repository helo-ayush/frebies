import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildWav, parseWav, resolveFfmpegPath, wavInputArgs } from "@/lib/audio/wav-utils";
import { mediaTimeoutMs, runMediaTool } from "@/lib/media/probe";
import { transcribeAudioWithDeepgram } from "./dub-deepgram";
import type { DubTargetLanguageCode } from "./dub-types";

const RATE = 16_000;
/** A take longer than this is not a line: it is not listened to. */
const MAX_TAKE_SEC = 120;
/** Silence between takes, so no word of one take is heard as part of the next. */
const GAP_SEC = 0.9;
/** Languages written without spaces between words: compared letter by letter. */
const NO_SPACES = new Set(["zh", "ja", "th"]);

/** The words a take should say: its text without delivery cues, lower-cased, punctuation gone. */
function letters(text: string): string {
  return text
    .replace(/\[[^\]]*\]|<[^>]*>/g, " ")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}]+/gu, "");
}

/** Edit distance between two strings, two rows at a time. */
function editDistance(a: string, b: string): number {
  const A = Array.from(a);
  const B = Array.from(b);
  let prev = Array.from({ length: B.length + 1 }, (_, j) => j);
  for (let i = 1; i <= A.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= B.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[B.length];
}

function toMono16k(wav: Buffer): Int16Array | null {
  try {
    const p = parseWav(wav);
    if (p.bitsPerSample !== 16 || p.sampleRate <= 0) return null;
    const ch = Math.max(1, p.numChannels);
    const frames = Math.floor(p.pcmData.length / (2 * ch));
    if (frames < 1 || frames / p.sampleRate > MAX_TAKE_SEC) return null;
    const outLen = Math.max(1, Math.floor((frames * RATE) / p.sampleRate));
    const out = new Int16Array(outLen);
    for (let i = 0; i < outLen; i += 1) {
      const src = (i * p.sampleRate) / RATE;
      const i0 = Math.min(frames - 1, Math.floor(src));
      const i1 = Math.min(frames - 1, i0 + 1);
      const t = src - i0;
      let s0 = 0;
      let s1 = 0;
      for (let c = 0; c < ch; c += 1) {
        s0 += p.pcmData.readInt16LE((i0 * ch + c) * 2);
        s1 += p.pcmData.readInt16LE((i1 * ch + c) * 2);
      }
      out[i] = Math.round(((1 - t) * s0 + t * s1) / ch);
    }
    return out;
  } catch {
    return null;
  }
}

export type ListenBackResult = {
  /** Per take: how much of what it should say was not heard (0 = all of it, 1 = none), or null when not checked. */
  missRates: Array<number | null>;
  /** What was heard in each take. */
  heard: string[];
};

/**
 * Listens to the finished takes the way a viewer would: all of them go to speech recognition in the
 * dub's language in one request, then each take's heard words are compared with the words it should
 * say. A take that comes back mostly different (skipped words, mumbling, a made-up sound) is a take
 * worth voicing again. Returns null when the language cannot be checked.
 */
export async function listenBackToTakes(input: {
  wavs: Array<Buffer | undefined>;
  texts: string[];
  language: DubTargetLanguageCode;
  /** Stops the recognition request when the owner stops the dub (the check then returns null). */
  signal?: AbortSignal | null;
}): Promise<ListenBackResult | null> {
  const pieces: Array<{ start: number; end: number } | null> = [];
  const chunks: Int16Array[] = [];
  const gap = new Int16Array(Math.round(GAP_SEC * RATE));
  let cursor = 0;
  input.wavs.forEach((wav) => {
    const mono = wav ? toMono16k(wav) : null;
    if (!mono) {
      pieces.push(null);
      return;
    }
    pieces.push({ start: cursor / RATE, end: (cursor + mono.length) / RATE });
    chunks.push(mono, gap);
    cursor += mono.length + gap.length;
  });
  if (cursor === 0) return null;

  const pcm = Buffer.alloc(cursor * 2);
  let at = 0;
  for (const c of chunks) {
    Buffer.from(c.buffer, c.byteOffset, c.byteLength).copy(pcm, at);
    at += c.byteLength;
  }
  const wav = buildWav(pcm, RATE, 1, 16, 1);

  // As MP3 the upload is a tenth of the size.
  let payload = wav;
  let mimeType = "audio/wav";
  const ffmpeg = resolveFfmpegPath();
  if (ffmpeg) {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-listen-"));
    try {
      await fsp.writeFile(path.join(dir, "takes.wav"), wav);
      await runMediaTool(
        "ffmpeg",
        [
          "-y", "-hide_banner", "-loglevel", "error",
          ...wavInputArgs(path.join(dir, "takes.wav")),
          "-c:a", "libmp3lame", "-b:a", "48k",
          path.join(dir, "takes.mp3"),
        ],
        { timeoutMs: mediaTimeoutMs(cursor / RATE) },
      );
      payload = await fsp.readFile(path.join(dir, "takes.mp3"));
      mimeType = "audio/mpeg";
    } catch {
      // The WAV goes instead.
    } finally {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  let words: Array<{ word: string; start: number; end: number }>;
  try {
    const res = await transcribeAudioWithDeepgram({
      audioBuffer: payload,
      mimeType,
      sourceLanguage: input.language,
      durationSeconds: cursor / RATE,
      signal: input.signal,
    });
    words = res.words.map((w) => ({ word: w.punctuatedWord || w.word, start: w.start, end: w.end }));
  } catch {
    return null;
  }

  const heardBy: string[][] = pieces.map(() => []);
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    const k = pieces.findIndex((p) => p && mid >= p.start - 0.25 && mid <= p.end + 0.25);
    if (k >= 0) heardBy[k].push(w.word);
  }

  const missRates = pieces.map((p, k) => {
    if (!p) return null;
    const want = letters(input.texts[k] || "");
    // Very short takes ("Yes.") give recognition too little to go on.
    if (want.length < 8) return null;
    const got = letters(heardBy[k].join(NO_SPACES.has(input.language) ? "" : " "));
    return Math.min(1, editDistance(want, got) / want.length);
  });
  return { missRates, heard: heardBy.map((h) => h.join(" ")) };
}
