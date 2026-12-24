"use client";

import Link from "next/link";
import { useId, useState } from "react";
import { ArrowRight } from "lucide-react";
import { AppIcon } from "@/components/icons/AppIcon";
import { Segmented } from "@/components/tool/kit";
import { DAILY_FREE_CREDITS, MONTHLY_PLANS } from "@/lib/billing/catalog";
import { dubCost, sttCost, ttsCost, upscaleCost, vocalCost } from "@/lib/billing/prices";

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

/** Pick a job, drag the amount, read the credits. */
export function CostCalculator() {
  const [at, setAt] = useState(0);
  const [amounts, setAmounts] = useState(() => JOBS.map((job) => job.start));
  const [languages, setLanguages] = useState<"1" | "2" | "3">("1");
  const sliderId = useId();
  const job = JOBS[at];
  const amount = amounts[at];
  const credits = job.cost(amount, Number(languages));

  return (
    <div className="grid overflow-hidden rounded-2xl border border-line bg-panel md:grid-cols-[minmax(0,240px)_minmax(0,1fr)]">
      <div role="radiogroup" aria-label="Job" className="flex gap-1 overflow-x-auto border-line p-2 max-md:border-b md:flex-col md:border-r">
        {JOBS.map((item, index) => {
          const on = index === at;
          return (
            <button
              key={item.path}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setAt(index)}
              className={`flex h-11 shrink-0 items-center gap-3 rounded-lg px-3 text-left text-[14px] transition-colors ${
                on ? "bg-active font-semibold" : "font-medium text-muted hover:bg-hover hover:text-ink"
              }`}
            >
              <AppIcon path={item.path} size={17} />
              {item.name}
            </button>
          );
        })}
      </div>

      <div className="flex flex-col p-6 sm:p-8">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2" aria-live="polite">
          <label htmlFor={sliderId} className="fb-num text-[19px] font-semibold tracking-[-0.025em]">
            {job.amount(amount)}
          </label>
          <p className="fb-num">
            <span className="text-[46px] font-semibold leading-none tracking-[-0.055em]">{credits.toLocaleString("en-IN")}</span>
            <span className="ml-2 text-[15px] font-medium text-muted">{credits === 1 ? "credit" : "credits"}</span>
          </p>
        </div>
        <input
          id={sliderId}
          type="range"
          min={job.min}
          max={job.max}
          step={job.step}
          value={amount}
          aria-valuetext={`${job.amount(amount)}, ${credits} credits`}
          onChange={(event) => setAmounts((now) => now.map((value, index) => (index === at ? Number(event.target.value) : value)))}
          className="range mt-6"
          style={{ ["--fill" as string]: `${((amount - job.min) / (job.max - job.min)) * 100}%` }}
        />
        {/* The row keeps its height for every job, so the panel does not jump. */}
        <div className="mt-5 flex min-h-[38px] items-center justify-between gap-4">
          {job.path === "/video/dubbing" ? (
            <>
              <span className="text-[14px] font-medium text-muted">Languages</span>
              <Segmented
                label="Languages"
                value={languages}
                onChange={setLanguages}
                options={[
                  { value: "1", label: "1" },
                  { value: "2", label: "2" },
                  { value: "3", label: "3" },
                ]}
                className="w-[150px]"
              />
            </>
          ) : null}
        </div>
        <p className="mt-6 flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-t border-line pt-5 text-[14px]">
          <span className="text-muted">{coverage(credits)}</span>
          <Link href={job.path} className="group inline-flex items-center gap-1.5 font-semibold">
            Open the tool
            <ArrowRight size={16} strokeWidth={2} className="transition-transform duration-200 group-hover:translate-x-0.5" aria-hidden />
          </Link>
        </p>
      </div>
    </div>
  );
}
