"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";
import { Roll } from "@/components/ui/Roll";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS } from "@/lib/billing/catalog";
import { dubCost, sttCost, ttsCost, upscaleCost, vocalCost } from "@/lib/billing/prices";
import "./billing.css";

type Job = {
  path: string;
  name: string;
  min: number;
  max: number;
  step: number;
  start: number;
  /** "10 minutes of audio". */
  amount: (n: number) => string;
  /** The same functions the servers charge with (lib/billing/prices.ts). */
  cost: (n: number, languages: number) => number;
};

const many = (n: number, one: string, more: string) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : more}`;

const JOBS: Job[] = [
  {
    path: "/video/dubbing",
    name: "Dub a video",
    min: 1,
    max: 30,
    step: 1,
    start: 3,
    amount: (n) => many(n, "minute", "minutes"),
    cost: (n, languages) => dubCost({ durationSec: n * 60, languages }),
  },
  {
    path: "/audio/text-to-speech",
    name: "Voice a script",
    min: 500,
    max: 10_000,
    step: 500,
    start: 2_000,
    amount: (n) => many(n, "character", "characters"),
    cost: (n) => ttsCost({ characters: n, customVoice: false }),
  },
  {
    path: "/audio/speech-to-text",
    name: "Transcribe audio",
    min: 1,
    max: 30,
    step: 1,
    start: 5,
    amount: (n) => many(n, "minute", "minutes"),
    cost: (n) => sttCost({ durationSec: n * 60 }),
  },
  {
    path: "/audio/vocal-remover",
    name: "Split a song",
    min: 1,
    max: 30,
    step: 1,
    start: 4,
    amount: (n) => many(n, "minute", "minutes"),
    cost: (n) => vocalCost({ durationSec: n * 60 }),
  },
  {
    path: "/image/upscaler",
    name: "Upscale photos",
    min: 1,
    max: 50,
    step: 1,
    start: 5,
    amount: (n) => many(n, "photo", "photos"),
    cost: (n) => n * upscaleCost({ mode: "fast", outWidth: 2000, outHeight: 1500 }),
  },
];

/** What a job comes to, in one line: covered today, or by which pass. */
function coverage(credits: number): string {
  if (credits <= DAILY_FREE_CREDITS) return `Covered by the ${DAILY_FREE_CREDITS} free credits of one day`;
  const pass = MONTHLY_PLANS.find((plan) => plan.credits >= credits);
  if (!pass) return "More than one pass holds";
  const times = Math.floor(pass.credits / credits);
  return times > 1 ? `A ${pass.name} pass covers this ${times} times` : `A ${pass.name} pass covers this`;
}

/** Pick a job, drag the amount, read the credits. The tool's own object does as much of its job as you drag. */
export function CostCalculator() {
  const [at, setAt] = useState(0);
  const [amounts, setAmounts] = useState(() => JOBS.map((job) => job.start));
  const [languages, setLanguages] = useState(1);
  const sliderId = useId();
  const job = JOBS[at];
  const amount = amounts[at];
  const credits = job.cost(amount, languages);
  const share = (amount - job.min) / (job.max - job.min);

  return (
    <div data-room={roomOf(job.path)} data-clay-area className="bl-cost in-room">
      <Clay key={job.path} name={job.path} job={share} lively />

      <div role="radiogroup" aria-label="Job" className="bl-jobs">
        {JOBS.map((item, index) => (
          <button key={item.path} type="button" role="radio" aria-checked={index === at} onClick={() => setAt(index)}>
            {item.name}
          </button>
        ))}
      </div>

      <div className="bl-figure" aria-live="polite">
        <strong>
          <Roll value={credits} text={credits.toLocaleString("en-IN")} />
          <small>{credits === 1 ? "credit" : "credits"}</small>
        </strong>
        <p>
          {coverage(credits)}.{" "}
          <Link href={job.path} className="whitespace-nowrap font-medium text-[var(--on-room)] underline decoration-1 underline-offset-4 hover:decoration-2">
            Open the tool
          </Link>
        </p>
      </div>

      <div className="bl-drag">
        <label htmlFor={sliderId}>{job.amount(amount)}</label>
        <input
          id={sliderId}
          type="range"
          min={job.min}
          max={job.max}
          step={job.step}
          value={amount}
          aria-valuetext={`${job.amount(amount)}, ${credits} credits`}
          onChange={(event) => setAmounts((now) => now.map((value, index) => (index === at ? Number(event.target.value) : value)))}
          className="bl-range"
          style={{ ["--fill" as string]: `${share * 100}%` }}
        />
        {job.path === "/video/dubbing" ? (
          <div role="radiogroup" aria-label="Languages" className="bl-langs">
            {[1, 2, 3].map((n) => (
              <button key={n} type="button" role="radio" aria-checked={languages === n} aria-label={many(n, "language", "languages")} onClick={() => setLanguages(n)}>
                {languages === n ? many(n, "language", "languages") : n}
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
