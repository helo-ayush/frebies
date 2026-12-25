"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { JobCard, toolAt, useJob } from "../shared";
import { chime, chimeFree, chimeOn } from "./chime";
import { useKept } from "./kept";
import type { Bag, Content, StageHandle } from "./room";
import { WORLDS } from "./worlds";

const LANGUAGES = ["English", "Hindi", "Spanish", "Japanese", "Tamil", "Arabic", "Korean"];
/** Without 3D each room still shows one of its objects. The first has its own picture (.lda-still). */
const BARE = ["", "/clay/document-merge-pdf.webp", "/clay/audio-trim.webp", "/clay/video-dubbing.webp"];
const roomOf = (i: number): CSSProperties => ({ background: `radial-gradient(62% 58% at 50% 60%, ${WORLDS[i].lit}, ${WORLDS[i].floor} 62%, ${WORLDS[i].deep} 118%)` });

export function Stage() {
  const job = useJob();
  const [active, setActive] = useState(0);
  const [before, setBefore] = useState(0);
  const [on, setOn] = useState(false);
  const [ready, setReady] = useState(false);
  const [bare, setBare] = useState(false);
  const [language, setLanguage] = useState(0);
  const [sound, setSound] = useState(true);
  const area = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle | null>(null);
  const now = useRef(0);
  /** What the room has to look like when it is built again: the job left on, the language, the visitor's file. */
  const left = useRef({ on: false, language: 0, held: null as { index: number; content: Content } | null });
  const bag = useRef<Bag>({ things: [], active: 0, on: false, holds: null });
  left.current.on = on; left.current.language = language;
  const kept = useKept(area, 0.7, 1.3, 40);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const world = WORLDS[active];

  const go = (i: number) => {
    if (i === now.current) return;
    setBefore(now.current); now.current = i; setActive(i); setOn(false); stage.current?.show(i);
  };
  const goRef = useRef(go); goRef.current = go;

  useEffect(() => { setSound(chimeOn()); }, []);
  /* The 3D is there while the panel is near the window. Far away nothing of it is left, and it comes back as it was. */
  useEffect(() => {
    if (!kept) return;
    let gone = false;
    const node = host.current!, canvas = document.createElement("canvas");
    canvas.setAttribute("aria-hidden", "true");
    const begin = async () => {
      const { createStage } = await import("./room");
      if (gone) return;
      node.appendChild(canvas);
      const { language: spoken, held } = left.current;
      /** Pressed and staying pressed: only the first two objects have that. */
      const wanted = () => left.current.on && WORLDS[now.current].act !== WORLDS[now.current].actOn;
      const made = await createStage({
        canvas, area: area.current!, active: now.current, on: wanted(), language: spoken, held, bag: bag.current, over: () => gone,
        calm: matchMedia("(prefers-reduced-motion: reduce)").matches,
        onReady: () => setReady(true), onPick: (i) => goRef.current(i), onSpoke: setLanguage, onStrike: chime, onHeld: setOn,
      });
      if (gone) { made?.free(); return; }
      stage.current = made;
      // Whatever changed while it was being built.
      if (made && now.current !== first) made.show(now.current);
      if (made && made.on !== wanted()) made.act();
      const mine = left.current.held;
      if (made && mine !== held) { if (mine) made.take(mine.index, mine.content); else made.clear(); }
    };
    const first = now.current;
    const id = window.setTimeout(() => void begin().catch(() => { canvas.remove(); if (!gone) setBare(true); }), 20);
    return () => { gone = true; window.clearTimeout(id); stage.current?.free(); stage.current = null; node.replaceChildren(); setReady(false); chimeFree(); };
  }, [kept]);

  useEffect(() => { stage.current?.expect(job.over); }, [job.over]);
  useEffect(() => {
    const { file, kind } = job;
    if (!file) { left.current.held = null; stage.current?.clear(); return; }
    if (!kind) return;
    let old = false;
    void import("./read-file").then(({ wear }) => wear(file, kind)).then((content) => {
      if (old) return;
      const index = WORLDS.findIndex((w) => w.key === kind);
      left.current.held = { index, content };
      if (stage.current) stage.current.take(index, content); else goRef.current(index);
    });
    return () => { old = true; };
  }, [job.file, job.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  const keys = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? 3 : e.key === "Home" ? 4 - active : e.key === "End" ? 3 - active : 0;
    if (!step) return;
    e.preventDefault();
    const i = (active + step) % 4; go(i); tabs.current[i]?.focus();
  };

  return (
    <div ref={area} className="ld-panel lda-stage" style={{ ["--ink" as string]: world.ink, ["--chip" as string]: active === 2 ? "rgb(255 255 255 / 0.11)" : "rgb(255 255 255 / 0.22)", ["--room" as string]: active === 2 ? "#0c4838" : "#fffaf4", ["--at" as string]: active }}>
      <div className="lda-room" style={roomOf(before)} aria-hidden />
      <div key={active} className={`lda-room ${before !== active ? "is-new" : ""}`} style={roomOf(active)} onAnimationEnd={() => setBefore(active)} aria-hidden />
      {active === 0 && <div className={`lda-still ${ready ? "is-gone" : ""}`} aria-hidden />}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {bare && active > 0 && <img key={world.key} className="lda-bare" src={BARE[active]} alt="" />}
      <div ref={host} className={`lda-canvas ${ready ? "is-ready" : ""}`} aria-hidden />

      <div className="lda-tabs" role="tablist" aria-label="Kinds of file" onKeyDown={keys}>
        <span className="lda-pill" aria-hidden />
        {WORLDS.map((w, i) => (
          <button key={w.key} ref={(el) => { tabs.current[i] = el; }} type="button" role="tab" id={`lda-tab-${w.key}`} aria-controls="lda-words" aria-selected={i === active} tabIndex={i === active ? 0 : -1} onClick={() => go(i)}>
            {w.tab}
          </button>
        ))}
      </div>

      {/* The buttons play with the objects: no objects, no buttons. */}
      <div className="lda-do" hidden={bare}>
        <button type="button" className="lda-act" aria-pressed={world.act === world.actOn ? undefined : on} onClick={() => setOn(stage.current ? stage.current.act() : world.act !== world.actOn && !on)}>
          {on ? world.actOn : world.act}
        </button>
        {world.key === "audio" && (
          <button type="button" className="lda-side" aria-pressed={sound} onClick={() => setSound(chimeOn(!sound))}>{sound ? "Sound on" : "Sound off"}</button>
        )}
        {world.key === "video" && <span className="lda-side" aria-live="polite">{LANGUAGES[language]}</span>}
      </div>

      <div id="lda-words" className="lda-words" role="tabpanel" aria-labelledby={`lda-tab-${world.key}`}>
        {job.file ? <JobCard className="lda-keep" /> : (
          <div key={active} className="lda-turn">
            <p className="lda-line">{job.over ? "Drop it anywhere." : world.line}</p>
            <ul>
              {world.tools.map((path) => {
                const tool = toolAt(path);
                return (
                  <li key={path}>
                    <Link href={path} aria-label={tool.name}>{tool.shortName ?? tool.name}{tool.tier !== "free" && <span>{creditLabel(tool, true)}</span>}</Link>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
