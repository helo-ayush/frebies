"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { motion, useSpring, useTransform } from "motion/react";
import { sizeOf, toolAt } from "../shared";
import type { Picture } from "./images";
import { encode } from "./picture";

const SOFT = { stiffness: 170, damping: 15, mass: 0.9 };

/** True when the visitor asked their computer for less motion. */
function useStill() { const [still, set] = useState(false); useEffect(() => { const q = window.matchMedia("(prefers-reduced-motion: reduce)"); const on = () => set(q.matches); on(); q.addEventListener("change", on); return () => q.removeEventListener("change", on); }, []); return still; }

/** A quiet card whose object leans toward the cursor. */
function Card({ path, text, className = "", children }: { path: string; text: string; className?: string; children: ReactNode }) {
  const still = useStill(); const x = useSpring(0, SOFT), y = useSpring(0, SOFT); const tool = toolAt(path);
  const move = (e: PointerEvent<HTMLElement>) => { if (still || e.pointerType !== "mouse") return; const r = e.currentTarget.getBoundingClientRect(); x.set(((e.clientX - r.left) / r.width - 0.5) * 2); y.set(((e.clientY - r.top) / r.height - 0.5) * 2); };
  const turnY = useTransform(x, (v) => v * 11), turnX = useTransform(y, (v) => v * -9);
  return (
    <article className={`ld-card ldb-card ${className}`} onPointerMove={move} onPointerLeave={() => { x.set(0); y.set(0); }}>
      <div className="ldb-head"><h3 className="ld-h3"><Link href={path}>{tool.name}</Link></h3><p>{text}</p></div>
      <div className="ldb-room"><motion.div className="ldb-lean" style={{ rotateX: turnX, rotateY: turnY }}>{children}</motion.div></div>
    </article>
  );
}

/* ---------- Upscaler: the same picture, small and large, under one handle ---------- */

export function Upscale({ picture, price }: { picture: Picture | null; price: string }) {
  const small = useRef<HTMLCanvasElement>(null), large = useRef<HTMLCanvasElement>(null), box = useRef<HTMLDivElement>(null); const [at, setAt] = useState(52); const still = useStill(); const edge = useSpring(52, { stiffness: 260, damping: 20, mass: 0.8 }); const clip = useTransform(edge, (v) => `inset(0 0 0 ${v}%)`), left = useTransform(edge, (v) => `${v}%`);
  const tool = toolAt("/image/upscaler"); const source = picture?.canvas; const tiny = source ? Math.round(source.width / 4) : 0;
  useEffect(() => {
    if (!source || !small.current || !large.current) return; const W = source.width, H = source.height; const own = picture!.own; const cw = own ? W * 0.5 : W * 0.31, ch = Math.min(H, cw * 1.12); const cx = own ? (W - cw) / 2 : W * 0.165, cy = own ? (H - ch) / 2 : H * 0.48;
    const l = large.current; l.width = Math.min(760, Math.round(cw)); l.height = Math.round((l.width * ch) / cw); l.getContext("2d")!.drawImage(source, cx, cy, cw, ch, 0, 0, l.width, l.height);
    /* a true quarter-size copy, then the same part of it, stretched back up */
    const q = document.createElement("canvas"); q.width = Math.max(1, Math.round(W / 4)); q.height = Math.max(1, Math.round(H / 4)); const g = q.getContext("2d")!; g.imageSmoothingQuality = "high"; g.drawImage(source, 0, 0, q.width, q.height);
    const s = small.current; s.width = l.width; s.height = l.height; s.getContext("2d")!.drawImage(q, cx / 4, cy / 4, cw / 4, ch / 4, 0, 0, s.width, s.height);
  }, [source, picture]);
  const go = (v: number) => { setAt(v); if (still) edge.jump(v); else edge.set(v); };
  return (
    <article className="ld-card ldb-card ldb-up">
      <div className="ldb-head"><h3 className="ld-h3"><Link href={tool.path}>{tool.name}</Link></h3><p>One picture, two sizes. Make yours 2 or 4 times larger. {price}.</p></div>
      <div ref={box} className="ldb-two">
        <canvas ref={small} aria-hidden /><motion.canvas ref={large} aria-hidden style={{ clipPath: clip }} />
        <span className="ldb-tag" style={{ left: 12 }}>{tiny ? `${tiny} px wide` : ""}</span><span className="ldb-tag" style={{ right: 12 }}>{source ? `${source.width} px wide` : ""}</span>
        <motion.span aria-hidden className="ldb-rail" style={{ left }}><i /></motion.span>
        <input type="range" min={6} max={94} value={at} aria-label="Slide between the small and the large picture" onChange={(e) => go(Number(e.target.value))} />
      </div>
    </article>
  );
}

/* ---------- Converter: press a key, the picture turns over in the new format ---------- */

const FORMATS = [["JPG", "image/jpeg"], ["PNG", "image/png"], ["WebP", "image/webp"]] as const;
export function Convert({ picture }: { picture: Picture | null }) {
  const [now, setNow] = useState(0); const [turns, setTurns] = useState(0); const [sizes, setSizes] = useState<Record<string, number>>({}); const still = useStill(); const turn = useSpring(0, { stiffness: 120, damping: 13, mass: 1 }); const [sides, setSides] = useState<[number, number]>([0, 1]);
  const source = picture?.canvas;
  useEffect(() => { let off = false; setSizes({}); if (!source) return; const id = window.setTimeout(async () => { for (const [name, type] of FORMATS) { const blob = await encode(source, type, 0.8); if (off) return; if (blob && blob.type === type) setSizes((s) => ({ ...s, [name]: blob.size })); } }, 900); return () => { off = true; window.clearTimeout(id); }; }, [source]);
  const press = (i: number) => { if (i === now) return; const next = turns + 1; setSides((s) => (next % 2 ? [s[0], i] : [i, s[1]])); setNow(i); setTurns(next); if (still) turn.jump(next * 180); else turn.set(next * 180); };
  const name = FORMATS[now][0];
  return (
    <Card path="/image/convert" text={sizes[name] ? `As a ${name}, this one is ${sizeOf(sizes[name])}.` : "Pick a format and it turns over."}>
      <motion.div className="ldb-flip" style={{ rotateY: turn }}>
        {[0, 1].map((side) => <div key={side} className="ldb-face" style={{ transform: side ? "rotateY(180deg) translateZ(9px)" : "translateZ(9px)", backgroundImage: picture ? `url(${picture.url})` : undefined }}><b>{FORMATS[sides[side]][0]}</b></div>)}
        {[-6, -3, 0, 3, 6].map((z) => <span key={z} aria-hidden className="ldb-core" style={{ transform: `translateZ(${z}px)` }} />)}
      </motion.div>
      <div className="ldb-keys" role="group" aria-label="Format">{FORMATS.map(([label], i) => <button key={label} type="button" aria-pressed={i === now} onClick={() => press(i)}>{label}</button>)}</div>
    </Card>
  );
}

/* ---------- Resize and crop: a frame you can drag, in real pixels ---------- */

const SHAPES = [["Square", 1], ["Portrait", 0.8], ["Wide", 16 / 9]] as const;
export function Crop({ picture }: { picture: Picture | null }) {
  const W = picture?.canvas.width ?? 1200, H = picture?.canvas.height ?? 801; const ratio = W / H; const still = useStill();
  const fit = (r: number, k = 0.78) => { const box = W / H; const w = Math.min(1, r / box) * k, h = Math.min(1, box / r) * k; return { x: (1 - w) / 2, y: (1 - h) / 2, w, h }; };
  const frame = useRef<HTMLDivElement>(null), area = useRef<HTMLDivElement>(null); const goal = useRef(fit(1)); const has = useRef({ ...fit(1), vx: 0, vy: 0, vw: 0, vh: 0 }); const raf = useRef(0); const [size, setSize] = useState([0, 0]); const [shape, setShape] = useState("Square"); const drag = useRef<{ x: number; y: number; from: typeof goal.current; corner: number[] | null } | null>(null);
  const draw = () => { const f = has.current, el = frame.current; if (!el) return; el.style.left = `${f.x * 100}%`; el.style.top = `${f.y * 100}%`; el.style.width = `${f.w * 100}%`; el.style.height = `${f.h * 100}%`; };
  const run = () => {
    cancelAnimationFrame(raf.current); setSize([Math.round(goal.current.w * W), Math.round(goal.current.h * H)]); if (still) { Object.assign(has.current, goal.current); draw(); return; } let last = performance.now();
    const tick = (t: number) => { const dt = Math.min(0.032, (t - last) / 1000); last = t; const f = has.current, g = goal.current; let e = 0; for (const [k, v] of [["x", "vx"], ["y", "vy"], ["w", "vw"], ["h", "vh"]] as const) { for (let i = 0; i < 2; i++) { f[v] += ((g[k] - f[k]) * 330 - f[v] * 20) * (dt / 2); f[k] += f[v] * (dt / 2); } e += Math.abs(f[v]) + Math.abs(g[k] - f[k]); } draw(); if (e > 0.002) raf.current = requestAnimationFrame(tick); }; raf.current = requestAnimationFrame(tick);
  };
  useEffect(() => { goal.current = fit(1); setShape("Square"); run(); return () => cancelAnimationFrame(raf.current); /* a new picture starts again */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [W, H]);
  const keep = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  const down = (e: PointerEvent<HTMLElement>) => { const corner = (e.target as HTMLElement).dataset.corner?.split(",").map(Number) ?? null; drag.current = { x: e.clientX, y: e.clientY, from: { ...goal.current }, corner }; e.currentTarget.setPointerCapture(e.pointerId); };
  const move = (e: PointerEvent<HTMLElement>) => { const d = drag.current; if (!d || !area.current) return; const r = area.current.getBoundingClientRect(); const dx = (e.clientX - d.x) / r.width, dy = (e.clientY - d.y) / r.height, f = d.from; if (d.corner) { const [cx, cy] = d.corner; const x0 = cx < 0 ? keep(f.x + dx, 0, f.x + f.w - 0.16) : f.x, x1 = cx > 0 ? keep(f.x + f.w + dx, f.x + 0.16, 1) : f.x + f.w, y0 = cy < 0 ? keep(f.y + dy, 0, f.y + f.h - 0.2) : f.y, y1 = cy > 0 ? keep(f.y + f.h + dy, f.y + 0.2, 1) : f.y + f.h; goal.current = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }; setShape(""); } else goal.current = { ...f, x: keep(f.x + dx, 0, 1 - f.w), y: keep(f.y + dy, 0, 1 - f.h) }; run(); };
  const keys = (e: KeyboardEvent) => { const s = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (!s) return; e.preventDefault(); const g = goal.current; goal.current = { ...g, x: keep(g.x + s[0] * 0.04, 0, 1 - g.w), y: keep(g.y + s[1] * 0.04, 0, 1 - g.h) }; run(); };
  return (
    <Card path="/image/resize" text={size[0] ? `Drag the frame. It cuts out ${size[0]} × ${size[1]} pixels.` : "Drag the frame to cut."}>
      <div ref={area} className="ldb-crop" style={{ aspectRatio: ratio, width: `min(100%, ${Math.round(Math.min(272, 196 * ratio))}px)`, backgroundImage: picture ? `url(${picture.url})` : undefined }}>
        <div ref={frame} className="ldb-frame" tabIndex={0} role="group" aria-label="Crop frame. Arrow keys move it." onPointerDown={down} onPointerMove={move} onPointerUp={() => (drag.current = null)} onPointerCancel={() => (drag.current = null)} onKeyDown={keys}>
          {["-1,-1", "1,-1", "-1,1", "1,1"].map((c) => <i key={c} data-corner={c} />)}
        </div>
      </div>
      <div className="ldb-keys" role="group" aria-label="Shape">{SHAPES.map(([label, r]) => <button key={label} type="button" aria-pressed={shape === label} onClick={() => { goal.current = fit(r); setShape(label); run(); }}>{label}</button>)}</div>
    </Card>
  );
}

/* ---------- Image to PDF: loose pictures become one neat document ---------- */

const PARTS = ["18% 78%", "70% 30%", "96% 60%"];
export function Pages({ picture }: { picture: Picture | null }) {
  const [bound, setBound] = useState(false); const still = useStill(); const loose = [{ x: -88, y: 10, rotate: -13 }, { x: 4, y: -10, rotate: 4 }, { x: 92, y: 12, rotate: 15 }], neat = [{ x: -7, y: -7, rotate: 0 }, { x: 0, y: 0, rotate: 0 }, { x: 7, y: 7, rotate: 0 }];
  return (
    <Card path="/image/to-pdf" text={bound ? "Three pictures, one PDF, in this order." : "Three loose pictures. Put them together."}>
      <div className="ldb-stack" onClick={() => setBound((v) => !v)}>
        {PARTS.map((at, i) => (
          <motion.div key={at} className={`ldb-page ${bound ? "is-bound" : ""}`} initial={false} animate={bound ? neat[i] : loose[i]} whileHover={still ? undefined : { scale: 1.04 }} transition={still ? { duration: 0 } : { type: "spring", stiffness: 210, damping: 15, delay: (bound ? i : 2 - i) * 0.05 }}>
            <span style={{ backgroundImage: picture ? `url(${picture.url})` : undefined, backgroundPosition: at }} />
          </motion.div>
        ))}
      </div>
      <div className="ldb-keys"><button type="button" aria-pressed={bound} onClick={() => setBound((v) => !v)}>{bound ? "Take them apart" : "Make one PDF"}</button></div>
    </Card>
  );
}
