"use client";

import Link from "next/link";
import { useEffect, useRef } from "react";
import { JobCard, useJob } from "../../shared";
import { chime, chimeFree } from "../../objects/chime";
import { stillOnly, useScene } from "../safe/use-scene";
import type { CrowdHandle } from "./crowd";

const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const soft = (a: number, b: number, x: number) => { const k = Math.min(1, Math.max(0, (x - a) / (b - a))); return k * k * (3 - 2 * k); };

/** How far the section has come (-1 while it is still under the window, 0 when it sticks, 1 when it lets go), and the coral ground: a small hill that spreads and rises until it is the whole room. */
function where(box: Element) {
  const r = box.getBoundingClientRect(), H = innerHeight, w = innerWidth, s = r.top > 0 ? Math.max(-1.2, -r.top / H) : Math.min(1, -r.top / Math.max(1, r.height - H));
  const low = w > 860 ? 0.45 : 0.31, near = soft(-1, 0, s), rise = soft(0, 0.56, s);
  return { s, rise, round: Math.round(mix(mix(0.7, 1.7, near), 2.6, rise) * Math.max(w, H * 0.8)), top: Math.round(mix(mix(low + 0.09, low, near), -0.22, rise) * H), away: r.top > H * 1.2 || r.bottom < 0 };
}

export function Closing() {
  const job = useJob();
  const pin = useRef<HTMLElement>(null), area = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), ground = useRef<HTMLDivElement>(null), words = useRef<HTMLDivElement>(null);
  const tall = useRef(260);
  const { handle, ready } = useScene<CrowdHandle>(pin, host, async (canvas) => {
    const { createCrowd } = await import("./crowd");
    return createCrowd({ canvas, area: area.current!, calm: stillOnly(), clear: () => ({ top: innerWidth > 860 ? 92 : 78, base: tall.current + (innerWidth > 860 ? 34 : 26) }), now: () => where(pin.current!), onStrike: chime });
  });
  useEffect(() => () => chimeFree(), []);

  useEffect(() => {
    const box = pin.current!, calm = stillOnly(); let raf = 0;
    const read = () => {
      raf = 0; if (calm) return;
      const { s, rise, round, top, away } = where(box); if (away) return;
      if (handle.current) handle.current.travel(s, round, top);
      // Until the clay is there, or where it cannot be, the page draws the hill itself.
      else if (ground.current) ground.current.style.clipPath = rise === 1 ? "none" : `circle(${round}px at 50% ${top + round}px)`;
    };
    const ask = () => { if (!raf) raf = requestAnimationFrame(read); };
    const size = new ResizeObserver(() => { if (words.current) tall.current = words.current.offsetHeight; ask(); }); if (words.current) size.observe(words.current);
    ask(); window.addEventListener("scroll", ask, { passive: true }); window.addEventListener("resize", ask);
    return () => { cancelAnimationFrame(raf); size.disconnect(); window.removeEventListener("scroll", ask); window.removeEventListener("resize", ask); };
  }, [handle, ready]);

  useEffect(() => {
    if (!ready) return; const { file, kind } = job;
    if (!file || !kind) { handle.current?.clear(); return; }
    let old = false;
    void import("../../objects/read-file").then(({ wear }) => wear(file, kind)).then((content) => { if (!old) handle.current?.take(kind, content); });
    return () => { old = true; };
  }, [job.file, job.kind, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section ref={pin} className="ld-pin sf-end" aria-label="Get started">
      <div ref={area} className="ld-stick sf-end-stick">
        <div ref={ground} className={`sf-ground ${ready ? "is-done" : ""}`} aria-hidden />
        <div ref={host} className={`sf-crowd ${ready ? "is-ready" : ""}`} aria-hidden />
        <div ref={words} className="ld-wrap sf-end-words">
          <h2>So, what needs doing?</h2>
          <div className="sf-end-do">
            <Link href="/dashboard" className="ld-btn">Open the tools</Link>
            <button type="button" className="ld-btn is-quiet" onClick={job.choose}>Choose a file</button>
          </div>
          {job.file && <JobCard />}
        </div>
      </div>
    </section>
  );
}
