"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { Opening, sizeOf, toolAt, useJob } from "../shared";
import { Convert, Crop, Pages, Upscale } from "./cards";
import type { Form } from "./forms";
import type { Tiles, View } from "./engine";
import { useHand } from "./hand";
import { encode, readPicture } from "./picture";

/** `canvas` is the picture at full size; `url` is a small copy for the quiet cards, so they cost nothing to draw. */
export interface Picture { canvas: HTMLCanvasElement; bytes: number; url: string; own: boolean }

function slabView(width: number, height: number, form: Form): View {
  const phone = width < 620; const room = width - (phone ? 40 : 150), tall = phone ? 190 : height - 290;
  return { size: Math.min(room / (form.w * 0.98 + 2), tall / form.h), x: width * (phone ? 0.49 : 0.545), y: phone ? 312 : height - 152 };
}

/** The big one: drag, and the picture is really encoded again. Its thickness is the size of the file. */
function Press({ picture }: { picture: Picture | null }) {
  const panel = useRef<HTMLDivElement>(null), canvas = useRef<HTMLCanvasElement>(null), engine = useRef<Tiles | null>(null); const hand = useHand(engine, panel, canvas);
  const [quality, setQuality] = useState(62); const [bytes, setBytes] = useState<number | null>(null); const [ready, setReady] = useState(false);
  const wish = useRef(62), busy = useRef(false), skin = useRef<HTMLCanvasElement | null>(null), pic = useRef<Picture | null>(null);

  const work = useCallback(async () => {
    if (busy.current) return; busy.current = true; let done = -1; let of: Picture | null = null;
    /* one at a time, always ending on the newest wish */
    while (pic.current && (done !== wish.current || of !== pic.current)) {
      done = wish.current; of = pic.current; const blob = await encode(of.canvas, "image/jpeg", done / 100); if (!blob || of !== pic.current) continue;
      const image = await createImageBitmap(blob); const k = Math.min(1, 1024 / Math.max(image.width, image.height)); const s = (skin.current ??= document.createElement("canvas")); const w = Math.round(image.width * k), h = Math.round(image.height * k); if (s.width !== w || s.height !== h) { skin.current = Object.assign(document.createElement("canvas"), { width: w, height: h }); } skin.current!.getContext("2d")!.drawImage(image, 0, 0, w, h); image.close();
      setBytes(blob.size); const t = engine.current; if (t) { t.world.param.thick = Math.max(0.35, 6.4 * Math.min(1.1, blob.size / of.bytes)); t.picture(skin.current!); }
    }
    busy.current = false;
  }, []);

  useEffect(() => {
    if (!picture) return; pic.current = picture; const t = engine.current; const a = Math.min(2.4, Math.max(0.6, picture.canvas.width / picture.canvas.height)); const h = Math.sqrt((24 * 16) / a); if (t) { t.world.param.sx = (h * a) / 24; t.world.param.sy = h / 16; } void work();
  }, [picture, ready, work]);

  useEffect(() => {
    let off = false; let cleanup = () => {}; const box = panel.current!;
    const start = async () => {
      const [{ Tiles }, slab] = await Promise.all([import("./engine"), import("./slab")]); if (off || !canvas.current) return; const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches; let tiles: Tiles;
      try { tiles = new Tiles(canvas.current, { n: slab.TILES, forms: { slab: slab.makeSlab() }, first: "slab", field: "#ffb52e", view: slabView, still, lift: () => (tiles?.world.param.thick ?? 6) / 2 }); } catch { return; }
      cleanup = () => tiles.dispose(); await tiles.warm(); if (off) return;
      engine.current = tiles; tiles.setPic(slab.slabUv()); if (still) tiles.flow(true);
      const fit = () => tiles.resize(box.clientWidth, box.clientHeight); const sizes = new ResizeObserver(fit); sizes.observe(box); fit(); let inView = false; const look = () => tiles.show(inView && !document.hidden); const seen = new IntersectionObserver(([e]) => { inView = e.isIntersecting; look(); }, { rootMargin: "40px" }); seen.observe(box); document.addEventListener("visibilitychange", look);
      let up = false; const where = () => { const r = box.getBoundingClientRect(); const come = (window.innerHeight - r.top) / Math.min(window.innerHeight, r.height + 140); const k = Math.min(1, Math.max(0, (come - 0.36) / 0.5)); const e = k * k * (3 - 2 * k); return [1 - e, -0.55 * (1 - Math.min(1, Math.max(0, come / 0.75)))] as const; };
      const onScroll = () => { if (still) return; const [lay, slide] = where(); tiles.scroll.lay = lay; tiles.scroll.slide = slide; const stand = lay < 0.55; if (stand !== up) { up = stand; tiles.flow(up, -12, 0); } tiles.wake(); };
      if (!still) { const [lay, slide] = where(); tiles.place(lay, slide); } onScroll(); window.addEventListener("scroll", onScroll, { passive: true });
      cleanup = () => { sizes.disconnect(); seen.disconnect(); document.removeEventListener("visibilitychange", look); window.removeEventListener("scroll", onScroll); tiles.dispose(); engine.current = null; }; setReady(true);
    };
    /* nothing heavy until the visitor is near */
    const near = new IntersectionObserver(([e]) => { if (e.isIntersecting) { near.disconnect(); void start(); } }, { rootMargin: "500px" }); near.observe(box);
    return () => { off = true; near.disconnect(); cleanup(); };
  }, []);

  const change = (v: number) => { setQuality(v); wish.current = v; void work(); };
  const tool = toolAt("/image/compress");
  return (
    <article ref={panel} className={`ld-card ldb-press ${ready ? "is-ready" : ""}`} {...hand.panel}>
      <canvas ref={canvas} aria-hidden className="ldb-canvas" {...hand.canvas} />
      <div className="ldb-head"><h3 className="ld-h3"><Link href={tool.path}>{tool.name}</Link></h3><p>The thinner the picture, the lighter the file. Move the slider to press it.</p></div>
      <div className="ldb-foot">
        <p className="ldb-size" aria-live="polite"><strong>{bytes ? sizeOf(bytes) : "–"}</strong><span>{picture ? `was ${sizeOf(picture.bytes)}` : ""}</span></p>
        <label className="ldb-slide"><span>Quality {quality}</span><input type="range" min={4} max={80} value={quality} onChange={(e) => change(Number(e.target.value))} style={{ ["--v" as string]: `${((quality - 4) / 76) * 100}%` }} /></label>
      </div>
    </article>
  );
}

export function Images() {
  const job = useJob(); const [picture, setPicture] = useState<Picture | null>(null);
  useEffect(() => {
    let off = false; let url = "";
    const load = async () => {
      const own = job.kind === "image" && job.file ? job.file : null; const blob: Blob = own ?? (await (await fetch("/showcase/ai-upscale.jpg")).blob()); const canvas = await readPicture(blob, 4096); if (off || !canvas) return;
      const small = document.createElement("canvas"), k = Math.min(1, 720 / Math.max(canvas.width, canvas.height)); small.width = Math.round(canvas.width * k); small.height = Math.round(canvas.height * k); const g = small.getContext("2d")!; g.imageSmoothingQuality = "high"; g.drawImage(canvas, 0, 0, small.width, small.height); const copy = await encode(small, "image/webp", 0.9); if (off || !copy) return;
      url = URL.createObjectURL(copy); const ready = new Image(); ready.src = url; await ready.decode().catch(() => undefined); if (off) return; setPicture({ canvas, bytes: blob.size, url, own: Boolean(own) });
    };
    const id = window.setTimeout(() => void load(), 500); return () => { off = true; window.clearTimeout(id); if (url) URL.revokeObjectURL(url); };
  }, [job.file, job.kind]);
  return (
    <section id="images" className="ld-wrap pb-[clamp(72px,10vw,140px)]" aria-label="Image tools">
      <Opening title={<>Pictures, in the size<br />and shape you need.</>} text={<>Make them lighter, crop them, change the format or bind them into a PDF. Four of these five are free and never upload your picture.</>}>
        <Link href="/image/compress" className="ld-btn">Compress an image</Link>
      </Opening>
      <div className="ldb-bento">
        <Press picture={picture} />
        <Upscale picture={picture} price={creditLabel(toolAt("/image/upscaler"))} />
        <Convert picture={picture} />
        <Crop picture={picture} />
        <Pages picture={picture} />
      </div>
    </section>
  );
}
