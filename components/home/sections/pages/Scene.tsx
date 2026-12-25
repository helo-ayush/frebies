"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { toolAt } from "../../shared";
import { useKept } from "../../objects/kept";
import { useTravel } from "../../scroll";
import type { GustHandle } from "./gust";
import "./pg.css";

interface Step { path: string; say: ReactNode; text: string; go: string; /** Shows from here on, and the best place to stop and look. */ from: number; look: number }
/** When the big heading goes: before the first sheet flies through it. */
const LEAVE = 0.055;
const STEPS: Step[] = [
  { path: "/document/merge-pdf", say: <>Many files,{" "}<br />one PDF.</>, text: "Put them in the order you want, keep only the pages you need, and get one document back.", go: "Merge PDFs", from: 0.094, look: 0.355 },
  { path: "/document/split-pdf", say: <>One PDF,{" "}<br />cut in three.</>, text: "Or in two, or in thirty-six. Pick pages by eye, type a range like 1-\u206012, or cut every few pages.", go: "Split a PDF", from: 0.395, look: 0.6 },
  { path: "/document/ocr", say: <>A scan you{" "}<br />can search.</>, text: "A scan is only a picture of words. OCR reads them, so you can search the page and copy from it.", go: "Read a scan", from: 0.615, look: 0.812 },
  { path: "/document/edit-pdf", say: <>Signed, with{" "}<br />no printer.</>, text: "Edit PDF puts your signature on the line. It changes words, pictures and pages too.", go: "Edit a PDF", from: 0.83, look: 1 },
];

export function PagesScene() {
  const pin = useRef<HTMLElement>(null), stick = useRef<HTMLDivElement>(null), eye = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), fill = useRef<HTMLSpanElement>(null);
  const near = useKept(pin, 1, 1.5);
  const [at, setAt] = useState(-1), [bar, setBar] = useState(false);
  const [ready, setReady] = useState(false);
  const [plain, setPlain] = useState(false);

  useTravel(pin, useCallback((p: number) => {
    // On a phone the words stand above the pile, so they wait until the paper has left that spot.
    const small = innerWidth <= 860, from = (k: number) => (small && k === 0 ? 0.135 : STEPS[k].from);
    let i = -1; STEPS.forEach((_, k) => { if (p >= from(k)) i = k; }); setBar(i >= 0 && (!small || p > 0.24));
    setAt(p < LEAVE ? -1 : i < 0 ? -2 : i); const a = i < 0 ? 0 : from(i), b = STEPS[i + 1]?.from ?? 1;
    fill.current?.style.setProperty("--p", i < 0 ? "0" : ((i + (p - a) / (b - a)) / STEPS.length).toFixed(4));
  }, []));

  useEffect(() => {
    if (!near) return;
    let gone = false, gust: GustHandle | null = null;
    const canvas = document.createElement("canvas"), node = host.current!;
    canvas.setAttribute("aria-hidden", "true"); node.appendChild(canvas);
    void import("./gust").then(({ createGust }) => gone ? null : createGust({ canvas, area: stick.current!, pin: pin.current!, eye: eye.current!, calm: matchMedia("(prefers-reduced-motion: reduce)").matches, onReady: () => { if (!gone) setReady(true); } }))
      .then((made) => { gust = made; if (gone) made?.free(); })
      // No WebGL here: the words stand on their own, one under the other.
      .catch(() => { if (!gone) setPlain(true); });
    return () => { gone = true; gust?.free(); canvas.remove(); setReady(false); };
  }, [near]);


  /** Scroll the page to where a step is best seen. */
  const show = (i: number) => {
    const el = pin.current; if (!el || getComputedStyle(stick.current!).position !== "sticky") return;
    window.scrollTo({ top: window.scrollY + el.getBoundingClientRect().top + STEPS[i].look * (el.offsetHeight - innerHeight), behavior: "smooth" });
  };

  return (
    <section ref={pin} id="documents" className={`ld-pin pg-pin ${plain ? "is-plain" : ""}`} aria-label="Documents">
      <div ref={stick} className="ld-stick pg-stage">
        <div ref={host} className={`pg-view ${ready ? "is-ready" : ""}`} aria-hidden />
        <div className={`pg-open ${at === -1 ? "is-on" : ""}`}>
          <div ref={eye} className="pg-eye">
            <h2>Paper, all over{" "}<br />the place.</h2>
            <p>Five free tools put it in order. They work on your device, so your documents stay with you.</p>
          </div>
        </div>
        <div className="pg-words">
          {STEPS.map((s, i) => (
            <div key={s.path} className={`pg-step ${at === i ? "is-on" : at > i ? "is-past" : ""}`} onFocus={() => { if (at !== i) show(i); }}>
              <h3>{s.say}</h3>
              <p>{s.text}</p>
              <Link href={s.path} className="ld-btn">{s.go}</Link>
            </div>
          ))}
        </div>
        <div className={`pg-steps ${bar ? "is-on" : ""}`} role="group" aria-label="Go to a step">
          {STEPS.map((s, i) => <button key={s.path} type="button" aria-current={at === i ? "step" : undefined} onClick={() => show(i)}>{toolAt(s.path).shortName}</button>)}
          <span ref={fill} className="pg-fill" aria-hidden />
        </div>
      </div>
    </section>
  );
}
