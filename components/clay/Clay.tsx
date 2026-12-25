"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ClayFit, ClayHandle } from "./engine";
import { shapeOf, stillOf } from "./objects";
import "./clay.css";

/** A still that failed before React was listening would show the browser's broken-picture box. */
const hideBroken = (img: HTMLImageElement | null) => { if (img?.complete && img.naturalWidth === 0 && img.currentSrc) img.style.visibility = "hidden"; };

/** The stills were taken at this size of the object, in pictures 1.8 times as wide as high (.claude/land-kit/stills.mjs). */
const STILL = { grow: 1.1, wide: 1.8 };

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
  /** Raised when the browser took the graphics card away: the object is then built once more. */
  const [round, setRound] = useState(0);
  const now = useRef({ job, open, fit }); now.current = { job: eager && over ? 1 : job, open, fit };

  useEffect(() => {
    const node = canvas.current!, area = box.current!.closest<HTMLElement>("[data-clay-area]") ?? box.current!.parentElement!;
    let gone = false, idle = 0, again = 0;
    setReady(false);
    // Only when it is about to be seen, and after the page itself has painted.
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      io.disconnect();
      idle = window.setTimeout(async () => {
        try {
          const { mountClay } = await import("./engine");
          if (gone) return;
          const made = mountClay({ name, canvas: node, area, fit: now.current.fit ?? {}, lively, playable, onReady: () => !gone && setReady(true), onLost: () => {
            if (gone) return;
            handle.current = null; setReady(false);
            if (round < 3) again = window.setTimeout(() => setRound(round + 1), 1500);
          } });
          handle.current = made; made.job(now.current.job); made.open(now.current.open);
        } catch { /* No WebGL: the still picture stays. */ }
      }, 60);
    }, { rootMargin: "300px" });
    io.observe(node);
    // The desk changes room when it is given a file.
    const room = area.closest("[data-room]"), painter = new MutationObserver(() => handle.current?.repaint());
    if (room) painter.observe(room, { attributes: true, attributeFilter: ["data-room"] });
    const enter = () => setOver(true), leave = () => setOver(false);
    if (eager) { area.addEventListener("pointerenter", enter); area.addEventListener("pointerleave", leave); area.addEventListener("focusin", enter); area.addEventListener("focusout", leave); }
    return () => {
      gone = true; io.disconnect(); painter.disconnect(); window.clearTimeout(idle); window.clearTimeout(again); handle.current?.free(); handle.current = null;
      area.removeEventListener("pointerenter", enter); area.removeEventListener("pointerleave", leave); area.removeEventListener("focusin", enter); area.removeEventListener("focusout", leave);
    };
  }, [name, eager, lively, playable, round]);

  useEffect(() => { handle.current?.job(eager && over ? 1 : job); }, [job, eager, over]);
  useEffect(() => { handle.current?.open(open); }, [open]);
  // A card changes room when it is hovered, and the shadow takes the new colour.
  useEffect(() => { if (eager) handle.current?.repaint(); }, [eager, over]);
  const { top = 0, base = 0, left = 0, grow = 1 } = fit ?? {};
  useEffect(() => { handle.current?.fit({ top, base, left, grow }); }, [top, base, left, grow]);

  // The engine fits an object by its height or its width, whichever is tighter. The still follows the same rule.
  const shape = shapeOf(name), size = (grow / STILL.grow) * Math.max(1, shape / STILL.wide);

  return (
    <span ref={box} aria-hidden className={`clay ${ready ? "is-ready" : ""} ${className}`} style={style}>
      <span className="clay-still" style={{ top, bottom: base, left, right: -left }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img key={name} ref={hideBroken} src={stillOf(name)} alt="" draggable={false} loading="lazy" decoding="async" onError={(e) => { e.currentTarget.style.visibility = "hidden"; }} style={{ height: `calc(min(100cqh, 100cqw / ${shape}) * ${size.toFixed(4)})` }} />
      </span>
      <canvas ref={canvas} />
    </span>
  );
}
