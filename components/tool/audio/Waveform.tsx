"use client";

import { useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from "react";

export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** An element's inner size, kept up to date. */
export function useBox<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setBox({ w: node.clientWidth, h: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return [ref, box] as const;
}

/** Round bars on whole pixels, the loudest value of each slice, mirrored around the middle. One SVG path. */
export function wavePath(peaks: readonly number[], w: number, h: number, pitch: number) {
  const width = pitch >= 5 ? 3 : 2;
  if (w === 0 || h === 0) return { d: "", width };
  // Until the file has been read there is a quiet row of dots.
  const source = peaks.length > 0 ? peaks : [0, 0];
  const count = Math.max(8, Math.floor((w + pitch - width) / pitch));
  const left = Math.max(0, Math.round((w - (count * pitch - (pitch - width))) / 2)) + width / 2;
  const middle = Math.round(h / 2);
  const reach = Math.floor(h / 2) - width / 2;
  const perBar = source.length / count;
  let d = "";
  for (let index = 0; index < count; index += 1) {
    let value = 0;
    if (perBar >= 1) {
      const from = Math.floor(index * perBar);
      const to = Math.max(from + 1, Math.floor((index + 1) * perBar));
      for (let cursor = from; cursor < to; cursor += 1) value = Math.max(value, source[cursor] ?? 0);
    } else {
      // More bars than values: glide from one to the next instead of drawing steps.
      const at = (index / Math.max(1, count - 1)) * (source.length - 1);
      const from = Math.floor(at);
      const next = source[Math.min(source.length - 1, from + 1)];
      value = source[from] + (next - source[from]) * (at - from);
    }
    const half = clamp(value * reach, 0.05, reach);
    d += `M${left + index * pitch} ${(middle - half).toFixed(1)}V${(middle + half).toFixed(1)}`;
  }
  return { d, width };
}

/**
 * A waveform on its own: fills in as it plays, and seeks where it is pressed. The played part takes the text
 * colour around it, so it reads on any background.
 */
export function Waveform({
  peaks,
  progress = 0,
  played = "currentColor",
  idle = "rgb(var(--c-line-strong))",
  pitch = 4,
  onSeek,
  className = "h-14",
}: {
  peaks: readonly number[];
  /** 0–1 */
  progress?: number;
  played?: string;
  idle?: string;
  /** Pixels per bar. */
  pitch?: number;
  onSeek?: (fraction: number) => void;
  className?: string;
}) {
  const [ref, box] = useBox<HTMLDivElement>();
  const wave = useMemo(() => wavePath(peaks, box.w, box.h, pitch), [box.h, box.w, peaks, pitch]);

  function seek(event: PointerEvent<HTMLDivElement>) {
    if (!onSeek || !ref.current) return;
    const rect = ref.current.getBoundingClientRect();
    onSeek(clamp((event.clientX - rect.left) / rect.width, 0, 1));
  }

  const done = clamp(progress, 0, 1);
  return (
    <div
      ref={ref}
      aria-hidden
      onPointerDown={onSeek ? seek : undefined}
      className={`relative w-full min-w-0 ${onSeek ? "cursor-pointer" : ""} ${className}`}
    >
      <svg width={box.w} height={box.h} className="absolute inset-0">
        <path d={wave.d} style={{ stroke: idle }} strokeWidth={wave.width} strokeLinecap="round" fill="none" />
      </svg>
      <svg
        width={box.w}
        height={box.h}
        className="absolute inset-0"
        style={{ clipPath: `inset(0 ${(1 - done) * 100}% 0 0)` }}
      >
        <path d={wave.d} style={{ stroke: played }} strokeWidth={wave.width} strokeLinecap="round" fill="none" />
      </svg>
    </div>
  );
}
