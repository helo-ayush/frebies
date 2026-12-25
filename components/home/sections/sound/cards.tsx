"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { describeCredits, ttsCost } from "@/lib/billing/prices";
import { useKept } from "../../objects/kept";
import { Opening, toolAt } from "../../shared";
import type { Shelf } from "./shelf";
import type { Player, Playing } from "./tune";
import type { Band, Cut, Keys, Line, Note } from "./toys";
import "./sound.css";

const SECONDS = 8, STEPS = 80, LEAST = 4, MOST = 64;
const KEYS = ["MP3", "WAV", "M4A", "OGG"];
const QUIET = { floor: "#f4f3f1", shade: "#6d6052" };
const HELLO = "Good morning, and thanks for waiting.";
/** The tool picks its script up from here, so the line somebody typed is waiting for them there. */
const DRAFT = "frebies.tts.draftScript.v1";

const PITCH: Record<string, number> = { a: 1, e: 0.78, i: 0.68, o: 0.95, u: 0.84, y: 0.62, l: 0.52, m: 0.56, n: 0.54, r: 0.5, w: 0.5, v: 0.46, z: 0.44, j: 0.46 };
/** One bar for every letter: open vowels stand tall, stops stay low, and the end of the line rises or falls with its last mark. */
function rhythm(text: string) {
  const all = [...text], ask = /\?\s*$/.test(text), shout = /!\s*$/.test(text), out: { i: number; high: number; word: number }[] = []; let word = 0;
  all.forEach((c, i) => {
    if (!c.trim()) { word++; return; }
    const low = c.toLowerCase(), letter = /[\p{L}\p{N}]/u.test(c), first = i === 0 || !all[i - 1].trim(), at = i / Math.max(1, all.length - 1);
    let h = !letter ? 0.05 : PITCH[low] ?? (/\p{N}/u.test(c) ? 0.72 : low.charCodeAt(0) > 127 ? 0.7 : 0.34);
    if (letter) h *= (c !== low ? 1.2 : 1) * (first ? 1.08 : 1) * (0.86 + 0.24 * Math.sin(at * Math.PI)) * (shout ? 1.16 : 1) * (ask && at > 0.6 ? 0.85 + (at - 0.6) * 1.5 : !ask && at > 0.8 ? 1 - (at - 0.8) * 1.1 : 1);
    out.push({ i, high: h, word });
  });
  return out;
}

export function SoundCards() {
  const root = useRef<HTMLElement>(null);
  const areas = useRef<Record<string, HTMLDivElement | null>>({});
  const toys = useRef<{ band: Band; cut: Cut; keys: Keys; note: Note; line: Line } | null>(null);
  const shelf = useRef<Shelf | null>(null), player = useRef<Player | null>(null), metre = useRef(100);
  const near = useKept(root, 0.75);
  const [ready, setReady] = useState(false), [plain, setPlain] = useState(false), [tuned, setTuned] = useState(false);
  const [playing, setPlaying] = useState<Playing>(null);
  const [mix, setMix] = useState<[number, number]>([100, 100]);
  const [cut, setCut] = useState<[number, number]>([20, 60]);
  const [key, setKey] = useState(0);
  const [noted, setNoted] = useState(false);
  const [line, setLine] = useState(HELLO);
  const [face, setFace] = useState(56);
  const input = useRef<HTMLInputElement>(null);
  const now = useRef({ mix, cut, key, noted, line }); now.current = { mix, cut, key, noted, line };

  /** Every bar stands under its letter, so the letters are measured in the size they are shown in. */
  const speak = useCallback(() => {
    const el = input.current, toy = toys.current?.line; if (!el) return;
    const css = getComputedStyle(el), wide = el.clientWidth, big = innerWidth > 860 ? 60 : 34, x = document.createElement("canvas").getContext("2d")!, text = now.current.line;
    x.font = `${css.fontWeight} 100px ${css.fontFamily}`; const at = (i: number) => x.measureText(text.slice(0, i)).width / 100 - i * 0.03;
    const full = Math.max(0.1, at(text.length)), size = Math.min(big, Math.max(16, (wide - 6) / full)); setFace(size);
    const slim = wide < 560, bars = rhythm(text).slice(0, MOST), k = metre.current;
    // On a phone the letters are too small to stand under, so the bars share the width instead.
    toy?.say(bars.map((b, n) => ({ x: ((slim ? ((n + 0.5) / bars.length) * Math.min(wide, bars.length * 18) + (wide - Math.min(wide, bars.length * 18)) / 2 : ((at(b.i) + at(b.i + 1)) / 2) * size) - wide / 2) / k, high: 0.14 + b.high * 1.3, word: b.word })), wide / k);
    shelf.current?.wake(900, toy);
  }, []);

  useEffect(() => {
    if (!near) return;
    let gone = false; const made: HTMLCanvasElement[] = [];
    void Promise.all([import("./shelf"), import("./toys")]).then(async ([{ createShelf }, t]) => {
      await document.fonts?.ready; if (gone) return;
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches, quiet = { at: -1, voice: 0, bands: [0, 0, 0, 0, 0] };
      const canvas = (name: string) => { const c = document.createElement("canvas"); c.className = "sn-canvas"; c.setAttribute("aria-hidden", "true"); areas.current[name]!.prepend(c); made.push(c); return { canvas: c, area: areas.current[name]! }; };
      const put = (name: string, css: Record<string, number>) => { const el = areas.current[name]; if (el) for (const [k, v] of Object.entries(css)) el.style.setProperty(`--${k}`, `${v.toFixed(1)}px`); };
      try {
        const all = {} as { band: Band; cut: Cut; keys: Keys; note: Note; line: Line };
        const made3d = await createShelf([
          { make: () => (all.band = t.makeBand()), ...canvas("band"), floor: "#bcd3c4", shade: "#1d4a3a", frame: (w) => ({ top: 40, base: w < 420 ? 132 : 118, tall: 3.45, across: w < 420 ? 4.05 : 4.2, mid: 1.26, pitch: 0.24, fov: 20 }),
            onPlace: (at) => all.band.slots.forEach(([a, b], i) => { const p = at(a), q = at(b); put("band", { [`x${i}`]: p.x, [`w${i}`]: q.x - p.x, [`y${i}`]: (p.y + q.y) / 2 }); }) },
          { make: () => (all.cut = t.makeCut()), ...canvas("cut"), ...QUIET, frame: (w) => ({ top: 34, base: w < 560 ? 138 : 104, tall: 2.7, across: w < 560 ? 8.3 : 8.6, mid: 1.05, pitch: 0.17 }),
            onPlace: (at) => { const p = at(all.cut.ends[0]), q = at(all.cut.ends[1]); put("cut", { x: p.x, w: q.x - p.x, y: p.y }); } },
          { make: () => (all.keys = t.makeKeys()), ...canvas("keys"), ...QUIET, level: 0.9, frame: () => ({ top: 14, base: 92, tall: 3.2, across: 3.7, mid: 0.36, pitch: 0.86, turn: -0.28 }),
            onPlace: (at, px) => { all.keys.spots.forEach((s, i) => { const p = at(s); put("keys", { [`x${i}`]: p.x, [`y${i}`]: p.y }); }); put("keys", { s: px * 0.95 }); } },
          { make: () => (all.note = t.makeNote()), ...canvas("note"), ...QUIET, frame: () => ({ top: 24, base: 98, tall: 2.45, across: 3.7, mid: 1.14, pitch: 0.16 }) },
          { make: () => (all.line = t.makeLine()), ...canvas("line"), loose: true, floor: "#fdfcfc", shade: "#6d6052", frame: (w) => ({ top: 14, base: 34, tall: 1.75, across: w < 560 ? 6 : 8, mid: 0.8, pitch: 0.2, fov: 7 }),
            onPlace: (_, px) => { metre.current = px; speak(); } },
        ], calm, () => { const p = player.current; return !p || p.at() < 0 ? quiet : { at: p.at(), ...p.hear() }; }, () => gone);
        if (!made3d) return;
        // The controls work from the start, so the toys take over whatever has been set by now.
        const { mix: m, cut: c, key: k, noted: n } = now.current; toys.current = all; shelf.current = made3d;
        all.band.mix(m[0] / 100, m[1] / 100); all.cut.range(c[0] / STEPS, c[1] / STEPS); all.keys.pick(k); if (n) all.note.write(true);
        speak(); setReady(true);
      } catch { if (gone) return; toys.current = null; made.forEach((c) => c.remove()); setPlain(true); }
      const { makeTune, createPlayer, shapeOf } = await import("./tune"), tune = await makeTune(); if (gone) return;
      toys.current?.cut.shape(shapeOf(tune, t.CUT_BARS)); shelf.current?.wake(900);
      const p = createPlayer(tune, (what) => { setPlaying(what); shelf.current?.wake(900); }); player.current = p;
      const { mix: m, cut: c } = now.current; p.balance(m[0] / 100, m[1] / 100); p.range((c[0] / STEPS) * SECONDS, (c[1] / STEPS) * SECONDS); setTuned(true);
    }).catch(() => { if (!gone) setPlain(true); });
    return () => { gone = true; shelf.current?.free(); shelf.current = null; toys.current = null; player.current?.free(); player.current = null; made.forEach((c) => c.remove()); setReady(false); setTuned(false); setPlaying(null); };
  }, [near, speak]);

  // Nothing goes on playing once the cards are out of sight.
  useEffect(() => {
    if (!root.current || !playing) return;
    const io = new IntersectionObserver(([e]) => { if (!e.isIntersecting) player.current?.stop(); }); io.observe(root.current);
    return () => io.disconnect();
  }, [playing]);
  useEffect(speak, [line, speak]);

  const fade = (i: 0 | 1, v: number) => { const next: [number, number] = i ? [mix[0], v] : [v, mix[1]]; setMix(next); toys.current?.band.mix(next[0] / 100, next[1] / 100); player.current?.balance(next[0] / 100, next[1] / 100); shelf.current?.wake(700, toys.current?.band); };
  const trim = (i: 0 | 1, v: number) => { const next: [number, number] = i ? [cut[0], Math.max(cut[0] + LEAST, v)] : [Math.min(cut[1] - LEAST, v), cut[1]]; setCut(next); toys.current?.cut.range(next[0] / STEPS, next[1] / STEPS); player.current?.range((next[0] / STEPS) * SECONDS, (next[1] / STEPS) * SECONDS); shelf.current?.wake(700, toys.current?.cut); };
  const press = (i: number) => { setKey(i); toys.current?.keys.pick(i); shelf.current?.wake(900, toys.current?.keys); };
  const jot = () => { const v = !noted; setNoted(v); toys.current?.note.write(v); shelf.current?.wake(2200, toys.current?.note); };
  const type = (text: string) => { const grew = text.length > line.length; setLine(text); if (grew) toys.current?.line.kick(rhythm(text.slice(0, input.current?.selectionStart ?? text.length)).length - 1); };

  const count = [...line.trim()].length, time = (n: number) => ((n / STEPS) * SECONDS).toFixed(1);
  const cost = useMemo(() => describeCredits(ttsCost({ characters: Math.max(1, count), customVoice: false })), [count]);
  const hold = (name: string) => (el: HTMLDivElement | null) => { areas.current[name] = el; };
  const title = (path: string) => <h3 className="ld-h3"><Link href={path}>{toolAt(path).name}</Link></h3>;
  const price = (path: string) => `${creditLabel(toolAt(path)).replace(/ /g, "\u00a0")}.`;
  const state = `${ready ? "is-ready" : ""} ${plain ? "is-plain" : ""}`;

  return (
    <section ref={root} className={`sn-cards ld-gap ${state}`} aria-label="Try the audio tools">
      <div className="ld-wrap">
        <Opening title={<>Eight seconds of music{" "}<br className="sn-wide" />to try things on.</>} text="It is a short tune with a voice on one track and a backing on the other. It stays silent until you press Play." />
        <div className="sn-bento">
          <div ref={hold("band")} className="ld-card sn-card is-band">
            {(["Voice", "Backing"] as const).map((name, i) => (
              <label key={name} className="sn-fader" style={{ ["--x" as string]: `var(--x${i})`, ["--w" as string]: `var(--w${i})`, ["--y" as string]: `var(--y${i})` } as CSSProperties}>
                <span>{name}</span>
                <input type="range" min={0} max={100} step={1} value={mix[i]} aria-valuetext={`${mix[i]} percent`} onChange={(e) => fade(i as 0 | 1, Number(e.target.value))} />
              </label>
            ))}
            <div className="sn-foot is-tall">
              <div>
                {title("/audio/vocal-remover")}
                <p>{mix[0] === 0 && mix[1] === 0 ? "Both tracks are down." : mix[0] === 0 ? "Only the backing is left." : mix[1] === 0 ? "Only the voice is left." : "This tune came in two tracks. The tool makes two out of your song."} {price("/audio/vocal-remover")}</p>
              </div>
              <button type="button" className="ld-btn is-small" disabled={!tuned} aria-pressed={playing === "mix"} onClick={() => player.current?.toggle("mix")}>{playing === "mix" ? "Stop" : "Play"}</button>
            </div>
          </div>

          <div ref={hold("cut")} className="ld-card sn-card is-cut">
            <div className="sn-trim" role="group" aria-label="The part to keep">
              <input type="range" className="is-from" min={0} max={STEPS} step={1} value={cut[0]} aria-label="Start" aria-valuetext={`${time(cut[0])} seconds`} onChange={(e) => trim(0, Number(e.target.value))} />
              <input type="range" className="is-to" min={0} max={STEPS} step={1} value={cut[1]} aria-label="End" aria-valuetext={`${time(cut[1])} seconds`} onChange={(e) => trim(1, Number(e.target.value))} />
            </div>
            <div className="sn-foot">
              <div>
                {title("/audio/trim")}
                <p>Drag the two handles, then play what is left. {price("/audio/trim")}</p>
              </div>
              <div className="sn-length">
                <strong>{time(cut[1] - cut[0])}<small> s</small></strong>
                <span>of {SECONDS.toFixed(1)} s</span>
              </div>
              <button type="button" className="ld-btn is-small" disabled={!tuned} aria-pressed={playing === "cut"} onClick={() => player.current?.toggle("cut")}>{playing === "cut" ? "Stop" : "Play the cut"}</button>
            </div>
          </div>

          <div ref={hold("keys")} className="ld-card sn-card is-keys">
            <div role="group" aria-label="Format">
              {KEYS.map((name, i) => (
                <button key={name} type="button" className="sn-key" aria-pressed={key === i} style={{ ["--x" as string]: `var(--x${i})`, ["--y" as string]: `var(--y${i})` } as CSSProperties} onClick={() => press(i)}><span>{name}</span></button>
              ))}
            </div>
            <div className="sn-foot">
              <div>
                {title("/audio/convert")}
                <p aria-live="polite">Save it as {KEYS[key]}. {KEYS[key] === "WAV" ? "Every detail stays." : "You choose the bitrate."} {price("/audio/convert")}</p>
              </div>
            </div>
          </div>

          <div ref={hold("note")} className="ld-card sn-card is-note">
            <div className="sn-foot">
              <div>
                {title("/audio/speech-to-text")}
                <p aria-live="polite">{noted ? "Each speaker gets their own lines." : "Up to 30 minutes at a time."} {price("/audio/speech-to-text")}</p>
              </div>
              <button type="button" className="ld-btn is-quiet is-small" onClick={jot}>{noted ? "Back to sound" : "Write it down"}</button>
            </div>
          </div>
        </div>

        <div className="sn-line">
          <div className="sn-line-head">
            {title("/audio/text-to-speech")}
            <p className="ld-mute">Type a line and the bars take its rhythm. The voice itself is made in the tool.</p>
          </div>
          <input ref={input} type="text" value={line} maxLength={MOST} spellCheck={false} autoComplete="off" aria-label="A line to read out" placeholder="Type something" style={{ fontSize: face }} onChange={(e) => type(e.target.value)} />
          <div ref={hold("line")} className="sn-line-bars" />
          <div className="sn-line-foot">
            <p>{count ? `${count} ${count === 1 ? "character" : "characters"}. Reading it out takes ${cost}.` : "Nothing to read out yet."}</p>
            <Link href="/audio/text-to-speech" className="ld-btn" onClick={() => { if (line !== HELLO && line.trim()) try { window.sessionStorage.setItem(DRAFT, line.trim()); } catch { /* private window */ } }}>Give it a voice</Link>
          </div>
        </div>
      </div>
    </section>
  );
}
