import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureWavBuffer, isWavBuffer, resolveFfmpegPath, wavDurationSec, wavInputArgs } from "@/lib/audio/wav-utils";
import {
  mediaTimeoutMs,
  probeMediaFile,
  probeOwnMediaFile,
  runMediaTool,
  safeInputArgs,
  sniffMediaExtension,
} from "@/lib/media/probe";
import { devEndpoint } from "@/lib/security/dev-endpoints";
import { badRequest, isClientError, tooLarge, unavailable, unsupportedMedia } from "@/lib/security/errors";
import { chargeDeepgramAudio } from "@/lib/security/usage-budget";
import {
  DUB_SOURCE_LANGUAGES,
  DUB_TRIP_DURATION_SEC,
  DubCancelledError,
  MAX_DUB_DURATION_SEC,
  computeDubTripWindows,
  isDubCancelled,
  throwIfCancelled,
  type DeepgramWord,
  type DubLanguageCode,
  type DubSegment,
} from "./dub-types";

/** The longest source a dub takes in one piece: 2 hours, with the same 15 s of slack the routes allow. */
export const DUB_SOURCE_MAX_SEC = MAX_DUB_DURATION_SEC + 15;
const PROBE_TIMEOUT_MS = 20_000;
/** A Deepgram language code: "hi", "en", "pt-BR", "es-419". */
const DEEPGRAM_LANGUAGE_CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/i;

/**
 * Output limits for decoding untrusted audio: `-t` stops at the time limit by timestamps and `-fs` at the
 * matching byte count, so a file whose timestamps lie still can't fill the disk.
 */
function decodeCapArgs(limitSec: number, bytesPerSec: number): string[] {
  return ["-t", limitSec.toFixed(3), "-fs", String(Math.ceil(limitSec * bytesPerSec) + 1024 * 1024)];
}

export type DeepgramTranscriptionResult = {
  transcript: string;
  words: DeepgramWord[];
  detectedLanguage: string;
  durationSeconds: number;
  modelUsed: string;
};

function getDeepgramApiKey(): string {
  const key = (process.env.DEEPGRAM_API_KEY || "").trim();
  if (!key) {
    console.error("[dub] DEEPGRAM_API_KEY is not set: transcription is off.");
    throw unavailable("Transcription isn't available right now. Please try again later.");
  }
  return key;
}

/**
 * Decode any uploaded browser audio buffer (`wav`, `mp3`, `webm`, `ogg`, `m4a`, `aac`, `flac`)
 * into canonical 24 kHz mono 16-bit PCM WAV (for precision VAD & Drama 3 cloning) plus a
 * compact 16 kHz mono MP3 for fast Deepgram upload on long (up to 2 hour) files.
 *
 * The upload is probed first: only plain media containers with an audio track are decoded, with their
 * demuxer forced, and a file over the length limit is turned away before a single sample is decoded.
 * Deepgram always gets our own encode of exactly what was decoded, never the upload itself.
 * The mime type and file name of the upload are not used: the bytes say what the file is.
 */
export async function prepareAudioForDeepgramAndVad(
  rawAudioBuffer: Buffer,
  _mimeType = "audio/wav",
  _fileExtHint?: string,
  opts: {
    /** Longest audio accepted, in seconds; at most DUB_SOURCE_MAX_SEC (2 hours and 15 s). */
    maxDurationSec?: number;
    /**
     * Also decode the 44.1 kHz stereo copy (for separating the background). Default true. At 2 hours it is
     * over a gigabyte, so callers that never use it pass false and get an empty buffer.
     */
    stereo?: boolean;
  } = {},
): Promise<{
  wav24kBuffer: Buffer;
  /** Empty when `opts.stereo` is false. */
  wav24kStereoBuffer: Buffer;
  deepgramPayload: Buffer;
  deepgramMimeType: string;
  durationSeconds: number;
}> {
  if (!rawAudioBuffer || rawAudioBuffer.length === 0) {
    throw badRequest("The audio file is empty.", "EMPTY_FILE");
  }
  if (!resolveFfmpegPath()) {
    throw unavailable("Audio processing isn't available right now. Please try again later.");
  }
  const maxSec = Math.min(
    DUB_SOURCE_MAX_SEC,
    typeof opts.maxDurationSec === "number" && Number.isFinite(opts.maxDurationSec)
      ? opts.maxDurationSec
      : DUB_SOURCE_MAX_SEC,
  );
  const tooLong = () =>
    tooLarge("This media is longer than the 2-hour limit.", { maxDurationSec: Math.max(0, Math.floor(maxSec)) });
  if (!(maxSec > 0)) throw tooLong();

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dg-prep-"));
  // The name and extension come from the bytes, never from the upload's file name.
  const inPath = path.join(workDir, `input.${sniffMediaExtension(rawAudioBuffer)}`);
  const outWavPath = path.join(workDir, "audio_24k_mono.wav");
  const outStereoWavPath = path.join(workDir, "audio_24k_stereo.wav");
  const outMp3Path = path.join(workDir, "deepgram_16k.mp3");

  try {
    await fsp.writeFile(inPath, rawAudioBuffer);

    // 1) What is it and how long is it? Answered before anything is decoded.
    const probe = await probeMediaFile(inPath, {
      kinds: ["audio", "video"],
      maxDurationSec: maxSec,
      timeoutMs: PROBE_TIMEOUT_MS,
    });
    if (!probe.hasAudio) throw unsupportedMedia("This file has no audio track.");
    const input = safeInputArgs(inPath, probe);
    const timeoutMs = mediaTimeoutMs(probe.durationSec);
    const wantStereo = opts.stereo !== false;

    // 2) Decode to canonical 24 kHz mono & stereo PCM WAV (mono for VAD/cloning, stereo for BGM separation),
    // never past the length limit.
    await Promise.all([
      runMediaTool(
        "ffmpeg",
        [
          "-y",
          "-hide_banner",
          "-loglevel",
          "error",
          ...input,
          "-vn",
          "-sn",
          "-dn",
          "-ac",
          "1",
          "-ar",
          "24000",
          "-c:a",
          "pcm_s16le",
          ...decodeCapArgs(maxSec, 24000 * 2),
          outWavPath,
        ],
        { timeoutMs },
      ),
      wantStereo
        ? runMediaTool(
            "ffmpeg",
            [
              "-y",
              "-hide_banner",
              "-loglevel",
              "error",
              ...input,
              "-vn",
              "-sn",
              "-dn",
              "-ac",
              "2",
              "-ar",
              "44100",
              "-c:a",
              "pcm_s16le",
              ...decodeCapArgs(maxSec, 44100 * 4),
              outStereoWavPath,
            ],
            { timeoutMs },
          )
        : null,
    ]);
    const [wav24kBuffer, wav24kStereoBuffer] = await Promise.all([
      fsp.readFile(outWavPath),
      wantStereo ? fsp.readFile(outStereoWavPath) : Buffer.alloc(0),
    ]);
    const durationSeconds = wavDurationSec(wav24kBuffer);
    if (!(durationSeconds > 0)) throw unsupportedMedia("No audio could be decoded from this file.");
    // The decode stopped at the limit: the file plays longer than its header said.
    if (durationSeconds >= maxSec - 0.05) throw tooLong();

    // 3) Deepgram gets a lightweight 16 kHz mono MP3 (48 kbps) of exactly what was decoded, so uploads never
    // hit HTTP 408 SLOW_UPLOAD and never carry more audio than was measured.
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...wavInputArgs(outWavPath),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "48k",
        outMp3Path,
      ],
      { timeoutMs: mediaTimeoutMs(durationSeconds) },
    );
    const deepgramPayload = await fsp.readFile(outMp3Path);

    return {
      wav24kBuffer,
      wav24kStereoBuffer,
      deepgramPayload,
      deepgramMimeType: "audio/mpeg",
      durationSeconds,
    };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Encode an already-separated 24 kHz vocal WAV into a compact 16 kHz mono MP3 (48 kbps)
 * so Deepgram transcribes pure dry vocals without background music tails skewing timestamps.
 */
export async function encodeWav24kToDeepgramMp3(input: Buffer): Promise<{
  payload: Buffer;
  mimeType: string;
}> {
  // Read as WAV only: anything else is decoded to WAV first, through the probe.
  const wav24kBuffer = isWavBuffer(input) ? input : await ensureWavBuffer(input, { maxDurationSec: DUB_SOURCE_MAX_SEC });
  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg || wav24kBuffer.length <= 256 * 1024) {
    return { payload: wav24kBuffer, mimeType: "audio/wav" };
  }

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dg-vstem-"));
  const inWavPath = path.join(workDir, "vocals_24k.wav");
  const outMp3Path = path.join(workDir, "vocals_16k.mp3");

  try {
    await fsp.writeFile(inWavPath, wav24kBuffer);
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...wavInputArgs(inWavPath),
        "-ac",
        "1",
        "-ar",
        "16000",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "48k",
        outMp3Path,
      ],
      { timeoutMs: mediaTimeoutMs(wavDurationSec(wav24kBuffer)) },
    );
    const payload = await fsp.readFile(outMp3Path);
    return { payload, mimeType: "audio/mpeg" };
  } catch {
    return { payload: wav24kBuffer, mimeType: "audio/wav" };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

type DeepgramRawWord = {
  word?: string;
  punctuated_word?: string;
  start?: number;
  end?: number;
  confidence?: number;
  speaker?: number;
  /** Set per word in code-switching (language=multi) mode. */
  language?: string;
};

/** Languages Deepgram's nova-3 code-switching model handles together, such as Hindi mixed with English. */
const DEEPGRAM_MULTI_LANGUAGES = new Set(["en", "es", "fr", "de", "hi", "ru", "pt", "ja", "it", "nl"]);

type DeepgramResponse = {
  metadata?: {
    duration?: number;
  };
  results?: {
    channels?: Array<{
      detected_language?: string;
      alternatives?: Array<{
        transcript?: string;
        words?: DeepgramRawWord[];
      }>;
    }>;
  };
  err_code?: string;
  err_msg?: string;
};

async function callDeepgramListen(params: {
  audioBuffer: Buffer;
  mimeType: string;
  model: "nova-3" | "nova-2";
  sourceLanguage: DubLanguageCode;
  /** Seconds of audio in `audioBuffer`, counted against the daily Deepgram ceiling. */
  durationSec: number;
  /** Mixed-language speech (Hinglish and the like): keep every language's words, not just one. */
  multi?: boolean;
  /** Aborts the request when the owner stops the dub. */
  signal?: AbortSignal | null;
}): Promise<DeepgramTranscriptionResult> {
  throwIfCancelled(params.signal);
  const apiKey = getDeepgramApiKey();
  chargeDeepgramAudio(params.durationSec);
  const qs = new URLSearchParams({
    model: params.model,
    smart_format: "true",
    punctuate: "true",
    utterances: "true",
    diarize: "true",
  });

  const langMeta =
    params.sourceLanguage && params.sourceLanguage !== "auto"
      ? DUB_SOURCE_LANGUAGES.find((l) => l.code === params.sourceLanguage)
      : undefined;
  const languageCode = String(langMeta?.deepgramCode || params.sourceLanguage || "");
  if (params.multi) {
    qs.set("language", "multi");
  } else if (languageCode && languageCode !== "auto" && DEEPGRAM_LANGUAGE_CODE.test(languageCode)) {
    qs.set("language", languageCode);
  } else {
    qs.set("detect_language", "true");
  }

  const controller = new AbortController();
  const timeoutMs = Math.max(90_000, Math.min(240_000, params.audioBuffer.length / 400));
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onCancel = () => controller.abort();
  params.signal?.addEventListener("abort", onCancel, { once: true });

  try {
    // Deepgram itself (a local fake in test runs, see lib/security/dev-endpoints.ts).
    const res = await fetch(`${devEndpoint("DEEPGRAM_API_URL", "https://api.deepgram.com")}/v1/listen?${qs.toString()}`, {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": params.mimeType || "audio/wav",
      },
      body: new Uint8Array(params.audioBuffer),
      signal: controller.signal,
      cache: "no-store",
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw Object.assign(new Error(`Deepgram (${params.model}) HTTP ${res.status}: ${detail.slice(0, 240)}`), {
        status: res.status,
      });
    }

    const json = (await res.json()) as DeepgramResponse;
    if (json.err_msg) {
      throw new Error(`Deepgram (${params.model}): ${json.err_msg}`);
    }

    const channel = json.results?.channels?.[0];
    const alt = channel?.alternatives?.[0];
    const rawWords = Array.isArray(alt?.words) ? alt.words : [];

    const words: DeepgramWord[] = rawWords
      .filter((w) => typeof w.word === "string" && typeof w.start === "number" && typeof w.end === "number")
      .map((w) => ({
        word: String(w.word || "").trim(),
        punctuatedWord: String(w.punctuated_word || w.word || "").trim(),
        start: Number(Math.max(0, w.start || 0).toFixed(3)),
        end: Number(Math.max(w.start || 0, w.end || 0).toFixed(3)),
        confidence: typeof w.confidence === "number" ? Number(w.confidence.toFixed(3)) : 0.9,
        speaker: typeof w.speaker === "number" ? w.speaker : 0,
      }))
      .filter((w) => w.punctuatedWord.length > 0);

    // In code-switching mode the language is tagged per word: the speaker's own language is the
    // most used one besides English when it makes up a fair share, since English loanwords are common.
    let wordLanguage = "";
    if (params.multi) {
      const counts = new Map<string, number>();
      for (const w of rawWords) if (w.language) counts.set(w.language, (counts.get(w.language) ?? 0) + 1);
      const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]);
      const total = ranked.reduce((n, [, c]) => n + c, 0);
      const nonEnglish = ranked.find(([lang]) => !lang.startsWith("en"));
      wordLanguage = nonEnglish && nonEnglish[1] >= total * 0.2 ? nonEnglish[0] : ranked[0]?.[0] || "";
    }
    const detectedLanguage =
      wordLanguage ||
      channel?.detected_language?.trim() ||
      (params.sourceLanguage !== "auto" ? params.sourceLanguage : "en");

    const transcript =
      (alt?.transcript || "").trim() || words.map((w) => w.punctuatedWord).join(" ").trim();

    const durationSeconds = Number(
      (
        json.metadata?.duration ||
        (words.length > 0 ? words[words.length - 1].end : 0)
      ).toFixed(2),
    );

    return {
      transcript,
      words,
      detectedLanguage,
      durationSeconds,
      modelUsed: params.model,
    };
  } catch (err) {
    if (params.signal?.aborted) throw new DubCancelledError();
    if (controller.signal.aborted) {
      console.warn(`[dub] Deepgram (${params.model}) did not answer within ${Math.round(timeoutMs / 1000)} s.`);
      throw unavailable("Transcription took too long. Please try again.", "STT_TIMEOUT");
    }
    throw err;
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener("abort", onCancel);
  }
}

function offsetDeepgramResult(
  result: DeepgramTranscriptionResult,
  offsetSec: number,
): DeepgramTranscriptionResult {
  if (!offsetSec) return result;
  return {
    ...result,
    words: result.words.map((w) => ({
      ...w,
      start: Number((w.start + offsetSec).toFixed(3)),
      end: Number((w.end + offsetSec).toFixed(3)),
    })),
  };
}

async function transcribeSinglePayloadWithDeepgram(params: {
  audioBuffer: Buffer;
  mimeType: string;
  sourceLanguage: DubLanguageCode;
  /** Seconds of audio in the payload (every request made for it counts this much). */
  durationSec: number;
  signal?: AbortSignal | null;
}): Promise<DeepgramTranscriptionResult> {
  const signal = params.signal;
  const durationSec = params.durationSec;
  try {
    const primary = await callDeepgramListen({
      audioBuffer: params.audioBuffer,
      mimeType: params.mimeType,
      model: "nova-3",
      sourceLanguage: params.sourceLanguage,
      durationSec,
      signal,
    });
    if (params.sourceLanguage === "auto" && DEEPGRAM_MULTI_LANGUAGES.has(primary.detectedLanguage.slice(0, 2))) {
      // Auto-detect names one language and drops the words of the other in mixed speech (Hinglish
      // detected as English loses every Hindi word). Listen again in code-switching mode.
      const mixed = await callDeepgramListen({
        audioBuffer: params.audioBuffer,
        mimeType: params.mimeType,
        model: "nova-3",
        sourceLanguage: params.sourceLanguage,
        durationSec,
        multi: true,
        signal,
      }).catch(() => null);
      throwIfCancelled(signal);
      if (mixed && mixed.words.length >= primary.words.length) return mixed;
    }
    if (primary.words.length > 0 || params.sourceLanguage === "auto") {
      return primary;
    }
    const secondary = await callDeepgramListen({
      audioBuffer: params.audioBuffer,
      mimeType: params.mimeType,
      model: "nova-2",
      sourceLanguage: params.sourceLanguage,
      durationSec,
      signal,
    });
    return secondary.words.length > 0 ? secondary : primary;
  } catch (err) {
    if (isDubCancelled(err)) throw err;
    // Only a 400 (nova-3 can't take this language or option) is worth asking nova-2. A timeout, an
    // outage or a refused key would only fail again, twice as slowly.
    const status = (err as { status?: unknown }).status;
    if (status === 400) {
      return await callDeepgramListen({
        audioBuffer: params.audioBuffer,
        mimeType: params.mimeType,
        model: "nova-2",
        sourceLanguage: params.sourceLanguage,
        durationSec,
        signal,
      });
    }
    if (isClientError(err)) throw err;
    if (status === 401 || status === 403) {
      throw new Error(`Deepgram refused the server's API key (HTTP ${status}).`);
    }
    console.warn(`[dub] Deepgram failed: ${err instanceof Error ? err.message : String(err)}`);
    // No answer at all (network down, connection reset) counts as an outage too.
    const unreachable = typeof status !== "number" && err instanceof Error && err.message === "fetch failed";
    if (status === 429 || (typeof status === "number" && status >= 500) || unreachable) {
      throw unavailable("Transcription isn't available right now. Please try again in a minute.", "STT_UNAVAILABLE");
    }
    throw err;
  }
}

/**
 * Transcribe extracted audio using Deepgram (`nova-3` with automatic `nova-2` fallback).
 * Automatically slices media longer than 30 minutes into sequential 30-minute trips
 * (e.g., 2 hours = 4 trips) so payloads stay compact and fast without timeouts.
 */
/**
 * Renumbers diarized speakers in the order they first talk: speaker 0 is the first voice heard,
 * speaker 1 the second, and so on. The cast the user sets up ("Speaker 1", "Speaker 2") follows this order.
 */
export function orderSpeakersByAppearance<T extends { speaker?: number }>(items: T[]): T[] {
  const order = new Map<number, number>();
  for (const item of items) {
    const spk = item.speaker ?? 0;
    if (!order.has(spk)) order.set(spk, order.size);
  }
  return items.map((item) => ({ ...item, speaker: order.get(item.speaker ?? 0) ?? 0 }));
}

export async function transcribeAudioWithDeepgram(params: {
  audioBuffer: Buffer;
  mimeType?: string;
  sourceLanguage?: DubLanguageCode;
  durationSeconds?: number;
  tripOffsetSec?: number;
  onTripProgress?: (tripIndex: number, totalTrips: number, label: string) => void;
  /** Stops the transcription (between trips, and the request in flight) when the owner stops the dub. */
  signal?: AbortSignal | null;
}): Promise<DeepgramTranscriptionResult> {
  const mimeType = params.mimeType || "audio/wav";
  const sourceLanguage = params.sourceLanguage || "auto";
  const baseOffsetSec = params.tripOffsetSec || 0;
  const totalDurationSec = params.durationSeconds || 0;
  const ffmpeg = resolveFfmpegPath();

  if (ffmpeg && totalDurationSec > DUB_TRIP_DURATION_SEC + 30) {
    const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dg-trips-"));
    const srcPath = path.join(workDir, `source.${sniffMediaExtension(params.audioBuffer)}`);

    try {
      await fsp.writeFile(srcPath, params.audioBuffer);
      // Normally our own encode, still only read as the plain audio file it really is, and the trips are
      // planned from its measured length, never from more than the audio holds.
      const probe = await probeOwnMediaFile(srcPath, {
        kinds: ["audio"],
        maxDurationSec: DUB_SOURCE_MAX_SEC,
        timeoutMs: PROBE_TIMEOUT_MS,
      });
      const input = safeInputArgs(srcPath, probe);
      const trips = computeDubTripWindows(Math.min(totalDurationSec, probe.durationSec), DUB_TRIP_DURATION_SEC);
      const mergedWords: DeepgramWord[] = [];
      const transcriptParts: string[] = [];
      let detectedLanguage: string = sourceLanguage === "auto" ? "en" : sourceLanguage;
      let modelUsed = "nova-3";

      for (const trip of trips) {
        throwIfCancelled(params.signal);
        params.onTripProgress?.(trip.tripIndex, trips.length, trip.label);
        const tripOutPath = path.join(workDir, `trip_${trip.tripIndex}.mp3`);
        await runMediaTool(
          "ffmpeg",
          [
            "-y",
            "-hide_banner",
            "-loglevel",
            "error",
            "-ss",
            trip.startSec.toFixed(2),
            "-t",
            trip.durationSec.toFixed(2),
            ...input,
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "32k",
            tripOutPath,
          ],
          { timeoutMs: mediaTimeoutMs(trip.durationSec) },
        );

        const tripBuf = await fsp.readFile(tripOutPath);
        if (tripBuf.length < 256) continue;

        const rawRes = await transcribeSinglePayloadWithDeepgram({
          audioBuffer: tripBuf,
          mimeType: "audio/mpeg",
          sourceLanguage,
          durationSec: trip.durationSec,
          signal: params.signal,
        });
        const aligned = offsetDeepgramResult(rawRes, baseOffsetSec + trip.startSec);
        if (trip.tripIndex === 0 && aligned.detectedLanguage) {
          detectedLanguage = aligned.detectedLanguage;
        }
        modelUsed = aligned.modelUsed || modelUsed;
        if (aligned.transcript) transcriptParts.push(aligned.transcript);
        mergedWords.push(...aligned.words);
      }

      return {
        transcript: transcriptParts.join(" ").trim(),
        words: orderSpeakersByAppearance(mergedWords),
        detectedLanguage,
        durationSeconds: Number(totalDurationSec.toFixed(2)),
        modelUsed,
      };
    } finally {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  params.onTripProgress?.(
    0,
    1,
    totalDurationSec > 0 ? `Trip 1/1 (0m–${Math.max(1, Math.ceil(totalDurationSec / 60))}m)` : "Trip 1/1",
  );
  const single = await transcribeSinglePayloadWithDeepgram({
    audioBuffer: params.audioBuffer,
    mimeType,
    sourceLanguage,
    // Without a measured length, an upper bound from the size (our encodes run at 32 kbps or more).
    durationSec: totalDurationSec > 0 ? totalDurationSec : params.audioBuffer.length / 4000,
    signal: params.signal,
  });
  const result = offsetDeepgramResult(single, baseOffsetSec);
  return { ...result, words: orderSpeakersByAppearance(result.words) };
}

/**
 * Deterministic fallback segmenter from word-by-word timestamps (used only if LLM chunking fails).
 */
export function buildFallbackSegmentsFromWords(words: DeepgramWord[]): DubSegment[] {
  if (words.length === 0) return [];
  const out: DubSegment[] = [];
  let current: DeepgramWord[] = [];

  const flush = () => {
    if (current.length === 0) return;
    const text = current.map((w) => w.punctuatedWord).join(" ").trim();
    if (text) {
      out.push({
        id: `seg_${out.length + 1}`,
        startSec: Number(current[0].start.toFixed(2)),
        endSec: Number(Math.max(current[0].start + 0.35, current[current.length - 1].end).toFixed(2)),
        sourceText: text,
        translatedText: "",
        speaker: current[0].speaker,
      });
    }
    current = [];
  };

  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const prev = current[current.length - 1];
    if (prev) {
      const gap = w.start - prev.end;
      const span = w.end - current[0].start;
      const prevEndsSentence = /[.!?।。！？]$/.test(prev.punctuatedWord);
      const speakerChanged = typeof w.speaker === "number" && typeof prev.speaker === "number" && w.speaker !== prev.speaker;

      if (
        gap >= 0.65 ||
        speakerChanged ||
        (prevEndsSentence && (gap >= 0.2 || span >= 3.2)) ||
        span >= 8.5 ||
        current.length >= 24
      ) {
        flush();
      }
    }
    current.push(w);
  }
  flush();
  return out;
}

/**
 * Cuts the transcript into short spoken phrases at the speaker's own pauses (prosodic alignment).
 * Every phrase keeps the exact start and end of its original words, so the dub can lock to the
 * original every few seconds and keep its pauses where the speaker made them.
 */
export function phrasesFromWords(
  words: DeepgramWord[],
  /** Pauses measured on the voice track. Mixed-language transcripts give back-to-back word times. */
  pauses: { start: number; end: number }[] = [],
): DubSegment[] {
  const PAUSE = 0.3; // a breath between phrases: always a cut
  const SHORT_PAUSE = 0.15; // a quick breath: a cut once the phrase is 3 s long
  const HARD_MAX = 7; // past this, cut at the widest gap nearest the middle
  // Each measured pause belongs to the word boundary nearest its middle.
  const pauseBefore = new Map<DeepgramWord, { start: number; end: number }>();
  for (const p of pauses) {
    if (p.end - p.start < SHORT_PAUSE) continue;
    const mid = (p.start + p.end) / 2;
    let best = -1;
    let bestDist = 0.45;
    for (let k = 1; k < words.length; k += 1) {
      const boundary = (words[k - 1].end + words[k].start) / 2;
      const dist = Math.abs(boundary - mid);
      if (dist < bestDist) {
        bestDist = dist;
        best = k;
      }
    }
    if (best > 0) {
      const had = pauseBefore.get(words[best]);
      if (!had || p.end - p.start > had.end - had.start) pauseBefore.set(words[best], p);
    }
  }
  const gapBefore = (prev: DeepgramWord, w: DeepgramWord) => {
    const p = pauseBefore.get(w);
    return Math.max(w.start - prev.end, p ? p.end - p.start : 0);
  };
  const groups: DeepgramWord[][] = [];
  let cur: DeepgramWord[] = [];
  const flush = () => {
    if (cur.length > 0) groups.push(cur);
    cur = [];
  };
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev) {
      const gap = gapBefore(prev, w);
      const speakerChanged = (w.speaker ?? 0) !== (prev.speaker ?? 0);
      const span = prev.end - cur[0].start;
      // Fast talkers barely pause, so sentence and clause ends anchor the phrases as well.
      const sentenceEnd = /[.!?।]$/.test(prev.punctuatedWord);
      const clauseEnd = /[,;:]$/.test(prev.punctuatedWord);
      if (
        gap >= PAUSE ||
        speakerChanged ||
        (sentenceEnd && span >= 1.5) ||
        (gap >= SHORT_PAUSE && span >= 3) ||
        (clauseEnd && span >= 4)
      ) {
        flush();
      } else if (span >= HARD_MAX) {
        // Too long without a pause: cut at the widest gap, the one nearest the middle on a tie.
        const mid = (cur[0].start + prev.end) / 2;
        let at = 1;
        let best = -Infinity;
        for (let i = 1; i < cur.length; i += 1) {
          const score = gapBefore(cur[i - 1], cur[i]) * 10 - Math.abs(cur[i].start - mid);
          if (score > best) {
            best = score;
            at = i;
          }
        }
        const tail = cur.slice(at);
        cur = cur.slice(0, at);
        flush();
        cur = tail;
      }
    }
    cur.push(w);
  }
  flush();

  // A crumb of a phrase joins its neighbour when they are close and spoken by the same person.
  const merged: DeepgramWord[][] = [];
  for (const g of groups) {
    const last = merged[merged.length - 1];
    const dur = g[g.length - 1].end - g[0].start;
    if (
      last &&
      dur < 1.0 &&
      (g[0].speaker ?? 0) === (last[0].speaker ?? 0) &&
      gapBefore(last[last.length - 1], g[0]) < 0.5 &&
      g[g.length - 1].end - last[0].start <= 7
    ) {
      last.push(...g);
    } else merged.push([...g]);
  }
  // A crumb that could not join the phrase before it joins the one after.
  for (let i = 0; i < merged.length - 1; i += 1) {
    const g = merged[i];
    const next = merged[i + 1];
    if (
      g[g.length - 1].end - g[0].start < 1.0 &&
      (g[0].speaker ?? 0) === (next[0].speaker ?? 0) &&
      gapBefore(g[g.length - 1], next[0]) < 0.5 &&
      next[next.length - 1].end - g[0].start <= 7
    ) {
      merged.splice(i, 2, [...g, ...next]);
      i -= 1;
    }
  }

  // Times snap to the measured pauses: a phrase starts when the voice comes back, not where the
  // transcript stretched the first word into the silence.
  return merged.map((g, i) => {
    const before = pauseBefore.get(g[0]);
    const following = merged[i + 1] ? pauseBefore.get(merged[i + 1][0]) : undefined;
    const first = g[0];
    const last = g[g.length - 1];
    const start = before ? Math.min(Math.max(first.start, before.end), first.end) : first.start;
    const end = following ? Math.max(Math.min(last.end, following.start), last.start + 0.05, start + 0.2) : last.end;
    return {
    id: `seg_${i + 1}`,
    startSec: Number(start.toFixed(2)),
    endSec: Number(end.toFixed(2)),
    sourceText: g.map((w) => w.punctuatedWord).join(" ").trim(),
    translatedText: "",
    speaker: g[0].speaker ?? 0,
    };
  });
}
