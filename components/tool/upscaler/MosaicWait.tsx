"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Roll } from "@/components/ui/Roll";

/** Tiles along the longer side at the start; every step splits each tile into four. */
const START = 6;
const STEPS = 5;

type Grid = { cols: number; rows: number; rgb: Uint8ClampedArray };

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));
/** Past its size and back: a tile pops into place. */
const pop = (t: number) => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;
/** The same tile always splits at the same moment. */
const turnOf = (x: number, y: number, step: number) => {
  const n = Math.sin(x * 127.1 + y * 311.7 + step * 74.7) * 43758.5453;
  return n - Math.floor(n);
};

/** The picture's colours on five grids, each twice as fine as the one before. */
function gridsOf(picture: HTMLImageElement | null, aspect: number): Grid[] {
  const cols = aspect >= 1 ? START : Math.max(2, Math.round(START * aspect));
  const rows = aspect >= 1 ? Math.max(2, Math.round(START / aspect)) : START;
  const last = 2 ** (STEPS - 1);
  let from = document.createElement("canvas");
  from.width = cols * last;
  from.height = rows * last;
  const ctx = from.getContext("2d", { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#fff1dc";
  ctx.fillRect(0, 0, from.width, from.height);
  if (picture) ctx.drawImage(picture, 0, 0, from.width, from.height);
  const grids: Grid[] = [];
  for (let step = STEPS - 1; step >= 0; step -= 1) {
    const own = from.getContext("2d", { willReadFrequently: true })!;
    grids.unshift({ cols: from.width, rows: from.height, rgb: own.getImageData(0, 0, from.width, from.height).data });
    if (step === 0) break;
    const half = document.createElement("canvas");
    half.width = from.width / 2;
    half.height = from.height / 2;
    const next = half.getContext("2d", { willReadFrequently: true })!;
    next.imageSmoothingQuality = "high";
    next.drawImage(from, 0, 0, half.width, half.height);
    from = half;
  }
  return grids;
}

/**
 * The wait for an upscale: the visitor's own picture as clay tiles that split into finer ones exactly as far as the job
 * reports. Without a number (sending, waiting for the server) the tiles only breathe.
 */
export function MosaicWait({
  src,
  aspect,
  progress,
  label,
  detail,
}: {
  src: string;
  /** Width over height of the picture. */
  aspect: number;
  /** 0 to 1 as reported by the job, or null while there is nothing to report. */
  progress: number | null;
  label: string;
  detail?: ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const goal = useRef(0);
  goal.current = progress ?? 0;

  useEffect(() => {
    const node = canvas.current;
    const ctx = node?.getContext("2d");
    if (!node || !ctx) return;
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let grids: Grid[] | null = null;
    let raf = 0;
    let shown = goal.current;
    let last = 0;
    let drawn = "";
    let size = { w: 0, h: 0, dpr: 1 };

    const tile = (grid: Grid, x: number, y: number, scale: number) => {
      const w = size.w / grid.cols;
      const h = size.h / grid.rows;
      const tw = (w - Math.min(4, w * 0.07)) * scale;
      const th = (h - Math.min(4, h * 0.07)) * scale;
      const left = (x + 0.5) * w - tw / 2;
      const top = (y + 0.5) * h - th / 2;
      const at = (y * grid.cols + x) * 4;
      const [r, g, b] = [grid.rgb[at], grid.rgb[at + 1], grid.rgb[at + 2]];
      const round = Math.min(tw, th) * 0.2;
      if (tw < 9) {
        ctx.fillStyle = `rgb(${r} ${g} ${b})`;
        ctx.fillRect(left, top, tw, th);
        return;
      }
      // Its lower edge in shade, its face, and the light from the upper left.
      const deep = Math.min(5, th * 0.07);
      ctx.fillStyle = `rgb(${r * 0.66} ${g * 0.62} ${b * 0.62})`;
      ctx.beginPath();
      ctx.roundRect(left, top, tw, th, round);
      ctx.fill();
      ctx.fillStyle = `rgb(${r} ${g} ${b})`;
      ctx.beginPath();
      ctx.roundRect(left, top, tw, th - deep, round);
      ctx.fill();
      ctx.fillStyle = "rgb(255 255 255 / 0.17)";
      ctx.beginPath();
      ctx.roundRect(left + tw * 0.07, top + tw * 0.06, tw * 0.86, th * 0.34, round * 0.8);
      ctx.fill();
    };

    const draw = (time: number) => {
      if (!grids) return;
      ctx.setTransform(size.dpr, 0, 0, size.dpr, 0, 0);
      ctx.clearRect(0, 0, size.w, size.h);
      const s = shown * (STEPS - 1);
      const step = Math.min(STEPS - 2, Math.floor(s));
      const part = s - step;
      const now = grids[step];
      const next = grids[step + 1];
      for (let y = 0; y < now.rows; y += 1) {
        for (let x = 0; x < now.cols; x += 1) {
          const t = clamp01((part - turnOf(x, y, step) * 0.84) / 0.16);
          if (t <= 0) {
            tile(now, x, y, calm ? 1 : 1 - 0.035 * (1 + Math.sin(time / 520 - (x + y) * 0.85)));
          } else {
            const scale = mix(0.45, 1, pop(t));
            for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) tile(next, x * 2 + dx, y * 2 + dy, scale);
          }
        }
      }
    };

    const frame = (time: number) => {
      raf = requestAnimationFrame(frame);
      if (time - last < 30) return;
      const dt = Math.min(0.1, (time - last) / 1000);
      last = time;
      // It walks up to the reported number and never past it.
      const to = goal.current;
      shown = calm || to < shown ? to : Math.min(to, shown + Math.max(0.002, (to - shown) * dt * 2.6));
      // Once the tiles are small they stand still, and nothing is drawn until the number moves.
      const breathes = !calm && shown * (STEPS - 1) < 2.6;
      const key = `${shown.toFixed(4)} ${size.w} ${size.h}`;
      if (!breathes && key === drawn) return;
      drawn = key;
      draw(time);
    };

    const measure = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      size = { w: node.clientWidth, h: node.clientHeight, dpr };
      node.width = Math.round(size.w * dpr);
      node.height = Math.round(size.h * dpr);
      drawn = "";
      draw(performance.now());
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);

    const picture = new Image();
    const start = (readable: boolean) => {
      grids = gridsOf(readable ? picture : null, aspect);
      drawn = "";
    };
    picture.onload = () => start(true);
    // HEIC, for one, cannot be drawn by every browser: the tiles stay cream then.
    picture.onerror = () => start(false);
    picture.src = src;
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      observer.disconnect();
      picture.onload = picture.onerror = null;
    };
  }, [src, aspect]);

  const percent = progress === null ? null : Math.round(clamp01(progress) * 100);
  return (
    <div data-room="image" className="up-wait">
      <div className="up-tiles">
        <canvas ref={canvas} aria-hidden style={{ aspectRatio: String(aspect), width: `min(100cqw, ${(100 * aspect).toFixed(3)}cqh)` }} />
      </div>
      <div className="up-words" role="status">
        {percent === null ? null : (
          <p className="app-big">
            <Roll value={percent} text={`${percent}%`} />
          </p>
        )}
        <div>
          <p className="app-h2">{label}</p>
          {detail ? <p className="up-quiet">{detail}</p> : null}
        </div>
      </div>
    </div>
  );
}
