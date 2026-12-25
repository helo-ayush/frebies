"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { Opening, sizeOf, toolAt } from "../shared";
import type { CardKind, CardsHandle, CardSpec } from "./cards";

const PICTURE = "/showcase/ai-upscale.jpg";
/** From the file as it is down to very light. Every step below the first is encoded here, in the visitor's browser. */
const STEPS = [null, 0.72, 0.62, 0.52, 0.42, 0.34, 0.27, 0.21, 0.16, 0.12, 0.08, 0.05] as const;
const START = 4;
const FORMATS = ["JPG", "PNG", "WebP", "SVG", "TIFF", "GIF"];

const QUIET = { floor: "#f4f3f1", clay: "#e6dfd5", shade: "#6d6052" };
const LAYOUT: Record<CardKind, Omit<CardSpec, "canvas" | "area" | "kind">> = {
  block: { top: 40, base: 150, tall: 2.5, across: 4.6, narrow: { under: 700, top: 20, base: 158, across: 4.2 }, floor: "#f6bfab", clay: "#f0a58c", shade: "#a34a2c" },
  die: { top: 22, base: 92, tall: 2.0, across: 3.2, ...QUIET },
  crop: { top: 24, base: 92, tall: 2.15, across: 3.6, ...QUIET },
  binder: { top: 26, base: 86, tall: 2.2, across: 3.9, ...QUIET },
  sharp: { top: 26, base: 86, tall: 2.46, across: 4.1, narrow: { under: 460, base: 104, across: 4.5 }, ...QUIET },
};

export function Images() {
  const section = useRef<HTMLElement>(null);
  const areas = useRef<Partial<Record<CardKind, HTMLDivElement | null>>>({});
  const cards = useRef<CardsHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [face, setFace] = useState(0);
  const [crop, setCrop] = useState<[number, number]>([600, 401]);
  const [on, setOn] = useState<Partial<Record<CardKind, boolean>>>({});
  const [step, setStep] = useState(START);
  const [sizes, setSizes] = useState<number[]>([]);
  const files = useRef<(Blob | null)[]>([]);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const stepRef = useRef(START);
  const later = useRef(0);

  const squeeze = useCallback((next: number, kick = true) => {
    const n = Math.max(0, Math.min(STEPS.length - 1, next));
    stepRef.current = n; setStep(n);
    const blob = files.current[n], first = files.current[0];
    if (!blob || !first) return;
    cards.current?.thick(blob.size / first.size, kick);
    // Show the picture as this file really looks. While the page is scrolling that can wait a moment.
    window.clearTimeout(later.current);
    later.current = window.setTimeout(() => void createImageBitmap(blob).then((image) => {
      if (stepRef.current !== n || !canvas.current) { image.close(); return; }
      canvas.current.getContext("2d")!.drawImage(image, 0, 0); image.close(); cards.current?.repaint();
    }).catch(() => {}), kick ? 0 : 220);
  }, []);
  const squeezeRef = useRef(squeeze); squeezeRef.current = squeeze;
  // Until somebody takes hold of it, scrolling does the squeezing.
  const touched = useRef(false);
  const byHand = (n: number) => { touched.current = true; squeezeRef.current(n); };
  const byHandRef = useRef(byHand); byHandRef.current = byHand;
  const follow = useCallback(() => {
    const el = areas.current.block;
    if (touched.current || !el || files.current.length < STEPS.length || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const r = el.getBoundingClientRect(), t = (innerHeight - r.top) / (innerHeight * 0.5 + r.height * 0.5);
    const n = Math.round(Math.max(0, Math.min(1, (t - 0.45) / 0.55)) * 7);
    if (n !== stepRef.current) squeezeRef.current(n, false);
  }, []);

  useEffect(() => {
    let gone = false;
    const made: HTMLCanvasElement[] = [];
    const begin = async () => {
      const [{ createCards }, original] = await Promise.all([import("./cards"), fetch(PICTURE).then((r) => r.blob())]);
      const image = await createImageBitmap(original);
      if (gone) return;
      const copy = () => { const c = document.createElement("canvas"); c.width = image.width; c.height = image.height; c.getContext("2d")!.drawImage(image, 0, 0); return c; };
      const still = copy(); canvas.current = copy(); image.close();
      const specs: CardSpec[] = [];
      for (const kind of Object.keys(LAYOUT) as CardKind[]) {
        const area = areas.current[kind]; if (!area) continue;
        const c = document.createElement("canvas"); c.setAttribute("aria-hidden", "true"); c.className = "lda-view"; area.prepend(c); made.push(c);
        specs.push({ kind, canvas: c, area, ...LAYOUT[kind] });
      }
      try {
        cards.current = createCards(specs, still, canvas.current, matchMedia("(prefers-reduced-motion: reduce)").matches, {
          onSqueeze: (d) => { const n = stepRef.current - d; byHandRef.current(d === -3 && stepRef.current >= STEPS.length - 1 ? 0 : d === -3 ? stepRef.current + 3 : n); },
          onFace: setFace, onSize: (w, h) => setCrop([w, h]), onBind: (v) => setOn((s) => ({ ...s, binder: v })), onReady: () => setReady(true),
        });
      } catch { /* no WebGL here: words, slider and links still work */ }
      files.current = [original];
      for (const q of STEPS.slice(1)) {
        const blob = await new Promise<Blob | null>((done) => still.toBlob(done, "image/jpeg", q!));
        if (gone) return;
        files.current.push(blob);
      }
      setSizes(files.current.map((b) => b?.size ?? 0));
      squeezeRef.current(stepRef.current, false); follow();
    };
    window.addEventListener("scroll", follow, { passive: true });
    // Built in a quiet moment after the first screen is up, or at once if somebody scrolls here first.
    let begun = false, idle = 0;
    const once = () => { if (begun || gone) return; begun = true; io.disconnect(); window.clearTimeout(idle); void begin(); };
    const io = new IntersectionObserver(([e]) => { if (e.isIntersecting) once(); }, { rootMargin: "200px" });
    if (section.current) io.observe(section.current);
    idle = window.setTimeout(() => ("requestIdleCallback" in window ? window.requestIdleCallback(once, { timeout: 1500 }) : once()), 1400);
    return () => { gone = true; io.disconnect(); window.clearTimeout(idle); window.removeEventListener("scroll", follow); cards.current?.free(); cards.current = null; made.forEach((c) => c.remove()); setReady(false); };
  }, [follow]);

  const hold = (kind: CardKind) => (el: HTMLDivElement | null) => { areas.current[kind] = el; };
  const act = (kind: CardKind) => { const v = cards.current?.act(kind) ?? false; setOn((s) => ({ ...s, [kind]: v })); };
  const small = (kind: CardKind, path: string, line: ReactNode, label: string, className = "") => (
    <div ref={hold(kind)} className={`ld-card lda-card ${ready ? "is-ready" : ""} ${className}`}>
      <div className="lda-foot">
        <div>
          <h3 className="ld-h3"><Link href={path}>{toolAt(path).name}</Link></h3>
          <p aria-live="polite">{line}</p>
        </div>
        <button type="button" className="ld-btn is-quiet is-small" onClick={() => act(kind)}>{label}</button>
      </div>
    </div>
  );

  return (
    <section ref={section} id="images" className="ld-wrap lda-images" aria-label="Image tools">
      <Opening title={<>Pictures, as light and as<br className="lda-wide" /> large as you need them.</>} text="Make them smaller, change the format, crop them or put them in a PDF. All of it happens on your device, except making a picture larger.">
        <Link href="/image/compress" className="ld-btn">Compress an image</Link>
      </Opening>
      <div className="lda-bento">
        <div ref={hold("block")} className={`ld-card lda-card is-block ${ready ? "is-ready" : ""}`}>
          <div className="lda-squeeze">
            <div className="lda-name">
              <h3 className="ld-h3"><Link href="/image/compress">{toolAt("/image/compress").name}</Link></h3>
              <p>The block is as thick as its file is big.</p>
            </div>
            <label className="lda-slide">
              <span>Drag to make it lighter</span>
              <input type="range" min={0} max={STEPS.length - 1} step={1} value={step} disabled={!sizes.length} aria-valuetext={sizes.length ? sizeOf(sizes[step]) : undefined} style={{ ["--fill" as string]: `${Math.round((step / (STEPS.length - 1)) * 100)}%` }} onChange={(e) => byHand(Number(e.target.value))} />
            </label>
            <div className="lda-weight" aria-live="polite">
              <strong>{sizes.length ? sizeOf(sizes[step]) : "\u00a0"}</strong>
              <span>{!sizes.length ? "\u00a0" : step === 0 ? "As it came" : `It was ${sizeOf(sizes[0])}`}</span>
            </div>
          </div>
        </div>
        {small("die", "/image/convert", `Save it as ${FORMATS[face]}.`, "Roll it", "is-side")}
        {small("crop", "/image/resize", <>{crop[0]} by {crop[1]} pixels.</>, "Next shape", "is-side")}
        {small("binder", "/image/to-pdf", "Several pictures, one file.", on.binder ? "Take them out" : "Put them in", "is-half")}
        {small("sharp", "/image/upscaler", `Two or four times larger. ${creditLabel(toolAt("/image/upscaler"))}.`, on.sharp ? "Start again" : "Sharpen it", "is-half")}
      </div>
    </section>
  );
}
