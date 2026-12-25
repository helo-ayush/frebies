"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { blobOf, useKept } from "../objects/kept";
import { useNear } from "../scroll";
import { JobCard, sizeOf, useJob } from "../shared";
import type { Engine } from "./engine";
import { Figure } from "./figure";
import { BARS, JOBS, UNTOUCHED, WHOLE, qualityAt, type JobName, type Rect } from "./plan";
import { Press, writesWebp, type Ask, type Format, type Made } from "./press";
import { loudness, makeTune, readSound, toWav, wavBytes, type Sound } from "./sound";
import "./c.css";

const SAMPLE = "/showcase/ai-upscale.jpg";
const REST = 0.34;

const TAB: Record<JobName, { name: string; hint: string; plain: string; link: string; open: string }> = {
  compress: { name: "Compress", hint: "Slide the knob to make the file lighter. Drag across the picture to compare.", plain: "Slide to make the file lighter.", link: "/image/compress", open: "Open Compress" },
  convert: { name: "Convert", hint: "Pick a format and the print turns over to show its new weight. Drag it to spin it round.", plain: "Pick a format to see what the file weighs.", link: "/image/convert", open: "Open Convert" },
  crop: { name: "Crop", hint: "Pull a corner in and let go. What you cut away falls off.", plain: "Pick a shape to crop to.", link: "/image/resize", open: "Open Resize & Crop" },
  sound: { name: "Cut a sound", hint: "Set the start and the end with the two knobs. Pick any bar to hear it from there.", plain: "Set the start and the end, then press Play.", link: "/audio/trim", open: "Open Trim" },
};
const ALL_FORMATS: { type: Format; name: string; ext: string; quality: number }[] = [
  { type: "image/webp", name: "WebP", ext: "webp", quality: 0.8 },
  { type: "image/jpeg", name: "JPG", ext: "jpg", quality: 0.85 },
  { type: "image/png", name: "PNG", ext: "png", quality: 1 },
];
const SHAPES: { name: string; ratio: number }[] = [{ name: "Whole", ratio: 0 }, { name: "Square", ratio: 1 }, { name: "4:5", ratio: 0.8 }, { name: "16:9", ratio: 16 / 9 }];
const extOf = (type: string) => (type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg");
const nameOf = (type: string) => ALL_FORMATS.find((f) => f.type === type)?.name ?? (type.split("/")[1] ?? "file").toUpperCase();
const clock = (s: number, long: boolean) => (long ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}` : s.toFixed(1));

/** `focus` is the part a ready-made crop keeps in the middle: the two figures of the painting, or simply the centre of anybody's own picture. */
interface Pic { name: string; bytes: number; type: string; w: number; h: number; blob: Blob; focus: [number, number]; own: boolean }
interface Out { bytes: number; type: string; w: number; h: number; blob: Blob }

/** The same cut in whole pixels, so a square is exactly square. */
function pixels(r: Rect, pic: Pic) {
  const w = Math.max(1, Math.round((r.x1 - r.x0) * pic.w)), h = Math.max(1, Math.round((r.y1 - r.y0) * pic.h));
  return { x: Math.min(pic.w - w, Math.round(r.x0 * pic.w)), y: Math.min(pic.h - h, Math.round(r.y0 * pic.h)), w, h };
}

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function Stage() {
  const { file, kind, over, choose } = useJob();
  const [tab, setTab] = useState<JobName>("compress");
  const [pic, setPic] = useState<Pic | null>(null);
  const [out, setOut] = useState<Out | null>(null);
  const [t, setT] = useState(1);
  const [format, setFormat] = useState(0);
  /** What this browser can write. Known only once the page runs in it. */
  const [formats, setFormats] = useState(ALL_FORMATS);
  useEffect(() => { if (!writesWebp()) setFormats(ALL_FORMATS.filter((f) => f.type !== "image/webp")); }, []);
  const [shape, setShape] = useState(0);
  const [cropped, setCropped] = useState<Rect>(WHOLE);
  const [live, setLive] = useState<Rect | null>(null);
  const [cut, setCut] = useState(0.34);
  const [sound, setSound] = useState<{ data: Sound; name: string } | null>(null);
  const [trim, setTrim] = useState<[number, number]>([0.12, 0.8]);
  const [playing, setPlaying] = useState(false);
  const [note, setNote] = useState("");
  const [failed, setFailed] = useState(false);
  const [ready, setReady] = useState(false);
  const [held, setHeld] = useState(false);
  const noDepth = useRef(false);

  const panel = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), tag = useRef<HTMLDivElement>(null), rail = useRef<HTMLDivElement>(null);
  const rings = useRef<(HTMLElement | null)[]>([null, null]), corners = useRef<(HTMLElement | null)[]>([null, null, null, null]);
  const engine = useRef<Engine | null>(null), press = useRef<Press | null>(null);
  const line = useRef<{ busy: boolean; next: (Ask & { pic: Pic; done: (made: Made) => void }) | null }>({ busy: false, next: null });
  const now = useRef({ pic: null as Pic | null, touched: false, waiting: null as File | null, back: false, slid: false });
  const latest = useRef({ tab, t, cropped, out, format, formats });
  latest.current = { tab, t, cropped, out, format, formats };
  const near = useKept(panel);
  const audio = useRef<{ context: AudioContext; source: AudioBufferSourceNode | null; raf: number } | null>(null);
  const shapeWait = useRef(0);

  /* One picture is encoded at a time; while it runs only the newest wish is kept. */
  const ask = useCallback((next: Ask & { pic: Pic; done: (made: Made) => void }) => {
    line.current.next = next;
    const pump = async () => {
      const l = line.current;
      if (l.busy || !l.next || !press.current) return;
      const a = l.next;
      l.next = null;
      l.busy = true;
      try {
        const made = await press.current.make({ type: a.type, quality: a.quality, region: a.region, view: a.view });
        if (now.current.pic === a.pic) a.done(made); else made.view?.close();
      } catch { /* The picture was swapped or the page closed. */ }
      l.busy = false;
      void pump();
    };
    void pump();
  }, []);

  const bring = useCallback(async (blob: Blob, name: string, own: boolean, first = false) => {
    const p = press.current!, opened = await p.open(blob);
    if (press.current !== p) { opened.view.close(); return; }
    const next: Pic = { name, bytes: blob.size, type: blob.type || "image/jpeg", w: opened.width, h: opened.height, blob, own, focus: own ? [0.5, 0.5] : [0.36, 0.62] };
    now.current.pic = next;
    now.current.back = false;
    if (engine.current) { engine.current.picture(opened.view, opened.width, opened.height, first ? "first" : "next"); engine.current.setWeight(1); } else opened.view.close();
    setPic(next);
    setOut({ bytes: next.bytes, type: next.type, w: next.w, h: next.h, blob });
    setCropped(WHOLE);
    setLive(null);
    setShape(0);
  }, []);
  const bringOwn = useCallback((file: File) => {
    now.current.touched = true;
    // Kept in hand until it is really up there: walking away in the middle must not lose it.
    now.current.waiting = file;
    return bring(file, file.name, true).then(() => { if (now.current.pic?.blob !== file) return; now.current.waiting = null; window.setTimeout(() => setT((v) => (v > 0.9 ? 0.6 : v)), 900); }).catch(() => { now.current.waiting = null; setNote("This browser can’t show that picture here. The tools below can still open it."); });
  }, [bring]);

  /* The stage is built just before it comes into view and freed when it is far away. What was done on it is kept here, so it comes back the same. */
  useEffect(() => {
    if (!near) return;
    let gone = false, stopWatching = () => {};
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches, s = now.current;
    const inSight = () => new Promise<void>((seen) => { const io = new IntersectionObserver(([x]) => { if (x.isIntersecting) { io.disconnect(); seen(); } }, { threshold: 0.35 }); io.observe(panel.current!); stopWatching = () => io.disconnect(); });
    press.current = new Press();
    line.current = { busy: false, next: null };
    const start = async () => {
      const p = press.current!, sample = s.pic ? null : blobOf(SAMPLE);
      const { Engine: Make } = await import("./engine");
      await document.fonts?.ready;
      if (gone) return;
      if (!noDepth.current) try {
        engine.current = new Make(panel.current!, host.current!, { tag: tag.current, rings: rings.current, corners: corners.current, labels: rail.current }, calm);
      } catch { noDepth.current = true; setFailed(true); }
      const made = engine.current;
      await made?.ready();
      if (gone) return;
      if (s.pic) {
        // Back again: the same picture, the same job, the same place of every knob.
        const pic = s.pic, opened = await p.open(pic.blob), was = latest.current;
        if (gone) { opened.view.close(); return; }
        if (made) {
          made.picture(opened.view, opened.width, opened.height, was.tab === "crop" ? was.cropped : WHOLE);
          made.setJob(was.tab);
          if (was.out) { made.setWeight(was.out.bytes / pic.bytes); if (was.tab === "convert") made.turned({ title: was.formats[was.format].name, size: sizeOf(was.out.bytes), name: pic.name }); }
        } else opened.view.close();
        s.back = true;
        setReady(true);
      } else {
        const blob = await sample!;
        if (gone) return;
        setReady(true);
        // The picture drops in when somebody is there to see it.
        if (!calm && !s.waiting) await inSight();
        if (gone) return;
        if (!s.waiting && !s.pic) await bring(blob, "painting.jpg", false, true);
      }
      if (s.waiting) { await bringOwn(s.waiting); if (!s.pic) await bring(await blobOf(SAMPLE), "painting.jpg", false, true); }
      if (gone || s.touched || s.slid) return;
      if (calm) { s.slid = true; setT(REST); return; }
      window.setTimeout(() => {
        const from = performance.now();
        const go = (at: number) => {
          if (gone || s.touched) { s.slid = true; return; }
          // Already scrolled past: it goes there in one step, and the page keeps its time for what is on screen now.
          const box = panel.current!.getBoundingClientRect(), k = box.bottom < 0 || box.top > innerHeight ? 1 : Math.min(1, (at - from) / 1500);
          setT(1 + (REST - 1) * (k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2));
          if (k < 1) requestAnimationFrame(go); else s.slid = true;
        };
        requestAnimationFrame(go);
      }, 1000);
    };
    void start().catch(() => { if (!gone) { noDepth.current = true; setFailed(true); } });
    return () => {
      gone = true;
      stopWatching();
      window.clearTimeout(shapeWait.current);
      engine.current?.dispose();
      engine.current = null;
      press.current?.close();
      press.current = null;
      setReady(false); setLive(null); setPlaying(false); setHeld(false);
      if (audio.current) { cancelAnimationFrame(audio.current.raf); void audio.current.context.close(); audio.current = null; }
    };
  }, [near, bring, bringOwn]);
  /* A browser without 3D gets the same tool flat: the real result as a plain picture and the browser's own slider. */
  const [flat, setFlat] = useState(SAMPLE);
  const shown = tab === "crop" || tab === "compress" ? out?.blob : pic?.blob;
  useEffect(() => {
    if (!failed || !shown) return;
    const url = URL.createObjectURL(shown);
    setFlat(url);
    return () => URL.revokeObjectURL(url);
  }, [failed, shown]);

  /* The visitor's own file goes straight on stage, or waits for the stage to be there. Cleared, it gives the painting its place back. */
  useEffect(() => {
    setNote("");
    if (!file) {
      now.current.waiting = null;
      if (!now.current.pic?.own) return;
      if (press.current) blobOf(SAMPLE).then((blob) => bring(blob, "painting.jpg", false)).catch(() => undefined);
      else { now.current.pic = null; setPic(null); setOut(null); setCropped(WHOLE); setShape(0); }
      return;
    }
    if (kind === "image") {
      setTab((v) => (v === "sound" ? "compress" : v));
      if (press.current && now.current.pic) void bringOwn(file); else now.current.waiting = file;
    } else if (kind === "audio") {
      now.current.touched = true;
      // Two hours of sound would fill the memory of the tab once it is unpacked.
      if (file.size > 60e6) { setNote("This recording is too long to play here. The tools below can still open it."); return; }
      let old = false;
      readSound(file).then((data) => { if (old) return; setSound({ data, name: file.name }); setTrim([0, 1]); setTab("sound"); }).catch(() => { if (!old) setNote("This browser can’t play that sound here. The tools below can still open it."); });
      return () => { old = true; };
    }
  }, [file, kind, bring, bringOwn]);

  useEffect(() => { engine.current?.setOver(over); }, [over, ready]);
  useEffect(() => {
    engine.current?.setJob(tab);
    if (tab !== "crop") { window.clearTimeout(shapeWait.current); setCropped(WHOLE); setShape(0); setLive(null); }
  }, [tab, ready]);
  useEffect(() => { engine.current?.setCut(cut); }, [cut, ready]);

  const apply = useCallback((p: Pic, made: Made | null) => {
    const keep = !made || made.blob.size >= p.bytes;
    engine.current?.result(made?.view ?? null);
    engine.current?.setWeight((keep ? p.bytes : made.blob.size) / p.bytes);
    setOut(keep ? { bytes: p.bytes, type: p.type, w: p.w, h: p.h, blob: p.blob } : { bytes: made.blob.size, type: made.type, w: made.width, h: made.height, blob: made.blob });
  }, []);

  /* Compress */
  useEffect(() => {
    if (tab !== "compress" || !pic || !ready) return;
    if (t >= UNTOUCHED) { line.current.next = null; ask({ pic, type: "image/jpeg", quality: 0.5, region: { x: 0, y: 0, w: 1, h: 1 }, done: () => apply(pic, null) }); return; }
    ask({ pic, type: pic.type === "image/jpeg" || !writesWebp() ? "image/jpeg" : "image/webp", quality: qualityAt(t), view: true, done: (made) => apply(pic, made) });
  }, [t, tab, pic, ready, ask, apply]);

  /* Convert */
  useEffect(() => {
    if (tab !== "convert" || !pic || !ready) return;
    if (now.current.back) return;
    const f = formats[format];
    const show = (bytes: number, o: Out) => {
      engine.current?.result(null);
      engine.current?.setWeight(bytes / pic.bytes);
      engine.current?.label({ title: f.name, size: sizeOf(bytes), name: pic.name }, "back");
      setOut(o);
    };
    if (f.type === pic.type) { show(pic.bytes, { bytes: pic.bytes, type: pic.type, w: pic.w, h: pic.h, blob: pic.blob }); return; }
    ask({ pic, type: f.type, quality: f.quality, done: (made) => show(made.blob.size, { bytes: made.blob.size, type: made.type, w: made.width, h: made.height, blob: made.blob }) });
  }, [format, formats, tab, pic, ready, ask]);

  /* Crop */
  useEffect(() => {
    if (tab !== "crop" || !pic || !ready) return;
    const whole = cropped.x1 - cropped.x0 > 0.999 && cropped.y1 - cropped.y0 > 0.999;
    const original = { bytes: pic.bytes, type: pic.type, w: pic.w, h: pic.h, blob: pic.blob };
    if (whole) { engine.current?.result(null); engine.current?.setWeight(1); setOut(original); return; }
    const region = pixels(cropped, pic);
    const type = (pic.type === "image/png" || (pic.type === "image/webp" && writesWebp()) ? pic.type : "image/jpeg") as Format;
    ask({ pic, type, quality: 0.85, region, done: (made) => { engine.current?.result(null); engine.current?.setWeight(Math.min(1.2, made.blob.size / pic.bytes)); setOut({ bytes: made.blob.size, type: made.type, w: made.width, h: made.height, blob: made.blob }); } });
  }, [cropped, tab, pic, ready, ask]);

  /* Sound: written the first time the tab is opened. */
  useEffect(() => { if (tab === "sound" && !sound) setSound({ data: makeTune(), name: "tune.wav" }); }, [tab, sound]);
  useEffect(() => { if (sound) engine.current?.setSound(loudness(sound.data, BARS)); }, [sound, ready]);
  useEffect(() => { engine.current?.setTrim(trim[0], trim[1]); }, [trim, ready]);

  const stop = useCallback(() => {
    const a = audio.current;
    if (a) { cancelAnimationFrame(a.raf); if (a.source) { a.source.onended = null; try { a.source.stop(); } catch { /* Already over. */ } a.source = null; } }
    engine.current?.setHead(null);
    setPlaying(false);
  }, []);
  const play = useCallback((from: number, to: number) => {
    if (!sound) return;
    stop();
    const a = (audio.current ??= { context: new AudioContext(), source: null, raf: 0 });
    void a.context.resume();
    const { channels, rate, seconds } = sound.data;
    const buffer = a.context.createBuffer(channels.length, channels[0].length, rate);
    channels.forEach((c, i) => buffer.getChannelData(i).set(c));
    const source = a.context.createBufferSource(), gain = a.context.createGain();
    source.buffer = buffer;
    source.connect(gain).connect(a.context.destination);
    const start = a.context.currentTime + 0.03, long = (to - from) * seconds;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.7, start + 0.015);
    gain.gain.setValueAtTime(0.7, Math.max(start + 0.02, start + long - 0.03));
    gain.gain.linearRampToValueAtTime(0.0001, start + long);
    source.start(start, from * seconds, long);
    source.onended = stop;
    a.source = source;
    const peaks = loudness(sound.data, BARS);
    const tick = () => {
      const at = from + (a.context.currentTime - start) / seconds;
      if (at >= from) engine.current?.setHead(Math.min(to, at), peaks[Math.min(BARS - 1, Math.floor(at * BARS))]);
      a.raf = requestAnimationFrame(tick);
    };
    a.raf = requestAnimationFrame(tick);
    setPlaying(true);
  }, [sound, stop]);
  const inView = useNear(panel, 0);
  // Nothing goes on playing from a panel nobody can see.
  useEffect(() => { if (tab !== "sound" || !inView) stop(); }, [tab, inView, stop]);
  useEffect(() => { stop(); }, [trim, sound, stop]);

  /* Knobs */
  const knob = tab === "compress" ? t : tab === "convert" ? format / (formats.length - 1) : tab === "crop" ? Math.max(0, shape) / 3 : trim[0];
  useEffect(() => {
    engine.current?.setKnobs(knob, trim[1], tab === "convert" ? formats.map((_, i) => i / (formats.length - 1)) : tab === "crop" ? [0, 1 / 3, 2 / 3, 1] : [], held);
  }, [knob, trim, tab, held, ready, formats]);
  /* Keep this one last: by now every setting has reached a stage that came back, and it takes its old pose at once instead of moving there. */
  useEffect(() => {
    if (!ready || !now.current.back) return;
    now.current.back = false;
    engine.current?.settle();
  }, [ready]);

  const pickShape = (i: number) => {
    if (!pic) return;
    setShape(i);
    window.clearTimeout(shapeWait.current);
    const ratio = SHAPES[i].ratio, whole = pic.w / pic.h;
    if (!ratio) { engine.current?.crop(WHOLE, WHOLE); setCropped(WHOLE); return; }
    const w = ratio > whole ? 1 : ratio / whole, h = ratio > whole ? whole / ratio : 1;
    const [fx, fy] = pic.focus;
    const cx = Math.min(1 - w / 2, Math.max(w / 2, fx)), cy = Math.min(1 - h / 2, Math.max(h / 2, fy));
    const r = { x0: cx - w / 2, y0: cy - h / 2, x1: cx + w / 2, y1: cy + h / 2 };
    engine.current?.crop(r, WHOLE);
    setCropped(r);
  };

  /* Pulling a corner */
  const pulled = (i: number, u: number, v: number): Rect => {
    const k = cropped, least = 0.16;
    const minW = Math.min(least, k.x1 - k.x0), minH = Math.min(least, k.y1 - k.y0);
    const r = { ...k };
    if (i % 2) r.x1 = Math.min(k.x1, Math.max(k.x0 + minW, u)); else r.x0 = Math.max(k.x0, Math.min(k.x1 - minW, u));
    if (i > 1) r.y1 = Math.min(k.y1, Math.max(k.y0 + minH, v)); else r.y0 = Math.max(k.y0, Math.min(k.y1 - minH, v));
    return r;
  };
  const letGo = (r: Rect | null) => {
    setLive(null);
    if (!r) return;
    engine.current?.crop(r);
    if (r.x1 - r.x0 < cropped.x1 - cropped.x0 - 0.002 || r.y1 - r.y0 < cropped.y1 - cropped.y0 - 0.002) { setShape(-1); setCropped(r); }
  };
  const cornerKey = (i: number, e: KeyboardEvent) => {
    const step: Record<string, [number, number]> = { ArrowLeft: [-0.03, 0], ArrowRight: [0.03, 0], ArrowUp: [0, -0.03], ArrowDown: [0, 0.03] };
    const s = step[e.key];
    if (!s && e.key !== "Enter") return;
    e.preventDefault();
    window.clearTimeout(shapeWait.current);
    if (!s) { letGo(live); return; }
    const k = live ?? cropped;
    const r = pulled(i, (i % 2 ? k.x1 : k.x0) + s[0], (i > 1 ? k.y1 : k.y0) + s[1]);
    setLive(r);
    engine.current?.pull(r);
    shapeWait.current = window.setTimeout(() => letGo(r), 900);
  };
  const cornerDown = (i: number, e: ReactPointerEvent<HTMLButtonElement>) => {
    if (e.button) return;
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    let last: Rect | null = null;
    const move = (ev: PointerEvent) => { const hit = engine.current?.at(ev.clientX, ev.clientY); if (!hit) return; last = pulled(i, hit.u, hit.v); setLive(last); engine.current?.pull(last); };
    const up = () => { el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up); letGo(last); };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  /* Touching the print itself */
  const surface = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button || !engine.current) return;
    const el = e.currentTarget, x0 = e.clientX;
    now.current.touched = true;
    if (tab === "sound") {
      const r = el.getBoundingClientRect(), at = (e.clientX - r.left) / r.width;
      if (at >= trim[0] && at < trim[1] - 0.01) play(at, trim[1]);
      return;
    }
    if (tab === "crop") { engine.current.poke(e.clientX, e.clientY); return; }
    el.setPointerCapture(e.pointerId);
    el.dataset.held = "";
    let far = 0;
    if (tab === "compress") { const hit = engine.current.at(e.clientX, e.clientY); engine.current.poke(e.clientX, e.clientY); if (hit.inside) setCut(Math.min(1, Math.max(0, hit.u))); } else engine.current.spinStart();
    const move = (ev: PointerEvent) => {
      far = Math.max(far, Math.abs(ev.clientX - x0));
      if (tab === "compress") setCut(Math.min(1, Math.max(0, engine.current?.at(ev.clientX, ev.clientY).u ?? 0))); else engine.current?.spinBy(ev.clientX - x0);
    };
    const up = () => {
      delete el.dataset.held;
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
      if (tab === "convert") { engine.current?.spinEnd(); if (far < 5) engine.current?.flip(); }
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
  };

  const tabKey = (e: KeyboardEvent) => {
    const by = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!by) return;
    const next = JOBS[(JOBS.indexOf(tab) + by + JOBS.length) % JOBS.length];
    now.current.touched = true;
    setTab(next);
    document.getElementById(`ldc-tab-${next}`)?.focus();
  };

  /* Words */
  const r = live ?? cropped, area = pic ? pixels(r, pic) : { w: 0, h: 0 };
  const secs = sound ? sound.data.seconds : 0, long = secs >= 100, kept = (trim[1] - trim[0]) * secs;
  const wav = sound ? wavBytes(sound.data, trim[0] * secs, trim[1] * secs) : 0;
  const base = (pic?.name ?? "picture").replace(/\.[^.]+$/, "");
  const less = pic && out ? Math.round((1 - out.bytes / pic.bytes) * 100) : 0;
  const times = pic && out ? out.bytes / pic.bytes : 1;
  const words = !pic || !out ? " " : tab === "compress" ? (less > 0 ? `${less}% lighter than the ${sizeOf(pic.bytes)} original` : "The original file, untouched")
    : tab === "convert" ? (formats[format].type === pic.type ? `It is already a ${nameOf(pic.type)}` : times > 1.15 ? `as a ${nameOf(out.type)}, ${times.toFixed(times < 3 ? 1 : 0)} times the ${sizeOf(pic.bytes)} ${nameOf(pic.type)}` : `as a ${nameOf(out.type)}. The ${nameOf(pic.type)} is ${sizeOf(pic.bytes)}`)
    : tab === "crop" ? (live ? "pixels" : `pixels, ${sizeOf(out.bytes)}`)
    : sound ? trim[0] === 0 && trim[1] === 1 ? `the whole sound, ${sizeOf(wav)} as a WAV` : `cut from ${clock(secs, long)}${long ? "" : " seconds"}, ${sizeOf(wav)} as a WAV` : " ";
  const size = out ? sizeOf(out.bytes).split(" ") : ["", ""];
  const download = () => {
    if (tab === "sound") { if (sound) save(toWav(sound.data, trim[0] * secs, trim[1] * secs), `${sound.name.replace(/\.[^.]+$/, "")}-cut.wav`); return; }
    if (!out || !pic) return;
    // A file nobody changed keeps its own ending.
    const ext = out.blob === pic.blob ? /\.([^.]+)$/.exec(pic.name)?.[1] ?? extOf(out.type) : extOf(out.type);
    save(out.blob, `${base}-${tab === "compress" ? "small" : tab === "crop" ? "cropped" : "converted"}.${ext}`);
  };

  const label = tab === "compress" ? ["Smallest", "Original"] : tab === "convert" ? formats.map((f) => f.name) : tab === "crop" ? SHAPES.map((s) => s.name) : [];
  const touch = () => { now.current.touched = true; };
  const hold = { onPointerDown: () => { touch(); setHeld(true); }, onPointerUp: () => setHeld(false), onPointerCancel: () => setHeld(false), onKeyDown: touch };

  return (
    <div className="ldc-root">
      <div ref={panel} className={`ld-panel ldc-stage ${ready ? "is-ready" : ""} ${over ? "is-over" : ""} ${failed ? "is-flat" : ""}`} data-job={tab}>
        <div className="ldc-still" aria-hidden />
        {failed && <img className="ldc-flat" src={flat} alt="" />}
        <div ref={host} className="ldc-canvas" aria-hidden />

        <div className="ldc-touch" onPointerDown={surface} aria-hidden />

        {tab === "compress" && <input className="ldc-hidden" type="range" min={0} max={100} value={Math.round(cut * 100)} onChange={(e) => { touch(); setCut(Number(e.target.value) / 100); }} aria-label="How much of the original to show beside the new one" />}
        <div ref={tag} className="ldc-pin ldc-tag" aria-hidden><span>Original</span><i /><span>Now</span></div>
        {[0, 1].map((i) => <div key={i} ref={(el) => { rings.current[i] = el; }} className={`ldc-pin ldc-ring ldc-ring-${i}`} aria-hidden />)}
        {["Top left", "Top right", "Bottom left", "Bottom right"].map((n, i) => (
          <button key={n} type="button" ref={(el) => { corners.current[i] = el; }} className="ldc-pin ldc-corner" hidden={tab !== "crop" || !ready || failed} aria-label={`${n} corner. Arrow keys move it, Enter cuts.`} onPointerDown={(e) => cornerDown(i, e)} onKeyDown={(e) => cornerKey(i, e)}><i /></button>
        ))}

        <div className="ldc-top">
          <div role="tablist" aria-label="Pick a job" className="ldc-tabs" onKeyDown={tabKey}>
            {JOBS.map((name) => (
              <button key={name} id={`ldc-tab-${name}`} role="tab" type="button" aria-selected={tab === name} aria-controls="ldc-work" tabIndex={tab === name ? 0 : -1} onClick={() => { touch(); setTab(name); }}>{TAB[name].name}</button>
            ))}
          </div>
          <button type="button" className="ldc-pill ldc-own" onClick={choose}>Use your own file</button>
        </div>

        <div id="ldc-work" role="tabpanel" aria-labelledby={`ldc-tab-${tab}`} className="ldc-read">
          <p className="im-hint" role={note ? "status" : undefined}>{note || (over ? "Let go and it lands on the rail." : failed ? TAB[tab].plain : TAB[tab].hint)}</p>
          {tab === "crop" ? <p className="ldc-figure is-wide"><span>{area.w || ""}</span>{area.w ? <small>×</small> : null}<span>{area.h || ""}</span></p> : tab === "sound" ? <Figure key="s" n={sound ? clock(kept, long) : ""} unit={sound && !long ? "s" : ""} /> : <Figure key="b" n={size[0]} unit={size[1] ?? ""} />}
          <p className="ldc-words">{words}</p>
          <div className="ldc-acts">
            {tab === "sound" && <button type="button" className="ldc-pill" disabled={!sound} onClick={() => (playing ? stop() : play(trim[0], trim[1]))}>{playing ? "Stop" : "Play"}</button>}
            <button type="button" className={`ldc-pill ${tab === "sound" ? "is-line" : ""}`} disabled={tab === "sound" ? !sound : !out} onClick={download}>Download {tab === "sound" ? "WAV" : out ? nameOf(out.type) : "JPG"}</button>
            <button type="button" className="ldc-pill is-line is-phone" onClick={choose}>Your own file</button>
          </div>
        </div>

        <div ref={rail} className="ldc-rail">
          {tab === "compress" && <input type="range" min={0} max={100} value={Math.round(t * 100)} onChange={(e) => { touch(); setT(Number(e.target.value) / 100); }} aria-label="Quality" aria-valuetext={out ? sizeOf(out.bytes) : undefined} {...hold} />}
          {tab === "convert" && <input type="range" min={0} max={formats.length - 1} step={1} value={format} onChange={(e) => setFormat(Number(e.target.value))} aria-label="Format" aria-valuetext={formats[format].name} {...hold} />}
          {tab === "crop" && <input type="range" min={0} max={3} step={1} value={Math.max(0, shape)} onChange={(e) => pickShape(Number(e.target.value))} aria-label="Shape" aria-valuetext={SHAPES[Math.max(0, shape)].name} {...hold} />}
          {tab === "sound" && <>
            <input className="is-two" type="range" min={0} max={100} value={Math.round(trim[0] * 100)} onChange={(e) => { const a = Math.min(Number(e.target.value) / 100, trim[1] - 0.06); setTrim([Math.max(0, a), trim[1]]); }} aria-label="Start" aria-valuetext={`${clock(trim[0] * secs, long)} seconds`} {...hold} />
            <input className="is-two" type="range" min={0} max={100} value={Math.round(trim[1] * 100)} onChange={(e) => { const b = Math.max(Number(e.target.value) / 100, trim[0] + 0.06); setTrim([trim[0], Math.min(1, b)]); }} aria-label="End" aria-valuetext={`${clock(trim[1] * secs, long)} seconds`} {...hold} />
            <span className="ldc-label is-on" data-at={trim[0]} style={{ left: `${trim[0] * 100}%` }}>{clock(trim[0] * secs, long)}</span>
            <span className="ldc-label is-on" data-at={trim[1]} style={{ left: `${trim[1] * 100}%` }}>{clock(trim[1] * secs, long)}</span>
          </>}
          {label.map((name, i) => {
            const at = i / (label.length - 1), on = tab === "convert" ? format === i : tab === "crop" ? shape === i : false;
            const side = i === 0 ? "is-first" : i === label.length - 1 ? "is-last" : "";
            return tab === "compress" ? <span key={name} className={`ldc-label ${side}`} data-at={at} style={{ left: `${at * 100}%` }}>{name}</span>
              : <button key={name} type="button" tabIndex={-1} aria-hidden className={`ldc-label ${side} ${on ? "is-on" : ""}`} data-at={at} style={{ left: `${at * 100}%` }} onClick={() => { touch(); if (tab === "convert") setFormat(i); else pickShape(i); }}>{name}</button>;
          })}
        </div>

        <div className="ldc-foot">
          <JobCard className="ldc-card" />
          <Link href={TAB[tab].link} className="ldc-open">{TAB[tab].open}</Link>
        </div>
      </div>
    </div>
  );
}
