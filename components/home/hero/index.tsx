"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { Stage } from "@/components/home/objects";
import { useKept } from "@/components/home/objects/kept";
import { JobCard, liveCount, useJob } from "@/components/home/shared";
import { createFold, type Fold } from "./fold";
import type { RoomHandle } from "./room";
import { SPOTS, type Place, type SpotKey } from "./spots";
import "./wa.css";

const spotOf = (key: SpotKey) => SPOTS.find((s) => s.key === key)!;

/** An empty place in the lines, just as big as its hole. */
function Slot({ of, only = "" }: { of: SpotKey; only?: "" | "only-wide" | "only-tall" }) {
  const s = spotOf(of);
  return <i className={`wa-slot is-${of} ${only}`} data-hole={of} style={{ ["--wall" as string]: s.wall, ["--back" as string]: s.back, ["--deep" as string]: s.deep }} aria-hidden>{of === "picture" && <><b className="wa-sky" /><b className="wa-toy" /></>}</i>;
}

export function Hero() {
  const job = useJob();
  const run = useRef<HTMLDivElement>(null), stick = useRef<HTMLDivElement>(null), area = useRef<HTMLElement>(null), host = useRef<HTMLDivElement>(null), holder = useRef<HTMLDivElement>(null);
  const room = useRef<RoomHandle | null>(null), fold = useRef<Fold | null>(null), opened = useRef<Promise<unknown> | null>(null);
  /** Until the drawing has been there once. Built again later on, it takes over from the pictures without a show. */
  const fresh = useRef(true);
  const [places, setPlaces] = useState<Place[]>([]), [under, setUnder] = useState(0);
  /** `live`: the drawing is there. `still`: pictures stand in for it. `bare`: it will never come. */
  const [live, setLive] = useState(false), [still, setStill] = useState(false), [bare, setBare] = useState(false);
  const kept = useKept(area, 0.5, 1.2, 20), box = useMemo(() => <Stage />, []);

  useEffect(() => {
    fold.current = createFold(run.current!, stick.current!, area.current!, holder.current!, (l) => { setPlaces(l.places); setUnder(l.under); room.current?.measure(); });
    // The holes open by themselves, in plain CSS and perhaps before this runs. Nothing else begins until they have.
    opened.current = Promise.all(stick.current!.getAnimations({ subtree: true }).filter((a) => (a as CSSAnimation).animationName === "wa-open").map((a) => a.finished.catch(() => null)));
    return () => { fold.current?.free(); fold.current = null; };
  }, []);

  useEffect(() => {
    if (!kept) return;
    let gone = false, late = false, id = 0; const node = host.current!, canvas = document.createElement("canvas"); canvas.setAttribute("aria-hidden", "true");
    void opened.current!.then(() => { if (!gone) id = window.setTimeout(() => { late = true; setStill(true); }, 220); });
    const begin = async () => {
      const [{ createRoom }] = await Promise.all([import("./room"), document.fonts?.ready]);
      if (gone) return;
      node.appendChild(canvas); fold.current!.measure();
      const made = await createRoom({ canvas, area: area.current!, calm: matchMedia("(prefers-reduced-motion: reduce)").matches, over: () => gone, layout: () => fold.current!.layout(), view: () => fold.current!.view() });
      await opened.current;
      if (gone || !made) { made?.free(); return; }
      window.clearTimeout(id); room.current = made; made.measure(); made.start(!late && fresh.current); fresh.current = false; setLive(true);
    };
    const start = window.setTimeout(() => void begin().catch(() => { canvas.remove(); if (!gone) setBare(true); }), 0);
    return () => { gone = true; window.clearTimeout(start); window.clearTimeout(id); room.current?.free(); room.current = null; node.replaceChildren(); setLive(false); setStill(!fresh.current); };
  }, [kept]);

  useEffect(() => { room.current?.expect(job.over); }, [job.over, live]);
  useEffect(() => {
    if (!live) return;
    const { file, kind } = job;
    if (!file || !kind) { room.current?.hold(null, null); return; }
    let old = false;
    // Only the picture can show what is in a file. A long recording would be decoded for nothing.
    void import("@/components/home/objects/read-file").then(({ wear }) => (kind === "image" ? wear(file, kind) : null)).then((content) => { if (!old) room.current?.hold(SPOTS.find((s) => s.takes === kind)?.key ?? null, content); });
    return () => { old = true; };
  }, [job.file, job.kind, live]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={run} className="wa-run" data-menu="top" data-away="no" data-box="no" data-boxed="false" data-live={live} data-still={still || bare} data-bare={bare}>
      <div ref={stick} className="wa-stick">
        <section ref={area} className="wa" aria-label="Introduction">
          <div className="wa-in">
            <h1 className="wa-say">
              <span className="wa-line is-1"><span data-word>Every</span> <Slot of="pages" /> <span data-word>tool</span> <Slot of="sound" /></span>{" "}
              <span className="wa-line is-2"><span data-word>you need,</span> <Slot of="film" only="only-wide" /></span>{" "}
              <span className="wa-line is-3"><span data-word>mostly</span> <Slot of="film" only="only-tall" /> <span data-word>free.</span></span>
            </h1>
            <Slot of="picture" />
            <div className="wa-low">
              {job.file ? <JobCard /> : (
                <>
                  <div className="wa-do">
                    <Link href="/dashboard" className="ld-btn">Open the tools</Link>
                    <button type="button" className="ld-btn is-quiet" onClick={job.choose}>Choose a file</button>
                  </div>
                  <p>{job.over ? "Drop it anywhere." : `${liveCount} tools for images, PDFs, audio and video.`}</p>
                </>
              )}
            </div>
          </div>
          <div ref={host} className="wa-canvas" aria-hidden />
          <nav className="wa-ways" aria-label="Four of the tools">
            {places.map((p) => {
              const s = spotOf(p.key), [top, right, bottom, left] = s.reach.map((n) => Math.round(n * p.h));
              const style: CSSProperties = { left: p.x, top: p.y, width: p.w, height: p.h, borderRadius: p.r.map((n) => `${n}px`).join(" ") };
              return (
                <Link key={p.key} href={s.path} data-spot={p.key} style={style} onFocus={() => room.current?.look(p.key)} onBlur={() => room.current?.look(null)}>
                  {/* What leans out of the hole belongs to it too. */}
                  <i style={{ inset: `${-top}px ${-right}px ${-bottom}px ${-left}px` }} aria-hidden />
                  <span style={{ top: p.h + Math.min(bottom + 6, p.key === "picture" ? under - 42 : 99) }}>{s.say}</span>
                </Link>
              );
            })}
          </nav>
        </section>
        <div ref={holder} className="ld-wrap wa-box">{box}</div>
      </div>
    </div>
  );
}
