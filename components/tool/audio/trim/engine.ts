import type { AudioSelection } from "../AudioPlayer";
import type { AudioAnalysis, AudioEngine, RunOutput, RunPlan } from "../converter/local-engine";
import { MIME, encodeArgs, metadataArgs, seconds, wavCodec } from "../converter/engine";
import type { TrimSettings } from "./model";

/** Decoding starts this long before the cut, so lossy decoders have settled when the kept part begins. */
const PREROLL_SECONDS = 1;

/**
 * Codecs whose files ffmpeg seeks in to the exact sample (checked: PCM WAV, MP3, AAC in M4A, Vorbis).
 * Others, like ADPCM WAV, land a few thousand samples off after a seek, so they are decoded from the
 * start instead: slower on long files, but the cut stays exact. "" is a small MP3, M4A or OGG.
 */
const SEEKS_EXACTLY = /^(|pcm_\w+|mp3\w*|aac|alac|vorbis|opus|flac)$/;

/**
 * The ffmpeg run for one trim. ffmpeg seeks in the original file, decodes from just before the cut
 * and keeps exactly the selected samples, so the cut lands on the sample at any length of file.
 * WAV keeps its own sample format (no quality change); MP3, M4A and OGG are encoded once.
 */
export function trimPlan(
  analysis: AudioAnalysis,
  selection: AudioSelection,
  settings: TrimSettings,
  title: string,
): RunPlan {
  const total = analysis.duration;
  const start = Math.min(Math.max(0, selection.start), total);
  const end = Math.min(Math.max(start, selection.end), total);
  const length = end - start;
  const preroll = SEEKS_EXACTLY.test(analysis.codec) ? Math.min(start, PREROLL_SECONDS) : start;
  const seek = start - preroll;

  const filters = [`atrim=start=${seconds(preroll)}:end=${seconds(preroll + length)}`, "asetpts=N/SR/TB"];
  const requested = settings.fadeIn + settings.fadeOut;
  const scale = requested > length && requested > 0 ? length / requested : 1;
  const fadeIn = settings.fadeIn * scale;
  const fadeOut = settings.fadeOut * scale;
  if (fadeIn > 0) filters.push(`afade=t=in:st=0:d=${seconds(fadeIn)}:curve=hsin`);
  if (fadeOut > 0) filters.push(`afade=t=out:st=${seconds(length - fadeOut)}:d=${seconds(fadeOut)}:curve=hsin`);

  const pcm = analysis.pcm;
  const wavBits = pcm?.bits ?? 16;
  const wavBytes = length * analysis.sampleRate * analysis.channels * (wavBits / 8);
  const args = [
    "-hide_banner",
    "-loglevel", "info",
    ...(seek > 0 ? ["-ss", seconds(seek)] : []),
    "-i", "@in",
    "-map", "0:a:0",
    "-map_metadata", "-1",
    "-af", filters.join(","),
    ...(settings.metadata ? metadataArgs(title, "") : []),
    ...encodeArgs(settings.format, {
      bitrate: settings.bitrate,
      vbr: false,
      wav: {
        codec: pcm ? wavCodec(pcm.bits, pcm.float) : "pcm_s16le",
        bytes: wavBytes,
      },
    }),
    "@out",
  ];
  const bytes = settings.format === "wav" ? wavBytes : (length * settings.bitrate * 1000) / 8;
  return { args, ext: settings.format, mime: MIME[settings.format], seconds: length, bytes };
}

export async function trimAudio(
  engine: AudioEngine,
  file: File,
  analysis: AudioAnalysis,
  selection: AudioSelection,
  settings: TrimSettings,
  title: string,
  onProgress: (value: number, label: string) => void,
): Promise<RunOutput> {
  const plan = trimPlan(analysis, selection, settings, title);
  const name = settings.format.toUpperCase();
  return engine.run(file, plan, (value, stage) => {
    const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
    if (stage === "Working") onProgress(value, `Trimming to ${name} · ${percent}%`);
    else if (stage === "Getting the audio engine") onProgress(value, `Downloading engine · ${percent}%`);
    else onProgress(value, `${stage}…`);
  });
}
