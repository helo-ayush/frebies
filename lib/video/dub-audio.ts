import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildAtempoChain,
  buildWav,
  computeWavPeaks,
  parseWav,
  postProcessWav,
  resolveFfmpegPath,
  trimChunkSilence,
} from "@/lib/audio/wav-utils";
import type { DubAlignedSegment, DubSegment } from "./dub-types";

const execFileAsync = promisify(execFile);

const OUTPUT_SAMPLE_RATE = 44_100;

/**
 * Voice clean-up for every dubbed track. Cloned TTS voices carry a heavy chest resonance
 * (most of their energy sits at 150-300 Hz) and little presence, which plays back as a boomy,
 * speaker-shaking voice. Rumble goes, the boom is eased, a little clarity comes back, and
 * the loudest syllables are held in gently.
 */
const SPEECH_POLISH =
  "highpass=f=90,equalizer=f=220:t=q:w=1.0:g=-4,equalizer=f=3200:t=q:w=1.2:g=2.5," +
  "acompressor=threshold=-22dB:ratio=2:attack=12:release=160";
/** Speech-only output: a steady, comfortable -18 LUFS with headroom, instead of maximum loudness. */
const SPEECH_LOUDNESS = "loudnorm=I=-18:TP=-1.5:LRA=7";
const MIN_ATEMPO = 0.90;
const MAX_ATEMPO = 1.18;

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
  const needsTempo = Math.abs(clampedTempo - 1) > 0.03;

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
      "-i",
      inPath,
      ...(filters.length > 0 ? ["-filter:a", filters.join(",")] : []),
      "-ar",
      String(targetSampleRate),
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      outPath,
    ];

    await execFileAsync(ffmpeg, args);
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

/** Smooth leading/trailing 10ms fade to prevent clicks when mixing on a timeline canvas. */
function applySoftEdgeFades(pcm16: Buffer, sampleRate: number): void {
  const totalSamples = Math.floor(pcm16.length / 2);
  const fadeSamples = Math.min(Math.floor(sampleRate * 0.01), Math.floor(totalSamples / 4));
  if (fadeSamples <= 1) return;

  for (let i = 0; i < fadeSamples; i += 1) {
    const gainIn = i / fadeSamples;
    const inByte = i * 2;
    pcm16.writeInt16LE(Math.round(pcm16.readInt16LE(inByte) * gainIn), inByte);

    const outIdx = totalSamples - 1 - i;
    const outByte = outIdx * 2;
    pcm16.writeInt16LE(Math.round(pcm16.readInt16LE(outByte) * gainIn), outByte);
  }
}

/**
 * Per-chunk speech RMS loudness leveling (~ -18 dBFS active speech RMS with smooth
 * soft-knee ceiling at -0.6 dBFS) so independently synthesized segments sound like one cohesive take.
 */
function levelSegmentSpeechRms(pcm16Mono: Buffer, sampleRate: number): void {
  const totalSamples = Math.floor(pcm16Mono.length / 2);
  if (sampleRate <= 0 || totalSamples < Math.floor(sampleRate * 0.15)) return;

  const winSamples = Math.max(1, Math.floor(sampleRate * 0.02));
  const numWins = Math.floor(totalSamples / winSamples);
  if (numWins === 0) return;

  let activeWinCount = 0;
  let activeRmsSqSum = 0;

  for (let w = 0; w < numWins; w += 1) {
    const start = w * winSamples;
    const end = start + winSamples;
    let sumSq = 0;
    for (let s = start; s < end; s += 1) {
      const val = pcm16Mono.readInt16LE(s * 2);
      sumSq += val * val;
    }
    const meanSq = sumSq / winSamples;
    const rms = Math.sqrt(meanSq);
    if (rms > 350) {
      activeWinCount += 1;
      activeRmsSqSum += meanSq;
    }
  }

  if (activeWinCount === 0) return;
  const activeRms = Math.sqrt(activeRmsSqSum / activeWinCount);
  if (activeRms < 120) return;

  // About -18 dBFS of active speech, and at most +5 dB: a quiet line is lifted, not pumped,
  // so the first syllable after a gap never lands far louder than the rest.
  const targetActiveRms = 4000;
  const gain = Math.max(0.55, Math.min(1.8, targetActiveRms / activeRms));
  if (Math.abs(gain - 1) <= 0.06) return;

  for (let i = 0; i < totalSamples; i += 1) {
    let val = pcm16Mono.readInt16LE(i * 2) * gain;
    const abs = Math.abs(val);
    if (abs > 28_000) {
      const excess = abs - 28_000;
      const limited = 28_000 + (2500 * excess) / (excess + 2500);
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
 * Mix optional original audio bed ducked underneath active speech windows into a single stereo MP3 via ffmpeg.
 */
async function mixSpeechAndBackgroundToMp3(params: {
  speechWavPath: string;
  backgroundWavBuffer: Buffer;
  backgroundLevel: number;
  isInstrumentalStem?: boolean;
  title: string;
  voiceLabel: string;
  outMp3Path: string;
  ffmpeg: string;
}): Promise<Buffer> {
  const bgPath = path.join(path.dirname(params.speechWavPath), "bg.wav");
  const preparedBg = boostInstrumentalPresence(params.backgroundWavBuffer, params.isInstrumentalStem);
  await fsp.writeFile(bgPath, preparedBg);

  const bgGain = Math.max(0.05, Math.min(0.85, params.backgroundLevel));
  // For clean BS-RoFormer stereo stems, preserve true 1:1 original loudness (default 0.55 -> ~1.16x,
  // compensating BS-RoFormer's ~0.8 dB separation attenuation) with transparent sidechain pocket (-1 to -1.5 dB).
  const bgVolume = params.isInstrumentalStem
    ? Math.min(1.55, Math.max(0.35, 0.25 + bgGain * 1.65))
    : Math.max(0.22, bgGain * 1.35);
  const scRatio = params.isInstrumentalStem ? 1.35 : 4.5;
  const scThreshold = params.isInstrumentalStem ? 0.14 : 0.025;
  const scAttack = params.isInstrumentalStem ? 35 : 30;
  const scRelease = params.isInstrumentalStem ? 320 : 280;

  // Transparent vocal polish + musical stereo sidechain ducking on the instrumental bed.
  // Use duration=longest so speech extending slightly past the background bed is NEVER truncated.
  const filterComplex =
    `[0:a]aresample=${OUTPUT_SAMPLE_RATE},${SPEECH_POLISH},aformat=sample_fmts=fltp:channel_layouts=stereo[sp];` +
    `[sp]asplit=2[sp_sc][sp_mix];` +
    `[1:a]aresample=${OUTPUT_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${bgVolume.toFixed(2)}[bg];` +
    `[bg][sp_sc]sidechaincompress=threshold=${scThreshold}:ratio=${scRatio}:attack=${scAttack}:release=${scRelease}:makeup=1[bg_ducked];` +
    `[bg_ducked][sp_mix]amix=inputs=2:duration=longest:dropout_transition=0.25:normalize=0,alimiter=limit=0.96[aout]`;

  try {
    await execFileAsync(params.ffmpeg, [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      params.speechWavPath,
      "-i",
      bgPath,
      "-filter_complex",
      filterComplex,
      "-map",
      "[aout]",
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
      "-metadata",
      `comment=Voice: ${params.voiceLabel}`,
      params.outMp3Path,
    ]);
  } catch {
    // Simple constant-ducked fallback mix if sidechaincompress isn't supported in a build
    const simpleFilter =
      `[1:a]aresample=${OUTPUT_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo,volume=${bgVolume.toFixed(2)}[bg];` +
      `[0:a]aresample=${OUTPUT_SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[sp];` +
      `[bg][sp]amix=inputs=2:duration=longest:normalize=0[aout]`;
    await execFileAsync(params.ffmpeg, [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      "-i",
      params.speechWavPath,
      "-i",
      bgPath,
      "-filter_complex",
      simpleFilter,
      "-map",
      "[aout]",
      "-ac",
      "2",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "192k",
      params.outMp3Path,
    ]);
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
}): Promise<{
  mp3Buffer: Buffer;
  mimeType: "audio/mpeg" | "audio/wav";
  peaks: number[];
  durationSeconds: number;
  alignedSegments: DubAlignedSegment[];
}> {
  const { segments, rawWavs, syncToTimeline } = options;
  if (segments.length !== rawWavs.length || segments.length === 0) {
    throw new Error("Segment count mismatch while assembling dubbed audio.");
  }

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
  let cursorSec = 0;
  let canvasEndSec = Math.max(1, options.totalDurationSec);

  // Pass 2: Place & time-fit each segment with breath preservation and damped tempo curves.
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const prevSeg = i > 0 ? segments[i - 1] : null;
    const nextSeg = segments[i + 1];
    const spokenSec = spokenSecs[i];

    const originalSlotSec = Math.max(0.45, seg.endSec - seg.startSec);
    const sameSpeaker = prevSeg ? (seg.speaker ?? 0) === (prevSeg.speaker ?? 0) : false;
    const originalInterGapSec = prevSeg ? Math.max(0, seg.startSec - prevSeg.endSec) : seg.startSec;
    const minBreathGapSec = sameSpeaker ? 0.2 : 0.3;

    // Layer 4a (Elastic Onset + Breath Preservation): maintain at least 200–300ms human breath
    // between sentences, and only pull earlier when genuine extra dead air (> naturalPauseFloor) exists.
    let targetStartSec = Math.max(0, seg.startSec);
    if (syncToTimeline && i > 0) {
      if (cursorSec + minBreathGapSec < seg.startSec) {
        const rawGapSec = seg.startSec - cursorSec;
        const naturalPauseFloor = sameSpeaker
          ? Math.min(0.48, Math.max(0.26, originalInterGapSec + 0.12))
          : Math.min(0.65, Math.max(0.36, originalInterGapSec + 0.16));
        if (rawGapSec > naturalPauseFloor + 0.14 && originalInterGapSec < 0.85) {
          const pullBackSec = Math.min(
            sameSpeaker ? 0.65 : 0.32,
            (rawGapSec - naturalPauseFloor) * (sameSpeaker ? 0.6 : 0.38),
          );
          targetStartSec = Math.max(cursorSec + minBreathGapSec, seg.startSec - pullBackSec);
        }
      } else if (cursorSec + minBreathGapSec > seg.startSec) {
        targetStartSec = cursorSec + minBreathGapSec;
      }
    }
    const wasPulledEarly = targetStartSec < seg.startSec - 0.02;

    // 1-step lookahead: borrow into upcoming segment spare time before applying speed-up
    const nextOriginalSlot = nextSeg ? Math.max(0.45, nextSeg.endSec - nextSeg.startSec) : 0;
    const nextSpareSec = nextSeg ? Math.max(0, nextOriginalSlot - spokenSecs[i + 1]) : 0;
    const borrowCap = 0.45 + Math.min(0.45, nextSpareSec * 0.7);

    const slotEndLimit = nextSeg
      ? Math.max(
          seg.endSec,
          Math.min(seg.endSec + borrowCap, nextSeg.startSec - minBreathGapSec + borrowCap),
        )
      : Math.max(seg.endSec + 1.2, options.totalDurationSec);
    const availableWindowSec = Math.max(0.55, slotEndLimit - Math.min(seg.startSec, targetStartSec));

    // Layer 3 (Wide 1.00x Natural Speed Deadband + Damped Tempo Curve):
    // For IndexTTS 2.5 (nativeDurationSynced), keep an extra-wide 1.00x deadband so BigVGAN audio stays untouched.
    const highDeadband = options.nativeDurationSynced ? 1.12 : 1.08;
    const lowDeadband = options.nativeDurationSynced ? 0.82 : 0.85;
    const tempoCeiling = options.nativeDurationSynced ? 1.14 : MAX_ATEMPO;
    let desiredTempo = 1;
    if (syncToTimeline && spokenSec > availableWindowSec * highDeadband) {
      const rawTempo = spokenSec / availableWindowSec;
      desiredTempo = Math.min(tempoCeiling, 1 + (rawTempo - 1) * 0.7);
    } else if (syncToTimeline && spokenSec < originalSlotSec * lowDeadband) {
      desiredTempo = Math.max(MIN_ATEMPO, spokenSec / (originalSlotSec * 0.92));
    }

    const fitted = await normalizeAndFitWav(rawWavs[i], OUTPUT_SAMPLE_RATE, desiredTempo);

    // Layer 2 (Conservative Internal Pause Expansion): only soften shorter lines that did not speed up.
    let copyPcm = Buffer.from(fitted.pcm16Mono);
    if (syncToTimeline && desiredTempo <= 1.0 && originalSlotSec - fitted.durationSec > 0.28) {
      copyPcm = Buffer.from(
        expandInternalClausePauses(copyPcm, OUTPUT_SAMPLE_RATE, originalSlotSec - fitted.durationSec),
      );
    }
    levelSegmentSpeechRms(copyPcm, OUTPUT_SAMPLE_RATE);
    applySoftEdgeFades(copyPcm, OUTPUT_SAMPLE_RATE);

    const segmentDurationSec = copyPcm.length / 2 / OUTPUT_SAMPLE_RATE;

    // Layer 4b (Subtle Slot Centering): center slightly short phrases inside their visual window.
    if (syncToTimeline && !wasPulledEarly && segmentDurationSec < originalSlotSec - 0.18) {
      const leadHeadroom = Math.max(0, slotEndLimit - (targetStartSec + segmentDurationSec) - 0.05);
      const leadCenterSec = Math.min(
        0.14,
        (originalSlotSec - segmentDurationSec) * 0.22,
        leadHeadroom,
      );
      if (leadCenterSec > 0.02) {
        targetStartSec += leadCenterSec;
      }
    }

    const startSec = Math.max(cursorSec > 0 ? cursorSec + minBreathGapSec : 0, targetStartSec);
    const alignedEndSec = startSec + segmentDurationSec;
    cursorSec = alignedEndSec;
    canvasEndSec = Math.max(canvasEndSec, alignedEndSec + 0.15);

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
        await encodeSpeechMp3(ffmpeg, inPath, outPath, options.title, options.voiceLabel);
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

    const loudest = Math.max(...Array.from(bucketRaw), 0.001);
    const peaks = Array.from(bucketRaw).map((v) =>
      Math.max(0.06, Math.min(1, Math.pow(v / loudest, 0.72))),
    );

    if (!ffmpeg) {
      const wavBuf = await fsp.readFile(speechWavPath);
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
        backgroundWavBuffer: options.backgroundWavBuffer,
        backgroundLevel: options.backgroundLevel ?? 0.55,
        isInstrumentalStem: options.isInstrumentalStem,
        title: options.title.slice(0, 64) || "frebies dubbed audio",
        voiceLabel: options.voiceLabel,
        outMp3Path,
        ffmpeg,
      });
      return {
        mp3Buffer,
        mimeType: "audio/mpeg",
        peaks,
        durationSeconds: finalDurationSec,
        alignedSegments,
      };
    }

    await encodeSpeechMp3(ffmpeg, speechWavPath, outMp3Path, options.title, options.voiceLabel);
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
  ffmpeg: string,
  inWavPath: string,
  outMp3Path: string,
  title: string,
  voiceLabel: string,
): Promise<void> {
  await execFileAsync(ffmpeg, [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    inWavPath,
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
    "-metadata",
    `comment=Voice: ${voiceLabel}`,
    outMp3Path,
  ]);
}
