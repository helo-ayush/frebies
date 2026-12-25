"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { JobCard, toolAt, useJob } from "../shared";
import type { Form } from "./forms";
import type { Tiles, View } from "./engine";
import { useHand } from "./hand";
import { drawPage, readPicture } from "./picture";
import "./b.css";

interface Choice { id: string; word: string; field: string; line: string; path?: string; go?: string; dark?: boolean }
const CHOICES: Choice[] = [
  { id: "file", word: "Your file", field: "#f2552c", line: "Push it, spin it, or drop your own file on it." },
  { id: "compress", word: "Compress", field: "#ffb52e", line: "Make a picture lighter, down to the size you need.", path: "/image/compress", go: "Compress an image" },
  { id: "split", word: "Split", field: "#a4cbef", line: "Pull a PDF apart into pages or ranges.", path: "/document/split-pdf", go: "Split a PDF" },
  { id: "merge", word: "Merge", field: "#17694c", dark: true, line: "Join PDFs into one, in the order you choose.", path: "/document/merge-pdf", go: "Merge PDFs" },
  { id: "sound", word: "Turn into sound", field: "#ffb52e", line: "Have your words read aloud in a natural voice.", path: "/audio/text-to-speech", go: "Text to speech" },
  { id: "dub", word: "Dub", field: "#a4cbef", line: "Give a video a voice in another language.", path: "/video/dubbing", go: "Dub a video" },
];
const fieldOf = (id: string) => CHOICES.find((c) => c.id === id)!.field;

function stageView(width: number, height: number, form: Form): View {
  if (width < 720) { const wide = form.name === "merge" ? 25 : form.w; /* room for the halves when they open */ const size = Math.min(15.4, (width - 26) / wide, 268 / form.h); return { size, x: width / 2, y: 316 - Math.max(0, 262 - form.h * size) * 0.34 }; }
  const left = Math.max(286, width * 0.245), room = width - left - 34; const most = form.name === "compress" ? 29 : 22.3;
  return { size: Math.min(most, room / form.w), x: left + room / 2, y: Math.min(422, height - 120) };
}

export function Stage() {
  const job = useJob();
  const panel = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), engine = useRef<Tiles | null>(null);
  const [ready, setReady] = useState(false);
  const [now, setNow] = useState("file");
  const chosen = useRef("file"), folded = useRef(false), still = useRef(false);
  const hand = useHand(engine, panel, canvas);
  const choice = CHOICES.find((c) => c.id === now)!;

  useEffect(() => {
    let off = false; let cleanup = () => {};
    const start = async () => {
      const [{ Tiles }, forms] = await Promise.all([import("./engine"), import("./forms")]);
      if (off || !canvas.current || !panel.current) return;
      let tiles: Tiles, made: ReturnType<typeof forms.makeForms>; still.current = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      try { made = forms.makeForms(); tiles = new Tiles(canvas.current, { n: forms.N, forms: made.all, need: made.need, fine: 4, first: "file", field: fieldOf("file"), view: stageView, still: still.current, reach: () => (panel.current!.clientWidth < 720 ? -0.03 : 0.42) }); } catch { return; }
      cleanup = () => tiles.dispose(); await tiles.warm(); if (off || !panel.current) return;
      engine.current = tiles; const box = panel.current;
      const fit = () => tiles.resize(box.clientWidth, box.clientHeight); const sizes = new ResizeObserver(fit); sizes.observe(box); fit();
      let inView = true; const look = () => tiles.show(inView && !document.hidden);
      const seen = new IntersectionObserver(([e]) => { inView = e.isIntersecting; look(); }, { rootMargin: "40px" }); seen.observe(box); document.addEventListener("visibilitychange", look);
      const onScroll = () => {
        if (still.current) return; const r = box.getBoundingClientRect(); if (r.bottom < -200) return; const gone = Math.max(0, 40 - r.top) / r.height;
        const lay = Math.min(1, Math.max(0, (gone - 0.36) / 0.27)); tiles.scroll.lay = lay * lay * (3 - 2 * lay); const slide = Math.min(1, Math.max(0, (gone - 0.5) / 0.42)); tiles.scroll.slide = r.width < 720 ? 0 : slide * slide;
        const fold = gone > 0.36; /* by then the list has left the screen, so the words never disagree with the object */ if (fold !== folded.current) { folded.current = fold; const id = fold ? "file" : chosen.current; if (tiles.form !== id) tiles.become(id, fieldOf(chosen.current)); }
        tiles.wake();
      };
      window.addEventListener("scroll", onScroll, { passive: true }); onScroll();
      cleanup = () => { sizes.disconnect(); seen.disconnect(); document.removeEventListener("visibilitychange", look); window.removeEventListener("scroll", onScroll); tiles.dispose(); engine.current = null; };
      if (chosen.current !== "file") tiles.become(chosen.current, fieldOf(chosen.current));
      setReady(true); if (!still.current) window.setTimeout(() => { if (!off) tiles.poke(-7, 1, 0.5); }, 450);
      /* the other shapes, one at a time, in quiet moments */
      const later = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 120)); const next = (i: number) => { if (off || i >= made.names.length) return; made.need(made.names[i]); later(() => next(i + 1)); }; window.setTimeout(() => later(() => next(0)), 700);
    };
    const id = window.setTimeout(() => void start(), 60);
    return () => { off = true; window.clearTimeout(id); cleanup(); };
  }, []);

  const choose = useCallback((id: string) => { chosen.current = id; setNow(id); folded.current = false; engine.current?.become(id, fieldOf(id)); }, []);

  /* ---------- a file from the visitor: open up, swallow it, wear it ---------- */
  const last = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    const at = (e: DragEvent) => { const r = panel.current?.getBoundingClientRect(); if (!r) return; last.current = { x: e.clientX - r.left, y: e.clientY - r.top }; engine.current?.point(last.current.x, last.current.y); };
    window.addEventListener("dragover", at); window.addEventListener("drop", at); return () => { window.removeEventListener("dragover", at); window.removeEventListener("drop", at); };
  }, []);
  useEffect(() => { const t = engine.current; if (!t) return; if (job.over) { choose("file"); t.gape(true); } else { t.gape(false); t.point(null); } }, [job.over, choose]);
  useEffect(() => {
    const file = job.file; let off = false; let stop = () => {};
    const run = async () => {
      if (!file) { engine.current?.flow(false); return; }
      const picture = job.kind === "image" ? await readPicture(file, 1024) : null; const from = last.current; last.current = null; const t = engine.current; if (off || !t) return;
      const { picUv } = await import("./forms"); if (off) return;
      const card = picture ?? drawPage(file.name); const aspect = card.width / card.height; t.flow(false); choose("file"); if (picture) t.wear((form) => picUv(form, aspect));
      if (still.current) { if (picture) { t.picture(card); t.flow(true); } return; }
      t.picture(card); t.gape(true); const g = t.guest; const big = 8.5 / Math.sqrt(aspect), w = big * aspect, h = big; const start = t.inside(from ? t.spot(from.x, from.y, 12) : t.spot(panel.current!.clientWidth * 0.62, panel.current!.clientHeight + 90, 16)); let age = 0;
      const step = (dt: number) => {
        age += dt; const near = Math.min(1, age / 0.62), dive = Math.min(1, Math.max(0, (age - 0.58) / 0.34)); const a = 1 - Math.pow(1 - near, 3), b = dive * dive * (3 - 2 * dive); const size = (0.55 + 0.45 * a) * (1 - b * 0.8);
        g.on = true; g.mix = 1; g.p.set(start.x * (1 - a), start.y + (8.5 - start.y) * a + Math.sin(near * Math.PI) * 2.4, start.z + (7 - start.z) * a - b * 7.4); g.r.set(-0.5 * (1 - a) + b * 0.5, 0.35 * (1 - a), 0.16 * (1 - a) - b * 0.7); g.s.set(w * size, h * size, 0.55);
        if (dive >= 1) { stop(); t.gape(false); t.poke(0, 8.5, 2.3); if (picture) t.flow(true, 0, 8.5); }
      };
      stop = () => { t.listeners.delete(step); g.on = false; }; t.listeners.add(step); t.wake();
    };
    void run(); return () => { off = true; stop(); };
    // Only a new file starts this.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [job.file]);

  /* on a short screen the row of tools would be under the fold: bring it into view once it is there */
  useEffect(() => { if (!job.file) return; const id = window.setTimeout(() => panel.current?.querySelector(".ldb-job")?.scrollIntoView({ block: "nearest", behavior: still.current ? "auto" : "smooth" }), 1150); return () => window.clearTimeout(id); }, [job.file]);

  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); engine.current?.nudge(e.key === "ArrowLeft" ? -7 : 7); return; }
    const i = CHOICES.indexOf(choice); const to = e.key === "ArrowDown" ? i + 1 : e.key === "ArrowUp" ? i - 1 : e.key === "Home" ? 0 : e.key === "End" ? CHOICES.length - 1 : null;
    if (to === null) return; e.preventDefault(); const next = CHOICES[(to + CHOICES.length) % CHOICES.length]; choose(next.id); panel.current?.querySelector<HTMLButtonElement>(`[data-id="${next.id}"]`)?.focus();
  };
  const at = CHOICES.indexOf(choice); const tool = choice.path ? toolAt(choice.path) : null;

  return (
    <div ref={panel} className={`ld-panel ldb-stage ${ready ? "is-ready" : ""} ${choice.dark ? "is-dark" : ""}`} style={{ backgroundColor: choice.field }} {...hand.panel}>
      <div aria-hidden className="ldb-still" />
      <canvas ref={canvas} aria-hidden className="ldb-canvas" {...hand.canvas} />
      <div className="ldb-side">
        <div role="radiogroup" aria-label="What to do with the file. Left and right arrows spin it." className="ldb-list" onKeyDown={keys} style={{ ["--at" as string]: at, ["--row" as string]: at >> 1, ["--col" as string]: at & 1 }}>
          <span aria-hidden className="ldb-mark" />
          {CHOICES.map((c) => (
            <button key={c.id} type="button" role="radio" aria-checked={c.id === now} tabIndex={c.id === now ? 0 : -1} data-id={c.id} onClick={() => choose(c.id)}>{c.word}</button>
          ))}
        </div>
        <div className="ldb-say">
          <p aria-live="polite">{choice.line}</p>
          {tool ? <Link href={tool.path} className="ld-btn is-small">{choice.go}</Link> : <button type="button" className="ld-btn is-small" onClick={job.choose}>Choose a file</button>}
          <span className="ldb-price">{tool ? creditLabel(tool) : ""}</span>
        </div>
      </div>
      <JobCard className="ldb-job" />
    </div>
  );
}
