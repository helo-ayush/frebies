/**
 * What the free audio tools learn about a file before they touch it: its length, rate and channels,
 * a waveform, the loudest sample and where the sound starts and stops. Shared by the audio worker
 * (which reads big files a slice at a time) and the page (which decodes small files in one go).
 * Nothing here keeps the decoded audio: every slice is measured and dropped.
 */

/** About -50 dBFS: quieter than this counts as silence for "Trim silence". */
export const SILENCE_LEVEL = 0.00316;
/** Sound kept on each side of the trimmed silence. */
export const EDGE_PAD_SECONDS = 0.08;
/** Waveform columns measured per file; the player draws fewer and picks the loudest. */
export const TARGET_BINS = 2000;

export type ScanResult = {
  frames: number;
  sampleRate: number;
  channels: number;
  /** Loudest sample on any channel, 1 = full scale. */
  peak: number;
  /** Loudest sample of the two channels mixed to mono (stereo files; else the peak). */
  monoPeak: number;
  /** First and last frame above SILENCE_LEVEL, or -1 when the file is silent. */
  firstLoud: number;
  lastLoud: number;
  /** Loudest sample in each run of binFrames frames. */
  bins: number[];
  binFrames: number;
};

export type AudioAnalysis = {
  duration: number;
  frames: number;
  sampleRate: number;
  channels: number;
  /** Codec as ffmpeg names it ("mp3", "aac", "vorbis", "pcm_s16le", …), when known. */
  codec: string;
  /** For PCM WAV: bits each sample is stored in (8, 16, 24, 32 or 64) and whether they are floats. */
  pcm?: { bits: number; float: boolean };
  peak: number;
  monoPeak: number;
  /** Where the sound starts and stops, padded, in seconds. Null when the whole file is silent. */
  sound: { start: number; end: number } | null;
  /** Waveform heights, 0–1, ready to draw. */
  peaks: number[];
};

export function binFramesFor(estimatedFrames: number): number {
  return Math.max(1, Math.ceil(Math.max(1, estimatedFrames) / TARGET_BINS));
}

/** Running measurements over interleaved float samples, one slice at a time. */
export class SampleStats {
  readonly channels: number;
  readonly sampleRate: number;
  readonly binFrames: number;
  bins: number[] = [];
  frame = 0;
  peak = 0;
  monoPeak = 0;
  firstLoud = -1;
  lastLoud = -1;
  private current = 0;
  private inBin = 0;

  constructor(channels: number, sampleRate: number, estimatedFrames: number) {
    this.channels = Math.max(1, channels);
    this.sampleRate = sampleRate;
    this.binFrames = binFramesFor(estimatedFrames);
  }

  /** `samples` holds `frames` interleaved frames. */
  add(samples: Float32Array, frames: number): void {
    const channels = this.channels;
    const binFrames = this.binFrames;
    const bins = this.bins;
    let frame = this.frame;
    let current = this.current;
    let inBin = this.inBin;
    let peak = this.peak;
    let monoPeak = this.monoPeak;
    let firstLoud = this.firstLoud;
    let lastLoud = this.lastLoud;
    let index = 0;
    for (let f = 0; f < frames; f += 1) {
      let loudest = 0;
      if (channels === 2) {
        const left = samples[index];
        const right = samples[index + 1];
        index += 2;
        const a = left < 0 ? -left : left;
        const b = right < 0 ? -right : right;
        loudest = a > b ? a : b;
        const mixed = (left + right) * 0.5;
        const m = mixed < 0 ? -mixed : mixed;
        if (m > monoPeak) monoPeak = m;
      } else {
        for (let c = 0; c < channels; c += 1) {
          const value = samples[index];
          index += 1;
          const a = value < 0 ? -value : value;
          if (a > loudest) loudest = a;
        }
      }
      if (loudest > current) current = loudest;
      if (loudest > SILENCE_LEVEL) {
        if (firstLoud < 0) firstLoud = frame;
        lastLoud = frame;
      }
      frame += 1;
      inBin += 1;
      if (inBin === binFrames) {
        bins.push(current);
        if (current > peak) peak = current;
        current = 0;
        inBin = 0;
      }
    }
    this.frame = frame;
    this.current = current;
    this.inBin = inBin;
    this.peak = peak;
    this.monoPeak = channels === 2 ? monoPeak : 0;
    this.firstLoud = firstLoud;
    this.lastLoud = lastLoud;
  }

  /** Bins measured so far, including the one still filling. */
  partialBins(): number[] {
    return this.inBin > 0 ? [...this.bins, this.current] : this.bins.slice();
  }

  finish(): ScanResult {
    if (this.inBin > 0) {
      this.bins.push(this.current);
      if (this.current > this.peak) this.peak = this.current;
      this.current = 0;
      this.inBin = 0;
    }
    const peak = Number.isFinite(this.peak) ? this.peak : 0;
    return {
      frames: this.frame,
      sampleRate: this.sampleRate,
      channels: this.channels,
      peak,
      monoPeak: this.channels === 2 && Number.isFinite(this.monoPeak) ? this.monoPeak : peak,
      firstLoud: this.firstLoud,
      lastLoud: this.lastLoud,
      bins: this.bins,
      binFrames: this.binFrames,
    };
  }
}

/** Waveform heights from measured bins: the same curve the paid tools draw. */
export function displayPeaks(bins: readonly number[]): number[] {
  // Hiss in a silent file is not stretched into tall bars.
  let loudest = SILENCE_LEVEL;
  for (const value of bins) if (Number.isFinite(value) && value > loudest) loudest = value;
  return bins.map((value) =>
    Number.isFinite(value) ? Math.max(0.06, Math.min(1, Math.pow(value / loudest, 0.72))) : 0.06,
  );
}

/** A waveform still being read: what is known so far, then flat to the estimated end. */
export function partialPeaks(bins: readonly number[], expectedBins: number): number[] {
  const shown = displayPeaks(bins);
  const missing = Math.max(0, expectedBins - shown.length);
  return missing > 0 ? shown.concat(new Array<number>(missing).fill(0)) : shown;
}

/** At most one AAC frame of padding (two at high rates) is taken off the decoded length. */
const MAX_PADDING_FRAMES = 2048;

export function toAnalysis(
  scan: ScanResult,
  extra: { codec: string; pcm?: { bits: number; float: boolean }; containerFrames?: number },
): AudioAnalysis {
  const rate = scan.sampleRate || 1;
  // ffmpeg decodes the encoder's padding at the end of an AAC file; the container says where the sound
  // really stops, and players stop there too. Trust it when it is just short of what was decoded.
  const stated = extra.containerFrames ?? 0;
  const frames = stated > 0 && stated < scan.frames && scan.frames - stated <= MAX_PADDING_FRAMES ? stated : scan.frames;
  scan = { ...scan, frames, lastLoud: Math.min(scan.lastLoud, frames - 1) };
  const duration = scan.frames / rate;
  let sound: AudioAnalysis["sound"] = null;
  if (scan.firstLoud >= 0 && scan.lastLoud >= scan.firstLoud) {
    const pad = Math.round(EDGE_PAD_SECONDS * rate);
    const start = Math.max(0, scan.firstLoud - pad);
    const end = Math.min(scan.frames, scan.lastLoud + 1 + pad);
    sound = { start: start / rate, end: end / rate };
  }
  return {
    duration,
    frames: scan.frames,
    sampleRate: scan.sampleRate,
    channels: scan.channels,
    codec: extra.codec,
    pcm: extra.pcm,
    peak: scan.peak,
    monoPeak: scan.monoPeak,
    sound,
    peaks: displayPeaks(scan.bins),
  };
}

// ---------------------------------------------------------------- WAV headers

export type WavLayout = {
  channels: number;
  sampleRate: number;
  /** Bytes per sample as stored (1, 2, 3, 4 or 8). */
  bytesPerSample: number;
  /** Bits the samples really use (e.g. 24 in a 32-bit container). */
  bits: number;
  float: boolean;
  blockAlign: number;
  dataOffset: number;
  dataBytes: number;
};

/**
 * Reads the chunk list of a RIFF/RF64 WAVE file through `read(offset, length)` and returns where the
 * samples are, or null when the file is not plain PCM or float (ADPCM, µ-law and friends go to ffmpeg).
 */
export function parseWav(read: (offset: number, length: number) => Uint8Array, fileSize: number): WavLayout | null {
  const head = read(0, 12);
  if (head.length < 12) return null;
  const tag = ascii(head, 0, 4);
  if ((tag !== "RIFF" && tag !== "RF64") || ascii(head, 8, 4) !== "WAVE") return null;
  const rf64 = tag === "RF64";
  let rf64Data = -1;
  let format: Omit<WavLayout, "dataOffset" | "dataBytes"> | null = null;
  let offset = 12;
  for (let guard = 0; guard < 10_000 && offset + 8 <= fileSize; guard += 1) {
    const chunk = read(offset, 8);
    if (chunk.length < 8) break;
    const id = ascii(chunk, 0, 4);
    const view = new DataView(chunk.buffer, chunk.byteOffset, 8);
    const size = view.getUint32(4, true);
    const body = offset + 8;
    if (id === "ds64" && rf64) {
      const ds = read(body, Math.min(size, 28));
      if (ds.length >= 16) {
        const dv = new DataView(ds.buffer, ds.byteOffset, ds.length);
        rf64Data = dv.getUint32(8, true) + dv.getUint32(12, true) * 2 ** 32;
      }
    } else if (id === "fmt ") {
      const fmt = read(body, Math.min(size, 40));
      if (fmt.length < 16) return null;
      const dv = new DataView(fmt.buffer, fmt.byteOffset, fmt.length);
      let formatTag = dv.getUint16(0, true);
      const channels = dv.getUint16(2, true);
      const sampleRate = dv.getUint32(4, true);
      const blockAlign = dv.getUint16(12, true);
      let bits = dv.getUint16(14, true);
      if (formatTag === 0xfffe && fmt.length >= 26) {
        const valid = dv.getUint16(18, true);
        if (valid > 0) bits = valid;
        formatTag = dv.getUint16(24, true);
      }
      if (!channels || !sampleRate || !blockAlign || blockAlign % channels !== 0) return null;
      const bytesPerSample = blockAlign / channels;
      const float = formatTag === 3;
      if (formatTag !== 1 && !float) return null;
      if (float && bytesPerSample !== 4 && bytesPerSample !== 8) return null;
      if (!float && (bytesPerSample < 1 || bytesPerSample > 4)) return null;
      format = { channels, sampleRate, bytesPerSample, bits: bits || bytesPerSample * 8, float, blockAlign };
    } else if (id === "data") {
      if (!format) return null;
      const available = Math.max(0, fileSize - body);
      let dataBytes = rf64 && size === 0xffffffff && rf64Data >= 0 ? rf64Data : size;
      // Unfinished recordings leave 0 or a too-big size here: read to the end of the file instead.
      if (dataBytes === 0 || dataBytes > available) dataBytes = available;
      dataBytes -= dataBytes % format.blockAlign;
      return { ...format, dataOffset: body, dataBytes };
    }
    offset = body + size + (size % 2);
  }
  return null;
}

/** Interleaved samples of one slice of a PCM WAV, as floats in -1…1. */
export function pcmToFloat(bytes: Uint8Array, layout: WavLayout, out?: Float32Array): Float32Array {
  const count = Math.floor(bytes.length / layout.bytesPerSample);
  const target = out && out.length >= count ? out.subarray(0, count) : new Float32Array(count);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  // Slices read from a file start at offset 0, so the common formats can use typed views (little-endian
  // on every device that runs this) instead of one DataView call per sample.
  const aligned = bytes.byteOffset % 4 === 0;
  switch (layout.bytesPerSample) {
    case 1:
      for (let i = 0; i < count; i += 1) target[i] = (bytes[i] - 128) / 128;
      break;
    case 2:
      if (aligned) {
        const ints = new Int16Array(bytes.buffer, bytes.byteOffset, count);
        for (let i = 0; i < count; i += 1) target[i] = ints[i] / 32768;
      } else {
        for (let i = 0, o = 0; i < count; i += 1, o += 2) target[i] = view.getInt16(o, true) / 32768;
      }
      break;
    case 3:
      for (let i = 0, o = 0; i < count; i += 1, o += 3) {
        const value = bytes[o] | (bytes[o + 1] << 8) | (bytes[o + 2] << 16);
        target[i] = ((value << 8) >> 8) / 8388608;
      }
      break;
    case 4:
      if (layout.float && aligned) target.set(new Float32Array(bytes.buffer, bytes.byteOffset, count));
      else if (layout.float) for (let i = 0, o = 0; i < count; i += 1, o += 4) target[i] = view.getFloat32(o, true);
      else for (let i = 0, o = 0; i < count; i += 1, o += 4) target[i] = view.getInt32(o, true) / 2147483648;
      break;
    case 8:
      for (let i = 0, o = 0; i < count; i += 1, o += 8) target[i] = view.getFloat64(o, true);
      break;
  }
  return target;
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  let text = "";
  for (let i = start; i < start + length && i < bytes.length; i += 1) text += String.fromCharCode(bytes[i]);
  return text;
}
