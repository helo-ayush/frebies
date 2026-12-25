"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ClayFit, ClayHandle } from "./engine";
import { stillOf } from "./objects";
import "./clay.css";

/** A still that failed before React was listening would show the browser's broken-picture box. */
const hideBroken = (img: HTMLImageElement | null) => { if (img?.complete && img.naturalWidth === 0 && img.currentSrc) img.style.visibility = "hidden"; };

/**
 * A clay object: a tool's path ("/image/compress") or an extra ("coin"). It fills its box, throws its shadow in
 * --clay-shade, watches the cursor over the nearest [data-clay-area] (or its parent) and does its job as `job` goes
 * from 0 to 1. With `eager` it does the job whenever that area is hovered or focused. A still picture stands in until it is ready.
 */
export function Clay({
  name, job = 0, open = false, eager = false, lively = false, playable = false, fit, className = "", style,
}: {
  name: string; job?: number; open?: boolean; eager?: boolean; lively?: boolean; playable?: boolean; fit?: ClayFit; className?: string; style?: CSSProperties;
}) {
  const box = useRef<HTMLSpanElement>(null), canvas = useRef<HTMLCanvasElement>(null), handle = useRef<ClayHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [over, setOver] = useState(false);
  const now = useRef({ job, open, fit }); now.current = { job: eager && over ? 1 : job, open, fit };

  useEffect(() => {
    const node = canvas.current!, area = box.current!.closest<HTMLElement>("[data-clay-area]") ?? box.current!.parentElement!;
    let gone = false, idle = 0;
    setReady(false);
    // Only when it is about to be seen, and after the page itself has painted.
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      idle = window.setTimeout(async () => {
        try {
          const { mountClay } = await import("./engine");
          if (gone) return;
          const made = mountClay({ name, canvas: node, area, fit: now.current.fit ?? {}, lively, playable, onReady: () => !gone && setReady(true) });
          handle.current = made; made.job(now.current.job); made.open(now.current.open);
        } catch { /* No WebGL: the still picture stays. */ }
      }, 60);
    }, { rootMargin: "300px" });
    io.observe(node);
    const enter = () => setOver(true), leave = () => setOver(false);
    if (eager) { area.addEventListener("pointerenter", enter); area.addEventListener("pointerleave", leave); area.addEventListener("focusin", enter); area.addEventListener("focusout", leave); }
    return () => {
      gone = true; io.disconnect(); window.clearTimeout(idle); handle.current?.free(); handle.current = null;
      area.removeEventListener("pointerenter", enter); area.removeEventListener("pointerleave", leave); area.removeEventListener("focusin", enter); area.removeEventListener("focusout", leave);
    };
  }, [name, eager, lively, playable]);

  useEffect(() => { handle.current?.job(eager && over ? 1 : job); }, [job, eager, over]);
  useEffect(() => { handle.current?.open(open); }, [open]);
  // A card changes room when it is hovered, and the shadow takes the new colour.
  useEffect(() => { if (eager) handle.current?.repaint(); }, [eager, over]);
  const { top = 0, base = 0, left = 0, grow = 1 } = fit ?? {};
  useEffect(() => { handle.current?.fit({ top, base, left, grow }); }, [top, base, left, grow]);

  return (
    <span ref={box} aria-hidden className={`clay ${ready ? "is-ready" : ""} ${className}`} style={style}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img key={name} ref={hideBroken} src={stillOf(name)} alt="" draggable={false} loading="lazy" decoding="async" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} style={{ inset: `${top}px 0 ${base}px ${left}px`, width: left ? `calc(100% - ${left}px)` : "100%", height: `calc(100% - ${top + base}px)` }} />
      <canvas ref={canvas} />
    </span>
  );
}
