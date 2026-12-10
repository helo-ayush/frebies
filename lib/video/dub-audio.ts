import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  buildAtempoChain,
  buildWav,
  computeWavPeaks,
  ensureWavBuffer,
  isWavBuffer,
  parseWav,
  postProcessWav,
  resolveFfmpegPath,
  trimChunkSilence,
  wavDurationSec,
  wavInputArgs,
} from "@/lib/audio/wav-utils";
import { aiLabelArgs, labelWavBytes } from "@/lib/media/ai-label";
import { mediaTimeoutMs, runMediaTool } from "@/lib/media/probe";
import { badRequest } from "@/lib/security/errors";
import { MAX_DUB_DURATION_SEC, type DubAlignedSegment, type DubSegment } from "./dub-types";

const OUTPUT_SAMPLE_RATE = 44_100;
/** The longest source a dub can have (2 hours, plus the 15 s of slack the routes allow). */
const MAX_SOURCE_SEC = MAX_DUB_DURATION_SEC + 15;
/** How far a dubbed voice track may run on past the end of its source. */
const OUTPUT_TAIL_SEC = 5;
/** Mixing runs loudness and ducking filters: it must run at least 4x faster than real time, 30 min at most. */
const MIX_MS_PER_SEC = 250;
const MIX_TIMEOUT_CEILING_MS = 30 * 60_000;

/**
 * Checks every line's times before anything is sized from them: numbers, not negative, and not ending
 * before they start. Throws a ClientError (400 BAD_SEGMENT_TIME) otherwise.
 */
export function assertValidSegmentTimes(segments: ReadonlyArray<{ startSec: number; endSec: number }>): void {
  for (const seg of segments) {
    const { startSec, endSec } = seg;
    if (
      typeof startSec !== "number" ||
      typeof endSec !== "number" ||
      !Number.isFinite(startSec) ||
      !Number.isFinite(endSec)
    ) {
      throw badRequest("A line has a missing or invalid time.", "BAD_SEGMENT_TIME");
    }
    if (startSec < 0 || endSec < 0) {
      throw badRequest("A line has a time before the start of the audio.", "BAD_SEGMENT_TIME");
    }
    if (endSec < startSec) {
      throw badRequest("A line ends before it starts.", "BAD_SEGMENT_TIME");
    }
  }
}

/** The source's length: the job's own when it has one, else where the last line ends; never over 2 hours. */
function sourceLengthOf(totalDurationSec: number, segments: ReadonlyArray<{ endSec: number }>): number {
  if (Number.isFinite(totalDurationSec) && totalDurationSec > 0) return Math.min(totalDurationSec, MAX_SOURCE_SEC);
  const lastEnd = segments.reduce((max, seg) => Math.max(max, seg.endSec), 0);
  return Math.min(Math.max(1, lastEnd), MAX_SOURCE_SEC);
}

/** Line times clamped into [0, source length]. Lines already inside are returned as they are. */
function clampSegmentTimes<T extends { startSec: number; endSec: number }>(segments: T[], sourceSec: number): T[] {
  return segments.map((seg) => {
    const startSec = Math.min(sourceSec, Math.max(0, seg.startSec));
    const endSec = Math.min(sourceSec, Math.max(startSec, seg.endSec));
    return startSec === seg.startSec && endSec === seg.endSec ? seg : { ...seg, startSec, endSec };
  });
}

/**
 * Voice clean-up for every dubbed track. Cloned TTS voices carry a heavy chest resonance
 * (most of their energy sits at 150-300 Hz), which plays back as a boomy, speaker-shaking voice:
 * rumble goes and the boom is eased a little. No presence boost (it made voices sharp); sibilance
 * is softened, and the loudest syllables are held in gently.
 */
const SPEECH_POLISH =
  "highpass=f=105,equalizer=f=160:t=q:w=1.2:g=-3.5,equalizer=f=240:t=q:w=1.2:g=-2.5," +
  "deesser=i=0.45:m=0.5:f=0.5," +
  "acompressor=threshold=-20dB:ratio=2.4:attack=15:release=180,alimiter=limit=0.82";
/** Speech-only output: a steady, comfortable -18 LUFS with headroom, instead of maximum loudness. */
const SPEECH_LOUDNESS = "loudnorm=I=-18:TP=-1.5:LRA=7";
/** Short lines are slowed at most this much; below it a voice starts to drag. */
const MIN_ATEMPO = 0.92;
/** The most a line is sped up to fit its time. Lines that would need more were rewritten first. */
const MAX_ATEMPO = 1.3;

/**
 * Resample & time-stretch a synthesized segment WAV so it fits cleanly inside its
 * scene window using pitch-preserving ffmpeg filters when available.
 */
async function normalizeAndFitWav(
  rawWav: Buffer,
  targetSampleRate: number,
  tempoFactor: number,
): Promise<{ pcm16Mono: Buffer; durationSec: number }> {
  const parsed = parseWav(rawWav);
  const cleaned = trimChunkSilence(
    parsed.pcmData,
    parsed.sampleRate,
    parsed.numChannels,
    parsed.bitsPerSample,
  );

  const clampedTempo = Math.max(MIN_ATEMPO, Math.min(MAX_ATEMPO, tempoFactor));
  const needsResample =
    parsed.sampleRate !== targetSampleRate || parsed.numChannels !== 1 || parsed.bitsPerSample !== 16;
  // Even a 1% change is applied: the timeline plan counts on it.
  const needsTempo = Math.abs(clampedTempo - 1) > 0.005;

  const trimmedWav = buildWav(
    cleaned,
    parsed.sampleRate,
    parsed.numChannels,
    parsed.bitsPerSample,
    parsed.audioFormat,
  );

  const rawDuration = cleaned.length / ((parsed.bitsPerSample / 8) * parsed.numChannels) / parsed.sampleRate;

  const ffmpeg = resolveFfmpegPath();
  if (!ffmpeg || (!needsResample && !needsTempo)) {
    return {
      pcm16Mono: cleaned,
      durationSec: rawDuration,
    };
  }

  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dubfit-"));
  const inPath = path.join(workDir, "in.wav");
  const outPath = path.join(workDir, "out.wav");

  try {
    await fsp.writeFile(inPath, trimmedWav);
    const filters: string[] = [];
    if (needsTempo) {
      filters.push(...buildAtempoChain(clampedTempo));
    }

    const args = [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      ...wavInputArgs(inPath),
      ...(filters.length > 0 ? ["-filter:a", filters.join(",")] : []),
      "-ar",
      String(targetSampleRate),
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      outPath,
    ];

    await runMediaTool("ffmpeg", args, { timeoutMs: mediaTimeoutMs(rawDuration) });
    const processed = await fsp.readFile(outPath);
    const parsedOut = parseWav(processed);
    const durationSec = parsedOut.pcmData.length / 2 / parsedOut.sampleRate;
    return {
      pcm16Mono: parsedOut.pcmData,
      durationSec,
    };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Smooth raised-cosine edge fades (~22ms attack, ~12ms tail) to eliminate onset speaker rattle and boundary clicks. */
function applySoftEdgeFades(pcm16: Buffer, sampleRate: number): void {
  const totalSamples = Math.floor(pcm16.length / 2);
  const fadeInSamples = Math.min(Math.floor(sampleRate * 0.022), Math.floor(totalSamples / 4));
  const fadeOutSamples = Math.min(Math.floor(sampleRate * 0.012), Math.floor(totalSamples / 4));

  for (let i = 0; i < fadeInSamples; i += 1) {
    const t = i / fadeInSamples;
    const gainIn = 0.5 * (1 - Math.cos(Math.PI * t));
    const inByte = i * 2;
    pcm16.writeInt16LE(Math.round(pcm16.readInt16LE(inByte) * gainIn), inByte);
  }
  for (let i = 0; i < fadeOutSamples; i += 1) {
    const t = i / fadeOutSamples;
    const gainOut = 0.5 * (1 - Math.cos(Math.PI * t));
    const outIdx = totalSamples - 1 - i;
    const outByte = outIdx * 2;
    pcm16.writeInt16LE(Math.round(pcm16.readInt16LE(outByte) * gainOut), outByte);
  }
}

/**
 * Per-chunk speech RMS loudness leveling (~ -18 dBFS active speech RMS with smooth
 * soft-knee ceiling at -0.6 dBFS) so independently synthesized segments sound like one cohesive take.
 */
function levelSegmentSpeechRms(
  pcm16Mono: Buffer,
  sampleRate: number,
  /** Measure over these (the whole take) so every piece of one take gets the same gain. */
  measureFrom: Buffer[] = [pcm16Mono],
): void {
  const totalSamples = Math.floor(pcm16Mono.length / 2);
  if (sampleRate <= 0 || totalSamples < Math.floor(sampleRate * 0.15)) return;

  const winSamples = Math.max(1, Math.floor(sampleRate * 0.02));
  let activeWinCount = 0;
  let activeRmsSqSum = 0;

  for (const buf of measureFrom) {
    const numWins = Math.floor(Math.floor(buf.length / 2) / winSamples);
    for (let w = 0; w < numWins; w += 1) {
      const start = w * winSamples;
      const end = start + winSamples;
      let sumSq = 0;
      for (let s = start; s < end; s += 1) {
        const val = buf.readInt16LE(s * 2);
        sumSq += val * val;
      }
      const meanSq = sumSq / winSamples;
      const rms = Math.sqrt(meanSq);
      if (rms > 350) {
        activeWinCount += 1;
        activeRmsSqSum += meanSq;
      }
    }
  }

  if (activeWinCount === 0) return;
  const activeRms = Math.sqrt(activeRmsSqSum / activeWinCount);
  if (activeRms < 120) return;

  // Controlled active speech level (~ -19 dBFS) with smooth soft-knee limiting so onsets stay warm without speaker rattle.
  const targetActiveRms = 3500;
  const gain = Math.max(0.5, Math.min(1.65, targetActiveRms / activeRms));
  if (Math.abs(gain - 1) <= 0.06) return;

  for (let i = 0; i < totalSamples; i += 1) {
    let val = pcm16Mono.readInt16LE(i * 2) * gain;
    const abs = Math.abs(val);
    if (abs > 24_000) {
      const excess = abs - 24_000;
      const limited = 24_000 + (2000 * excess) / (excess + 2000);
      val = val < 0 ? -limited : limited;
    }
    pcm16Mono.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(val))), i * 2);
  }
}

/**
 * Layer 2 (Prosodic Pause Expansion): detect brief internal low-energy clause breaks (60–420ms)
 * inside a synthesized sentence and gently lengthen them instead of leaving a dead gap after the sentence.
 */
function expandInternalClausePauses(
  pcm16Mono: Buffer,
  sampleRate: number,
  targetExtraSec: number,
): Buffer {
  const totalSamples = Math.floor(pcm16Mono.length / 2);
  if (
    targetExtraSec <= 0.06 ||
    sampleRate <= 0 ||
    totalSamples < Math.floor(sampleRate * 0.55)
  ) {
    return pcm16Mono;
  }

  const windowSamples = Math.max(1, Math.floor(sampleRate * 0.02)); // 20ms windows
  const numWins = Math.floor(totalSamples / windowSamples);
  const startGuardWin = Math.ceil(0.18 / 0.02); // skip first 180ms
  const endGuardWin = numWins - Math.ceil(0.2 / 0.02); // skip last 200ms
  if (endGuardWin - startGuardWin < 6) {
    return pcm16Mono;
  }

  const winRms = new Float32Array(numWins);
  let peakWinRms = 0;
  for (let w = 0; w < numWins; w += 1) {
    const startSample = w * windowSamples;
    const endSample = startSample + windowSamples;
    let sumSq = 0;
    for (let s = startSample; s < endSample; s += 1) {
      const val = pcm16Mono.readInt16LE(s * 2);
      sumSq += val * val;
    }
    const rms = Math.sqrt(sumSq / windowSamples);
    winRms[w] = rms;
    if (rms > peakWinRms) peakWinRms = rms;
  }

  // Only real clause breaks count: quiet enough and long enough. The short closure before a
  // "p", "t" or "k" (30-90 ms, often quite loud) must never be taken for a pause, or the
  // stretch lands in the middle of a word.
  const pauseRmsThreshold = Math.min(260, Math.max(90, peakWinRms * 0.02));
  const rawRuns: { startWin: number; endWin: number }[] = [];

  let w = startGuardWin;
  while (w < endGuardWin) {
    if (winRms[w] < pauseRmsThreshold) {
      const runStart = w;
      while (w < endGuardWin && winRms[w] < pauseRmsThreshold) {
        w += 1;
      }
      const runWins = w - runStart;
      // Only expand genuine clause pauses between 140ms (7 wins) and 420ms (21 wins)
      if (runWins >= 7 && runWins <= 21) {
        rawRuns.push({ startWin: runStart, endWin: w });
      }
    } else {
      w += 1;
    }
  }

  if (rawRuns.length === 0) {
    return pcm16Mono;
  }

  const maxInsertSec = Math.min(targetExtraSec * 0.65, rawRuns.length * 0.14, 0.36);
  const minPerRunSamples = Math.floor(sampleRate * 0.035);
  let activeRuns = rawRuns;
  let insertSamplesPerRun = Math.floor((maxInsertSec * sampleRate) / activeRuns.length);

  // If distributing across too many tiny pauses makes each insert trivial, focus on the longest pauses
  if (insertSamplesPerRun < minPerRunSamples && activeRuns.length > 1) {
    const maxCount = Math.max(1, Math.floor((maxInsertSec * sampleRate) / minPerRunSamples));
    activeRuns = [...rawRuns]
      .sort((a, b) => (b.endWin - b.startWin) - (a.endWin - a.startWin))
      .slice(0, maxCount)
      .sort((a, b) => a.startWin - b.startWin);
    insertSamplesPerRun = Math.floor((maxInsertSec * sampleRate) / activeRuns.length);
  }

  if (insertSamplesPerRun < minPerRunSamples) {
    return pcm16Mono;
  }
  // One pause never grows by more than 120 ms: longer holes sound like the line broke.
  insertSamplesPerRun = Math.min(insertSamplesPerRun, Math.floor(sampleRate * 0.12));

  const fadeSamples = Math.min(Math.floor(sampleRate * 0.008), Math.floor(windowSamples / 2));
  const chunks: Buffer[] = [];
  let cursorSample = 0;

  /** Fades the start (in) or end (out) of a piece of audio over the fade length. */
  const fade = (part: Buffer, edge: "in" | "out") => {
    const samples = Math.floor(part.length / 2);
    const n = Math.min(fadeSamples, samples);
    for (let i = 0; i < n; i += 1) {
      const idx = (edge === "in" ? i : samples - 1 - i) * 2;
      part.writeInt16LE(Math.round(part.readInt16LE(idx) * (i / Math.max(1, n))), idx);
    }
  };

  /**
   * The pause's own quiet sound, played forth and back until it is long enough. Its breath
   * and room tone carry on, so the longer pause has no dead digital hole in it.
   */
  const pauseFill = (run: { startWin: number; endWin: number }, length: number) => {
    const from = run.startWin * windowSamples;
    const span = Math.max(1, (run.endWin - run.startWin) * windowSamples);
    const fill = Buffer.alloc(length * 2);
    for (let i = 0; i < length; i += 1) {
      const lap = Math.floor(i / span);
      const at = i % span;
      const src = from + (lap % 2 === 0 ? at : span - 1 - at);
      fill.writeInt16LE(pcm16Mono.readInt16LE(Math.min(totalSamples - 1, src) * 2), i * 2);
    }
    fade(fill, "in");
    fade(fill, "out");
    return fill;
  };

  for (const run of activeRuns) {
    const midSample = Math.floor(((run.startWin + run.endWin) / 2) * windowSamples);
    if (midSample <= cursorSample) continue;

    const leftPart = Buffer.from(pcm16Mono.subarray(cursorSample * 2, midSample * 2));
    // Every piece after an inserted pause comes back in smoothly, not only the last one.
    if (cursorSample > 0) fade(leftPart, "in");
    fade(leftPart, "out");
    chunks.push(leftPart);
    chunks.push(pauseFill(run, insertSamplesPerRun));
    cursorSample = midSample;
  }

  const tailPart = Buffer.from(pcm16Mono.subarray(cursorSample * 2));
  if (cursorSample > 0) fade(tailPart, "in");
  chunks.push(tailPart);

  return Buffer.concat(chunks);
}

function buildWavHeader(pcmDataBytes: number, sampleRate: number, numChannels = 1, bitsPerSample = 16): Buffer {
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(Math.min(0xffffffff, 36 + pcmDataBytes), 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(Math.min(0xffffffff, pcmDataBytes), 40);
  return header;
}

/**
 * Restore musical presence on separated instrumental/BGM stems (which often sit quiet after vocal removal)
 * by measuring the 80th-percentile active RMS and gently lifting up to 2.8x toward -19 dBFS with soft limiting.
 */
function boostInstrumentalPresence(wavBuffer: Buffer, isInstrumentalStem?: boolean): Buffer {
  if (!isInstrumentalStem) return wavBuffer;

  try {
    const parsed = parseWav(wavBuffer);
    if (parsed.bitsPerSample !== 16 || parsed.sampleRate <= 0 || parsed.pcmData.length < 256) {
      return wavBuffer;
    }

    const pcm = parsed.pcmData;
    const numChannels = Math.max(1, parsed.numChannels);
    const blockAlign = 2 * numChannels;
    const totalFrames = Math.floor(pcm.length / blockAlign);
    const winFrames = Math.max(1, Math.floor(parsed.sampleRate * 0.05));
    const numWins = Math.floor(totalFrames / winFrames);
    if (numWins < 2) return wavBuffer;

    const activeRmsList: number[] = [];
    const stride = Math.max(1, Math.floor(winFrames / 24));
    for (let w = 0; w < numWins; w += 1) {
      const startFrame = w * winFrames;
      const endFrame = startFrame + winFrames;
      let sumSq = 0;
      let count = 0;
      for (let f = startFrame; f < endFrame; f += stride) {
        let chSum = 0;
        for (let ch = 0; ch < numChannels; ch += 1) {
          chSum += pcm.readInt16LE(f * blockAlign + ch * 2);
        }
        const monoSample = chSum / numChannels;
        sumSq += monoSample * monoSample;
        count += 1;
      }
      const winRms = Math.sqrt(sumSq / Math.max(1, count));
      if (winRms > 60) activeRmsList.push(winRms);
    }

    if (activeRmsList.length === 0) return wavBuffer;
    activeRmsList.sort((a, b) => a - b);
    const p80Rms = activeRmsList[Math.min(activeRmsList.length - 1, Math.floor(activeRmsList.length * 0.8))];
    if (p80Rms <= 60) return wavBuffer;

    const targetBedRms = 3600;
    const gain = Math.max(1.0, Math.min(2.8, targetBedRms / p80Rms));
    if (gain <= 1.08) return wavBuffer;

    const outPcm = Buffer.allocUnsafe(pcm.length);
    const totalSamples = Math.floor(pcm.length / 2);
    for (let i = 0; i < totalSamples; i += 1) {
      let val = pcm.readInt16LE(i * 2) * gain;
      const abs = Math.abs(val);
      if (abs > 29_000) {
        const excess = abs - 29_000;
        const limited = 29_000 + (2500 * excess) / (excess + 2500);
        val = val < 0 ? -limited : limited;
      }
      outPcm.writeInt16LE(Math.max(-32767, Math.min(32767, Math.round(val))), i * 2);
    }

    return buildWav(outPcm, parsed.sampleRate, parsed.numChannels, parsed.bitsPerSample, parsed.audioFormat);
  } catch {
    return wavBuffer;
  }
}

/**
 * The background bed with the untouched original audio wherever nobody speaks. The separated music only
 * fills in under speech, where the voice must go, so separation's watery artifacts can only ever sit under
 * the dub's own voice, and every pause, cut and sound effect between lines is the original itself.
 * "Nobody speaks" means: outside every transcribed line (with a margin) and quiet on the separated voice
 * track, so a laugh or a shout the transcript missed never comes back in the original language.
 */
export function keepOriginalBetweenLines(params: {
  background: Buffer;
  original: Buffer;
  vocals: Buffer;
  segments: Array<{ startSec: number; endSec: number }>;
}): { wav: Buffer; originalSec: number } | null {
  // Without every line's place it can't be known where nobody speaks: keep the separated bed throughout.
  if (params.segments.some((seg) => !Number.isFinite(seg.startSec) || !Number.isFinite(seg.endSec))) return null;
  let bg: ReturnType<typeof parseWav>;
  let orig: ReturnType<typeof parseWav>;
  let voc: ReturnType<typeof parseWav>;
  try {
    bg = parseWav(params.background);
    orig = parseWav(params.original);
    voc = parseWav(params.vocals);
  } catch {
    return null;
  }
  if (
    bg.bitsPerSample !== 16 ||
    orig.bitsPerSample !== 16 ||
    voc.bitsPerSample !== 16 ||
    bg.sampleRate !== orig.sampleRate ||
    bg.numChannels !== orig.numChannels
  ) {
    return null;
  }
  const rate = bg.sampleRate;
  const ch = Math.max(1, bg.numChannels);
  const bgFrames = Math.floor(bg.pcmData.length / (2 * ch));
  const origFrames = Math.floor(orig.pcmData.length / (2 * ch));
  // The two must line up sample for sample; a bed that came back a different length cannot be trusted to.
  if (Math.abs(bgFrames - origFrames) > rate * 0.1) return null;
  const frames = Math.min(bgFrames, origFrames);

  // How loud the separated voice is, every 20 ms.
  const FRAME = 0.02;
  const vCh = Math.max(1, voc.numChannels);
  const vFrames = Math.floor(voc.pcmData.length / (2 * vCh));
  const step = Math.max(1, Math.round(voc.sampleRate * FRAME));
  const count = Math.ceil(frames / rate / FRAME);
  const rms = new Float32Array(count);
  for (let f = 0; f < count; f += 1) {
    const from = f * step;
    const to = Math.min(vFrames, from + step);
    let sum = 0;
    let n = 0;
    for (let i = from; i < to; i += 2) {
      const v = voc.pcmData.readInt16LE(i * vCh * 2);
      sum += v * v;
      n += 1;
    }
    rms[f] = n > 0 ? Math.sqrt(sum / n) : 0;
  }
  const sorted = Array.from(rms).sort((a, b) => a - b);
  const loud = sorted[Math.floor(sorted.length * 0.95)] || 0;
  const quiet = Math.max(150, loud * 0.04);

  const allowed = new Uint8Array(count);
  for (let f = 0; f < count; f += 1) allowed[f] = rms[f] < quiet ? 1 : 0;
  for (const seg of params.segments) {
    const a = Math.max(0, Math.floor((seg.startSec - 0.3) / FRAME));
    const b = Math.min(count, Math.ceil((seg.endSec + 0.3) / FRAME));
    for (let f = a; f < b; f += 1) allowed[f] = 0;
  }

  const out = Buffer.from(bg.pcmData.subarray(0, frames * 2 * ch));
  const fade = Math.round(rate * 0.08);
  let originalSec = 0;
  let runStart = -1;
  for (let f = 0; f <= count; f += 1) {
    const ok = f < count && allowed[f] === 1;
    if (ok && runStart < 0) runStart = f;
    if (ok || runStart < 0) continue;
    // A stretch of at least 0.6 s with nobody speaking: the original goes there, faded in and out.
    if ((f - runStart) * FRAME >= 0.6) {
      const a = Math.round((runStart * FRAME + 0.05) * rate);
      const b = Math.min(frames, Math.round((f * FRAME - 0.05) * rate));
      const len = b - a;
      const edge = Math.min(fade, Math.floor(len / 2));
      for (let i = a; i < b; i += 1) {
        const w = Math.min(1, (i - a) / edge, (b - 1 - i) / edge);
        for (let c = 0; c < ch; c += 1) {
          const at = (i * ch + c) * 2;
          const mixed = (1 - w) * bg.pcmData.readInt16LE(at) + w * orig.pcmData.readInt16LE(at);
          out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(mixed))), at);
        }
      }
      originalSec += len / rate;
    }
    runStart = -1;
  }
  return { wav: buildWav(out, rate, ch, 16, bg.audioFormat), originalSec };
}

/**
 * Mix optional original audio bed ducked underneath active speech windows into a single stereo MP3 via ffmpeg.
 */
async function mixSpeechAndBackgroundToMp3(params: {
  speechWavPath: string;
  /** Length of the speech track: the mix never runs more than a few seconds past it. */
  speechDurationSec: number;
  backgroundWavBuffer: Buffer;
  backgroundLevel: number;
  isInstrumentalStem?: boolean;
  title: string;
  voiceLabel: string;
  outMp3Path: string;
}): Promise<Buffer> {
  const bgPath = path.join(path.dirname(params.speechWavPath), "bg.wav");
  // The background keeps its own level: lifting quiet music made it fight the voice.
  // It is read as WAV only; anything else is decoded to WAV first, through the probe.
  const preparedBg = isWavBuffer(params.backgroundWavBuffer)
    ? params.backgroundWavBuffer
    : await ensureWavBuffer(params.backgroundWavBuffer, { maxDurationSec: MAX_SOURCE_SEC });
  await fsp.writeFile(bgPath, preparedBg);
  const limitSec = Math.max(1, params.speechDurationSec) + OUTPUT_TAIL_SEC;
  const outputLimit = ["-t", limitSec.toFixed(3)];
  const timeoutMs = mediaTimeoutMs(Math.max(limitSec, wavDurationSec(preparedBg)), MIX_MS_PER_SEC, MIX_TIMEOUT_CEILING_MS);

  const bgGain = Math.max(0.05, Math.min(0.85, params.backgroundLevel));
  // For clean BS-RoFormer stereo stems, preserve true 1:1 original loudness (default 0.55 -> ~1.16x,
  // compensating BS-RoFormer's ~0.8 dB separation attenuation) with transparent sidechain pocket (-1 to -1.5 dB).
  // Default level 0.55: a clean music stem sits about 2 dB under its original level, and the whole
  // original mix (when separation failed, so it still holds the old voice) far lower.
  const bgVolume = params.isInstrumentalStem
    ? Math.min(1.1, Math.max(0.3, 0.45 + bgGain * 0.6))
    : Math.max(0.15, bgGain * 0.6);
  // While the dub speaks the background dips about 6 dB, then comes back up between lines.
  const scRatio = params.isInstrumentalStem ? 3.5 : 6;
  const scThreshold = params.isInstrumentalStem ? 0.05 : 0.02;
  const scAttack = 20;
  const scRelease = params.isInstrumentalStem ? 350 : 280;

  // Transparent vocal polish + musical stereo sidechain ducking on the instrumental bed.
  // Use duration=longest so speech extending slightly past the background bed is NEVER truncated.
  const filterComplex =
    `[0:a]aresample=${OUTPUT_SAMPLE_RATE},${SPEECH_POLISH},aformat=sample_fmts=fltp:channel_layouts=stereo[sp];` +
    `[sp]asplit=2[sp_sc][sp_mix];` +
    `[1:a]aresample=${OUTPUT_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${bgVolume.toFixed(2)}[bg];` +
    `[bg][sp_sc]sidechaincompress=threshold=${scThreshold}:ratio=${scRatio}:attack=${scAttack}:release=${scRelease}:makeup=1[bg_ducked];` +
    `[bg_ducked][sp_mix]amix=inputs=2:duration=longest:dropout_transition=0.25:normalize=0,loudnorm=I=-16:TP=-1.5:LRA=11,aresample=${OUTPUT_SAMPLE_RATE},alimiter=limit=0.96[aout]`;

  try {
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...wavInputArgs(params.speechWavPath),
        ...wavInputArgs(bgPath),
        "-filter_complex",
        filterComplex,
        "-map",
        "[aout]",
        ...outputLimit,
        "-ac",
        "2",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        "-metadata",
        `title=${params.title}`,
        "-metadata",
        "artist=frebies AI Dubbing Studio",
        // Synthetic speech: the label is the comment and the description (lib/media/ai-label.ts).
        ...aiLabelArgs("mp3"),
        params.outMp3Path,
      ],
      { timeoutMs },
    );
  } catch (err) {
    // A run that hit its time limit would only hit it again.
    if ((err as { reason?: string }).reason === "timeout") throw err;
    // Simple constant-ducked fallback mix if sidechaincompress isn't supported in a build
    const simpleFilter =
      `[1:a]aresample=${OUTPUT_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${bgVolume.toFixed(2)}[bg];` +
      `[0:a]aresample=${OUTPUT_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[sp];` +
      `[bg][sp]amix=inputs=2:duration=longest:normalize=0[aout]`;
    await runMediaTool(
      "ffmpeg",
      [
        "-y",
        "-hide_banner",
        "-loglevel",
        "error",
        ...wavInputArgs(params.speechWavPath),
        ...wavInputArgs(bgPath),
        "-filter_complex",
        simpleFilter,
        "-map",
        "[aout]",
        ...outputLimit,
        "-ac",
        "2",
        "-c:a",
        "libmp3lame",
        "-b:a",
        "192k",
        "-metadata",
        `title=${params.title}`,
        "-metadata",
        "artist=frebies AI Dubbing Studio",
        ...aiLabelArgs("mp3"),
        params.outMp3Path,
      ],
      { timeoutMs },
    );
  }

  return await fsp.readFile(params.outMp3Path);
}

/**
 * Fit all synthesized segment WAVs into a single continuous dubbed speech track aligned
 * to the video/audio timeline without collisions or OOM (supports up to 2 hours via
 * window-chunked disk WAV assembly).
 */
export async function assembleDubbedSpeechTrack(options: {
  segments: DubSegment[];
  rawWavs: Buffer[];
  totalDurationSec: number;
  syncToTimeline: boolean;
  nativeDurationSynced?: boolean;
  voiceLabel: string;
  title: string;
  keepBackground?: boolean;
  backgroundLevel?: number;
  backgroundWavBuffer?: Buffer | null;
  isInstrumentalStem?: boolean;
  /** The take each segment's audio was cut from: segments of one take share one speed. */
  groupIds?: number[];
  /** Hands over the voice-only track (44.1 kHz mono WAV on disk) before it is mixed, to keep for editing. */
  onSpeechTrack?: (speechWavPath: string) => Promise<void>;
}): Promise<{
  mp3Buffer: Buffer;
  mimeType: "audio/mpeg" | "audio/wav";
  peaks: number[];
  durationSeconds: number;
  alignedSegments: DubAlignedSegment[];
}> {
  const { rawWavs, syncToTimeline } = options;
  if (options.segments.length !== rawWavs.length || options.segments.length === 0) {
    throw new Error("Segment count mismatch while assembling dubbed audio.");
  }
  // Line times are checked and clamped into the source before anything is sized from them, and the
  // track never runs more than a few seconds past the source's end.
  assertValidSegmentTimes(options.segments);
  const sourceSec = sourceLengthOf(options.totalDurationSec, options.segments);
  const segments = clampSegmentTimes(options.segments, sourceSec);
  const maxCanvasSec = sourceSec + OUTPUT_TAIL_SEC;

  // Pass 1: Measure actual trimmed speech duration of every synthesized segment upfront
  // so adjacent windows can share upcoming slack via 1-step lookahead without rushing.
  const spokenSecs: number[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const initialParsed = parseWav(rawWavs[i]);
    const cleaned = trimChunkSilence(
      initialParsed.pcmData,
      initialParsed.sampleRate,
      initialParsed.numChannels,
      initialParsed.bitsPerSample,
    );
    const spokenSec =
      cleaned.length /
      ((initialParsed.bitsPerSample / 8) * initialParsed.numChannels) /
      initialParsed.sampleRate;
    spokenSecs.push(spokenSec);
  }

  const placements: { startSample: number; pcm16: Buffer }[] = [];
  const alignedSegments: DubAlignedSegment[] = [];
  let cursorSec = Number.NEGATIVE_INFINITY;
  let canvasEndSec = Math.min(maxCanvasSec, Math.max(1, sourceSec));

  // Pass 2 (anchored placement): every line starts where the original line started. It may run on
  // into the original's own silence, never past the next line's start, so nothing drifts and
  // nothing is pulled early. Speed is the only thing that bends, and only as much as the line needs.
  const gapBefore = (i: number) =>
    i > 0 && (segments[i].speaker ?? 0) === (segments[i - 1].speaker ?? 0) ? 0.12 : 0.2;
  const windowOf = (i: number) => {
    const seg = segments[i];
    const next = segments[i + 1];
    const end = next ? next.startSec - gapBefore(i + 1) : Math.max(seg.endSec + 1.2, sourceSec);
    return Math.max(0.4, end - seg.startSec);
  };
  // One speed per take: pieces of one performance never change pace against each other. The take gets
  // the speed nearest 1.0 at which it fits its time as a whole, where a piece may start up to 0.3 s
  // after its original start inside the take (the take itself always starts on time).
  const groupOf = (i: number) => options.groupIds?.[i] ?? -1 - i;
  const members = new Map<number, number[]>();
  segments.forEach((_, i) => {
    const g = groupOf(i);
    members.set(g, [...(members.get(g) ?? []), i]);
  });
  // Inside one take a line may start up to 0.4 s late: enough to keep the take's pace even and let it
  // run on to its end, too little to notice against the picture.
  const MAX_TAKE_SHIFT = 0.4;
  // Where the original speaker ran straight on, the next piece follows on too (inside a take or into
  // the next take of the same speaker): it may start up to 0.3 s before its original start rather than
  // wait in silence. Real pauses are kept.
  const MAX_EARLY = 0.3;
  const flowsOn = (i: number) =>
    i > 0 &&
    (segments[i].speaker ?? 0) === (segments[i - 1].speaker ?? 0) &&
    segments[i].startSec - segments[i - 1].endSec < 0.3;
  const startFor = (i: number, cursor: number) => {
    if (!Number.isFinite(cursor)) return segments[i].startSec;
    const earliest = flowsOn(i) ? segments[i].startSec - MAX_EARLY : segments[i].startSec;
    return Math.max(earliest, cursor + gapBefore(i));
  };
  /**
   * Where a take's pieces land at one speed, starting from where the take before really ended:
   * how late the latest piece starts (beyond any lateness the take before forced), and where it ends.
   */
  const simulate = (pieces: number[], tempo: number, cursorIn: number) => {
    let cursor = cursorIn;
    let late = 0;
    let forced = 0;
    pieces.forEach((i, n) => {
      const start = startFor(i, cursor);
      if (n === 0) forced = Math.max(0, start - segments[i].startSec);
      late = Math.max(late, start - segments[i].startSec);
      cursor = start + spokenSecs[i] / tempo;
    });
    return { late, forced, end: cursor };
  };
  const hardEndOf = (pieces: number[]) => {
    const last = pieces[pieces.length - 1];
    return segments[last].startSec + windowOf(last) + 0.02;
  };
  const softEndOf = (pieces: number[]) =>
    Math.min(hardEndOf(pieces), segments[pieces[pieces.length - 1]].endSec + 0.25);
  const inSync = (r: { late: number; forced: number }) => r.late <= Math.max(MAX_TAKE_SHIFT, r.forced) + 1e-6;

  // Takes are planned in order, each from where the one before really ends, so the plan is what plays.
  const groupTempo = new Map<number, number>();
  let planCursor = Number.NEGATIVE_INFINITY;
  let prevTake: { tempo: number; speaker: number } | null = null;
  for (const [g, pieces] of members) {
    const speaker = segments[pieces[0]].speaker ?? 0;
    if (!syncToTimeline) {
      groupTempo.set(g, 1);
      continue;
    }
    const at = (t: number) => simulate(pieces, t, planCursor);
    const fits = (t: number) => {
      const r = at(t);
      return inSync(r) && r.end <= hardEndOf(pieces);
    };
    let tempo = 1;
    if (!fits(1)) {
      tempo = MAX_ATEMPO;
      for (let t = 1.01; t <= MAX_ATEMPO + 1e-9; t += 0.01) {
        if (fits(t)) {
          tempo = t;
          break;
        }
      }
    } else {
      // Room to spare: slow the take a little (never below 0.92) so it runs on to where the original
      // ended instead of stopping early and leaving a hole. It never runs into the original's own pause.
      for (let t = 0.99; t >= MIN_ATEMPO - 1e-9; t -= 0.01) {
        const r = at(t);
        if (!inSync(r) || r.end > softEndOf(pieces)) break;
        tempo = t;
      }
    }
    // Next to the take before (same speaker) the speed moves by at most about 6%, but only where that
    // still fits and moves the take's end by under 0.2 s, so evening out the pace never opens a hole.
    if (prevTake && prevTake.speaker === speaker) {
      const target = Math.min(prevTake.tempo + 0.06, Math.max(prevTake.tempo - 0.06, tempo));
      if (target !== tempo && fits(target)) {
        const moved = Math.abs(at(target).end - at(tempo).end);
        const staysInTime = target > tempo || at(target).end <= softEndOf(pieces);
        if (moved <= 0.2 && staysInTime) tempo = target;
      }
    }
    groupTempo.set(g, tempo);
    planCursor = at(tempo).end;
    prevTake = { tempo, speaker };
  }
  const tempos = segments.map((_, i) => Math.min(MAX_ATEMPO, groupTempo.get(groupOf(i)) as number));

  const fittedAll: { pcm16Mono: Buffer; durationSec: number }[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    fittedAll.push(await normalizeAndFitWav(rawWavs[i], OUTPUT_SAMPLE_RATE, tempos[i]));
  }

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const originalSlotSec = Math.max(0.45, seg.endSec - seg.startSec);
    const windowSec = windowOf(i);
    const desiredTempo = tempos[i];

    const fitted = fittedAll[i];

    // A lone short line already slowed as far as it goes breathes a little at its commas. Pieces of a
    // take never get extra silences: the speed fills their time instead, so nothing drops out.
    let copyPcm = Buffer.from(fitted.pcm16Mono);
    const roomSec = Math.min(originalSlotSec, windowSec) - fitted.durationSec;
    const lone = (members.get(groupOf(i)) as number[]).length === 1;
    if (syncToTimeline && lone && desiredTempo <= MIN_ATEMPO + 0.005 && roomSec > 0.28) {
      copyPcm = Buffer.from(expandInternalClausePauses(copyPcm, OUTPUT_SAMPLE_RATE, roomSec));
    }
    // One loudness for the whole take, so the level never steps where a take was cut.
    levelSegmentSpeechRms(
      copyPcm,
      OUTPUT_SAMPLE_RATE,
      (members.get(groupOf(i)) as number[]).map((j) => fittedAll[j].pcm16Mono),
    );
    applySoftEdgeFades(copyPcm, OUTPUT_SAMPLE_RATE);

    const segmentDurationSec = copyPcm.length / 2 / OUTPUT_SAMPLE_RATE;

    // On its original start (flowing straight on inside a take where the original did too); later
    // only if the line before could not finish in time.
    const startSec = Math.max(0, startFor(i, cursorSec));
    const alignedEndSec = startSec + segmentDurationSec;
    cursorSec = alignedEndSec;
    canvasEndSec = Math.min(maxCanvasSec, Math.max(canvasEndSec, alignedEndSec + 0.15));

    placements.push({
      startSample: Math.round(startSec * OUTPUT_SAMPLE_RATE),
      pcm16: copyPcm,
    });

    alignedSegments.push({
      ...seg,
      alignedStartSec: Number(startSec.toFixed(2)),
      alignedEndSec: Number(alignedEndSec.toFixed(2)),
      spokenDurationSec: Number(segmentDurationSec.toFixed(2)),
      speedApplied: Number(Math.max(MIN_ATEMPO, Math.min(MAX_ATEMPO, desiredTempo)).toFixed(2)),
    });
  }

  const totalFrames = Math.ceil(canvasEndSec * OUTPUT_SAMPLE_RATE);
  const finalDurationSec = Number((totalFrames / OUTPUT_SAMPLE_RATE).toFixed(2));
  const ffmpeg = resolveFfmpegPath();

  // Fast in-memory assembly for short clips (<= 5 minutes) when no disk mix is needed
  if (canvasEndSec <= 300 && !(options.keepBackground && options.backgroundWavBuffer && ffmpeg)) {
    const floatCanvas = new Float32Array(totalFrames);
    for (const place of placements) {
      const segSamples = Math.floor(place.pcm16.length / 2);
      for (let s = 0; s < segSamples; s += 1) {
        const dst = place.startSample + s;
        if (dst >= totalFrames) break;
        floatCanvas[dst] += place.pcm16.readInt16LE(s * 2) / 32768;
      }
    }

    const outPcm = Buffer.alloc(totalFrames * 2);
    for (let i = 0; i < totalFrames; i += 1) {
      const sample = Math.max(-0.99, Math.min(0.99, floatCanvas[i]));
      outPcm.writeInt16LE(Math.round(sample < 0 ? sample * 32768 : sample * 32767), i * 2);
    }

    const wavBuffer = buildWav(outPcm, OUTPUT_SAMPLE_RATE, 1, 16, 1);
    const peaks = computeWavPeaks(outPcm, 16, 1, 80);
    if (ffmpeg) {
      const shortDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dub-short-"));
      try {
        const inPath = path.join(shortDir, "speech.wav");
        const outPath = path.join(shortDir, "dubbed.mp3");
        await fsp.writeFile(inPath, wavBuffer);
        await options.onSpeechTrack?.(inPath).catch(() => {});
        await encodeSpeechMp3(inPath, outPath, options.title, options.voiceLabel, finalDurationSec);
        return {
          mp3Buffer: await fsp.readFile(outPath),
          mimeType: "audio/mpeg",
          peaks,
          durationSeconds: finalDurationSec,
          alignedSegments,
        };
      } catch {
        // Falls back to the plain encode below.
      } finally {
        await fsp.rm(shortDir, { recursive: true, force: true }).catch(() => {});
      }
    }
    const encoded = await postProcessWav(wavBuffer, OUTPUT_SAMPLE_RATE, {
      format: "mp3",
      bitrate: 192,
      speed: 1,
      pitch: 1,
      metadata: true,
      aiSpeechLabel: true,
      voiceName: options.voiceLabel,
      title: options.title.slice(0, 64) || "frebies dubbed audio",
    });

    return {
      mp3Buffer: encoded.buffer,
      mimeType: encoded.mimeType,
      peaks,
      durationSeconds: finalDurationSec,
      alignedSegments,
    };
  }

  // Memory-safe chunked WAV writer for up to 2 hours or background ducking mix
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dub-assemble-"));
  const speechWavPath = path.join(workDir, "speech_canvas.wav");
  const outMp3Path = path.join(workDir, "dubbed.mp3");

  try {
    const CHUNK_FRAMES = OUTPUT_SAMPLE_RATE * 20; // 20s rolling window (~1.7MB float buffer)
    const fh = await fsp.open(speechWavPath, "w");
    const peakBuckets = 80;
    const bucketRaw = new Float32Array(peakBuckets);

    try {
      await fh.write(buildWavHeader(totalFrames * 2, OUTPUT_SAMPLE_RATE, 1, 16), 0, 44, 0);

      for (let winStart = 0; winStart < totalFrames; winStart += CHUNK_FRAMES) {
        const winLen = Math.min(CHUNK_FRAMES, totalFrames - winStart);
        const winEnd = winStart + winLen;
        const winFloat = new Float32Array(winLen);

        for (const place of placements) {
          const segSamples = Math.floor(place.pcm16.length / 2);
          const segStart = place.startSample;
          const segEnd = segStart + segSamples;
          if (segEnd <= winStart || segStart >= winEnd) continue;

          const overlapStart = Math.max(winStart, segStart);
          const overlapEnd = Math.min(winEnd, segEnd);
          for (let f = overlapStart; f < overlapEnd; f += 1) {
            winFloat[f - winStart] += place.pcm16.readInt16LE((f - segStart) * 2) / 32768;
          }
        }

        const winPcm = Buffer.allocUnsafe(winLen * 2);
        for (let i = 0; i < winLen; i += 1) {
          const sample = Math.max(-0.99, Math.min(0.99, winFloat[i]));
          const abs = Math.abs(sample);
          const bucket = Math.min(peakBuckets - 1, Math.floor(((winStart + i) / totalFrames) * peakBuckets));
          if (abs > bucketRaw[bucket]) bucketRaw[bucket] = abs;
          winPcm.writeInt16LE(Math.round(sample < 0 ? sample * 32768 : sample * 32767), i * 2);
        }

        await fh.write(winPcm, 0, winPcm.length, 44 + winStart * 2);
      }
    } finally {
      await fh.close();
    }

    await options.onSpeechTrack?.(speechWavPath).catch(() => {});

    const loudest = Math.max(...Array.from(bucketRaw), 0.001);
    const peaks = Array.from(bucketRaw).map((v) =>
      Math.max(0.06, Math.min(1, Math.pow(v / loudest, 0.72))),
    );

    if (!ffmpeg) {
      // No ffmpeg to encode with: the WAV goes out as it is, labelled as synthetic speech.
      const wavBuf = labelWavBytes(await fsp.readFile(speechWavPath));
      return {
        mp3Buffer: wavBuf,
        mimeType: "audio/wav",
        peaks,
        durationSeconds: finalDurationSec,
        alignedSegments,
      };
    }

    if (options.keepBackground && options.backgroundWavBuffer && options.backgroundWavBuffer.length > 44) {
      const mp3Buffer = await mixSpeechAndBackgroundToMp3({
        speechWavPath,
        speechDurationSec: finalDurationSec,
        backgroundWavBuffer: options.backgroundWavBuffer,
        backgroundLevel: options.backgroundLevel ?? 0.55,
        isInstrumentalStem: options.isInstrumentalStem,
        title: options.title.slice(0, 64) || "frebies dubbed audio",
        voiceLabel: options.voiceLabel,
        outMp3Path,
      });
      return {
        mp3Buffer,
        mimeType: "audio/mpeg",
        peaks,
        durationSeconds: finalDurationSec,
        alignedSegments,
      };
    }

    await encodeSpeechMp3(speechWavPath, outMp3Path, options.title, options.voiceLabel, finalDurationSec);
    const mp3Buffer = await fsp.readFile(outMp3Path);
    return {
      mp3Buffer,
      mimeType: "audio/mpeg",
      peaks,
      durationSeconds: finalDurationSec,
      alignedSegments,
    };
  } finally {
    await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Speech-only track to MP3, through the voice clean-up and a comfortable loudness. */
async function encodeSpeechMp3(
  inWavPath: string,
  outMp3Path: string,
  title: string,
  voiceLabel: string,
  durationSec: number,
): Promise<void> {
  await runMediaTool(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      ...wavInputArgs(inWavPath),
      "-af",
      `${SPEECH_POLISH},${SPEECH_LOUDNESS}`,
      "-ar",
      String(OUTPUT_SAMPLE_RATE),
      "-ac",
      "2",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      "-metadata",
      `title=${title.slice(0, 64) || "frebies dubbed audio"}`,
      "-metadata",
      "artist=frebies AI Dubbing Studio",
      // Synthetic speech: the label is the comment and the description (lib/media/ai-label.ts).
      ...aiLabelArgs("mp3"),
      outMp3Path,
    ],
    { timeoutMs: mediaTimeoutMs(durationSec, MIX_MS_PER_SEC, MIX_TIMEOUT_CEILING_MS) },
  );
}

/**
 * One edited line, ready to drop into the voice track: trimmed, at the track's rate, sped up only as
 * much as its place needs (never past the usual 1.3×) or slowed a touch to fill the original line's
 * time, levelled like every other line and with soft edges.
 */
export async function fitEditedLine(
  rawWav: Buffer,
  opts: { windowSec: number; slotSec: number },
): Promise<{ pcm16Mono: Buffer; durationSec: number; speed: number }> {
  if (!(Number.isFinite(opts.windowSec) && opts.windowSec > 0 && Number.isFinite(opts.slotSec) && opts.slotSec > 0)) {
    throw badRequest("A line has a missing or invalid time.", "BAD_SEGMENT_TIME");
  }
  const parsed = parseWav(rawWav);
  const cleaned = trimChunkSilence(parsed.pcmData, parsed.sampleRate, parsed.numChannels, parsed.bitsPerSample);
  const spokenSec = cleaned.length / ((parsed.bitsPerSample / 8) * parsed.numChannels) / parsed.sampleRate;
  const speed =
    spokenSec > opts.windowSec
      ? Math.min(MAX_ATEMPO, spokenSec / opts.windowSec)
      : Math.max(MIN_ATEMPO, Math.min(1, spokenSec / Math.min(opts.windowSec, opts.slotSec)));
  const fitted = await normalizeAndFitWav(rawWav, OUTPUT_SAMPLE_RATE, speed);
  const pcm = Buffer.from(fitted.pcm16Mono);
  levelSegmentSpeechRms(pcm, OUTPUT_SAMPLE_RATE);
  applySoftEdgeFades(pcm, OUTPUT_SAMPLE_RATE);
  return { pcm16Mono: pcm, durationSec: pcm.length / 2 / OUTPUT_SAMPLE_RATE, speed };
}

/**
 * The voice track with some lines swapped: each old line is faded out of its place and the new one is
 * laid in at the same start. A new line never runs into the next line: past `limitEndSec` it fades out.
 */
export function replaceLinesInSpeechTrack(
  speechWav: Buffer,
  swaps: Array<{ oldStartSec: number; oldEndSec: number; startSec: number; limitEndSec: number; pcm16Mono: Buffer }>,
): Buffer {
  const parsed = parseWav(speechWav);
  if (parsed.bitsPerSample !== 16 || parsed.numChannels !== 1) throw new Error("Unexpected voice track format.");
  // Every time is checked before the track is touched: numbers, not negative, never ending before they start.
  assertValidSegmentTimes(
    swaps.flatMap((swap) => [
      { startSec: swap.oldStartSec, endSec: swap.oldEndSec },
      { startSec: swap.startSec, endSec: swap.limitEndSec },
    ]),
  );
  const rate = parsed.sampleRate;
  let pcm = Buffer.from(parsed.pcmData);
  // A new line may run on past the track's end, but never more than a few seconds.
  const maxSamples = Math.floor(pcm.length / 2) + Math.round(rate * OUTPUT_TAIL_SEC);
  const edge = Math.round(rate * 0.012);
  for (const swap of swaps) {
    // Lines never overlap and each already fades in and out, so the old one simply goes silent.
    const samples = Math.floor(pcm.length / 2);
    const a = Math.min(samples, Math.max(0, Math.round(swap.oldStartSec * rate)));
    const b = Math.min(samples, Math.round(swap.oldEndSec * rate) + Math.round(rate * 0.005));
    pcm.fill(0, a * 2, Math.max(a, b) * 2);
    const start = Math.round(swap.startSec * rate);
    const limit = Math.round(swap.limitEndSec * rate);
    const newLen = Math.floor(swap.pcm16Mono.length / 2);
    const end = Math.min(maxSamples, start + newLen, Math.max(start + edge * 2, limit));
    if (end <= start) continue;
    if (end * 2 > pcm.length) {
      pcm = Buffer.concat([pcm, Buffer.alloc(end * 2 - pcm.length)]);
    }
    const fadeOut = Math.round(rate * 0.03);
    for (let i = start; i < end; i += 1) {
      let v = swap.pcm16Mono.readInt16LE((i - start) * 2);
      // Cut short at the next line: faded out instead of clipped off.
      if (end < start + newLen && i > end - fadeOut) v = Math.round(v * ((end - i) / fadeOut));
      const mixed = pcm.readInt16LE(i * 2) + v;
      pcm.writeInt16LE(Math.max(-32768, Math.min(32767, mixed)), i * 2);
    }
  }
  return buildWav(pcm, rate, 1, 16, 1);
}

/** Mixes a voice track over its bed again (or alone), exactly as a new dub is mixed. */
export async function remixSpeechTrack(params: {
  speechWav: Buffer;
  bedWav: Buffer | null;
  backgroundLevel: number;
  isInstrumentalStem: boolean;
  title: string;
  voiceLabel: string;
}): Promise<{ mp3Buffer: Buffer; peaks: number[]; durationSeconds: number }> {
  if (!resolveFfmpegPath()) throw new Error("ffmpeg is needed to mix the dub.");
  const parsed = parseWav(params.speechWav);
  const peaks = computeWavPeaks(parsed.pcmData, 16, 1, 80);
  const durationSeconds = Number((parsed.pcmData.length / 2 / parsed.sampleRate).toFixed(2));
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "frebies-dub-remix-"));
  try {
    const speechPath = path.join(dir, "speech_canvas.wav");
    const outPath = path.join(dir, "dubbed.mp3");
    await fsp.writeFile(speechPath, params.speechWav);
    const title = params.title.slice(0, 64) || "frebies dubbed audio";
    if (params.bedWav && params.bedWav.length > 44) {
      const mp3Buffer = await mixSpeechAndBackgroundToMp3({
        speechWavPath: speechPath,
        speechDurationSec: durationSeconds,
        backgroundWavBuffer: params.bedWav,
        backgroundLevel: params.backgroundLevel,
        isInstrumentalStem: params.isInstrumentalStem,
        title,
        voiceLabel: params.voiceLabel,
        outMp3Path: outPath,
      });
      return { mp3Buffer, peaks, durationSeconds };
    }
    await encodeSpeechMp3(speechPath, outPath, title, params.voiceLabel, durationSeconds);
    return { mp3Buffer: await fsp.readFile(outPath), peaks, durationSeconds };
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
