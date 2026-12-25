/** The sample tune is worked out here, note by note, and cut and saved as a real WAV. */

export interface Sound { channels: Float32Array[]; rate: number; seconds: number }

const RATE = 44100;

/** A small wooden-key tune. Pure sums of sines, no recording. */
export function makeTune(): Sound {
  const seconds = 8;
  const n = seconds * RATE;
  const out = new Float32Array(n);
  const strike = (at: number, midi: number, loud: number, ring: number) => {
    const f = 440 * 2 ** ((midi - 69) / 12);
    const start = Math.floor(at * RATE);
    const len = Math.min(n - start, Math.floor(ring * 5 * RATE));
    for (let i = 0; i < len; i++) {
      const t = i / RATE;
      const on = Math.min(1, t / 0.004);
      const w = 2 * Math.PI * f * t;
      out[start + i] += on * loud * (Math.sin(w) * Math.exp(-t / ring) + 0.32 * Math.sin(w * 3.98) * Math.exp(-t / (ring * 0.22)) + 0.1 * Math.sin(w * 9.2) * Math.exp(-t / 0.03));
    }
  };
  const beat = 0.25;
  const top: [number, number, number][] = [
    [0, 76, 0.5], [2, 79, 0.42], [3, 83, 0.55], [5, 81, 0.4], [6, 79, 0.36], [7, 76, 0.3],
    [8, 74, 0.5], [10, 78, 0.4], [11, 81, 0.6], [13, 86, 0.5], [14, 81, 0.34], [15, 78, 0.28],
    [16, 76, 0.5], [17, 79, 0.36], [18, 84, 0.62], [20, 83, 0.46], [21, 79, 0.34], [22, 76, 0.4], [23, 74, 0.26],
    [24, 72, 0.5], [25, 76, 0.34], [26, 79, 0.44], [27, 83, 0.6], [28, 88, 0.5],
  ];
  const low: [number, number][] = [[0, 52], [3, 59], [6, 64], [8, 50], [11, 57], [14, 62], [16, 48], [19, 55], [22, 60], [24, 45], [27, 52], [28, 57]];
  top.forEach(([b, m, l]) => strike(0.05 + b * beat, m, l * 0.55, 0.34));
  low.forEach(([b, m]) => strike(0.05 + b * beat, m, 0.34, 0.6));
  const fade = Math.floor(0.4 * RATE);
  let peak = 0;
  for (let i = 0; i < n; i++) { if (i > n - fade) out[i] *= (n - i) / fade; peak = Math.max(peak, Math.abs(out[i])); }
  for (let i = 0; i < n; i++) out[i] *= 0.82 / peak;
  return { channels: [out], rate: RATE, seconds };
}

export async function readSound(file: File): Promise<Sound> {
  const context = new OfflineAudioContext(1, 1, RATE);
  const buffer = await context.decodeAudioData(await file.arrayBuffer());
  const channels = Array.from({ length: Math.min(2, buffer.numberOfChannels) }, (_, i) => buffer.getChannelData(i));
  return { channels, rate: buffer.sampleRate, seconds: buffer.duration };
}

/** How loud each of `count` equal pieces is, 0 to 1. */
export function loudness(sound: Sound, count: number): Float32Array {
  const data = sound.channels[0];
  const out = new Float32Array(count);
  const step = data.length / count;
  let peak = 0.0001;
  for (let i = 0; i < count; i++) {
    let sum = 0;
    const from = Math.floor(i * step), to = Math.min(data.length, Math.floor((i + 1) * step));
    const hop = Math.max(1, Math.floor((to - from) / 1500));
    let k = 0;
    for (let j = from; j < to; j += hop) { sum += data[j] * data[j]; k++; }
    out[i] = Math.sqrt(sum / Math.max(1, k));
    peak = Math.max(peak, out[i]);
  }
  for (let i = 0; i < count; i++) out[i] = Math.pow(out[i] / peak, 1.35);
  return out;
}

/** Exactly what the WAV below will weigh. */
export const wavBytes = (sound: Sound, from: number, to: number) => 44 + Math.max(0, Math.floor(to * sound.rate) - Math.floor(from * sound.rate)) * 2 * sound.channels.length;

export function toWav(sound: Sound, from: number, to: number): Blob {
  const a = Math.floor(from * sound.rate), b = Math.floor(to * sound.rate), ch = sound.channels.length;
  const bytes = (b - a) * 2 * ch;
  const view = new DataView(new ArrayBuffer(44 + bytes));
  const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
  text(0, "RIFF"); view.setUint32(4, 36 + bytes, true); text(8, "WAVEfmt "); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, ch, true);
  view.setUint32(24, sound.rate, true); view.setUint32(28, sound.rate * 2 * ch, true); view.setUint16(32, 2 * ch, true); view.setUint16(34, 16, true); text(36, "data"); view.setUint32(40, bytes, true);
  let at = 44;
  for (let i = a; i < b; i++) for (let c = 0; c < ch; c++, at += 2) view.setInt16(at, Math.max(-1, Math.min(1, sound.channels[c][i] ?? 0)) * 32767, true);
  return new Blob([view], { type: "audio/wav" });
}
