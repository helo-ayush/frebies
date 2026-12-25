"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FocusEvent } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { useKept } from "../../objects/kept";
import { toolAt } from "../../shared";
import type { RowHandle } from "./row";
import "./sound.css";

/** `from`: where in the scroll these words take over. `still`: the pose that shows them best when nothing may move. */
const STEPS = [
  { from: -1, still: 0.1, title: <>Take a sound{" "}<br />for a walk.</>, text: "Scroll, and a wave runs down the row. Bring your own in MP3, WAV, M4A or OGG.", path: "/audio/convert", go: "Convert a sound" },
  { from: 0.27, still: 0.5, title: <>Keep the part{" "}<br />you came for.</>, text: "Set one handle at the start and one at the end. Everything outside them falls away.", path: "/audio/trim", go: "Open Audio Trimmer" },
  { from: 0.555, still: 0.7, title: <>Lift the voice{" "}<br />off the music.</>, text: "One song goes in. The voice and the music come back as two tracks.", path: "/audio/vocal-remover", go: "Open Vocal Remover" },
  { from: 0.76, still: 1, title: <>Then get it{" "}<br />in writing.</>, text: "A recording becomes text, with who said it and when.", path: "/audio/speech-to-text", go: "Open Speech to Text" },
];

/** Where the section is: below 0 on its way in, 0 to 1 while it stands still, above 1 on its way out. */
const placeOf = (pin: Element) => { const box = pin.getBoundingClientRect(); return -box.top / Math.max(1, box.height - window.innerHeight); };

export function SoundScene() {
  const pin = useRef<HTMLElement>(null), stick = useRef<HTMLDivElement>(null), holder = useRef<HTMLDivElement>(null);
  const [step, setStep] = useState(0);
  const [ready, setReady] = useState(false);
  /** No travel: the four poses one after another, as pictures. */
  const [flat, setFlat] = useState(false);
  /** No 3D on this device: the words close up instead of standing under empty frames. */
  const [bare, setBare] = useState(false);
  const near = useKept(pin, 1.1);

  useEffect(() => {
    const quiet = matchMedia("(prefers-reduced-motion: reduce)");
    const read = () => { if (quiet.matches) setFlat(true); };
    read(); quiet.addEventListener("change", read);
    return () => quiet.removeEventListener("change", read);
  }, []);

  useEffect(() => {
    const el = pin.current;
    if (!el || flat) return;
    const read = () => { const p = placeOf(el); let k = 0; STEPS.forEach((s, i) => { if (p >= s.from) k = i; }); setStep(k); };
    read(); window.addEventListener("scroll", read, { passive: true });
    return () => window.removeEventListener("scroll", read);
  }, [flat]);

  useEffect(() => {
    if (!near || bare || !pin.current) return;
    const el = pin.current;
    let row: RowHandle | null = null, gone = false;
    const canvas = document.createElement("canvas"); canvas.setAttribute("aria-hidden", "true");
    void Promise.all([import("./row"), import("../../objects/chime")]).then(([{ createRow }, { chime, chimeOn }]) => {
      if (gone) return;
      chimeOn();
      if (!flat) holder.current?.append(canvas);
      try {
        row = createRow({
          canvas, area: flat ? null : stick.current,
          room: () => { const s = getComputedStyle(el); return { top: parseFloat(s.getPropertyValue("--top")) || 0, base: parseFloat(s.getPropertyValue("--base")) || 0 }; },
          at: () => placeOf(el),
          onStrike: (note, force) => chime(note, force * 0.8),
          onReady: () => {
            setReady(true);
            if (!flat) return;
            el.querySelectorAll<HTMLCanvasElement>("canvas[data-still]").forEach((c) => row?.still(Number(c.dataset.still), c));
            row?.free(); row = null;
          },
        });
      } catch { canvas.remove(); setFlat(true); setBare(true); }
    });
    return () => { gone = true; row?.free(); canvas.remove(); setReady(false); };
  }, [near, flat, bare]);

  /** Somebody who comes by keyboard is taken to the part the link belongs to. */
  const follow = (i: number) => (event: FocusEvent) => {
    const el = pin.current;
    if (!el || i === step || !event.target.matches(":focus-visible")) return;
    const to = STEPS[i].still, box = el.getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + box.top + to * (box.height - window.innerHeight) });
  };

  const words = STEPS.map((s, i) => {
    const Tag = i ? "h3" : "h2", tool = toolAt(s.path);
    return (
      <div key={s.path} className={`sn-step ${i ? "" : "is-first"} ${!flat && i === step ? "is-on" : ""} ${!flat && i < step ? "is-past" : ""}`} onFocus={flat ? undefined : follow(i)}>
        <Tag className="sn-title">{s.title}</Tag>
        <div className="sn-say">
          <p>{s.text}</p>
          <div className="sn-go">
            <Link href={s.path} className="ld-btn sn-btn">{s.go}</Link>
            <span>{creditLabel(tool)}</span>
          </div>
        </div>
      </div>
    );
  });

  if (flat) return (
    <section ref={pin} id="audio" className="sn-flat" aria-label="Audio tools">
      <div className={`ld-wrap sn-flat-grid ${bare ? "is-bare" : ""}`}>
        {words.map((w, i) => <div key={STEPS[i].path} className="sn-flat-one"><canvas data-still={STEPS[i].still} aria-hidden="true" className={ready ? "is-ready" : ""} />{w}</div>)}
      </div>
    </section>
  );
  return (
    <section ref={pin} id="audio" className="ld-pin sn-pin" aria-label="Audio tools">
      <div ref={stick} className="ld-stick sn-stick">
        <div ref={holder} className={`sn-view ${ready ? "is-ready" : ""}`} />
        <div className="ld-wrap sn-words">{words}</div>
      </div>
    </section>
  );
}
