"use client";

import { usePathname } from "next/navigation";
import { Clay } from "@/components/clay/Clay";
import "./dub.css";

const STEPS = ["Upload", "Separate", "Transcribe", "Translate", "Voices", "Mix"] as const;

/** What is happening now, how far it is, and the way there in six thick steps. The tool's own object does the job beside it. */
export function DubWork({
  activeStep,
  stepsDone,
  label,
  detail,
  percent,
  title,
}: {
  activeStep: number | null;
  stepsDone: number;
  label: string;
  detail: string;
  /** 0 to 100, or null while nobody knows. */
  percent: number | null;
  title?: string;
}) {
  const pathname = usePathname();
  return (
    <section aria-label="Progress" data-room="video" data-clay-area className="dub-work in-room" title={title}>
      <div className="dub-work-clay">
        <Clay name={pathname} job={percent === null ? 0.5 : percent / 100} lively playable fit={{ top: 6, base: 0 }} />
      </div>
      <div role="status">
        {percent === null ? null : <p className="app-big">{Math.round(percent)}%</p>}
        <p className="dub-work-label">{label}</p>
        {detail ? <p className="dub-work-detail">{detail}</p> : null}
      </div>
      <ol className="dub-steps" aria-label="Dubbing steps">
        {STEPS.map((name, index) => {
          const now = activeStep === index;
          const done = !now && ((activeStep !== null && index < activeStep) || index < stepsDone);
          return (
            <li key={name} data-step={now ? "now" : done ? "done" : "next"} aria-current={now ? "step" : undefined}>
              <span>{name}</span>
              {done ? <span className="sr-only"> (done)</span> : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
