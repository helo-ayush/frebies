"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as Press, type ReactNode } from "react";
import { JobCard, Opening, sizeOf, toolAt, useJob } from "../../shared";
import { useKept } from "../../objects/kept";
import type { BentoHandle, CardKind, CardSpec } from "./bento";
import { BILL, DOCS, PANELS, SCAN_TALL, SCAN_WIDE } from "./plan";
import "./pg.css";

/** Every piece of text on the invoice. `line` says which line of the paper it sits on. */
interface Field { line: number; label: string; text: string; side?: "right"; look?: string }
const FIELDS: Field[] = [
  { line: 0, label: "Title", text: "Invoice", look: "is-title" },
  { line: 1, label: "Who it is for", text: "For Asha Rao, 14 Lake Road" },
  { line: 2, label: "First item", text: "Oak table, restored" }, { line: 2, label: "First price", text: "240.00", side: "right" },
  { line: 3, label: "Second item", text: "Two chairs" }, { line: 3, label: "Second price", text: "160.00", side: "right" },
  { line: 4, label: "Third item", text: "Delivery" }, { line: 4, label: "Third price", text: "20.00", side: "right" },
  { line: 5, label: "Total label", text: "Total", look: "is-total" }, { line: 5, label: "Total", text: "420.00", side: "right", look: "is-total" },
  { line: 6, label: "Last line", text: "Please pay by 30 April. Thank you." },
];
const AS_IT_CAME = FIELDS.map((f) => f.text);
const EVERY_TWO = Array.from({ length: PANELS - 1 }, (_, i) => i % 2 === 1);
const WHOLE = EVERY_TWO.map(() => false);

const QUIET = { floor: "#f4f3f1", shade: "#6d6052", pitch: 0.13 };
const LAYOUT: Record<CardKind, (phone: boolean) => Omit<CardSpec, "canvas" | "area" | "kind" | "skin">> = {
  bill: (phone) => ({ top: phone ? 22 : 14, base: phone ? 98 : 96, tall: 3.98, across: phone ? 3.8 : 3.74, floor: "#fbe2a6", shade: "#a8741a", pitch: 0.13 }),
  tray: (phone) => ({ top: phone ? 14 : 26, base: phone ? 92 : 84, tall: 2.0, across: phone ? 7.6 : 7.5, ...QUIET, pitch: 0.2 }),
  print: (phone) => ({ top: phone ? 14 : 24, base: phone ? 90 : 96, tall: 2.42, across: 2.4, ...QUIET }),
  strip: () => ({ top: 26, base: 94, tall: 2.05, across: 5.45, ...QUIET, pitch: 0.2 }),
  scan: (phone) => (phone ? { top: 24, base: 236, tall: 4.1, across: 3.5, floor: "#2a1c0b", shade: "#000000", pitch: 0, flat: true } : { top: 20, base: 20, left: 142, tall: 2.68, across: 8.2, floor: "#2a1c0b", shade: "#000000", pitch: 0, flat: true }),
};
const pages = (a: number, b: number) => (a === b ? `${a}` : `${a}\u2013${b}`);
const list = (parts: string[]) => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`);

export function PagesCards() {
  const job = useJob();
  const section = useRef<HTMLElement>(null), areas = useRef<Partial<Record<CardKind, HTMLDivElement | null>>>({}), bento = useRef<BentoHandle | null>(null);
  const near = useKept(section, 1.2, 1.6);
  const [phone, setPhone] = useState<boolean | null>(null);
  const [ready, setReady] = useState(false), [flat, setFlat] = useState(false);

  const [words, setWords] = useState(AS_IT_CAME);
  const [order, setOrder] = useState([0, 1, 2]);
  const [cuts, setCuts] = useState<boolean[]>(() => WHOLE.map((_, i) => i === 1));
  const [folds, setFolds] = useState<{ x: number[]; top: number; h: number } | null>(null);
  const [turned, setTurned] = useState(false), [weight, setWeight] = useState(0);
  const [copied, setCopied] = useState<"" | "yes" | "no">("");
  const bill = useRef<HTMLDivElement>(null), script = useRef<HTMLDivElement>(null), lamp = useRef<HTMLDivElement>(null), slider = useRef<HTMLInputElement>(null);
  const read = useRef(0), touched = useRef(false), cutsNow = useRef(cuts); cutsNow.current = cuts;
  const [share, setShare] = useState(0);

  useEffect(() => { const q = matchMedia("(max-width: 860px)"), on = () => setPhone(q.matches); on(); q.addEventListener("change", on); return () => q.removeEventListener("change", on); }, []);

  const slide = (at: number, soft = false) => { bento.current?.slide(at, soft); if (slider.current) slider.current.value = String(Math.round(at * 100)); };

  useEffect(() => {
    if (!near || phone === null) return;
    let gone = false; const made: HTMLCanvasElement[] = [], calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    void (async () => {
      const [{ createBento, drawPage, PAGE }, picture] = await Promise.all([import("./bento"), fetch("/showcase/ai-upscale.jpg").then((r) => r.blob()).then((b) => createImageBitmap(b)).catch(() => null), document.fonts.ready]);
      if (gone) return;
      // The page is really saved as a JPG here, so its size is the size of a real file.
      const page = drawPage(picture); picture?.close();
      const file = await new Promise<Blob | null>((done) => page.toBlob(done, "image/jpeg", 0.9)), jpg = file ? await createImageBitmap(file, { resizeWidth: PAGE.w / 2, resizeHeight: PAGE.h / 2, resizeQuality: "high" }).catch(() => null) : null;
      if (gone) return; setWeight(file?.size ?? 0);
      const specs = (["bill", "tray", "print", "strip", "scan"] as CardKind[]).flatMap((kind): CardSpec[] => {
        const area = areas.current[kind]; if (!area) return []; const canvas = document.createElement("canvas"); canvas.setAttribute("aria-hidden", "true"); canvas.className = "pg-canvas"; area.prepend(canvas); made.push(canvas);
        return [{ kind, canvas, area, skin: kind === "bill" ? bill.current : kind === "scan" ? script.current : null, ...LAYOUT[kind](phone) }];
      });
      const built = await createBento(specs, page, jpg ?? page, calm, phone, {
        onOrder: setOrder, onTurn: setTurned,
        onSlide: (at) => { read.current = at; script.current?.style.setProperty("--at", `${(at * 100).toFixed(2)}%`); setShare(Math.round(at * 100)); },
        onLamp: (x, top, h) => { const el = lamp.current; if (el) { el.style.transform = `translate(${x.toFixed(1)}px, ${top.toFixed(1)}px)`; el.style.height = `${h.toFixed(1)}px`; } },
        onFolds: (x, top, h) => setFolds({ x, top, h }), onReady: () => { if (!gone) setReady(true); },
      });
      if (gone) { built.free(); return; }
      bento.current = built; built.cut(cutsNow.current); slide(calm ? 0.55 : read.current || 0.1);
    })().catch(() => { made.forEach((c) => c.remove()); if (!gone) setFlat(true); }); // no WebGL here: the same cards, on flat paper
    return () => { gone = true; bento.current?.free(); bento.current = null; made.forEach((c) => c.remove()); setReady(false); setFolds(null); setOrder([0, 1, 2]); setTurned(false); }; // built again, they lie as they did at first
  }, [near, phone]);

  // Until somebody takes the lamp, scrolling past moves it.
  useEffect(() => {
    if (!ready || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const follow = () => { const r = areas.current.scan?.getBoundingClientRect(); if (r && !touched.current && r.top < innerHeight && r.bottom > 0) slide(Math.max(0.06, Math.min(0.62, (innerHeight - r.top) / (innerHeight + r.height * 0.4) * 0.9 - 0.12))); };
    follow(); window.addEventListener("scroll", follow, { passive: true }); return () => window.removeEventListener("scroll", follow);
  }, [ready]);

  /* ---------- Hands ---------- */
  const type = (i: number, text: string) => { setWords((w) => w.map((v, k) => (k === i ? text : v))); bento.current?.tap(); };
  const cut = (next: boolean[]) => { setCuts(next); bento.current?.cut(next); };
  const grab = useRef<{ id: number; x: number; at: number; wide: number } | null>(null);
  const take = (e: Press<HTMLDivElement>) => { if (e.button) return; touched.current = true; const w = script.current!.getBoundingClientRect().width; grab.current = { id: e.pointerId, x: e.clientX, at: read.current, wide: w }; e.currentTarget.setPointerCapture(e.pointerId); bento.current?.hold(true); };
  const pull = (e: Press<HTMLDivElement>) => { const g = grab.current; if (g && g.id === e.pointerId) slide(Math.max(0, Math.min(1, g.at + (e.clientX - g.x) / g.wide))); };
  const letGo = () => { grab.current = null; bento.current?.hold(false); };
  const plan = phone ? SCAN_TALL : SCAN_WIDE, count = plan.lines.join(" ").split(" ").length;
  const copy = async () => {
    touched.current = true; slide(1, true);
    try { await navigator.clipboard.writeText(SCAN_WIDE.lines.join("\n")); setCopied("yes"); } catch { setCopied("no"); }
    window.setTimeout(() => setCopied(""), 4000);
  };

  /* ---------- What each one says about itself ---------- */
  const changed = words.filter((w, i) => w !== AS_IT_CAME[i]).length;
  let at = 1; const orderLine = `${order.map((d, i) => { const a = at, b = at + DOCS[d].pages - 1; at = b + 1; return `${i ? "" : a === b ? "Page " : "Pages "}${a === b ? a : `${a} to ${b}`} ${i ? "" : a === b ? "is " : "are "}the ${DOCS[d].name}`; }).join(", ")}.`;
  const pieces: string[] = []; let from = 1; for (let i = 0; i < PANELS; i++) if (i === PANELS - 1 || cuts[i]) { pieces.push(pages(from, i + 1)); from = i + 2; }
  const evenly = cuts.every((c, i) => c === EVERY_TWO[i]);

  const hold = (kind: CardKind) => (el: HTMLDivElement | null) => { areas.current[kind] = el; };
  const foot = (path: string, line: ReactNode, button?: ReactNode) => (
    <div className="pg-foot"><div><h3 className="ld-h3"><Link href={path}>{toolAt(path).name}</Link></h3><p aria-live="polite">{line}</p></div>{button}</div>
  );
  const quiet = (label: string, act: () => void) => <button type="button" className="ld-btn is-quiet is-small" onClick={act}>{label}</button>;

  return (
    <section ref={section} id="pdf-tools" className="ld-wrap ld-gap pg-cards" aria-label="PDF tools">
      <Opening title={<>Change a PDF without<br className="pg-wide" /> sending it anywhere.</>} text="Type on it, put pages in order, cut it up, save it as a picture or read a scan. All five tools are free and run on your device.">
        <Link href="/document/edit-pdf" className="ld-btn">Edit a PDF</Link>
        <button type="button" className="ld-btn is-quiet" onClick={job.choose}>Choose a PDF</button>
      </Opening>
      {job.kind === "pdf" ? <JobCard className="pg-job" /> : null}

      <div className={`pg-bento ${ready ? "is-ready" : ""} ${flat ? "is-flat" : ""}`}>
        <div ref={hold("tray")} className="pg-card is-tray">
          {flat ? <div className="pg-tiles" aria-hidden>{order.flatMap((d) => Array.from({ length: DOCS[d].pages }, () => d)).map((d, i) => <span key={i} className={`is-${d}`}>{i + 1}</span>)}</div> : null}
          {foot("/document/merge-pdf", orderLine, quiet("Change order", () => (flat ? setOrder(([a, b, c]) => [b, c, a]) : bento.current?.nextOrder())))}
        </div>

        <div ref={hold("bill")} className="pg-card is-bill">
          <div ref={bill} className="pg-bill" style={{ width: BILL.w, height: BILL.h }}>
            {FIELDS.map((f, i) => (
              <input key={f.label} aria-label={`Invoice: ${f.label.toLowerCase()}`} className={`${f.side ? "is-right" : ""} ${f.look ?? ""}`} style={{ top: BILL.lines[f.line] }} value={words[i]} spellCheck={false} autoComplete="off" maxLength={34}
                onChange={(e) => type(i, e.target.value)} onFocus={() => bento.current?.pick(f.line)} onBlur={() => bento.current?.pick(-1)} />
            ))}
          </div>
          {foot("/document/edit-pdf", changed ? `${changed} ${changed === 1 ? "change" : "changes"} so far.` : "Click a line and type.", changed ? quiet("Put it back", () => setWords(AS_IT_CAME)) : undefined)}
        </div>

        <div ref={hold("print")} className="pg-card is-print">
          {flat ? <div className="pg-tiles" aria-hidden><span className={`is-page ${turned ? "is-jpg" : ""}`}>The view from Capri</span></div> : null}
          {foot("/document/pdf-to-jpg", turned && weight ? `A JPG, 1240 by 1754 pixels, ${sizeOf(weight)}.` : "Any page, as a picture.", quiet(turned ? "Flip back" : "Flip it", () => (flat ? setTurned((t) => !t) : bento.current?.flip())))}
        </div>

        <div ref={hold("strip")} className="pg-card is-strip">
          {flat ? <div className="pg-tiles" aria-hidden>{Array.from({ length: PANELS }, (_, i) => <span key={i} className={cuts[i] ? "is-cut" : ""}>{i + 1}</span>)}</div> : null}
          {folds ? (
            <div className="pg-folds" role="group" aria-label="Cut between pages">
              {folds.x.map((x, i) => <button key={i} type="button" aria-pressed={cuts[i]} aria-label={`Cut after page ${i + 1}`} style={{ left: x, top: folds.top, height: folds.h }} onPointerEnter={(e) => { if (e.pointerType === "mouse") bento.current?.hint(i); }} onPointerLeave={() => bento.current?.hint(-1)} onFocus={() => bento.current?.hint(i)} onBlur={() => bento.current?.hint(-1)} onClick={() => cut(cuts.map((c, k) => (k === i ? !c : c)))} />)}
            </div>
          ) : null}
          {foot("/document/split-pdf", pieces.length === 1 ? "One file. Click a fold to cut it." : `${pieces.length} files: ${list(pieces)}.`, quiet(evenly ? "One piece" : "Every 2 pages", () => cut(evenly ? WHOLE : EVERY_TWO)))}
        </div>

        <div ref={hold("scan")} className="pg-card is-scan">
          <div ref={script} className="pg-script" style={{ width: plan.w, height: plan.h, ["--size" as string]: `${plan.size}px` } as CSSProperties}>
            {plan.lines.map((l, i) => <p key={l} style={{ left: plan.left, top: plan.first + i * plan.step }}>{l}</p>)}
          </div>
          <div ref={lamp} className="pg-lamp" aria-hidden onPointerDown={take} onPointerMove={pull} onPointerUp={letGo} onPointerCancel={letGo} />
          <div className="pg-say">
            <h3 className="ld-h3"><Link href="/document/ocr">{toolAt("/document/ocr").name}</Link></h3>
            <p className="pg-big">{flat ? "Words out of a picture." : "Slide the light over the scan."}</p>
            <p>{flat || share > 98 ? `All ${count} words are text now. Select them, or copy them.` : "What it has passed is real text you can select."}</p>
            <label className="pg-rail"><span className="sr-only">Move the light</span><input ref={slider} type="range" min={0} max={100} defaultValue={10} aria-valuetext={`${share} percent read`} onChange={(e) => { touched.current = true; bento.current?.slide(Number(e.target.value) / 100); }} onKeyDown={(e: KeyboardEvent) => { if (e.key.startsWith("Arrow")) touched.current = true; }} /></label>
            <button type="button" className="ld-btn is-small" onClick={() => void copy()}>{copied === "yes" ? "Copied" : copied === "no" ? "Could not copy" : "Copy the text"}</button>
          </div>
        </div>
      </div>
    </section>
  );
}
