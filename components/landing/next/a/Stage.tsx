"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { JobCard, toolAt, useJob } from "../shared";
import { chime, chimeFree, chimeOn } from "./chime";
import type { StageHandle } from "./room";
import { WORLDS } from "./worlds";

const LANGUAGES = ["English", "Hindi", "Spanish", "Japanese", "Tamil", "Arabic", "Korean"];
const roomOf = (i: number): CSSProperties => ({ background: `radial-gradient(62% 58% at 50% 60%, ${WORLDS[i].lit}, ${WORLDS[i].floor} 62%, ${WORLDS[i].deep} 118%)` });

export function Stage() {
  const job = useJob();
  const [active, setActive] = useState(0);
  const [before, setBefore] = useState(0);
  const [on, setOn] = useState(false);
  const [ready, setReady] = useState(false);
  const [language, setLanguage] = useState(0);
  const [sound, setSound] = useState(true);
  const area = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<StageHandle | null>(null);
  const now = useRef(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const world = WORLDS[active];

  const go = (i: number) => {
    if (i === now.current) return;
    setBefore(now.current); now.current = i; setActive(i); setOn(false); stage.current?.show(i);
  };
  const goRef = useRef(go); goRef.current = go;

  useEffect(() => {
    let gone = false;
    setSound(chimeOn());
    const begin = async () => {
      const { createStage } = await import("./room");
      if (gone || !host.current || !area.current) return;
      const canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      host.current.appendChild(canvas);
      try {
        stage.current = createStage({
          canvas, area: area.current, active: now.current, calm: matchMedia("(prefers-reduced-motion: reduce)").matches,
          onReady: () => setReady(true), onPick: (i) => goRef.current(i), onSpoke: setLanguage, onStrike: chime, onHeld: setOn,
        });
      } catch { canvas.remove(); }
    };
    const id = window.setTimeout(() => requestAnimationFrame(() => void begin()), 60);
    const node = host.current;
    return () => { gone = true; window.clearTimeout(id); stage.current?.free(); stage.current = null; node?.replaceChildren(); setReady(false); chimeFree(); };
  }, []);

  useEffect(() => { stage.current?.expect(job.over); }, [job.over]);
  useEffect(() => {
    const { file, kind } = job;
    if (!file) { stage.current?.clear(); return; }
    if (!kind) return;
    let old = false;
    void import("./read-file").then(({ wear }) => wear(file, kind)).then((content) => { if (!old) stage.current?.take(WORLDS.findIndex((w) => w.key === kind), content); });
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
      <div ref={host} className={`lda-canvas ${ready ? "is-ready" : ""}`} aria-hidden />

      <div className="lda-tabs" role="tablist" aria-label="Kinds of file" onKeyDown={keys}>
        <span className="lda-pill" aria-hidden />
        {WORLDS.map((w, i) => (
          <button key={w.key} ref={(el) => { tabs.current[i] = el; }} type="button" role="tab" id={`lda-tab-${w.key}`} aria-controls="lda-words" aria-selected={i === active} tabIndex={i === active ? 0 : -1} onClick={() => go(i)}>
            {w.tab}
          </button>
        ))}
      </div>

      <div className="lda-do">
        <button type="button" className="lda-act" aria-pressed={world.act === world.actOn ? undefined : on} onClick={() => setOn(stage.current?.act() ?? false)}>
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
