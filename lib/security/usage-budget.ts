/**
 * Daily allowances in what the work really costs: seconds of audio, or characters of text to speech.
 * The request counts in hf-worker/server.ts cap how often a tool is started; these cap how much work it
 * does, per owner and, for Deepgram (billed per minute of audio), for everyone together.
 *
 * Kept in memory like the other limits (lib/security/rate-limit.ts). A restart forgets them, which only
 * ever makes them more forgiving. Runs are paid for in ledger credits (lib/billing/worker-billing.ts); these
 * stay on top of that as abuse ceilings, checked before a hold is reserved and taken once it exists.
 */
import { FAIR_USE_DAILY, describeWait, type FairUseKind } from "@/lib/billing/fair-use";
import { rateLimited, unavailable } from "@/lib/security/errors";
import { TokenBucketLimiter } from "@/lib/security/rate-limit";

export type UsageKind = FairUseKind;

const DAY_MS = 24 * 60 * 60_000;
const HOUR_SEC = 60 * 60;

/**
 * Per owner and day: seconds of audio (characters for "tts"), from lib/billing/fair-use.ts so the site lists
 * the same numbers. Each is well above one run at the tool's own limit, so a single run always fits: a dub
 * of 2 hours into 8 languages counts 16 hours.
 */
const DAILY_ALLOWANCE: Record<UsageKind, number> = FAIR_USE_DAILY;

const allowances = new Map<UsageKind, TokenBucketLimiter>();

function limiterFor(kind: UsageKind): TokenBucketLimiter {
  let limiter = allowances.get(kind);
  if (!limiter) {
    limiter = new TokenBucketLimiter(DAILY_ALLOWANCE[kind], DAY_MS);
    allowances.set(kind, limiter);
  }
  return limiter;
}

function cleanAmount(amount: number): number {
  return Number.isFinite(amount) && amount > 0 ? Math.ceil(amount) : 0;
}

/** 429 DAILY_LIMIT, saying when the tool can be used again (the wait is in `retryAfterSec` too). */
export const dailyLimitReached = (retryAfterSec: number) =>
  rateLimited(
    `You've reached today's fair-use limit for this tool. You can use it again ${describeWait(retryAfterSec)}.`,
    retryAfterSec,
    "DAILY_LIMIT",
  );

/** Throws 429 DAILY_LIMIT when the owner has less than `amount` left today. Takes nothing. */
export function assertUsageLeft(ownerId: string, kind: UsageKind, amount: number): void {
  const cost = cleanAmount(amount);
  if (cost === 0) return;
  const left = limiterFor(kind).check(ownerId, cost);
  if (!left.ok) throw dailyLimitReached(left.retryAfterSec);
}

/** Takes `amount` from the owner's allowance, or throws 429 DAILY_LIMIT and takes nothing. */
export function chargeUsage(ownerId: string, kind: UsageKind, amount: number): void {
  const cost = cleanAmount(amount);
  if (cost === 0) return;
  const taken = limiterFor(kind).take(ownerId, cost);
  if (!taken.ok) throw dailyLimitReached(taken.retryAfterSec);
}

/** Hours of audio sent to Deepgram per day, for every tool and owner together (DEEPGRAM_DAILY_AUDIO_HOURS). */
function deepgramDailySeconds(): number {
  const hours = Number.parseFloat(process.env.DEEPGRAM_DAILY_AUDIO_HOURS ?? "");
  return Math.round((Number.isFinite(hours) && hours > 0 ? hours : 24) * HOUR_SEC);
}

let deepgramBudget: TokenBucketLimiter | null = null;

/**
 * Counts one Deepgram request of `seconds` of audio against the shared daily ceiling, or throws 503 and
 * sends nothing. Every request counts, retries and second passes included, since each one is billed.
 */
export function chargeDeepgramAudio(seconds: number): void {
  const cost = cleanAmount(seconds);
  if (cost === 0) return;
  if (!deepgramBudget) deepgramBudget = new TokenBucketLimiter(deepgramDailySeconds(), DAY_MS);
  const taken = deepgramBudget.take("all", Math.min(cost, deepgramBudget.capacity));
  if (!taken.ok) {
    console.warn(`[usage] Deepgram daily ceiling reached; refusing ${cost} s of audio`);
    throw unavailable("Transcription has reached today's limit. Please try again later.", "DAILY_LIMIT");
  }
}
