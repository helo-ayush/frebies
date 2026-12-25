"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { Opening, sizeOf, toolAt, useJob } from "../shared";
import type { Bench, Card } from "./bench";
import { Figure } from "./figure";
import { Press, type Format } from "./press";
import "./c.css";

const SAMPLE = "/showcase/ai-upscale.jpg";
const LIMITS = [20, 50, 100];
const SMALL: { card: Card; path: string; title: string; text: string }[] = [
  { card: "convert", path: "/image/convert", title: "Converter", text: "JPG, PNG, WebP, HEIC." },
  { card: "crop", path: "/image/resize", title: "Resize & Crop", text: "Exact pixels, or cut by eye." },
  { card: "pdf", path: "/image/to-pdf", title: "Image to PDF", text: "Many pictures, one file." },
  { card: "upscale", path: "/image/upscaler", title: "Upscaler", text: "Two or four times bigger." },
];

export function Images() {
  const { file, kind } = useJob();
  const grid = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), els = useRef<Partial<Record<Card, HTMLElement>>>({});
  const bench = useRef<Bench | null>(null), press = useRef<Press | null>(null), run = useRef(0);
  const [pick, setPick] = useState(-1);
  const [first, setFirst] = useState(0);
  const [size, setSize] = useState(0);
  const [state, setState] = useState<"rest" | "busy" | "fits" | "not">("rest");
  const [ready, setReady] = useState(false);
  const [plain, setPlain] = useState(false);
  const picked = useRef(-1), type = useRef<Format>("image/jpeg");

  /* A real search: encode, weigh, try again, until the biggest one that still fits is found. */
  const fit = useCallback(async (index: number) => {
    const id = ++run.current, p = press.current, b = bench.current;
    picked.current = index;
    setPick(index);
    if (!p) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches, rest = (ms: number) => new Promise((ok) => setTimeout(ok, calm ? 0 : ms));
    setState("busy");
    b?.weight(index);
    await rest(480);
    const limit = LIMITS[index] * 1000;
    let low = 0.01, high = 0.92, best: { q: number; bytes: number } | null = null, least = Infinity;
    for (let i = 0; i < 8; i++) {
      if (run.current !== id) return;
      const q = i === 0 ? 0.6 : (low + high) / 2;
      const made = await p.make({ type: type.current, quality: q });
      if (run.current !== id) return;
      setSize(last.current = made.blob.size);
      b?.bytes(made.blob.size);
      least = Math.min(least, made.blob.size);
      if (made.blob.size <= limit) { if (!best || made.blob.size > best.bytes) best = { q, bytes: made.blob.size }; low = q; } else high = q;
      await rest(120);
    }
    const made = await p.make({ type: type.current, quality: best?.q ?? 0.01, view: true });
    if (run.current !== id) { made.view?.close(); return; }
    setSize(last.current = made.blob.size);
    b?.bytes(made.blob.size);
    if (made.view && b) b.picture(made.view, b0.current);
    setState(best || made.blob.size <= limit ? "fits" : "not");
  }, []);
  const b0 = useRef(193000), last = useRef(0);

  useEffect(() => {
    let gone = false, started = false;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const begin = async () => {
      const p = (press.current = new Press());
      const [{ Bench: Make }, blob] = await Promise.all([import("./bench"), fetch(SAMPLE).then((r) => r.blob())]);
      if (gone) return;
      const opened = await p.open(blob);
      if (gone) return;
      b0.current = blob.size;
      setFirst(blob.size);
      if (!last.current) setSize(blob.size);
      await document.fonts?.ready;
      try { bench.current = new Make(grid.current!, host.current!, els.current as Record<Card, HTMLElement>, calm); await bench.current.build(opened.view); } catch { bench.current?.dispose(); bench.current = null; if (!gone) setPlain(true); /* No 3D here: a plain picture, and the words, sizes and links still work. */ }
      if (gone) return;
      const b = bench.current;
      b?.bytes(last.current || blob.size);
      if (picked.current >= 0) b?.weight(picked.current);
      setReady(true);
      const png = await p.make({ type: "image/png", quality: 1 }), webp = await p.make({ type: "image/webp", quality: 0.8 });
      if (gone) return;
      b?.sizes([png.blob.size, blob.size, webp.blob.size]);
      const watch = new IntersectionObserver(([x]) => { if (x.isIntersecting && picked.current < 0) { watch.disconnect(); window.setTimeout(() => { if (!gone && picked.current < 0) void fit(2); }, calm ? 0 : 900); } }, { threshold: 0.55 });
      watch.observe(els.current.fit!);
      stop = () => watch.disconnect();
    };
    let stop = () => {};
    const near = new IntersectionObserver(([x]) => { if (x.isIntersecting && !started) { started = true; near.disconnect(); void begin().catch(() => undefined); } }, { rootMargin: "500px" });
    const wait = window.setTimeout(() => near.observe(grid.current!), 2000);
    return () => { gone = true; run.current += 1; window.clearTimeout(wait); near.disconnect(); stop(); bench.current?.dispose(); bench.current = null; press.current?.close(); press.current = null; };
  }, [fit]);

  /* The visitor's own picture takes the sample's place here too. */
  useEffect(() => {
    if (!file || kind !== "image" || !ready || !press.current) return;
    run.current += 1;
    const p = press.current;
    p.open(file).then((opened) => {
      if (press.current !== p) { opened.view.close(); return; }
      type.current = file.type === "image/jpeg" ? "image/jpeg" : "image/webp";
      b0.current = file.size;
      setFirst(file.size);
      setSize(last.current = file.size);
      setState("rest");
      bench.current?.picture(opened.view, file.size);
      bench.current?.bytes(file.size);
      void fit(picked.current < 0 ? 2 : picked.current);
    }).catch(() => undefined);
  }, [file, kind, ready, fit]);

  const [n, u] = size ? sizeOf(size).split(" ") : ["", ""];
  const say = state === "fits" ? `It fits. The original is ${sizeOf(first)}.` : state === "not" ? `As small as it goes at this width. The original is ${sizeOf(first)}.` : state === "busy" ? "Squeezing until it fits" : first ? "Pick a limit to put on the other side" : " ";
  const art = plain ? <img className="ldc-plain" src={SAMPLE} alt="" /> : null;
  return (
    <section id="images" className="ld-wrap ldc-images">
      <Opening title={<>Pictures, light enough<br />to send anywhere.</>} text="Shrink, convert, crop and combine. The free tools work on your device, so the picture never leaves it.">
        <Link href="/image/compress" className="ld-btn">Compress a picture</Link>
      </Opening>
      <div ref={grid} className={`ldc-bento ${ready ? "is-ready" : ""}`}>
        <div ref={host} className="ldc-bench" aria-hidden />
        <div className="ld-card ldc-fit">
          <div ref={(el) => { if (el) els.current.fit = el; }} className="ldc-view" aria-hidden onClick={(e) => { const hit = bench.current?.press(e.clientX, e.clientY) ?? -1; if (hit >= 0) void fit(hit); }}>{art}</div>
          <div className="ldc-weigh">
            <Figure n={n} unit={u ?? ""} />
            <p className="ldc-words" role="status">{say}</p>
          </div>
          <div className="ldc-fit-foot">
            <div>
              <h3 className="ld-h3">Make it fit a limit</h3>
              <p>Some forms only take small files. Pick the limit and the picture is squeezed until it fits.</p>
              <Link href="/image/compress" className="ldc-go">Open Compress</Link>
            </div>
            <div className="ldc-limits" role="group" aria-label="Size limit">
              {LIMITS.map((limit, i) => <button key={limit} type="button" aria-pressed={pick === i} onClick={() => void fit(i)}>{limit} KB</button>)}
            </div>
          </div>
        </div>
        {SMALL.map(({ card, path, title, text }) => (
          <SmallCard key={card} path={path} title={title} text={text}><div ref={(el) => { if (el) els.current[card] = el; }} className="ldc-view" aria-hidden>{art}</div></SmallCard>
        ))}
      </div>
    </section>
  );
}

function SmallCard({ path, title, text, children }: { path: string; title: string; text: string; children: ReactNode }) {
  return (
    <Link href={path} className="ld-card ldc-small">
      {children}
      <span className="ldc-small-foot">
        <span className="ld-h3">{title}<span className="ld-mute">{creditLabel(toolAt(path), true)}</span></span>
        <span>{text}</span>
      </span>
    </Link>
  );
}
