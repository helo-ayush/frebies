import type { AudioAnalysis, AudioEngine, RunOutput, RunPlan } from "./local-engine";
import type { AudioFormat, ConverterSettings } from "./model";

export const MIME: Record<AudioFormat, string> = {
  mp3: "audio/mpeg",
  wav: "audio/wav",
  m4a: "audio/mp4",
  ogg: "audio/ogg",
};

const NORMALIZE_TARGET = 0.891; // -1 dBFS
/** WAV sizes are 32-bit: past this the file is written as RF64, which keeps going. */
const WAV_RF64_FROM = 4_000_000_000;

/** Seconds as ffmpeg reads them, to the microsecond. */
export function seconds(value: number): string {
  return Math.max(0, value).toFixed(6);
}

/** The PCM codec for a WAV result. */
export function wavCodec(bits: number, float: boolean): string {
  if (float) return bits === 64 ? "pcm_f64le" : "pcm_f32le";
  if (bits === 8) return "pcm_u8";
  if (bits === 24) return "pcm_s24le";
  if (bits === 32) return "pcm_s32le";
  return "pcm_s16le";
}

/** Encoder and container arguments for one output format. */
export function encodeArgs(
  format: AudioFormat,
  options: { bitrate: number; vbr: boolean; wav: { codec: string; bytes: number } },
): string[] {
  if (format === "mp3") {
    return ["-c:a", "libmp3lame", ...(options.vbr ? ["-q:a", "2"] : ["-b:a", `${options.bitrate}k`]), "-f", "mp3"];
  }
  if (format === "ogg") {
    return ["-c:a", "libvorbis", ...(options.vbr ? ["-q:a", "4"] : ["-b:a", `${options.bitrate}k`]), "-f", "ogg"];
  }
  if (format === "m4a") {
    return ["-c:a", "aac", "-b:a", `${options.bitrate}k`, "-movflags", "+faststart", "-f", "ipod"];
  }
  return ["-c:a", options.wav.codec, ...(options.wav.bytes > WAV_RF64_FROM ? ["-rf64", "auto"] : []), "-f", "wav"];
}

export function metadataArgs(title: string, artist: string): string[] {
  const args: string[] = [];
  if (title.trim()) args.push("-metadata", `title=${title.trim()}`);
  if (artist.trim()) args.push("-metadata", `artist=${artist.trim()}`);
  return args;
}

export type ConversionPlan = RunPlan & {
  /** The part of the source that ends up in the result, in seconds. */
  start: number;
  end: number;
};

/**
 * The ffmpeg run for one conversion. ffmpeg reads the original file, so nothing is decoded ahead:
 * trimming silence, mono, normalizing and resampling all happen in one pass, sized from the analysis.
 */
export function conversionPlan(analysis: AudioAnalysis, settings: ConverterSettings): ConversionPlan {
  const filters: string[] = [];
  let start = 0;
  let end = analysis.duration;

  if (settings.trimSilence && analysis.sound) {
    const kept = analysis.sound.end - analysis.sound.start;
    if (kept >= 0.2) {
      start = analysis.sound.start;
      end = analysis.sound.end;
    }
  }
  // Always ends at the measured length: ffmpeg would otherwise keep an AAC file's encoder padding.
  filters.push(`atrim=start=${seconds(start)}:end=${seconds(end)}`, "asetpts=N/SR/TB");

  const channels = settings.channels === "mono" ? 1 : 2;
  const mixToMono = channels === 1 && analysis.channels === 2;
  if (mixToMono) filters.push("pan=mono|c0=0.5*c0+0.5*c1");

  if (settings.normalize) {
    const peak = mixToMono ? analysis.monoPeak : analysis.peak;
    if (Number.isFinite(peak) && peak >= 1e-6) {
      const gain = NORMALIZE_TARGET / peak;
      if (Math.abs(gain - 1) >= 1e-4) filters.push(`volume=${gain.toFixed(6)}:precision=float`);
    }
  }

  const length = Math.max(0, end - start);
  const bytesPerSample = settings.bitDepth / 8;
  const wavBytes = length * settings.sampleRate * channels * bytesPerSample;
  const args = [
    "-hide_banner",
    "-loglevel", "info",
    "-i", "@in",
    "-map", "0:a:0",
    "-map_metadata", "-1",
    "-af", filters.join(","),
    "-ac", String(channels),
    "-ar", String(settings.sampleRate),
    ...(settings.metadata ? metadataArgs(settings.title, settings.artist) : []),
    ...encodeArgs(settings.format, {
      bitrate: settings.bitrate,
      vbr: settings.vbr,
      wav: {
        codec: settings.bitDepth === 32 ? "pcm_f32le" : wavCodec(settings.bitDepth, false),
        bytes: wavBytes,
      },
    }),
    "@out",
  ];
  const bytes = settings.format === "wav" ? wavBytes : (length * Math.max(settings.bitrate, 192) * 1000) / 8;
  return { args, ext: settings.format, mime: MIME[settings.format], seconds: length, bytes, start, end };
}

export type ConversionResult = {
  output: RunOutput;
  /** The part of the source the result holds, in seconds. */
  start: number;
  end: number;
};

export async function convertAudio(
  engine: AudioEngine,
  file: File,
  analysis: AudioAnalysis,
  settings: ConverterSettings,
  onProgress: (value: number, label: string) => void,
): Promise<ConversionResult> {
  const plan = conversionPlan(analysis, settings);
  const name = settings.format.toUpperCase();
  const output = await engine.run(file, plan, (value, stage) => {
    const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
    if (stage === "Working") onProgress(value, `Converting to ${name} · ${percent}%`);
    else if (stage === "Getting the audio engine") onProgress(value, `Downloading engine · ${percent}%`);
    else onProgress(value, `${stage}…`);
  });
  return { output, start: plan.start, end: plan.end };
}
