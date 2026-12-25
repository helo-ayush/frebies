"use client";

import { useEffect, useRef } from "react";
import { stillOnly } from "../safe/use-scene";
import { DOT, LETTERS, LOW, pathOf, ROOF, T, WIDE } from "./letters";

const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const START = LETTERS.map((l) => pathOf(l, l.rest));
const dotY = (h: number) => ROOF - h - DOT.gap - DOT.r;

/** The name standing on the end of the page. Letters grow up to meet the cursor, or sink under it; scrolling raises them. */
export function Wordmark() {
  const svg = useRef<SVGSVGElement>(null), paths = useRef<(SVGPathElement | null)[]>([]), dot = useRef<SVGCircleElement>(null);
  useEffect(() => {
    const el = svg.current; if (!el || stillOnly()) return;
    const h = LETTERS.map((l) => ({ x: l.rest, v: 0, to: l.rest })), ball = { y: LOW + DOT.gap, v: 0 };
    const drawn = [...START]; let raf = 0, last = 0, seen = false, mouse: { x: number; y: number } | null = null, grown = 1, wave: { i: number; at: number; push: number }[] = [];
    const measure = () => { const r = el.getBoundingClientRect(); grown = clamp((innerHeight - r.top - r.height * 0.12) / (r.height * 0.82)); };
    const step = (dt: number, now: number) => {
      const near = mouse ? 1 - clamp((mouse.y - 275) / 60) : 0;
      wave = wave.filter((w) => { if (w.at > now) return true; h[w.i].v += w.push; return false; });
      LETTERS.forEach((l, i) => {
        const up = clamp(grown * 1.9 - i * 0.15), rest = l.rest * (0.16 + 0.84 * up * up * (3 - 2 * up)), d = mouse ? (mouse.x - l.at - l.wide / 2) / (62 + l.wide * 0.34) : 9;
        const pull = near * Math.exp(-d * d), s = h[i];
        s.to = rest + (clamp(mouse?.y ?? 0, l.rest * 0.36, ROOF - 14) - rest) * pull * up;
        // Letters that touch pull on each other.
        const side = ((h[i - 1]?.x ?? 0) - (LETTERS[i - 1]?.rest ?? 0) + (h[i + 1]?.x ?? 0) - (LETTERS[i + 1]?.rest ?? 0)) * 0.07 * up;
        s.v += ((s.to + side - s.x) * 170 - s.v * 11) * dt; s.x += s.v * dt;
      });
      // The button lies on the i and is thrown up when the i jumps.
      const floor = h[DOT.index].x + DOT.gap; ball.v -= 1500 * dt; ball.y += ball.v * dt;
      if (ball.y < floor) { const lift = h[DOT.index].v; ball.y = floor; ball.v = ball.v < lift ? Math.max(lift, lift - (ball.v - lift) * 0.34) : ball.v; if (Math.abs(ball.v) < 30) ball.v = Math.min(ball.v, lift); }
      ball.v = Math.min(ball.v, Math.sqrt(Math.max(0, 3000 * (ROOF - 8 - ball.y))));
    };
    const frame = (now: number) => {
      // The first frame can be stamped a moment before the wake-up; it still has to take a step, or nothing would ever start.
      raf = 0; let t = Math.min(Math.max((now - last) / 1000, 1 / 240), 0.05); last = now;
      while (t > 0) { const s = Math.min(t, 1 / 120); step(s, now); t -= s; }
      LETTERS.forEach((l, i) => { const d = pathOf(l, h[i].x); if (d !== drawn[i]) { drawn[i] = d; paths.current[i]?.setAttribute("d", d); } });
      dot.current?.setAttribute("cy", dotY(ball.y - DOT.gap).toFixed(1));
      if (seen && (wave.length || Math.abs(ball.v) > 32 || h.some((s) => Math.abs(s.v) > 0.6 || Math.abs(s.x - s.to) > 0.2))) raf = requestAnimationFrame(frame);
    };
    const wake = () => { if (!raf && seen) { last = performance.now(); raf = requestAnimationFrame(frame); } };
    const at = (e: PointerEvent) => { const r = el.getBoundingClientRect(), k = WIDE / r.width; return { x: (e.clientX - r.left) * k, y: ROOF - (e.clientY - r.top) * k }; };
    const move = (e: PointerEvent) => { mouse = at(e); wake(); };
    const leave = () => { mouse = null; wake(); };
    const down = (e: PointerEvent) => {
      const p = at(e); let hit = 0, best = 1e9; LETTERS.forEach((l, i) => { const d = Math.abs(p.x - l.at - l.wide / 2); if (d < best) { best = d; hit = i; } });
      LETTERS.forEach((_, i) => { const far = Math.abs(i - hit); wave.push({ i, at: performance.now() + far * 55, push: (far ? 900 : -1300) / (1 + far * 0.35) }); }); wake();
    };
    const up = (e: PointerEvent) => { if (e.pointerType === "touch") leave(); };
    const scrolled = () => { if (seen) { measure(); wake(); } };
    const io = new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; if (seen) { measure(); wake(); } });
    io.observe(el); window.addEventListener("scroll", scrolled, { passive: true }); window.addEventListener("resize", scrolled);
    el.addEventListener("pointermove", move); el.addEventListener("pointerleave", leave); el.addEventListener("pointerdown", down); el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up);
    return () => {
      io.disconnect(); cancelAnimationFrame(raf); window.removeEventListener("scroll", scrolled); window.removeEventListener("resize", scrolled);
      el.removeEventListener("pointermove", move); el.removeEventListener("pointerleave", leave); el.removeEventListener("pointerdown", down); el.removeEventListener("pointerup", up); el.removeEventListener("pointercancel", up);
    };
  }, []);
  return (
    <svg ref={svg} className="sf-word" viewBox={`0 0 ${WIDE} ${ROOF}`} aria-hidden>
      {/* Somewhere for the cursor to be between the letters. */}
      <rect width={WIDE} height={ROOF} fill="transparent" />
      {LETTERS.map((_, i) => <path key={i} ref={(el) => { paths.current[i] = el; }} d={START[i]} fill="none" stroke="currentColor" strokeWidth={T} strokeLinejoin="round" />)}
      <circle ref={dot} cx={LETTERS[DOT.index].at + LETTERS[DOT.index].wide / 2} cy={dotY(LOW)} r={DOT.r} fill="var(--ld-coral)" />
    </svg>
  );
}
