"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { ChevronDown, ChevronLeft, ChevronRight } from "lucide-react";
import { creditLabel } from "@/lib/registry/tools";
import { useKept } from "../../objects/kept";
import { toolAt } from "../../shared";
import { COUNT, LANGUAGES, wrap } from "./languages";
import type { RingHandle } from "./ring";
import { makeWall, type Wall } from "./wall";
import "./voices.css";

const tool = toolAt("/video/dubbing");
const listed = LANGUAGES.map((l, i) => ({ i, label: l.label })).sort((a, b) => a.label.localeCompare(b.label));

export function Voices() {
  const pin = useRef<HTMLElement>(null), area = useRef<HTMLDivElement>(null), above = useRef<HTMLDivElement>(null), below = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null);
  const ring = useRef<RingHandle | null>(null), wall = useRef<Wall | null>(null);
  const near = useKept(pin, 1, 1.5);
  const [language, setLanguage] = useState(0);
  const [strip, setStrip] = useState(false);
  const [ready, setReady] = useState(false);
  const [flat, setFlat] = useState(false);

  useEffect(() => {
    if (!above.current) return;
    const w = (wall.current = makeWall(above.current));
    return () => { w.free(); wall.current = null; };
  }, []);

  useEffect(() => {
    if (!near || !host.current || !area.current || !pin.current || !above.current || !below.current) return;
    let gone = false, made: RingHandle | null = null;
    wall.current?.warm();
    const canvas = document.createElement("canvas"), box = host.current, calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    canvas.setAttribute("aria-hidden", "true"); box.append(canvas);
    const options = { canvas, area: area.current, pin: pin.current, above: above.current, below: below.current, calm };
    void import("./ring").then(({ createRing }) => (gone ? null : createRing({ ...options, alive: () => !gone, onTurn: (at) => wall.current?.place(at), onLanguage: setLanguage, onStrip: setStrip, onReady: () => setReady(true) })))
      .then((r) => { if (gone) r?.free(); else ring.current = made = r; })
      .catch(() => { if (!gone) { canvas.remove(); setFlat(true); } });
    return () => { gone = true; made?.free(); ring.current = null; canvas.remove(); setReady(false); setLanguage(0); setStrip(false); };
  }, [near]);

  // Without 3D the same buttons still change the word on the wall.
  const pick = (index: number) => { if (ring.current) ring.current.to(index); else { setLanguage(index); wall.current?.place(index); } };
  const go = (d: number) => { if (ring.current) ring.current.go(d); else pick(wrap(language + d)); };
  const keys = (e: KeyboardEvent) => {
    if ((e.target as HTMLElement).tagName === "SELECT") return;
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (d) { e.preventDefault(); go(d); }
  };

  return (
    <section ref={pin} id="video" className={`ld-pin vo ${flat ? "is-flat" : ""}`} aria-labelledby="vo-title" style={{ "--long": 2.4 } as CSSProperties}>
      <div ref={area} className={`ld-stick vo-stick ${strip || flat ? "is-strip" : ""}`}>
        <div ref={above} className="vo-wall" aria-hidden />
        <div ref={host} className={`vo-canvas ${ready ? "is-ready" : ""}`} aria-hidden />
        {flat && <p className="vo-plain" lang={LANGUAGES[language].code}>{LANGUAGES[language].hello}</p>}
        <div ref={below} className="ld-wrap vo-words">
          <h2 id="vo-title" className="ld-h2">Same voice,{" "}<br />another language.</h2>
          <div className="vo-pick" role="group" aria-label="Choose a language" onKeyDown={keys}>
            <button type="button" aria-label="Previous language" onClick={() => go(-1)}><ChevronLeft size={19} aria-hidden /></button>
            <label>
              <span className="sr-only">Language</span>
              <span aria-hidden>{LANGUAGES[language].label}</span>
              <ChevronDown size={15} aria-hidden />
              <select value={language} onChange={(e) => pick(Number(e.target.value))}>
                {listed.map(({ i, label }) => <option key={i} value={i}>{label}</option>)}
              </select>
            </label>
            <button type="button" aria-label="Next language" onClick={() => go(1)}><ChevronRight size={19} aria-hidden /></button>
          </div>
          <div className="vo-side">
            <p className="vo-lead">The {tool.name} translates a video into any of {COUNT} languages, and says it in the speaker&rsquo;s own voice.</p>
            <div className="vo-end">
              <Link href={tool.path} className="ld-btn">Dub a video</Link>
              <p>{creditLabel(tool)}. Only the sound is sent, the video stays on your device.</p>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
