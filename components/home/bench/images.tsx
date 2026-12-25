"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { creditLabel } from "@/lib/registry/tools";
import { blobOf, useKept } from "../objects/kept";
import { Opening, sizeOf, toolAt, useJob } from "../shared";
import type { Bench, Card } from "./bench";
import { Figure } from "./figure";
import { Press, writesWebp, type Format } from "./press";
import "./c.css";

/** Our own clay pictures: one goes on the scale, the receipts are on their pages. */
const PICTURE = { fit: "/showcase/fruit.jpg", pdf: "/showcase/receipts.jpg" };
const LIMITS = [20, 50, 100];
const JOBS: { card: Exclude<Card, "fit">; path: string; title: string; text: string }[] = [
  { card: "convert", path: "/image/convert", title: "An iPhone photo that will not open", text: "Turn the HEIC into a JPG." },
  { card: "sign", path: "/document/edit-pdf", title: "A form that needs your name", text: "Sign it and send it back." },
  { card: "pdf", path: "/image/to-pdf", title: "Receipts in one PDF", text: "Every photo gets a page." },
  { card: "note", path: "/audio/speech-to-text", title: "A voice note you would rather read", text: "Get it back as text." },
];

export function Images() {
  const { file, kind } = useJob();
  const section = useRef<HTMLElement>(null), grid = useRef<HTMLDivElement>(null), host = useRef<HTMLDivElement>(null), els = useRef<Partial<Record<Card, HTMLElement>>>({});
  const bench = useRef<Bench | null>(null), press = useRef<Press | null>(null), run = useRef(0);
  const near = useKept(section);
  const [pick, setPick] = useState(-1);
  const [first, setFirst] = useState(0);
  const [size, setSize] = useState(0);
  const [state, setState] = useState<"rest" | "busy" | "fits" | "not">("rest");
  const [ready, setReady] = useState(false);
  const [plain, setPlain] = useState(false);
  const order = useRef(0), picked = useRef(-1), type = useRef<Format>("image/jpeg");
  /** What is on the scale: the file as it came, its weight now, and the setting that got it there. */
  const kept = useRef({ blob: null as Blob | null, mine: null as File | null, first: 0, now: 0, quality: null as number | null, sleeves: null as number[] | null });

  /* A real search: encode, weigh, try again, until the biggest one that still fits is found. */
  const fit = useCallback(async (index: number) => {
    const id = ++run.current, p = press.current, b = bench.current, k = kept.current;
    picked.current = index;
    setPick(index);
    if (!p || !k.blob) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches, rest = (ms: number) => new Promise((ok) => setTimeout(ok, calm ? 0 : ms));
    const weigh = (bytes: number) => { k.now = bytes; setSize(bytes); b?.bytes(bytes); };
    k.quality = null;
    setState("busy");
    b?.weight(index);
    await rest(480);
    const limit = LIMITS[index] * 1000;
    let low = 0.01, high = 0.92, best: { q: number; bytes: number } | null = null;
    for (let i = 0; i < 8; i++) {
      if (run.current !== id) return;
      const q = i === 0 ? 0.6 : (low + high) / 2;
      const made = await p.make({ type: type.current, quality: q });
      if (run.current !== id) return;
      weigh(made.blob.size);
      if (made.blob.size <= limit) { if (!best || made.blob.size > best.bytes) best = { q, bytes: made.blob.size }; low = q; } else high = q;
      await rest(120);
    }
    if (run.current !== id) return;
    const made = await p.make({ type: type.current, quality: best?.q ?? 0.01, view: true });
    if (run.current !== id) { made.view?.close(); return; }
    weigh(made.blob.size);
    k.quality = best?.q ?? 0.01;
    if (made.view && b) b.picture(made.view, k.first); else made.view?.close();
    setState(best || made.blob.size <= limit ? "fits" : "not");
  }, []);

  /* Built just before it comes into view, freed when it is far away, and brought back just as it was left. */
  useEffect(() => {
    if (!near) return;
    let gone = false, stop = () => {};
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches, k = kept.current;
    const begin = async () => {
      const p = (press.current = new Press());
      const image = (blob: Blob) => createImageBitmap(blob);
      const [{ Bench: Make }, blob, receipts] = await Promise.all([import("./bench"), k.blob ?? blobOf(PICTURE.fit), blobOf(PICTURE.pdf).then(image)]);
      const drop = (...views: ImageBitmap[]) => views.forEach((x) => x.close());
      if (gone) { drop(receipts); return; }
      const again = k.blob !== null, opened = await p.open(blob).catch(() => null);
      if (gone || !opened) { drop(receipts); opened?.view.close(); return; }
      if (!again) { k.blob = blob; k.first = k.now = blob.size; setFirst(blob.size); setSize(blob.size); }
      await document.fonts?.ready;
      if (gone) { drop(receipts, opened.view); return; }
      let b: Bench | null = null;
      try {
        b = new Make(grid.current!, host.current!, els.current as Record<Card, HTMLElement>, calm);
        bench.current = b;
        if (!(await b.build({ fit: opened.view, pdf: receipts }, again))) return;
      } catch { b?.dispose(); b = bench.current = null; if (gone) return; setPlain(true); /* No 3D here: plain pictures, and the words, sizes and links still work. */ }
      if (gone) return;
      if (again && b && k.quality !== null) { const shown = await p.make({ type: type.current, quality: k.quality, view: true }); if (gone) { shown.view?.close(); return; } if (shown.view) b.picture(shown.view, k.first); }
      if (b) { b.first(k.first); b.bytes(k.now); if (picked.current >= 0) b.weight(picked.current); if (k.sleeves) b.sizes(k.sleeves); b.open(again); }
      setReady(true);
      // Left in the middle of a search: start that one over.
      if (picked.current >= 0 && k.quality === null) void fit(picked.current);
      // The three sleeves: this picture as each of the formats, weighed for real.
      while (!k.sleeves) {
        const of = k.blob!, sizes: number[] = [];
        for (const [kind, quality] of [["image/png", 1], ["image/jpeg", 0.85], ["image/webp", 0.8]] as [Format, number][]) { sizes.push(of.type === kind ? of.size : kind === "image/webp" && !writesWebp() ? -1 : (await p.make({ type: kind, quality })).blob.size); if (gone) return; }
        if (of === k.blob) { k.sleeves = sizes; b?.sizes(sizes); }
      }
      const watch = new IntersectionObserver(([x]) => { if (x.isIntersecting && picked.current < 0) { watch.disconnect(); window.setTimeout(() => { if (!gone && picked.current < 0) void fit(2); }, calm ? 0 : 900); } }, { threshold: 0.55 });
      watch.observe(els.current.fit!);
      stop = () => watch.disconnect();
    };
    void begin().catch(() => undefined);
    return () => { gone = true; run.current += 1; stop(); bench.current?.dispose(); bench.current = null; press.current?.close(); press.current = null; setReady(false); };
  }, [near, fit]);

  /* The visitor's own picture takes the sample's place here too, and gives it back when it is cleared. */
  useEffect(() => {
    const k = kept.current, p = press.current, mine = file && kind === "image" ? file : null;
    if (!ready || !p) return;
    const id = ++order.current;
    if (mine === k.mine) return;
    run.current += 1;
    const bring = async () => {
      const blob = mine ?? await blobOf(PICTURE.fit), opened = await p.open(blob);
      if (press.current !== p || order.current !== id) { opened.view.close(); return; }
      k.mine = mine;
      type.current = blob.type === "image/jpeg" || !writesWebp() ? "image/jpeg" : "image/webp";
      k.blob = blob; k.first = k.now = blob.size; k.quality = null;
      setFirst(blob.size);
      setSize(blob.size);
      setState("rest");
      const b = bench.current;
      if (b) { b.picture(opened.view, blob.size); b.bytes(blob.size); } else opened.view.close();
      void fit(picked.current < 0 ? 2 : picked.current);
    };
    // A picture this browser cannot open: what was on the scale stays there.
    bring().catch(() => { if (press.current === p && picked.current >= 0) void fit(picked.current); });
  }, [file, kind, ready, fit]);

  const [n, u] = size ? sizeOf(size).split(" ") : ["", ""];
  const say = state === "fits" ? `It fits. The original is ${sizeOf(first)}.` : state === "not" ? `As small as it goes at this width. The original is ${sizeOf(first)}.` : state === "busy" ? "Squeezing until it fits" : first ? "Pick a limit to put on the other side" : " ";
  // eslint-disable-next-line @next/next/no-img-element
  const art = (card: Card) => (!plain ? null : card === "sign" || card === "note" ? <Drawn card={card} /> : <img className="ldc-plain" src={card === "convert" ? "/showcase/lake.jpg" : PICTURE[card]} alt="" />);
  return (
    <section ref={section} id="jobs" className="ld-wrap ldc-images" aria-label="Everyday jobs">
      <Opening title={<>Small jobs that turn up<br className="lda-wide" /> on an ordinary day.</>} text="A form that only takes small files. A phone photo nobody else can open. A pocket full of receipts." />
      <div ref={grid} className={`ldc-bento ${ready ? "is-ready" : ""}`}>
        <div ref={host} className="ldc-bench" aria-hidden />
        <div className="ld-card ldc-fit">
          <div ref={(el) => { if (el) els.current.fit = el; }} className="ldc-view" aria-hidden onClick={(e) => { const hit = bench.current?.press(e.clientX, e.clientY) ?? -1; if (hit >= 0) void fit(hit); }}>{art("fit")}</div>
          <div className="ldc-weigh">
            <Figure n={n} unit={u ?? ""} />
            <p className="ldc-words" role="status">{say}</p>
          </div>
          <div className="ldc-fit-foot">
            <div>
              <h3 className="ld-h3">Make it fit a limit</h3>
              <p>Some forms only take small files. Pick the limit and the picture is squeezed until it fits.</p>
              <Link href="/image/compress" className="ldc-go">Open Compress</Link>
            </div>
            <div className="ldc-limits" role="group" aria-label="Size limit">
              {LIMITS.map((limit, i) => <button key={limit} type="button" aria-pressed={pick === i} onClick={() => void fit(i)}>{limit} KB</button>)}
            </div>
          </div>
        </div>
        {JOBS.map(({ card, path, title, text }) => (
          <SmallCard key={card} path={path} title={title} text={text}><div ref={(el) => { if (el) els.current[card] = el; }} className="ldc-view" aria-hidden>{art(card)}</div></SmallCard>
        ))}
      </div>
    </section>
  );
}

/** Without 3D: the same form and the same note, flat. */
function Drawn({ card }: { card: "sign" | "note" }) {
  const box = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let gone = false, made: HTMLCanvasElement | null = null;
    void import("./everyday").then(({ formPictures, notePicture }) => {
      const el = box.current; if (gone || !el) return;
      const font = getComputedStyle(el).getPropertyValue("--font-host") || "sans-serif";
      made = card === "sign" ? formPictures(font)[0] : notePicture(font).canvas; el.append(made);
    });
    return () => { gone = true; made?.remove(); };
  }, [card]);
  return <span ref={box} className={`ldc-plain is-${card}`} />;
}

function SmallCard({ path, title, text, children }: { path: string; title: string; text: string; children: ReactNode }) {
  return (
    <Link href={path} className="ld-card ldc-small">
      {children}
      <span className="ldc-small-foot">
        <span className="ld-h3">{title}</span>
        <span className="im-under"><span>{text}</span><span>{creditLabel(toolAt(path), true)}</span></span>
      </span>
    </Link>
  );
}
