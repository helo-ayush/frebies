import { buildWav, parseWav } from "@/lib/audio/wav-utils";
import type { DubSegment } from "./dub-types";

/**
 * Voicing several phrases in one take keeps one performance: the same pace, timbre and mood run
 * through them, where voicing every 2-5 s phrase alone restarts the voice each time. The take is then
 * cut at its own pauses so every phrase still lands on its original start.
 */

const MAX_GROUP_PHRASES = 3;
const MAX_GROUP_SEC = 14;
/** A take may grow past the limits above only to finish a sentence, and never past these. */
const HARD_GROUP_PHRASES = 6;
const HARD_GROUP_SEC = 24;
const MAX_JOIN_GAP_SEC = 1.0;
/** Allow speaker emotion/mood cues to shift naturally phrase by phrase without locking across 20s windows. */
const MIN_MOOD_HOLD_SEC = 0;

/** Sounds and delivery cues that belong to one spot in a line; every other bracket tag is a mood. */
const EVENT_TAGS = /^(laughs?|laughing|chuckles?|giggles?|sighs?|gasps?|whispers?|whispering|clears throat|breath|inhales?|exhales?|crying|sobs?|sobbing|shouting|shouts?|screams?|screaming|pause|coughs?|sniffs?)$/i;

/** True when a line's spoken text closes a sentence. */
export function endsSentence(line: string): boolean {
  const text = line.replace(/\[[^\]]*\]|<[^>]*>/g, " ").trim();
  // A trailing ellipsis is a trailing-off, often a sentence carried on to the next line: not an end.
  if (/(\.\.\.|…)["')\]]*$/.test(text)) return false;
  return /[.!?।]["')\]]*$/.test(text);
}

/** True when a line carries on the sentence before it (starts in lower case or with an ellipsis). */
export function continuesSentence(line: string): boolean {
  const text = line.replace(/\[[^\]]*\]|<[^>]*>/g, " ").trim();
  return /^(\.\.\.|…)/.test(text) || /^\p{Ll}/u.test(text);
}

/** True when a line's spoken text ends at a clause or sentence break, where a take may be cut. */
export function endsClause(line: string): boolean {
  return /[.!?,;:…।\-—]["')\]]*$/.test(line.replace(/\[[^\]]*\]|<[^>]*>/g, " ").trim());
}

/**
 * Groups of consecutive phrases (indices) voiced in one take: same speaker, close together, short.
 * A take only ends where a sentence ends, so a sentence the translation carried across two phrases
 * (a verb moved to the next line, as Hindi puts it last) is always spoken in one breath.
 */
export function planVoiceGroups(segments: DubSegment[], lines: string[]): number[][] {
  const groups: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const first = cur.length > 0 ? segments[cur[0]] : null;
    const prevIdx = cur.length > 0 ? cur[cur.length - 1] : -1;
    const prev = prevIdx >= 0 ? segments[prevIdx] : null;
    const together = Boolean(
      first && prev && (seg.speaker ?? 0) === (first.speaker ?? 0) && seg.startSec - prev.endSec < MAX_JOIN_GAP_SEC,
    );
    const withinSoft =
      first !== null && seg.endSec - first.startSec <= MAX_GROUP_SEC && cur.length < MAX_GROUP_PHRASES;
    const withinHard =
      first !== null && seg.endSec - first.startSec <= HARD_GROUP_SEC && cur.length < HARD_GROUP_PHRASES;
    const midSentence = prevIdx >= 0 && (!endsSentence(lines[prevIdx]) || continuesSentence(lines[i]));
    const fits = together && (withinSoft || (midSentence && withinHard));
    if (!fits && cur.length > 0) {
      groups.push(cur);
      cur = [];
    }
    cur.push(i);
  }
  if (cur.length > 0) groups.push(cur);
  return groups;
}

function moodTagsOf(line: string): string[] {
  return [...line.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1].trim().toLowerCase()).filter((t) => !EVENT_TAGS.test(t));
}

function withoutMoodTags(line: string): string {
  return line
    .replace(/\[([^\]]+)\]/g, (whole, tag: string) => (EVENT_TAGS.test(tag.trim()) ? whole : " "))
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The text of each take: its phrases joined, each ending in punctuation so the voice pauses where the
 * take will be cut, and one mood tag in front that stays the same for a speaker until the content
 * really changes (at most every 20 s), instead of a new mood on every phrase.
 */
export function buildGroupTexts(
  segments: DubSegment[],
  groups: number[][],
  lines: string[],
  useMoodTags: boolean,
): string[] {
  const mood = new Map<number, { tag: string; since: number }>();
  return groups.map((g) => {
    const speaker = segments[g[0]].speaker ?? 0;
    const startSec = segments[g[0]].startSec;
    // Preserve mid-take emotion/acting cue transitions when mood changes between joined phrases,
    // collapsing redundant identical mood tags while leaving non-verbal events ([sighs], [laughs]) intact.
    let activeTakeTag = mood.get(speaker)?.tag ?? "";
    const pieces = g.map((i, idx) => {
      const rawLine = lines[i];
      if (!useMoodTags) return withoutMoodTags(rawLine);

      const lineMoods = moodTagsOf(rawLine);
      const firstMood = lineMoods[0];
      const cleaned = withoutMoodTags(rawLine);
      if (firstMood && (idx === 0 || firstMood !== activeTakeTag)) {
        activeTakeTag = firstMood;
        return idx === 0 ? cleaned : `[${firstMood}] ${cleaned}`;
      }
      return cleaned;
    });
    // "…have to... / ...explore." is one sentence the translation split: read it straight through.
    for (let k = 0; k < pieces.length - 1; k += 1) {
      if (/(\.\.\.|…)$/.test(pieces[k]) && continuesSentence(pieces[k + 1])) {
        pieces[k] = pieces[k].replace(/\s*(\.\.\.|…)$/, "");
        pieces[k + 1] = pieces[k + 1].replace(/^(\.\.\.|…)\s*/, "");
      }
    }
    const body = pieces.join(" ").replace(/\s+/g, " ").trim();
    if (!useMoodTags) return body;

    const firstWanted = moodTagsOf(lines[g[0]])[0];
    const counts = new Map<string, number>();
    for (const i of g) for (const t of moodTagsOf(lines[i])) counts.set(t, (counts.get(t) ?? 0) + 1);
    const wanted = firstWanted ?? [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
    const held = mood.get(speaker);
    if (!held) {
      if (wanted) mood.set(speaker, { tag: wanted, since: startSec });
    } else if (wanted && wanted !== held.tag && startSec - held.since >= MIN_MOOD_HOLD_SEC) {
      mood.set(speaker, { tag: wanted, since: startSec });
    }
    const tag = wanted || mood.get(speaker)?.tag;
    return tag ? `[${tag}] ${body}` : body;
  });
}

/** Characters actually spoken in a line, used to estimate where in a take each phrase ends. */
export function spokenLength(line: string): number {
  return Math.max(1, line.replace(/\[[^\]]*\]|<[^>]*>/g, " ").replace(/[^\p{L}\p{N}]/gu, "").length);
}

/**
 * Cuts one take into its phrases at the take's own pauses. `pieceChars` are the spoken lengths of
 * the phrases in order. Returns one entry per piece of audio, each naming the phrases it covers:
 * where no pause is found near a phrase end, those phrases stay together in one piece.
 */
export function splitTake(
  wav: Buffer,
  pieceChars: number[],
  /** Per phrase end: false where the phrase stops mid-sentence, so the take is never cut there. */
  cuttable: boolean[] = [],
): { from: number; to: number; wav: Buffer }[] {
  const whole = [{ from: 0, to: pieceChars.length - 1, wav }];
  if (pieceChars.length < 2) return whole;
  let parsed: ReturnType<typeof parseWav>;
  try {
    parsed = parseWav(wav);
  } catch {
    return whole;
  }
  if (parsed.bitsPerSample !== 16) return whole;
  const { sampleRate, numChannels, pcmData } = parsed;
  const bytesPerFrame = 2 * numChannels;
  const totalSamples = Math.floor(pcmData.length / bytesPerFrame);
  const hop = Math.max(1, Math.round(sampleRate * 0.01)); // 10 ms
  const frames = Math.floor(totalSamples / hop);
  if (frames < 20) return whole;
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f += 1) {
    let sum = 0;
    for (let s = f * hop; s < (f + 1) * hop; s += 1) {
      const v = pcmData.readInt16LE(s * bytesPerFrame) / 32768;
      sum += v * v;
    }
    rms[f] = Math.sqrt(sum / hop);
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const speech = sorted[Math.floor(frames * 0.75)] || 0.05;
  const quiet = Math.max(0.002, speech * 0.08);

  let first = 0;
  while (first < frames && rms[first] < quiet) first += 1;
  let last = frames - 1;
  while (last > first && rms[last] < quiet) last -= 1;
  if (last - first < 30) return whole;

  // Quiet runs of at least 60 ms inside the speech: the take's own pauses.
  const runs: { start: number; end: number }[] = [];
  let runStart = -1;
  for (let f = first; f <= last + 1; f += 1) {
    const isQuiet = f <= last && rms[f] < quiet;
    if (isQuiet && runStart === -1) runStart = f;
    else if (!isQuiet && runStart !== -1) {
      if (f - runStart >= 6) runs.push({ start: runStart, end: f });
      runStart = -1;
    }
  }

  const total = pieceChars.reduce((n, c) => n + c, 0);
  const span = last - first;
  const reach = Math.max(60, Math.round(span * 0.18)); // frames either side of the expected end
  const cuts: (number | null)[] = [];
  let used = 0;
  let prevCut = first;
  for (let k = 0; k < pieceChars.length - 1; k += 1) {
    used += pieceChars[k];
    if (cuttable[k] === false) {
      cuts.push(null);
      continue;
    }
    const expected = first + (span * used) / total;
    let best: number | null = null;
    let bestScore = -Infinity;
    for (const r of runs) {
      const mid = (r.start + r.end) / 2;
      if (Math.abs(mid - expected) > reach || mid - prevCut < 40 || last - mid < 40) continue;
      const score = (r.end - r.start) * 2 - Math.abs(mid - expected);
      if (score > bestScore) {
        bestScore = score;
        best = Math.round(mid);
      }
    }
    cuts.push(best);
    if (best !== null) prevCut = best;
  }

  const out: { from: number; to: number; wav: Buffer }[] = [];
  let pieceStart = 0;
  let sampleStart = 0;
  for (let k = 0; k < pieceChars.length; k += 1) {
    const cut = k < cuts.length ? cuts[k] : null;
    const isEnd = k === pieceChars.length - 1;
    if (!isEnd && cut === null) continue;
    const sampleEnd = isEnd ? totalSamples : (cut as number) * hop;
    const pcm = pcmData.subarray(sampleStart * bytesPerFrame, sampleEnd * bytesPerFrame);
    out.push({
      from: pieceStart,
      to: k,
      wav: buildWav(Buffer.from(pcm), sampleRate, numChannels, 16, parsed.audioFormat),
    });
    pieceStart = k + 1;
    sampleStart = sampleEnd;
  }
  return out;
}
