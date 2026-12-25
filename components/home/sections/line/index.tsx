"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useKept } from "../../objects/kept";
import { useTravel } from "../../scroll";
import { sizeOf, toolAt } from "../../shared";
import type { Facts } from "./files";
import type { SceneHandle } from "./scene";
import { beatAt, CUT, doneAt, HIT, PICTURE, SEE } from "./track";
import "./line.css";

const TOOLS = ["/image/compress", "/image/convert", "/image/resize", "/image/to-pdf"].map(toolAt);
/** The files are made once a visit, however often the scene is built. */
let made: Promise<Facts> | null = null;
const still = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A size whose digits are wheels: they roll from one real file to the next. */
function Size({ bytes }: { bytes: number }) {
  const [n, unit] = sizeOf(bytes).split(" ");
  return (
    <>
      <span className="sr-only">{n} {unit}</span>
      <span aria-hidden>
        {[...n].map((ch, i) => /\d/.test(ch)
          ? <span key={n.length - i} className="ln-digit"><span style={{ transform: `translateY(${-10 * Number(ch)}%)` }}>{"0123456789".split("").map((d) => <i key={d}>{d}</i>)}</span></span>
          : <span key={`p${n.length - i}`}>{ch}</span>)}
        <small>{unit}</small>
      </span>
    </>
  );
}
/** A word that is replaced by the next one coming up from below. */
const Turned = ({ word }: { word: string }) => <span className="ln-turn"><span key={word}>{word}</span></span>;

export function Line() {
  const pin = useRef<HTMLElement>(null), area = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), track = useRef<HTMLSpanElement>(null);
  const scene = useRef<SceneHandle | null>(null);
  const near = useKept(pin, 0.9, 1.5);
  const [facts, setFacts] = useState<Facts | null>(null);
  const [at, setAt] = useState({ beat: 0, done: 0, step: 0, by: false });
  const [mode, setMode] = useState<"wait" | "live" | "flat">("wait");
  const calmQ = useRef(1);

  const fill = (q: number) => { track.current?.style.setProperty("transform", `scaleX(${reach(q).toFixed(4)})`); };

  useEffect(() => {
    if (!near || !host.current || !pin.current || !area.current) return;
    let gone = false; const node = host.current, canvas = document.createElement("canvas"); canvas.setAttribute("aria-hidden", "true"); node.appendChild(canvas);
    const calm = still();
    void (async () => {
      const files = import("./files").then(({ work }) => (made ??= work().catch((e) => { made = null; throw e; }))).catch(() => null);
      try {
        const { createScene } = await import("./scene"); if (gone) return;
        const made3d = await createScene({
          canvas, pin: pin.current!, area: area.current!, calm, q: calm ? calmQ.current : 0,
          onReady: () => { if (!gone) setMode("live"); }, onMove: (beat, done, step, by) => { if (!gone) setAt({ beat, done, step, by }); }, onFar: fill,
        }, () => gone);
        if (gone) { made3d?.free(); return; }
        scene.current = made3d;
      } catch { if (!gone) { canvas.remove(); setMode("flat"); } }
      const f = await files; if (gone || !f) return;
      setFacts(f); scene.current?.facts(f);
    })();
    return () => { gone = true; scene.current?.free(); scene.current = null; node.replaceChildren(); setMode("wait"); };
  }, [near]);

  // Without the drawing, the words still follow the scroll.
  useTravel(pin, (q) => { if (mode === "live" || still()) return; fill(q); setAt((was) => { const beat = beatAt(q), done = doneAt(q), step = done ? 99 : 0; return was.beat === beat && was.done === done && was.step === step ? was : { beat, done, step, by: false }; }); });
  useEffect(() => { if (still()) { setAt({ beat: 5, done: 4, step: 99, by: false }); fill(1); } }, []);

  const show = (q: number) => {
    if (still()) { calmQ.current = q; scene.current?.go(q); fill(q); setAt({ beat: beatAt(q), done: doneAt(q), step: 99, by: false }); return; }
    const el = pin.current!, box = el.getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + box.top + q * (box.height - innerHeight), behavior: "smooth" });
  };

  const { beat, done, step, by } = at, px = (w: number, h: number) => `${w} × ${h}`;
  const last = facts ? facts.pressed.length - 1 : 0, now = facts?.pressed[Math.min(step, last)];
  const results = facts && [sizeOf(facts.pressed[last]), facts.kind, px(CUT.w, CUT.h), `${facts.pages} pages`];
  const block = (i: number, children: ReactNode) => <div className={`ln-beat ${i === beat ? "is-on" : i < beat ? "is-past" : ""} ${i === 5 ? "is-end" : ""}`}>{children}</div>;
  const job = (i: number, big: ReactNode, line: ReactNode, label: string) => block(i + 1, (
    <>
      <p className="ln-big">{big}</p>
      <div className="ln-sub">
        <h3 className="ld-h3 ln-name">{TOOLS[i].name}</h3>
        <p className="ln-text">{line}</p>
        <Link href={TOOLS[i].path} className="ld-btn is-small">{label}</Link>
      </div>
    </>
  ));

  return (
    <section ref={pin} id="line" className="ld-pin ln" aria-label="Four image tools, one after another">
      <div ref={area} className="ld-stick ln-stick">
        <div ref={host} className={`ln-canvas ${mode === "live" ? "is-ready" : ""}`} aria-hidden />
        {mode === "flat" && <div className={`ln-flat ${done >= 3 ? "is-cut" : ""}`} aria-hidden />}
        <div className={`ld-wrap ln-words ${by ? "is-passing" : ""}`}>
          {block(0, (
            <>
              <h2 className="ln-big is-words">Send a picture{" "}<br />down the line.</h2>
              <p className="ln-text">Four free tools take turns. The numbers are read off real files, made in your browser.</p>
            </>
          ))}
          {job(0, now ? <Size bytes={now} /> : <Turned word="Lighter" />,
            !facts ? "Presses the weight out of a picture." : step < 1 ? <>That is the picture as it came: a JPG, {PICTURE.w} by {PICTURE.h} pixels.</> : <>Down from {sizeOf(facts.pressed[0])}. Still a JPG, still {PICTURE.w} by {PICTURE.h} pixels.</>, "Compress a picture")}
          {job(1, <Turned word={done >= 2 ? facts?.kind ?? "WebP" : "JPG"} />,
            done < 2 || !facts ? "Any format in, the one you need out." : <>The same picture in another kind of file. Now {sizeOf(facts.converted)}.</>, "Convert a picture")}
          {job(2, <Turned word={done >= 3 ? px(CUT.w, CUT.h) : px(PICTURE.w, PICTURE.h)} />,
            done < 3 || !facts ? "Cuts to the exact pixels you ask for." : <>A clean square, and the rest falls off. Now {sizeOf(facts.cropped)}.</>, "Crop a picture")}
          {job(3, <Turned word={done >= 4 ? `${facts?.pages ?? 3} pages` : "1 picture"} />,
            done < 4 || !facts ? "Two more pictures are waiting for it here." : <>Three pictures held together in one PDF of {sizeOf(facts.bound)}.</>, "Make a PDF")}
          {block(5, (
            <>
              <p className="ln-big is-words">One tidy PDF,{" "}<br />nothing uploaded.</p>
              <p className="ln-text">All four tools are free and work on your own device.</p>
              <div className="ln-acts">
                <Link href="/image" className="ld-btn">See all image tools</Link>
                <button type="button" className="ld-btn is-quiet ln-back" onClick={() => show(0)}>Send it back</button>
              </div>
            </>
          ))}
        </div>
        <div className="ld-wrap ln-rail">
          <span className="ln-track" aria-hidden><span ref={track} /></span>
          <ol>
            {TOOLS.map((tool, i) => (
              <li key={tool.path}>
                <button type="button" aria-current={beat === i + 1 ? "step" : undefined} aria-label={`${tool.name}${results ? `: ${results[i]}` : ""}`} onClick={() => (beat === i + 1 && done > i ? scene.current?.thump(i) : show(SEE[i]))}>
                  <span>{["Compress", "Convert", "Crop", "To PDF"][i]}</span>
                  <span className={`ln-result ${results && done > i && (i || step >= last) ? "is-in" : ""}`} aria-hidden>{results?.[i]}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}

/** The line under the names fills up to the end of a name when that job is done. */
function reach(q: number) {
  const marks = [0.06, ...HIT.map((h) => h + 0.02)];
  if (q <= marks[0]) return 0;
  for (let i = 1; i < marks.length; i++) if (q < marks[i]) return (i - 1 + (q - marks[i - 1]) / (marks[i] - marks[i - 1])) / 4;
  return 1;
}
