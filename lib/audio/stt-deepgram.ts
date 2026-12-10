/**
 * Speech to text through Deepgram (POST /api/audio/stt on the media worker).
 * Moved from the Next.js route so the site can be plain files; the Deepgram key stays on the worker.
 *
 * The upload is probed first (plain audio or video with a sound track, at most 30 minutes), then encoded
 * again here, so Deepgram only ever hears exactly the audio that was measured. That length comes back as
 * `measuredDurationSec`, for billing.
 */
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  mediaTimeoutMs,
  probeMediaFile,
  probeOwnMediaFile,
  runMediaTool,
  safeInputArgs,
  sniffMediaExtension,
} from "@/lib/media/probe";
import { devEndpoint } from "@/lib/security/dev-endpoints";
import { ClientError, badRequest, tooLarge, unavailable, unsupportedMedia } from "@/lib/security/errors";
import { chargeDeepgramAudio } from "@/lib/security/usage-budget";

export type SttResult = {
  status: number;
  body: Record<string, unknown>;
  /** Seconds of audio sent to Deepgram, measured on our own encode (for billing). */
  measuredDurationSec?: number;
};

function reply(body: Record<string, unknown>, init?: { status?: number }): SttResult {
  return { status: init?.status ?? 200, body };
}

export const STT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
/** The longest audio transcribed in one go: 30 minutes. */
export const STT_MAX_DURATION_SEC = 30 * 60;

/** Every Deepgram request gives up after this long. */
const DEEPGRAM_TIMEOUT_MS = 5 * 60_000;
/** The settings field is a few short options; anything bigger is not settings. */
const MAX_SETTINGS_CHARS = 4096;
/** A Deepgram language code: "en", "hi", "pt-BR", "es-419", "zh-Hans". */
const LANGUAGE_CODE = /^[a-z]{2,3}(?:-[a-z0-9]{2,4})?$/i;
/** Our encode for Deepgram: 16 kHz mono MP3. */
const DEEPGRAM_BITRATE_KBPS = 64;

/** Deepgram's API (a local fake in test runs, see lib/security/dev-endpoints.ts). */
const deepgramBase = () => devEndpoint("DEEPGRAM_API_URL", "https://api.deepgram.com");

/** The person who asked left before the answer: nothing more is sent to Deepgram for them. */
export const clientGone = () => new ClientError(499, "CLIENT_GONE", "The request was cancelled.");

type DeepgramWord = {
  word: string;
  punctuated_word?: string;
  start: number;
  end: number;
  speaker?: number;
};

type DeepgramUtterance = {
  start: number;
  end: number;
  speaker?: number;
  transcript: string;
};

type DeepgramResponse = {
  metadata?: {
    duration?: number;
  };
  results?: {
    channels?: Array<{
      detected_language?: string;
      alternatives?: Array<{
        transcript?: string;
        words?: DeepgramWord[];
      }>;
    }>;
    utterances?: DeepgramUtterance[];
  };
};

function buildUtterancesFromWords(words: DeepgramWord[], fallbackTranscript: string, duration: number) {
  if (!words.length) {
    return fallbackTranscript.trim()
      ? [{ start: 0, end: Math.max(1, duration), speaker: 0, transcript: fallbackTranscript.trim() }]
      : [];
  }

  const utterances: Array<{ start: number; end: number; speaker: number; transcript: string }> = [];
  let bucket: DeepgramWord[] = [];
  let currentSpeaker = words[0].speaker ?? 0;

  for (const w of words) {
    const spk = w.speaker ?? 0;
    const prev = bucket[bucket.length - 1];
    const gap = prev ? w.start - prev.end : 0;
    const shouldSplit =
      bucket.length > 0 &&
      (spk !== currentSpeaker || gap > 1.2 || bucket.length >= 16);

    if (shouldSplit) {
      utterances.push({
        start: bucket[0].start,
        end: bucket[bucket.length - 1].end,
        speaker: currentSpeaker,
        transcript: bucket.map((item) => item.punctuated_word ?? item.word).join(" "),
      });
      bucket = [];
      currentSpeaker = spk;
    }

    bucket.push(w);
  }

  if (bucket.length > 0) {
    utterances.push({
      start: bucket[0].start,
      end: bucket[bucket.length - 1].end,
      speaker: currentSpeaker,
      transcript: bucket.map((item) => item.punctuated_word ?? item.word).join(" "),
    });
  }

  return utterances;
}

/**
 * One Deepgram request, aborted after DEEPGRAM_TIMEOUT_MS. The reply is read inside the same time limit,
 * so a reply that stalls halfway can't hold the request open either.
 */
async function callDeepgram(
  audioBuffer: Buffer,
  mimeType: string,
  params: URLSearchParams,
  apiKey: string,
  durationSec: number,
  cancel?: AbortSignal,
): Promise<{ ok: boolean; status: number; text: string }> {
  if (cancel?.aborted) throw clientGone();
  // Every request is billed, the nova-2 retry included: each counts against the daily Deepgram ceiling.
  chargeDeepgramAudio(durationSec);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DEEPGRAM_TIMEOUT_MS);
  const onCancel = () => controller.abort();
  cancel?.addEventListener("abort", onCancel, { once: true });
  try {
    const res = await fetch(`${deepgramBase()}/v1/listen?${params.toString()}`, {
      method: "POST",
      headers: {
        Authorization: `Token ${apiKey}`,
        "Content-Type": mimeType || "audio/mpeg",
      },
      body: new Uint8Array(audioBuffer),
      signal: controller.signal,
      cache: "no-store",
    });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } catch (err) {
    if (cancel?.aborted) throw clientGone();
    if (controller.signal.aborted) {
      console.warn("[stt] Deepgram did not answer in time.");
      throw unavailable("Transcription took too long. Please try again.", "STT_TIMEOUT");
    }
    console.warn(`[stt] Deepgram request failed: ${err instanceof Error ? err.message : String(err)}`);
    throw unavailable("Transcription isn't available right now. Please try again.", "STT_UNAVAILABLE");
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener("abort", onCancel);
  }
}

/** The settings field as a plain object; anything else counts as no settings. */
function readSettings(raw: FormDataEntryValue | null): Record<string, unknown> {
  if (typeof raw !== "string" || !raw.trim()) return {};
  if (raw.length > MAX_SETTINGS_CHARS) throw badRequest("The transcription settings are invalid.", "BAD_SETTINGS");
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/**
 * Probes the upload and encodes its sound as 16 kHz mono MP3. Returns the encode and its measured length.
 * Throws a ClientError for anything that is not audio (or video with sound) or is longer than 30 minutes.
 */
async function prepareSttAudio(upload: Buffer): Promise<{ payload: Buffer; durationSec: number }> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-stt-"));
  try {
    // The temp name comes from the bytes, never from the upload's file name.
    const inPath = path.join(dir, `upload.${sniffMediaExtension(upload)}`);
    const outPath = path.join(dir, "speech.mp3");
    await fsp.writeFile(inPath, upload);

    const probe = await probeMediaFile(inPath, { kinds: ["audio", "video"], maxDurationSec: STT_MAX_DURATION_SEC });
    if (!probe.hasAudio) throw unsupportedMedia("This file has no audio track.");

    // Never more than the limit, even when the file's header understates its length.
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...safeInputArgs(inPath, probe),
        "-vn",
        "-sn",
        "-dn",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-t",
        String(STT_MAX_DURATION_SEC),
        "-c:a",
        "libmp3lame",
        "-b:a",
        `${DEEPGRAM_BITRATE_KBPS}k`,
        "-fs",
        String(Math.ceil((STT_MAX_DURATION_SEC * DEEPGRAM_BITRATE_KBPS * 1000) / 8) + 1024 * 1024),
        outPath,
      ],
      { timeoutMs: mediaTimeoutMs(probe.durationSec) },
    );

    // The length that counts is that of what Deepgram will hear: our own encode, measured again.
    const encoded = await probeOwnMediaFile(outPath, { kinds: ["audio"] });
    const durationSec = encoded.durationSec;
    if (durationSec >= STT_MAX_DURATION_SEC - 0.5) {
      throw tooLarge("This file is longer than 30 minutes.", { maxDurationSec: STT_MAX_DURATION_SEC });
    }
    return { payload: await fsp.readFile(outPath), durationSec };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Transcribes the form's `file` with its `settings` (JSON: language, model, speakers, punctuation).
 * Problems the caller can fix are thrown as ClientError; a Deepgram outage as a 503 ClientError.
 * `opts.onMeasured` gets the measured length (seconds) before anything goes to Deepgram and is awaited
 * (the worker reserves the run's credits there); throw to refuse. `opts.signal` stops the work when the
 * person who asked goes away (499 CLIENT_GONE).
 */
export async function transcribeSpeechForm(
  form: FormData,
  opts: { onMeasured?: (durationSec: number) => void | Promise<void>; signal?: AbortSignal } = {},
): Promise<SttResult> {
  const apiKey = process.env.DEEPGRAM_API_KEY?.trim();
  if (!apiKey) {
    console.error("[stt] DEEPGRAM_API_KEY is not set: speech to text is off.");
    throw unavailable("Speech to text isn't available right now.", "STT_UNAVAILABLE");
  }

  const file = form.get("file");
  if (!(file instanceof File)) {
    throw badRequest("Please attach an audio file.", "NO_FILE");
  }
  if (file.size === 0) {
    throw badRequest("The uploaded audio file is empty.", "EMPTY_FILE");
  }
  if (file.size > STT_MAX_UPLOAD_BYTES) {
    throw tooLarge("Audio files can be up to 50 MB.", { maxBytes: STT_MAX_UPLOAD_BYTES });
  }

  const settings = readSettings(form.get("settings"));
  const rawLanguage = typeof settings.language === "string" ? settings.language.trim() : "";
  const language = rawLanguage && rawLanguage.toLowerCase() !== "auto" ? rawLanguage : "auto";
  if (language !== "auto" && !LANGUAGE_CODE.test(language)) {
    throw badRequest("That language isn't supported.", "BAD_LANGUAGE");
  }
  const modelTier = typeof settings.model === "string" ? settings.model : "balanced";
  const speakers = settings.speakers !== false;
  const punctuation = settings.punctuation !== false;

  const preferredModel = modelTier === "precise" ? "nova-3" : "nova-2";

  const buildParams = (dgModel: string) => {
    const p = new URLSearchParams({
      model: dgModel,
      smart_format: "true",
      punctuate: punctuation ? "true" : "false",
      diarize: speakers ? "true" : "false",
      utterances: "true",
    });

    if (language === "auto") {
      p.set("detect_language", "true");
    } else {
      p.set("language", language);
    }
    return p;
  };

  const prepared = await prepareSttAudio(Buffer.from(await file.arrayBuffer()));
  const mimeType = "audio/mpeg";
  if (opts.signal?.aborted) throw clientGone();
  await opts.onMeasured?.(prepared.durationSec);

  let dgRes = await callDeepgram(
    prepared.payload,
    mimeType,
    buildParams(preferredModel),
    apiKey,
    prepared.durationSec,
    opts.signal,
  );

  // Fallback to nova-2 if nova-3 does not support the requested language/options
  if (!dgRes.ok && preferredModel !== "nova-2" && dgRes.status === 400) {
    dgRes = await callDeepgram(prepared.payload, mimeType, buildParams("nova-2"), apiKey, prepared.durationSec, opts.signal);
  }

  if (!dgRes.ok) {
    // Deepgram's own words stay in the server log.
    console.warn(`[stt] Deepgram answered ${dgRes.status}: ${dgRes.text.slice(0, 300)}`);
    if (dgRes.status === 400) {
      throw badRequest("This audio couldn't be transcribed with these settings.", "STT_REJECTED");
    }
    if (dgRes.status === 429 || dgRes.status >= 500) {
      throw unavailable("Transcription is busy right now. Please try again in a minute.", "STT_UNAVAILABLE");
    }
    throw new Error(`Deepgram answered ${dgRes.status}.`);
  }

  let data: DeepgramResponse;
  try {
    data = JSON.parse(dgRes.text) as DeepgramResponse;
  } catch {
    throw new Error("Deepgram sent a reply that is not JSON.");
  }
  const channel = data.results?.channels?.[0];
  const alternative = channel?.alternatives?.[0];
  const transcript = (alternative?.transcript ?? "").trim();
  const reportedDuration = data.metadata?.duration;
  const duration =
    typeof reportedDuration === "number" && Number.isFinite(reportedDuration) && reportedDuration > 0
      ? reportedDuration
      : prepared.durationSec;
  const detectedLanguage = channel?.detected_language ?? (language !== "auto" ? language : null);

  const rawUtterances = Array.isArray(data.results?.utterances) ? data.results.utterances : [];
  const utterances =
    rawUtterances.length > 0
      ? rawUtterances
          .filter((u) => typeof u.transcript === "string" && u.transcript.trim().length > 0)
          .map((u) => ({
            start: u.start,
            end: u.end,
            speaker: u.speaker ?? 0,
            transcript: u.transcript.trim(),
          }))
      : buildUtterancesFromWords(Array.isArray(alternative?.words) ? alternative.words : [], transcript, duration);

  return {
    ...reply({
      detectedLanguage,
      duration,
      transcript,
      utterances,
    }),
    measuredDurationSec: Number(prepared.durationSec.toFixed(3)),
  };
}
