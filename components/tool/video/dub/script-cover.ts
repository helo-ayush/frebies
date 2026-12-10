/**
 * What "Translate again" costs, worked out the way the media worker charges it (hf-worker/server.ts, the
 * translate route): translating a script again is part of the script step, so it is free for the lines a paid
 * script step gave this account in the last day (a transcript, or the lines of a translate that paid), and
 * still free when the new or changed lines are a small edit. Otherwise it pays the script step for those new
 * lines. The page only knows what this tab paid for, so the answer is an estimate ("≈"); the worker decides.
 */
import { dubScriptCost } from "@/lib/billing/prices";
import { MAX_DUB_SCRIPT_CHARS_PER_MIN, type DubSegment } from "@/lib/video/dub-types";

export const SCRIPT_COVER_MS = 24 * 60 * 60_000;
const SCRIPT_EDIT_FREE_CHARS = 300;
const SCRIPT_EDIT_FREE_SHARE = 0.15;
const SCRIPT_EDIT_MAX_CHARS = 2_000;

/** Covered script lines: the line as the worker compares it -> when it was paid for (ms). */
export type CoveredLines = ReadonlyMap<string, number>;

/** A line as the worker compares it: trimmed, at most 1,000 characters, spaces folded, lower case. */
export function scriptLineKey(text: string): string {
  return text.trim().slice(0, 1000).replace(/\s+/g, " ").toLowerCase();
}

/** `covered` with `texts` added as paid for at `now`. */
export function withCoveredLines(covered: CoveredLines, texts: readonly string[], now = Date.now()): Map<string, number> {
  const next = new Map(covered);
  for (const text of texts) if (text.trim()) next.set(scriptLineKey(text), now);
  return next;
}

/** How long lines count as: their own lengths added up, or their text at the script rate, whichever is longer. */
export function scriptSeconds(lines: readonly Pick<DubSegment, "startSec" | "endSec" | "sourceText">[]): number {
  const spokenSec = lines.reduce((n, s) => n + Math.max(0, s.endSec - s.startSec), 0);
  const chars = lines.reduce((n, s) => n + s.sourceText.length, 0);
  return Math.max(1, spokenSec, (chars / MAX_DUB_SCRIPT_CHARS_PER_MIN) * 60);
}

function editAllowance(coveredChars: number): number {
  if (coveredChars <= 0) return 0;
  return Math.min(SCRIPT_EDIT_MAX_CHARS, Math.max(SCRIPT_EDIT_FREE_CHARS, Math.floor(coveredChars * SCRIPT_EDIT_FREE_SHARE)));
}

/** What translating `segments` again costs: 0 when it is free. */
export function translateCost(
  segments: readonly Pick<DubSegment, "startSec" | "endSec" | "sourceText">[],
  covered: CoveredLines,
  now = Date.now(),
): number {
  const lines = segments.filter((s) => s.sourceText.trim().length > 0);
  if (lines.length === 0) return 0;
  const fresh = lines.filter((s) => {
    const at = covered.get(scriptLineKey(s.sourceText));
    return at === undefined || now - at >= SCRIPT_COVER_MS;
  });
  const freshChars = fresh.reduce((n, s) => n + s.sourceText.length, 0);
  const coveredChars = lines.reduce((n, s) => n + s.sourceText.length, 0) - freshChars;
  if (fresh.length === 0 || freshChars <= editAllowance(coveredChars)) return 0;
  return dubScriptCost({ durationSec: scriptSeconds(fresh) });
}
