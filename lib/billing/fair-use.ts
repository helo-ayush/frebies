/**
 * Fair-use ceilings: the most one account can run of each paid tool per day, whatever its credits. They stop
 * one account from taking a shared GPU or service for itself; credits pay for the runs inside them.
 *
 * Pure TypeScript with no platform APIs, so the site can list the same numbers the worker enforces
 * (lib/security/usage-budget.ts reads them from here).
 */

/** Seconds of audio per account and day ("tts": characters), counted over the last 24 hours. */
export const FAIR_USE_DAILY = {
  /** Speech to Text. */
  stt: 3 * 60 * 60,
  /** Video Dubbing, script step (transcription). */
  transcribe: 4 * 60 * 60,
  /** Video Dubbing: length times languages (a 2-hour video into 8 languages counts 16 hours). */
  dub: 16 * 60 * 60,
  /** Vocal Remover. */
  vocal: 3 * 60 * 60,
  /** Text to Speech, in characters. */
  tts: 100_000,
} as const;

export type FairUseKind = keyof typeof FAIR_USE_DAILY;

/** Paid runs one account can start per tool and day (retries and failed runs included). */
export const FAIR_USE_RUNS_PER_DAY = 200;

/** The ceilings in words, for the pricing page and the Terms. */
export const FAIR_USE_LINES: ReadonlyArray<{ readonly kind: FairUseKind; readonly name: string; readonly limit: string }> =
  Object.freeze([
    { kind: "stt", name: "Speech to Text", limit: "3 hours of audio a day" },
    { kind: "vocal", name: "Vocal Remover", limit: "3 hours of audio a day" },
    { kind: "tts", name: "Text to Speech", limit: "100,000 characters a day" },
    { kind: "transcribe", name: "Video Dubbing scripts", limit: "4 hours of audio a day" },
    { kind: "dub", name: "Video Dubbing", limit: "16 hours a day (length times languages)" },
  ]);

/** "in about 5 hours", "in about 40 minutes", "in a few seconds": when a ceiling or limit lets the person go on. */
export function describeWait(retryAfterSec: number): string {
  const sec = Number.isFinite(retryAfterSec) ? Math.max(0, Math.ceil(retryAfterSec)) : 0;
  if (sec < 45) return "in a few seconds";
  if (sec < 90 * 60) {
    const min = Math.max(1, Math.round(sec / 60));
    return `in about ${min} ${min === 1 ? "minute" : "minutes"}`;
  }
  const hours = Math.max(2, Math.round(sec / 3600));
  return `in about ${hours} hours`;
}
