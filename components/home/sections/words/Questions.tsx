"use client";

import { useEffect, useRef, type MouseEvent } from "react";
import { HOME_FAQ } from "@/lib/seo/home-faq";

/** One question. The answer is always in the page; opening lets it down like something on a spring. */
function Row({ q, a, first }: { q: string; a: string; first: boolean }) {
  const box = useRef<HTMLDetailsElement>(null);
  const fold = useRef<HTMLDivElement>(null);
  const at = useRef({ raf: 0, h: 0, v: 0, open: first });
  useEffect(() => () => cancelAnimationFrame(at.current.raf), []);

  const toggle = (e: MouseEvent) => {
    e.preventDefault();
    const d = box.current!, f = fold.current!, s = at.current, open = !s.open;
    s.open = open; d.dataset.open = String(open);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) { d.open = open; return; }
    if (!s.raf) s.h = d.open ? f.offsetHeight : 0;
    d.open = true;
    const full = (f.firstElementChild as HTMLElement).offsetHeight;
    let last = performance.now(); cancelAnimationFrame(s.raf);
    const step = (now: number) => {
      let t = Math.min(0.05, (now - last) / 1000); last = now; const to = s.open ? full : 0;
      while (t > 0) { const dt = Math.min(t, 0.008); s.v += ((to - s.h) * 150 - s.v * (s.open ? 15 : 24)) * dt; s.h += s.v * dt; t -= dt; }
      if (!s.open && s.h < 0.5) { d.open = false; f.style.height = ""; f.style.removeProperty("--down"); s.raf = 0; s.h = s.v = 0; return; }
      if (s.open && Math.abs(to - s.h) < 0.3 && Math.abs(s.v) < 4) { f.style.height = ""; s.raf = 0; s.v = 0; return; }
      f.style.height = `${Math.max(0, s.h)}px`; f.style.setProperty("--down", String(Math.min(1, s.h / full))); s.raf = requestAnimationFrame(step);
    };
    s.raf = requestAnimationFrame(step);
  };

  /** Searching in the page can open a row by itself; keep up with it. */
  const opened = () => { const d = box.current!, s = at.current; if (!s.raf && d.open !== s.open) { s.open = d.open; d.dataset.open = String(d.open); } };

  return (
    <details ref={box} className="wd-row" open={first} data-open={first} onToggle={opened}>
      <summary onClick={toggle}>
        <h3>{q}</h3>
        <span className="wd-pull" aria-hidden><i /><svg width="14" height="14" viewBox="0 0 14 14"><path d="M1.5 7h11" /><path d="M7 1.5v11" /></svg></span>
      </summary>
      <div ref={fold} className="wd-fold"><div><p>{a}</p></div></div>
    </details>
  );
}

export function Questions() {
  return (
    <section id="faq" className="ld-wrap ld-gap wd-faq" aria-label="Questions">
      <h2 className="wd-ask-title">Before you ask</h2>
      <div className="wd-rows">
        {HOME_FAQ.map((item, i) => <Row key={item.q} q={item.q} a={item.a} first={i === 0} />)}
      </div>
    </section>
  );
}
