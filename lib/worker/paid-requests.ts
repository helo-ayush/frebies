"use client";

import { newIdempotencyKey, withIdempotencyKey, withMaxCredits } from "./client";

/**
 * Every request that starts paid work on the media worker, built in one place so each one carries:
 * - an Idempotency-Key (one per click: a request sent twice still starts one run);
 * - X-Max-Credits, the price the page showed for it (0 when it showed the run as free). The worker never
 *   charges more: when its own price is higher it answers 409 PRICE_CHANGED before holding anything, and the
 *   page asks again with the new price (lib/worker/errors.ts priceChange);
 * - for runs that copy a voice, `voiceConsent: true` once the person ticked the consent box.
 *
 * Send one with `apiFetch(request.path, request.init)`.
 */

export type PaidRequest = { path: string; init: RequestInit };

export type PaidOptions = {
  /** The price the page showed for this run, in whole credits; 0 for a run shown as free. */
  maxCredits: number;
  /** One per click. Made here when not given. */
  idempotencyKey?: string;
  signal?: AbortSignal;
};

/** A ceiling the worker accepts: a whole number of credits, never negative. Anything else means "free". */
export function ceilingValue(credits: number): number {
  return Number.isFinite(credits) && credits > 0 ? Math.ceil(credits) : 0;
}

function paid(path: string, init: RequestInit, opts: PaidOptions): PaidRequest {
  const base: RequestInit = { method: "POST", ...init, ...(opts.signal ? { signal: opts.signal } : {}) };
  return {
    path,
    init: withMaxCredits(withIdempotencyKey(base, opts.idempotencyKey ?? newIdempotencyKey()), ceilingValue(opts.maxCredits)),
  };
}

function json(body: unknown): RequestInit {
  return { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

const id = (value: string) => encodeURIComponent(value);

/* ---------------------------------------------------------------- Image Upscaler */

export function upscaleJobRequest(
  input: { file: File | Blob; fileName?: string; width: number; height: number; settings: unknown },
  opts: PaidOptions,
): PaidRequest {
  const form = new FormData();
  if (input.fileName) form.append("file", input.file, input.fileName);
  else form.append("file", input.file);
  form.append("originalWidth", String(input.width || 0));
  form.append("originalHeight", String(input.height || 0));
  form.append("settings", JSON.stringify(input.settings));
  return paid("/api/image/upscale/jobs", { body: form }, opts);
}

/** Runs a finished or failed upscale again, as a new job. */
export function upscaleRetryRequest(jobId: string, opts: PaidOptions): PaidRequest {
  return paid(`/api/image/upscale/jobs/${id(jobId)}`, {}, opts);
}

/* ---------------------------------------------------------------- Vocal Remover */

export function vocalJobRequest(input: { file: File | Blob; fileName?: string; settings: unknown }, opts: PaidOptions): PaidRequest {
  const form = new FormData();
  if (input.fileName) form.append("file", input.file, input.fileName);
  else form.append("file", input.file);
  form.append("settings", JSON.stringify(input.settings));
  return paid("/api/audio/vocal/jobs", { body: form }, opts);
}

export function vocalRetryRequest(jobId: string, opts: PaidOptions): PaidRequest {
  return paid(`/api/audio/vocal/jobs/${id(jobId)}`, {}, opts);
}

/* ---------------------------------------------------------------- Text to Speech */

/** A voice copied from a clip (a cloned voice). */
export type CopiedVoice = { name: string; audioBase64: string; text?: string };

export type TtsJobBody = {
  text: string;
  voice: string;
  language: string;
  style: string;
  speed: number;
  pitch: number;
  format: string;
  bitrate: number;
  metadata: boolean;
  paragraphPauses: boolean;
  emphasizeNumbers: boolean;
  temperature: number;
  topP: number;
  preferredStudio?: string | null;
  customVoice: CopiedVoice | null;
};

/**
 * A new voiceover. With a copied voice (`customVoice`) the body says `voiceConsent: true` once the person ticked
 * the box; without the tick it carries no consent and the worker refuses it (400 VOICE_CONSENT_REQUIRED).
 */
export function ttsJobRequest(body: TtsJobBody, consent: { voiceConsent: boolean }, opts: PaidOptions): PaidRequest {
  const payload: Record<string, unknown> = { ...body };
  if (consent.voiceConsent) payload.voiceConsent = true;
  return paid("/api/audio/tts/jobs", json(payload), opts);
}

/** Tries a voiceover again with its own script and voice; the worker keeps the consent the first run had. */
export function ttsRetryRequest(jobId: string, opts: PaidOptions): PaidRequest {
  return paid(`/api/audio/tts/jobs/${id(jobId)}`, {}, opts);
}

/* ---------------------------------------------------------------- Speech to Text */

export function sttRequest(input: { file: File | Blob; fileName?: string; settings: unknown }, opts: PaidOptions): PaidRequest {
  const form = new FormData();
  if (input.fileName) form.append("file", input.file, input.fileName);
  else form.append("file", input.file);
  form.append("settings", JSON.stringify(input.settings));
  return paid("/api/audio/stt", { body: form }, opts);
}

/* ---------------------------------------------------------------- Video Dubbing */

/** One part ("trip") of a file's audio for the script step: transcribed and translated, paid by its length. */
export function dubTranscribeRequest(
  input: {
    audio: Blob;
    fileName: string;
    sourceLanguage: string;
    targetLanguage: string;
    tone: string;
    tripOffsetSec: number;
    skipVad: boolean;
  },
  opts: PaidOptions,
): PaidRequest {
  const form = new FormData();
  form.append("audio", input.audio, input.fileName);
  form.append("sourceLanguage", input.sourceLanguage);
  form.append("targetLanguage", input.targetLanguage);
  form.append("tone", input.tone);
  form.append("autoTranslate", "true");
  form.append("tripOffsetSec", String(input.tripOffsetSec));
  form.append("skipVad", input.skipVad ? "true" : "false");
  return paid("/api/video/dub/transcribe", { body: form }, opts);
}

/** Translates a script again: free for lines a paid script step gave, else the script step for the new lines. */
export function dubTranslateRequest(
  input: { segments: unknown[]; sourceLanguage: string; targetLanguage: string; tone: string },
  opts: PaidOptions,
): PaidRequest {
  return paid("/api/video/dub/translate", json(input), opts);
}

/** What one speaker of a dub sounds like, as the worker reads it. */
export type DubSpeakerVoice = {
  speaker: number;
  source: "auto" | "studio" | "custom";
  voiceId?: string;
  audioBase64?: string;
  text?: string;
  name?: string;
};

/**
 * Whether a dub's settings copy anyone's voice, by the worker's rule: cloning mode, an uploaded or saved voice
 * clip, or a speaker whose voice comes from the file or a sample rather than a studio voice.
 */
export function dubPayloadCopiesVoice(payload: {
  voiceMode?: string;
  customVoice?: unknown;
  speakerVoices?: readonly DubSpeakerVoice[] | null;
}): boolean {
  if (payload.voiceMode === "clone") return true;
  if (payload.customVoice) return true;
  return (payload.speakerVoices ?? []).some((voice) => voice.source !== "studio");
}

/**
 * A dub run (one or more languages). The settings go as JSON in the "payload" field, with `voiceConsent: true`
 * when a voice is copied and the person ticked the box; the file's audio goes along as "sourceAudio".
 */
export function dubJobRequest(
  input: { payload: Record<string, unknown>; audio?: { blob: Blob; fileName: string } | null },
  consent: { voiceConsent: boolean },
  opts: PaidOptions,
): PaidRequest {
  const payload: Record<string, unknown> = { ...input.payload };
  if (consent.voiceConsent) payload.voiceConsent = true;
  if (input.audio) {
    const form = new FormData();
    form.append("payload", JSON.stringify(payload));
    form.append("sourceAudio", input.audio.blob, input.audio.fileName);
    return paid("/api/video/dub/jobs", { body: form }, opts);
  }
  return paid("/api/video/dub/jobs", json(payload), opts);
}

/** Voices changed lines of a finished dub again, in the voices the dub already has (no new consent). */
export function dubRevoiceRequest(
  jobId: string,
  edits: { id: string; translatedText: string }[],
  opts: PaidOptions,
): PaidRequest {
  return paid(`/api/video/dub/jobs/${id(jobId)}/lines`, json({ edits }), opts);
}
