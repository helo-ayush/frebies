/**
 * What each paid tool costs, in credits.
 *
 * Pure TypeScript with no platform APIs. The HF worker calls these with inputs it measured itself
 * (decoded image size, ffprobe duration, trimmed text length), never with numbers sent by a browser, and
 * passes PRICE_VERSION to the ledger with every hold so a charge can always be traced to its price table.
 * Bump PRICE_VERSION whenever a number in this file changes.
 *
 * Every function throws on NaN, Infinity, negative or otherwise invalid input instead of returning a price,
 * so a measuring bug can never turn into a cheap (or free) run.
 */

/** 2: line re-voices are priced by the characters they voice (free re-voices up to 1,000 characters). */
export const PRICE_VERSION = 2;

export type UpscaleMode = "fast" | "best";

export type PricedTool = "upscale" | "vocal" | "tts" | "stt" | "dub-script" | "dub" | "dub-revoice";

/**
 * Upscale tiers by output pixels. "4.2 MP" covers 2048 x 2048, "2.1 MP" covers 1920 x 1080 and "8.3 MP"
 * covers 3840 x 2160. "16.7 MP" is the usual name for 4096 x 4096 (16,777,216 px), so that tier ends there.
 */
const UPSCALE_TIERS: Readonly<Record<UpscaleMode, ReadonlyArray<{ maxPixels: number; credits: number }>>> = {
  fast: [
    { maxPixels: 4_200_000, credits: 2 },
    { maxPixels: 16_777_216, credits: 3 },
    { maxPixels: Number.POSITIVE_INFINITY, credits: 4 },
  ],
  best: [
    { maxPixels: 2_100_000, credits: 4 },
    { maxPixels: 8_300_000, credits: 6 },
    { maxPixels: Number.POSITIVE_INFINITY, credits: 9 },
  ],
};

const PER_MINUTE = {
  vocal: 2,
  stt: 2,
  dubScript: 2,
  dub: 6,
} as const;

const TTS_CHARS_PER_CREDIT = 500;
const TTS_CUSTOM_VOICE_EXTRA = 2;
const DUB_FREE_REVISIONS = 3;
const DUB_REVISION_COST = 1;
/** New text one free re-voice may voice; text beyond it pays the Text to Speech rate. */
export const DUB_REVOICE_FREE_CHARS = 1_000;

function finiteNumber(value: unknown, name: string): number {
  if (typeof value !== "number" || Number.isNaN(value) || !Number.isFinite(value)) {
    throw new TypeError(`${name} must be a finite number`);
  }
  if (value < 0) throw new RangeError(`${name} must not be negative`);
  return value;
}

function wholeNumber(value: unknown, name: string, min: number): number {
  const n = finiteNumber(value, name);
  if (!Number.isInteger(n)) throw new RangeError(`${name} must be a whole number`);
  if (n < min) throw new RangeError(`${name} must be at least ${min}`);
  return n;
}

function bool(value: unknown, name: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`${name} must be true or false`);
  return value;
}

/**
 * Minutes started by a duration: 0-60 s is 1, 60.001 s is 2. The duration is rounded to whole milliseconds
 * first so floating-point noise (120.00000000001 s) does not start an extra minute.
 */
export function startedMinutes(durationSec: number): number {
  const sec = finiteNumber(durationSec, "durationSec");
  const ms = Math.round(sec * 1000);
  return Math.max(1, Math.ceil(ms / 60_000));
}

/** Image Upscaler: fast 2/3/4 and best 4/6/9 credits by output megapixels. */
export function upscaleCost(input: { mode: UpscaleMode; outWidth: number; outHeight: number }): number {
  if (!input || typeof input !== "object") throw new TypeError("upscaleCost needs { mode, outWidth, outHeight }");
  const tiers = input.mode === "fast" || input.mode === "best" ? UPSCALE_TIERS[input.mode] : undefined;
  if (!tiers) throw new RangeError('mode must be "fast" or "best"');
  const width = wholeNumber(input.outWidth, "outWidth", 1);
  const height = wholeNumber(input.outHeight, "outHeight", 1);
  const pixels = width * height;
  for (const tier of tiers) if (pixels <= tier.maxPixels) return tier.credits;
  throw new RangeError("no upscale tier matched");
}

/** Vocal Remover: 2 credits per started minute, minimum 2. */
export function vocalCost(input: { durationSec: number }): number {
  if (!input || typeof input !== "object") throw new TypeError("vocalCost needs { durationSec }");
  return PER_MINUTE.vocal * startedMinutes(input.durationSec);
}

/** Text to Speech: 1 credit per started 500 characters (minimum 1), plus 2 when a cloned voice is used. */
export function ttsCost(input: { characters: number; customVoice: boolean }): number {
  if (!input || typeof input !== "object") throw new TypeError("ttsCost needs { characters, customVoice }");
  const characters = wholeNumber(input.characters, "characters", 0);
  const customVoice = bool(input.customVoice, "customVoice");
  const base = Math.max(1, Math.ceil(characters / TTS_CHARS_PER_CREDIT));
  return base + (customVoice ? TTS_CUSTOM_VOICE_EXTRA : 0);
}

/** Speech to Text: 2 credits per started minute, minimum 2. */
export function sttCost(input: { durationSec: number }): number {
  if (!input || typeof input !== "object") throw new TypeError("sttCost needs { durationSec }");
  return PER_MINUTE.stt * startedMinutes(input.durationSec);
}

/** Video Dubbing, transcribe-and-translate step: 2 credits per started minute, minimum 2. */
export function dubScriptCost(input: { durationSec: number }): number {
  if (!input || typeof input !== "object") throw new TypeError("dubScriptCost needs { durationSec }");
  return PER_MINUTE.dubScript * startedMinutes(input.durationSec);
}

/** Video Dubbing: 6 credits per started minute per target language. */
export function dubCost(input: { durationSec: number; languages: number }): number {
  if (!input || typeof input !== "object") throw new TypeError("dubCost needs { durationSec, languages }");
  const languages = wholeNumber(input.languages, "languages", 1);
  return PER_MINUTE.dub * startedMinutes(input.durationSec) * languages;
}

/**
 * Video Dubbing line re-voice, priced by `characters`: the new text it voices (every changed line). Revisions
 * 0, 1 and 2 of a job (`revisionIndex` is 0-based) are free up to DUB_REVOICE_FREE_CHARS characters and pay
 * 1 credit per started 500 characters above that; every later revision pays 1 credit per started 500
 * characters, at least 1. Without `characters` it gives that revision's smallest price (an estimate made
 * before the text is known); the worker always passes them.
 */
export function dubRevoiceCost(input: { revisionIndex: number; characters?: number }): number {
  if (!input || typeof input !== "object") throw new TypeError("dubRevoiceCost needs { revisionIndex, characters }");
  const index = wholeNumber(input.revisionIndex, "revisionIndex", 0);
  const characters = input.characters === undefined ? 0 : wholeNumber(input.characters, "characters", 0);
  if (index < DUB_FREE_REVISIONS) {
    return Math.ceil(Math.max(0, characters - DUB_REVOICE_FREE_CHARS) / TTS_CHARS_PER_CREDIT);
  }
  return Math.max(DUB_REVISION_COST, Math.ceil(characters / TTS_CHARS_PER_CREDIT));
}

/** "1 credit", "2 credits", "0 credits". */
export function describeCredits(credits: number): string {
  const n = wholeNumber(credits, "credits", 0);
  return `${n} ${n === 1 ? "credit" : "credits"}`;
}

/** "2 credits per minute". */
export function describePerMinute(credits: number): string {
  return `${describeCredits(credits)} per minute`;
}

export interface PriceLine {
  readonly tool: PricedTool;
  readonly name: string;
  readonly summary: string;
}

/** The whole price table as short lines for the UI and the public catalog. */
export const PRICE_TABLE: readonly PriceLine[] = Object.freeze([
  {
    tool: "upscale",
    name: "Image Upscaler",
    summary:
      `Fast: ${describeCredits(2)} up to 4.2 MP output, 3 up to 16.7 MP, 4 above. ` +
      `Best detail: ${describeCredits(4)} up to 2.1 MP, 6 up to 8.3 MP, 9 above.`,
  },
  { tool: "vocal", name: "Vocal Remover", summary: `${describePerMinute(PER_MINUTE.vocal)} (minimum ${describeCredits(2)})` },
  {
    tool: "tts",
    name: "Text to Speech",
    summary: `${describeCredits(1)} per 500 characters (minimum ${describeCredits(1)}), plus ${describeCredits(TTS_CUSTOM_VOICE_EXTRA)} with a cloned voice`,
  },
  { tool: "stt", name: "Speech to Text", summary: `${describePerMinute(PER_MINUTE.stt)} (minimum ${describeCredits(2)})` },
  {
    tool: "dub-script",
    name: "Video Dubbing: transcript and translation",
    summary: `${describePerMinute(PER_MINUTE.dubScript)} (minimum ${describeCredits(2)})`,
  },
  { tool: "dub", name: "Video Dubbing", summary: `${describePerMinute(PER_MINUTE.dub)} per language` },
  {
    tool: "dub-revoice",
    name: "Video Dubbing: line re-voice",
    summary:
      `First ${DUB_FREE_REVISIONS} revisions of a job free for up to 1,000 characters each, ` +
      `then ${describeCredits(1)} per 500 characters (minimum ${describeCredits(DUB_REVISION_COST)})`,
  },
]);
