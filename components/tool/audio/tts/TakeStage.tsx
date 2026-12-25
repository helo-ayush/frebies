"use client";

import type { ReactNode } from "react";
import { Loader2, RotateCcw } from "lucide-react";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { levelAt } from "@/components/tool/audio/bars";
import { PaidText } from "@/components/billing/RunCredits";
import type { TtsJobSnapshot } from "@/lib/audio/tts-manager";
import { formatElapsedClock } from "./model";

/** The voiceover on the stage: the real percentage while it is made, the sound itself once it is, or what went wrong. */
export function TakeStage({
  job,
  stage,
  elapsedMs,
  problem,
  retrying,
  retryCost,
  retryBack,
  onRetry,
  onEdit,
  onTalk,
}: {
  job: TtsJobSnapshot;
  /** What is happening right now, in words. */
  stage: string;
  elapsedMs: number;
  problem: string;
  retrying: boolean;
  /** What trying again costs (a new run), shown on the key. */
  retryCost: number | null;
  /** Credits this failed run is giving back that the balance doesn't show yet. */
  retryBack: number;
  onRetry: () => void;
  onEdit: () => void;
  /** Told where the sound is and how loud, while it plays. */
  onTalk: (share: number, level: number) => void;
}) {
  if (job.status === "completed") {
    if (!job.audioUrl) return null;
    const length = Math.max(1, job.durationSeconds ?? 1);
    return (
      <div className="say-take">
        <AudioPlayer
          src={job.audioUrl}
          duration={length}
          peaks={job.peaks}
          fileName={job.fileName}
          cheer={job.id}
          onTime={(at) => {
            const share = Math.min(1, at / length);
            if (at > 0) onTalk(share, levelAt(job.peaks, share));
          }}
        />
      </div>
    );
  }

  if (job.status === "failed") {
    return (
      <Words role="alert" title="That voiceover didn't work." line={problem}>
        <div className="say-ways">
          <PaidText
            label="Try again"
            cost={retryCost}
            back={retryBack}
            onRun={onRetry}
            disabled={retrying}
            className="say-again"
            icon={retrying ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <RotateCcw size={16} aria-hidden />}
          />
          <button type="button" onClick={onEdit} className="snd-key is-pill !h-[46px]">
            Edit the script
          </button>
        </div>
      </Words>
    );
  }

  return (
    <Words
      role="status"
      figure={`${Math.round(job.progress)}%`}
      title={stage}
      line={
        <span className="fb-num">
          {formatElapsedClock(elapsedMs)} so far. You can keep writing.
        </span>
      }
    />
  );
}

function Words({ role, figure, title, line, children }: { role: "alert" | "status"; figure?: string; title: string; line: ReactNode; children?: ReactNode }) {
  return (
    <div className="say-take">
      <div className="say-words">
        {figure ? <p className="app-big fb-num">{figure}</p> : null}
        <p role={role} className={`say-title ${figure ? "mt-2" : ""}`}>
          {title}
        </p>
        <p className="say-line">{line}</p>
        {children}
      </div>
    </div>
  );
}
