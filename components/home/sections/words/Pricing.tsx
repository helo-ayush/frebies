"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { DAILY_FREE_CREDITS, formatInr, MONTHLY_PLANS, TOPUP_PACKS } from "@/lib/billing/catalog";
import { describeCredits, dubCost, sttCost, upscaleCost } from "@/lib/billing/prices";
import { CREDITS_LIVE } from "@/lib/site/business";
import { FREE_OFFER } from "@/lib/site/offer";
import { useKept } from "../../objects/kept";
import { freeCount, Opening } from "../../shared";
import type { MiniKind } from "./minis";
import type { PurseHandle } from "./purse";

const many = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : more}`;

/** Three jobs, priced by the same functions the worker charges with. */
interface Job { name: string; short: string; thing: MiniKind; cost(n: number): number; unit(n: number): string; what(n: number): string; note: string }
const JOBS: Job[] = [
  { name: "Upscale a picture", short: "Upscale", thing: "picture", cost: (n) => n * upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 }), unit: (n) => many(n, "picture"), what: (n) => many(n, "quick upscale"), note: "A 1000 by 750 picture, made twice as large. Bigger ones cost more." },
  { name: "Turn speech into text", short: "Transcribe", thing: "bars", cost: (n) => sttCost({ durationSec: 60 * n }), unit: (n) => many(n, "minute"), what: (n) => `${many(n, "minute")} of transcription`, note: "Every minute started counts as one." },
  { name: "Dub a video", short: "Dub", thing: "screen", cost: (n) => dubCost({ durationSec: 60 * n, languages: 1 }), unit: (n) => many(n, "minute"), what: (n) => `${many(n, "minute")} of dubbing`, note: "Into one language." },
];
/** As far as the tower goes before it leaves the room. */
const MOST = 18;
const mostOf = (job: Job) => { let n = 1; while (job.cost(n + 1) <= MOST) n++; return n; };
/** How many of a job fit in this many credits. */
const buys = (job: Job, credits: number) => Math.floor(credits / job.cost(1));
const TOP = TOPUP_PACKS[0];

export function Pricing() {
  const section = useRef<HTMLElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const purse = useRef<PurseHandle | null>(null);
  const [ready, setReady] = useState(false);
  const [pick, setPick] = useState(-1);
  const [count, setCount] = useState(1);
  const [left, setLeft] = useState(DAILY_FREE_CREDITS);
  const [byHand, setByHand] = useState(false);
  const [flat, setFlat] = useState(false);
  const near = useKept(section, 0.7, 1.4);
  const now = useRef({ pick: -1, count: 1, touched: false });

  const choose = useCallback((job: number, n: number, touched: boolean) => {
    const was = now.current; if (was.pick === job && was.count === n && was.touched === touched) return;
    now.current = { pick: job, count: n, touched }; setPick(job); setCount(n); setByHand(touched);
    purse.current?.spend(job, job < 0 ? 0 : JOBS[job].cost(n));
  }, []);

  useEffect(() => {
    if (!near) return;
    const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
    let gone = false, raf = 0, canvas: HTMLCanvasElement | null = null;
    /** The coins fall in as the room comes up the window. A little later the first job takes its two, unless somebody has already picked one. */
    const follow = () => {
      raf = 0; const el = area.current; if (!el) return;
      const box = el.getBoundingClientRect(), H = innerHeight, at = (H * 0.86 - box.top) / (H * 0.6);
      purse.current?.arrive(Math.min(1, Math.max(0, at)));
      if (!now.current.touched) choose(calm || at > 1.2 ? 0 : -1, 1, false);
    };
    const ask = () => { if (!raf) raf = requestAnimationFrame(follow); };
    void (async () => {
      const [{ createPurse }] = await Promise.all([import("./purse"), document.fonts?.ready]);
      if (gone || !area.current || !host.current) return;
      canvas = document.createElement("canvas"); canvas.setAttribute("aria-hidden", "true"); host.current.append(canvas);
      try {
        const made = await createPurse({ canvas, area: area.current, calm, things: JOBS.map((j) => j.thing), onLeft: setLeft, onPick: (i) => choose(i, now.current.pick === i ? now.current.count : 1, true), onReady: () => { if (!gone) { setReady(true); follow(); } } }, () => gone);
        if (gone || !made) { made?.free(); return; } purse.current = made;
        const { pick: p, count: n } = now.current; if (p >= 0) purse.current.spend(p, JOBS[p].cost(n));
      } catch { canvas.remove(); setFlat(true); /* no WebGL: the day is ten plain dots */ }
      follow();
    })();
    window.addEventListener("scroll", ask, { passive: true });
    return () => { gone = true; cancelAnimationFrame(raf); window.removeEventListener("scroll", ask); purse.current?.free(); purse.current = null; canvas?.remove(); setReady(false); };
  }, [near, choose]);

  const job = pick < 0 ? null : JOBS[pick], cost = job ? job.cost(count) : 0, over = Math.max(0, cost - DAILY_FREE_CREDITS), rest = Math.max(0, DAILY_FREE_CREDITS - cost);
  const shown = JOBS[Math.max(0, pick)];

  return (
    <section ref={section} id="pricing" className="ld-wrap ld-gap wd-pricing" aria-label="Pricing">
      <Opening
        title={CREDITS_LIVE ? <>{DAILY_FREE_CREDITS} free credits,{" "}<br />every single day.</> : <>{FREE_OFFER.lines[0]}{" "}<br />{FREE_OFFER.lines[1]}.</>}
        text={<>The {freeCount} free tools never need credits. The AI tools do. {FREE_OFFER.sentence}</>}
      >
        <Link href="/sign-up" className="ld-btn">Create an account</Link>
        <Link href="/pricing" className="ld-btn is-quiet">Every price</Link>
      </Opening>

      <div ref={area} className={`ld-panel wd-room ${ready ? "is-ready" : ""}`}>
        <div ref={host} className="wd-canvas" aria-hidden />
        {flat && (
          <div className="wd-dots" aria-hidden>
            {Array.from({ length: Math.max(DAILY_FREE_CREDITS, cost) }, (_, i) => <i key={i} data-spent={i >= rest && i < DAILY_FREE_CREDITS} data-over={i >= DAILY_FREE_CREDITS} />)}
          </div>
        )}
        <div className="wd-left" aria-hidden>
          <strong>{ready ? left : rest}</strong>
          <span>{job ? <>{rest === 1 ? "credit" : "credits"} left{" "}<br />for today</> : <>free credits{" "}<br />today</>}</span>
        </div>
        <div className="wd-tells" aria-live={byHand ? "polite" : "off"}>
          {job ? (
            <>
              <p>{job.what(count)} {count === 1 ? "takes" : "take"} {describeCredits(cost)}.</p>
              <p className="wd-small">{over ? `That is ${over} more than a day gives. ${describeCredits(TOP.credits)} cost ${formatInr(TOP.pricePaise)}.` : job.note}</p>
            </>
          ) : (
            <p>What does a day buy?</p>
          )}
        </div>
        <div className="wd-ask">
          <fieldset className="wd-jobs">
            <legend className="sr-only">Pick a job to see how many credits it takes</legend>
            {JOBS.map((j, i) => (
              <label key={j.name} className={pick === i ? "is-on" : ""}>
                <input type="radio" name="wd-job" checked={pick === i} onChange={() => choose(i, 1, true)} />
                <span className="wd-long">{j.name}</span><span className="wd-short">{j.short}</span>
              </label>
            ))}
          </fieldset>
          <div className="wd-count" role="group" aria-label="How much">
            <button type="button" aria-label="Less" disabled={!job || count <= 1} onClick={() => job && choose(pick, count - 1, true)}><svg aria-hidden width="14" height="14" viewBox="0 0 14 14"><path d="M1.5 7h11" /></svg></button>
            <span>{shown.unit(count)}</span>
            <button type="button" aria-label="More" disabled={!!job && count >= mostOf(job)} onClick={() => choose(Math.max(0, pick), pick < 0 ? 1 : count + 1, true)}><svg aria-hidden width="14" height="14" viewBox="0 0 14 14"><path d="M1.5 7h11M7 1.5v11" /></svg></button>
          </div>
        </div>
      </div>

      <div className="wd-prices">
        <div className="wd-card is-free">
          <h3 className="ld-h3">Free tools</h3>
          <p className="wd-price">{formatInr(0)}</p>
          <p>{freeCount} tools for images, PDFs and audio. No account, no credits, no daily limit.</p>
          <Link href="/dashboard" className="ld-btn is-quiet is-small">Open the tools</Link>
        </div>
        <div className="wd-card">
          <h3 className="ld-h3">{MONTHLY_PLANS[0].days}-day passes</h3>
          <p>Paid once. Nothing renews by itself.</p>
          <ul>
            {MONTHLY_PLANS.map((p) => (
              <li key={p.id}><span className="wd-name">{p.name}</span><span className="wd-gets">{many(p.credits, "credit")}<small>{shown.what(buys(shown, p.credits))}</small></span><span className="wd-price">{formatInr(p.pricePaise)}</span></li>
            ))}
          </ul>
        </div>
        <div className="wd-card">
          <h3 className="ld-h3">Top-ups</h3>
          <p>For the odd big job. They never expire.</p>
          <ul>
            {TOPUP_PACKS.map((p) => (
              <li key={p.id}><span className="wd-gets">{many(p.credits, "credit")}<small>{shown.what(buys(shown, p.credits))}</small></span><span className="wd-price">{formatInr(p.pricePaise)}</span></li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  );
}
