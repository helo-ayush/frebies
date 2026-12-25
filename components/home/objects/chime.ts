/** A small wooden bar being struck. Made on the spot; silent until the visitor has pressed something. */
const NOTES = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24];
let ctx: AudioContext | null = null;
let out: GainNode | null = null;
let on = true;
/** Once the visitor has used the switch, that is the answer for the rest of the visit. */
let chosen = false;

export function chimeOn(next?: boolean) {
  if (next !== undefined) { on = next; chosen = true; } else if (!chosen) { try { on = localStorage.getItem("kobra-sound-muted") !== "true"; } catch { /* private window */ } }
  return on;
}

export function chime(bar: number, force: number) {
  if (!on || !navigator.userActivation?.hasBeenActive) return;
  if (!ctx) {
    try { ctx = new AudioContext({ latencyHint: "interactive" }); } catch { return; }
    out = ctx.createGain(); out.gain.value = 0.16;
    const soft = ctx.createBiquadFilter(); soft.type = "lowpass"; soft.frequency.value = 3400;
    out.connect(soft).connect(ctx.destination);
  }
  if (ctx.state === "suspended") void ctx.resume();
  const now = ctx.currentTime, f = 261.63 * 2 ** (NOTES[bar] / 12);
  for (const [times, level, fade] of [[1, 1, 0.9], [3.98, 0.28, 0.22], [9.7, 0.07, 0.06]] as const) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.frequency.value = f * times;
    g.gain.setValueAtTime(0, now); g.gain.linearRampToValueAtTime(level * Math.min(1, force), now + 0.004); g.gain.exponentialRampToValueAtTime(0.0008, now + fade);
    o.connect(g).connect(out!); o.start(now); o.stop(now + fade + 0.02);
    o.onended = () => g.disconnect();
  }
}

export function chimeFree() { void ctx?.close(); ctx = null; out = null; }
