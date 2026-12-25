"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useKept } from "../../objects/kept";
import { useNear } from "../../scroll";
import type { InlineHandle, Slot } from "./inline";
import type { MiniKind } from "./minis";

/** The sentence, word for word. A thing in braces stands right after the word before it. */
const SAY = `An online toolbox for everyday files: edit, merge and split PDFs,{pages} convert, compress and resize images,{picture} and trim or convert audio,{bars} free and in your browser. Paid AI tools{coin} add image upscaling, vocal removal, text to speech, speech to text and video dubbing.{screen}`;
const WORDS = SAY.split(" ").map((part) => { const [, word, thing] = /^([^{]+)(?:\{(\w+)\})?$/.exec(part)!; return { word, thing: thing as MiniKind | undefined }; });
const THINGS = WORDS.flatMap((w, i) => (w.thing ? [{ kind: w.thing, at: i }] : []));

/** Unread words are grey but still easy to read (4.6 to 1), read ones are ink. */
const FROM = [117, 114, 120], TO = [15, 14, 17];
const shade = (t: number) => `rgb(${FROM.map((f, i) => Math.round(f + (TO[i] - f) * t)).join(" ")})`;

export function About() {
  const section = useRef<HTMLElement>(null);
  const text = useRef<HTMLParagraphElement>(null);
  const words = useRef<(HTMLSpanElement | null)[]>([]);
  const slots = useRef<Partial<Record<MiniKind, HTMLSpanElement | null>>>({});
  const things = useRef<InlineHandle | null>(null);
  const levels = useRef<number[]>([]);
  const [ready, setReady] = useState(false);
  const near = useNear(section, 0.8), kept = useKept(section, 0.8, 1.4);

  /** How dark each word is depends only on where the text stands in the window, so scrolling back undoes it. */
  const read = useCallback(() => {
    const el = text.current; if (!el) return;
    const still = matchMedia("(prefers-reduced-motion: reduce)").matches, box = el.getBoundingClientRect(), H = innerHeight;
    const start = H * 0.74, end = H * 0.5 - box.height, at = Math.min(1, Math.max(0, (start - box.top) / (start - end))) * (WORDS.length + 5);
    words.current.forEach((w, i) => {
      const t = still ? 1 : Math.round(Math.min(1, Math.max(0, (at - i) / 5)) * 16) / 16;
      if (!w || levels.current[i] === t) return;
      levels.current[i] = t; w.style.color = shade(t);
    });
    THINGS.forEach((t, i) => { const level = levels.current[t.at] ?? 1, slot = slots.current[t.kind]; things.current?.colour(i, level); if (slot) slot.dataset.read = String(level >= 0.5); });
  }, []);

  useEffect(() => {
    if (!near) return;
    let raf = 0;
    const ask = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; read(); }); };
    read(); window.addEventListener("scroll", ask, { passive: true }); window.addEventListener("resize", ask);
    return () => { cancelAnimationFrame(raf); window.removeEventListener("scroll", ask); window.removeEventListener("resize", ask); };
  }, [near, read]);

  useEffect(() => {
    if (!kept) return;
    let gone = false; const made: HTMLCanvasElement[] = [];
    void (async () => {
      const [{ createInline }] = await Promise.all([import("./inline"), document.fonts?.ready]);
      if (gone || !text.current) return;
      const list: Slot[] = THINGS.flatMap(({ kind }) => { const el = slots.current[kind]; if (!el) return []; const canvas = document.createElement("canvas"); el.append(canvas); made.push(canvas); return [{ kind, el, canvas }]; });
      try {
        things.current = createInline(list, text.current, matchMedia("(prefers-reduced-motion: reduce)").matches, () => { if (!gone) { setReady(true); read(); } });
      } catch { made.forEach((c) => c.remove()); /* no WebGL: the small pictures stay */ }
    })();
    return () => { gone = true; things.current?.free(); things.current = null; made.forEach((c) => c.remove()); setReady(false); };
  }, [kept, read]);

  const spoken: ReactNode[] = WORDS.map(({ word, thing }, i) => {
    const span = <span key={i} ref={(el) => { words.current[i] = el; }}>{word}</span>;
    const with_ = thing ? <span key={i} className="wd-pair">{span}<span aria-hidden className="wd-obj" data-kind={thing} ref={(el) => { slots.current[thing] = el; }} /></span> : span;
    return i ? [" ", with_] : with_;
  });

  return (
    <section ref={section} id="about" aria-label="About frebies" className="ld-wrap wd-about">
      <h2 className="wd-say is-title">What frebies is</h2>
      <p ref={text} className={`wd-say ${ready ? "is-ready" : ""}`}>{spoken}</p>
      <div className="wd-two">
        <div>
          <h2 className="wd-h">Signing in with Google</h2>
          <p>
            Free tools need no account. If you sign in with Google, frebies receives only your name, email address and
            profile picture, to create your account, keep your credits and show your recent results. Nothing else from your
            Google account is read or shared. See the <Link href="/privacy#google">Privacy Policy</Link>.
          </p>
        </div>
        <div>
          <h2 className="wd-h">What it is not for</h2>
          <p>
            frebies does not create images of people. Using any tool to make, edit or share sexual or intimate images of a
            real person without their consent, or any sexual content involving minors, is forbidden and gets the account
            closed. See the <Link href="/terms">Terms of Service</Link>.
          </p>
        </div>
      </div>
    </section>
  );
}
