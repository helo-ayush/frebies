/** The short tune the audio cards are played on: a sung line and a backing, worked out here as two separate tracks. */

export interface Tune { voice: AudioBuffer; backing: AudioBuffer; seconds: number }

const RATE = 44100, BEAT = 0.5, SECONDS = 8, TAIL = 1.6;
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

/** Start and length in beats, and the note. Each one is sung as "la". */
const LINE: [number, number, number][] = [
  [0, 0.92, 60], [1, 0.92, 57], [2, 0.46, 60], [2.5, 1.3, 62],
  [4, 1.4, 65], [5.5, 0.46, 64], [6, 1.7, 62],
  [8, 0.92, 62], [9, 0.46, 60], [9.5, 0.46, 62], [10, 1.4, 65], [11.5, 0.46, 67],
  [12, 1.4, 64], [13.5, 0.46, 62], [14, 1.6, 60],
];
const CHORDS = [[53, 57, 60, 65], [50, 57, 62, 65], [46, 58, 62, 65], [48, 55, 60, 64]];

const mono = () => new OfflineAudioContext(1, Math.ceil((SECONDS + TAIL) * RATE), RATE);

function noise(ctx: BaseAudioContext, seconds: number, shape: (t: number) => number) {
  const b = ctx.createBuffer(1, Math.ceil(seconds * RATE), RATE), d = b.getChannelData(0); let seed = 7;
  for (let i = 0; i < d.length; i++) { seed = (seed * 16807) % 2147483647; d[i] = (seed / 1073741823.5 - 1) * shape(i / RATE); }
  return b;
}
/** A small warm room. */
function roomy(ctx: OfflineAudioContext, wet: number) {
  const dry = ctx.createGain(), send = ctx.createGain(), far = ctx.createConvolver();
  send.gain.value = wet; far.buffer = noise(ctx, 1.3, (t) => Math.exp(-t * 5.2)); dry.connect(ctx.destination); dry.connect(send).connect(far).connect(ctx.destination);
  return dry;
}

/** Three throats, a hair apart, through the four resonances of an "ah". The tongue closes for a moment before every note. */
function sing() {
  const ctx = mono(), out = roomy(ctx, 0.2), breath = ctx.createGain(), mouth = ctx.createGain(); breath.gain.value = 0; mouth.connect(breath).connect(out);
  const resonances = [[780, 340, 9, 1], [1190, 1250, 11, 0.62], [2780, 2600, 16, 0.3], [3600, 3500, 14, 0.14]] as const;
  const filters = resonances.map(([open, , q, level]) => { const f = ctx.createBiquadFilter(), g = ctx.createGain(); f.type = "bandpass"; f.frequency.value = open; f.Q.value = q; g.gain.value = level; f.connect(g).connect(mouth); return f; });
  const body = ctx.createBiquadFilter(), low = ctx.createGain(); body.type = "lowpass"; body.frequency.value = 420; low.gain.value = 0.16; body.connect(low).connect(mouth);
  const shake = ctx.createOscillator(), depth = ctx.createGain(); shake.frequency.value = 5.4; depth.gain.value = 0; shake.connect(depth); shake.start();
  for (const cents of [-8, 0, 7]) {
    const o = ctx.createOscillator(); o.type = "sawtooth"; o.detune.value = cents; depth.connect(o.detune); o.frequency.value = hz(LINE[0][2]);
    LINE.forEach(([at, , note], i) => { const t = 0.02 + at * BEAT; if (i) o.frequency.setTargetAtTime(hz(note), t - 0.02, 0.022); });
    filters.forEach((f) => o.connect(f)); o.connect(body); o.start();
  }
  LINE.forEach(([at, long], i) => {
    const t = 0.02 + at * BEAT, end = t + long * BEAT, next = LINE[i + 1] ? 0.02 + LINE[i + 1][0] * BEAT : 99, tied = next - end < 0.09;
    filters.forEach((f, k) => { const [open, closed] = resonances[k]; f.frequency.setTargetAtTime(closed, Math.max(0, t - 0.07), 0.018); f.frequency.setTargetAtTime(open, t + 0.015, 0.028); });
    breath.gain.setTargetAtTime(0.34, Math.max(0, t - 0.05), 0.016); breath.gain.setTargetAtTime(1, t + 0.015, 0.035); breath.gain.setTargetAtTime(0.82, t + 0.16, 0.2);
    if (!tied) breath.gain.setTargetAtTime(0, end - 0.05, 0.06);
    depth.gain.setTargetAtTime(0, t, 0.02); if (long > 1) depth.gain.setTargetAtTime(22, t + 0.26, 0.16);
  });
  return ctx.startRendering();
}

/** Wooden bars, a soft bass and a shaker. */
function play() {
  const ctx = mono(), out = roomy(ctx, 0.12);
  const strike = (at: number, note: number, loud: number, ring: number) => {
    for (const [times, level, fade] of [[1, 1, ring], [3.98, 0.24, ring * 0.24], [9.7, 0.06, 0.05]] as const) {
      const o = ctx.createOscillator(), g = ctx.createGain(); o.frequency.value = hz(note) * times;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(level * loud, at + 0.004); g.gain.exponentialRampToValueAtTime(0.0006, at + fade); o.connect(g).connect(out); o.start(at); o.stop(at + fade + 0.02);
    }
  };
  const bass = (at: number, note: number, long: number) => {
    const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter(); o.type = "triangle"; o.frequency.value = hz(note); f.type = "lowpass"; f.frequency.value = 520;
    g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(0.5, at + 0.012); g.gain.setTargetAtTime(0.0001, at + long, 0.09); o.connect(f).connect(g).connect(out); o.start(at); o.stop(at + long + 0.6);
  };
  const grain = noise(ctx, 0.09, (t) => Math.exp(-t * 60)), top = ctx.createBiquadFilter(); top.type = "highpass"; top.frequency.value = 5200; top.connect(out);
  CHORDS.forEach((c, bar) => {
    const at = 0.02 + bar * 4 * BEAT;
    [0, 2, 3, 1, 2, 3, 1, 2].forEach((k, i) => strike(at + i * BEAT * 0.5, c[k] + 12, i % 4 ? 0.2 : 0.3, 0.75));
    bass(at, c[0] - 12, 0.7); bass(at + 1.5 * BEAT, c[0] - 12, 0.18); bass(at + 2 * BEAT, c[0] - 5, 0.6);
    for (let i = 0; i < 8; i++) { const s = ctx.createBufferSource(), g = ctx.createGain(); s.buffer = grain; g.gain.value = i % 2 ? 0.16 : 0.07; s.connect(g).connect(top); s.start(at + i * BEAT * 0.5); }
  });
  return ctx.startRendering();
}

/** The last echoes run into the first bar, so the tune can go round. */
function wrap(long: AudioBuffer, peak: number) {
  const from = long.getChannelData(0), n = SECONDS * RATE, b = new AudioBuffer({ length: n, numberOfChannels: 1, sampleRate: RATE }), to = b.getChannelData(0); let high = 1e-6;
  for (let i = 0; i < n; i++) { to[i] = from[i] + (from[n + i] ?? 0); high = Math.max(high, Math.abs(to[i])); }
  for (let i = 0; i < n; i++) to[i] *= peak / high;
  return b;
}

let made: Promise<Tune> | null = null;
export const makeTune = () => (made ??= Promise.all([sing(), play()]).then(([a, b]) => ({ voice: wrap(a, 0.5), backing: wrap(b, 0.42), seconds: SECONDS })));

/** How loud each of `count` equal pieces of the whole tune is, 0 to 1. */
export function shapeOf(tune: Tune, count: number) {
  const a = tune.voice.getChannelData(0), b = tune.backing.getChannelData(0), step = a.length / count, out = new Float32Array(count); let high = 1e-5;
  for (let i = 0; i < count; i++) { let sum = 0, n = 0; for (let j = Math.floor(i * step); j < (i + 1) * step && j < a.length; j += 7) { const v = a[j] + b[j]; sum += v * v; n++; } out[i] = Math.sqrt(sum / Math.max(1, n)); high = Math.max(high, out[i]); }
  return out.map((v) => Math.pow(v / high, 1.7));
}

/* ---------- Playing it ---------- */

export type Playing = "mix" | "cut" | null;
export interface Player {
  toggle(what: "mix" | "cut"): void;
  stop(): void;
  /** Loudness of the two tracks, 0 to 1. */
  balance(voice: number, backing: number): void;
  /** The piece the trimmer plays, in seconds. */
  range(from: number, to: number): void;
  /** Seconds into the tune, or -1 when silent. */
  at(): number;
  /** How loud the voice is right now, and the backing in five bands from low to high. */
  hear(): { voice: number; bands: number[] };
  free(): void;
}

export function createPlayer(tune: Tune, onChange: (now: Playing) => void): Player {
  let ctx: AudioContext | null = null, now: Playing = null, from = 0, to = tune.seconds, start = 0, offset = 0, again = 0;
  let loud = [1, 1], nodes: { sources: AudioBufferSourceNode[]; lanes: GainNode[] } | null = null, gains: GainNode[] = [], ears: AnalyserNode[] = [];
  const time = new Float32Array(1024), spectrum = new Uint8Array(512), bands = [0, 0, 0, 0, 0];
  const open = () => {
    if (ctx) return ctx;
    ctx = new AudioContext({ latencyHint: "interactive" });
    const master = ctx.createGain(); master.gain.value = 0.85; master.connect(ctx.destination);
    gains = [0, 1].map(() => { const g = ctx!.createGain(); g.connect(master); return g; });
    ears = gains.map((g) => { const a = ctx!.createAnalyser(); a.fftSize = 1024; a.smoothingTimeConstant = 0.55; g.connect(a); return a; });
    return ctx;
  };
  const hush = () => {
    if (!nodes || !ctx) return;
    const { sources, lanes } = nodes, t = ctx.currentTime; nodes = null;
    lanes.forEach((g) => { g.gain.cancelScheduledValues(t); g.gain.setValueAtTime(g.gain.value, t); g.gain.linearRampToValueAtTime(0, t + 0.03); });
    sources.forEach((s, i) => { s.onended = () => lanes[i].disconnect(); s.stop(t + 0.04); });
  };
  const run = (at: number) => {
    const c = open(); void c.resume(); hush();
    const cut = now === "cut", a = cut ? from : 0, b = cut ? to : tune.seconds, first = Math.min(Math.max(at, a), Math.max(a, b - 0.02)), t = c.currentTime + 0.02;
    // The trimmer always plays both tracks as they are; only the mixer follows the faders.
    const lanes = gains.map((g) => { const l = c.createGain(); l.gain.setValueAtTime(0, t); l.gain.linearRampToValueAtTime(1, t + 0.012); l.connect(g); return l; });
    const sources = [tune.voice, tune.backing].map((buffer, i) => {
      const s = c.createBufferSource(); s.buffer = buffer; s.loop = true; s.loopStart = a; s.loopEnd = b;
      gains[i].gain.setTargetAtTime(cut ? 1 : loud[i], c.currentTime, 0.01); s.connect(lanes[i]); s.start(t, first); return s;
    });
    nodes = { sources, lanes }; start = t; offset = first;
  };
  const at = () => {
    if (!now || !ctx || !nodes) return -1;
    const a = now === "cut" ? from : 0, b = now === "cut" ? to : tune.seconds, run0 = Math.max(0, ctx.currentTime - start) + offset; return run0 < b ? run0 : a + ((run0 - a) % Math.max(0.02, b - a));
  };
  const set = (next: Playing) => { now = next; onChange(next); };
  return {
    toggle(what) { if (now === what) { hush(); set(null); return; } now = what; run(what === "cut" ? from : 0); set(what); },
    stop() { window.clearTimeout(again); hush(); if (now) set(null); },
    balance(v, b) { loud = [v * v, b * b]; if (ctx && now === "mix") gains.forEach((g, i) => g.gain.setTargetAtTime(loud[i], ctx!.currentTime, 0.02)); },
    range(a, b) { const here = at(); from = a; to = b; if (now !== "cut") return; window.clearTimeout(again); again = window.setTimeout(() => { if (now === "cut") run(here >= a && here < b ? here : a); }, 90); },
    at,
    hear() {
      if (!now || !ears.length) return { voice: 0, bands: bands.fill(0) };
      ears[0].getFloatTimeDomainData(time); let sum = 0; for (const v of time) sum += v * v;
      ears[1].getByteFrequencyData(spectrum); const edges = [1, 4, 9, 18, 40, 200];
      for (let i = 0; i < 5; i++) { let high = 0; for (let k = edges[i]; k < edges[i + 1]; k++) high = Math.max(high, spectrum[k]); bands[i] = high / 255; }
      return { voice: Math.min(1, Math.sqrt(sum / time.length) * 5.5), bands };
    },
    free() { window.clearTimeout(again); now = null; void ctx?.close(); ctx = null; nodes = null; },
  };
}
