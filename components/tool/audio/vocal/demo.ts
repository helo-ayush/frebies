import { computePeaks, type AudioItem } from "@/components/tool/audio/useAudioFile";

/** Six seconds of made-up music with a singing voice, to try the tool without a file. */
export function buildDemoSongItem(): AudioItem {
  const sampleRate = 44100;
  const duration = 6;
  const totalSamples = sampleRate * duration;
  const left = new Float32Array(totalSamples);
  const right = new Float32Array(totalSamples);

  const bassNotes = [110, 130.81, 98, 123.47];
  const vocalNotes = [440, 493.88, 523.25, 440, 392, 440, 587.33, 523.25];

  for (let i = 0; i < totalSamples; i++) {
    const t = i / sampleRate;
    const barIdx = Math.min(bassNotes.length - 1, Math.floor((t / duration) * bassNotes.length));
    const bassFreq = bassNotes[barIdx];
    const kickEnv = Math.exp(-((t % 0.5) * 14));
    const kick = Math.sin(2 * Math.PI * (55 + 70 * kickEnv) * (t % 0.5)) * kickEnv * 0.42;
    const bass = Math.sin(2 * Math.PI * bassFreq * t) * 0.25;

    const noteIdx = Math.min(vocalNotes.length - 1, Math.floor((t / duration) * vocalNotes.length));
    const noteT = t - (noteIdx * duration) / vocalNotes.length;
    const vocalEnv = Math.min(1, noteT * 18) * Math.exp(-noteT * 0.9);
    const vFreq = vocalNotes[noteIdx] * (1 + 0.006 * Math.sin(2 * Math.PI * 5.2 * t));
    const vocal =
      (Math.sin(2 * Math.PI * vFreq * t) * 0.65 +
        Math.sin(2 * Math.PI * vFreq * 2 * t) * 0.24 +
        Math.sin(2 * Math.PI * vFreq * 3 * t) * 0.11) *
      vocalEnv *
      0.34;

    const padL = Math.sin(2 * Math.PI * bassFreq * 2 * t) * 0.1;
    const padR = Math.sin(2 * Math.PI * bassFreq * 2.5 * t) * 0.1;

    left[i] = Math.max(-0.95, Math.min(0.95, vocal + kick + bass + padL));
    right[i] = Math.max(-0.95, Math.min(0.95, vocal + kick + bass + padR));
  }

  const numChannels = 2;
  const dataSize = totalSamples * numChannels * 2;
  const wavBuffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(wavBuffer);
  const writeStr = (off: number, s: string) => {
    for (let j = 0; j < s.length; j++) view.setUint8(off + j, s.charCodeAt(j));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * numChannels * 2, true);
  view.setUint16(32, numChannels * 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataSize, true);

  let off = 44;
  for (let i = 0; i < totalSamples; i++) {
    view.setInt16(off, Math.round(left[i] * 32767), true);
    view.setInt16(off + 2, Math.round(right[i] * 32767), true);
    off += 4;
  }

  const blob = new Blob([wavBuffer], { type: "audio/wav" });
  const file = new File([blob], "demo-vocal-synth-mix.wav", { type: "audio/wav" });
  const peaks = computePeaks(left);

  return {
    id: `demo_${Date.now()}`,
    file,
    url: URL.createObjectURL(blob),
    name: file.name,
    size: file.size,
    duration,
    sampleRate,
    channels: 2,
    peaks,
    channelPeaks: [peaks, computePeaks(right)],
    decoding: false,
  };
}
