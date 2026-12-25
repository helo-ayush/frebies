"use client";

import { Download, Loader2, RotateCcw, Trash2 } from "lucide-react";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { VoiceFace } from "@/components/tool/audio/SoundStage";
import { formatBytes, formatTime } from "@/components/tool/audio/format";
import { GenerationExpiryBadge } from "@/components/tool/GenerationRetentionBadge";
import { ToolIcon } from "@/components/tool/kit";
import { AiLabel } from "@/components/tool/paid/AiLabel";
import { PaidText } from "@/components/billing/RunCredits";
import type { TtsJobSnapshot } from "@/lib/audio/tts-manager";
import { formatElapsedClock } from "./model";

/** One voiceover in the list under the page: what it says, the sound, and the keys to take it or remove it. */
export function TakeRow({
  job,
  active,
  stage,
  problem,
  elapsedMs,
  nowMs,
  onStage,
  deleting,
  retrying,
  retryCost,
  retryBack,
  onRetry,
  onDelete,
}: {
  job: TtsJobSnapshot;
  active: boolean;
  stage: string;
  problem: string;
  elapsedMs: number;
  nowMs: number;
  /** It is on the stage now, where the big download key is in view. */
  onStage: boolean;
  deleting: boolean;
  retrying: boolean;
  retryCost: number | null;
  retryBack: number;
  onRetry: () => void;
  onDelete: () => void;
}) {
  const done = job.status === "completed";
  const failed = job.status === "failed";
  const format = job.format.toUpperCase();
  const facts = [
    job.voiceName,
    format,
    done && job.durationSeconds ? formatTime(job.durationSeconds, true) : null,
    done && job.byteLength ? formatBytes(job.byteLength) : null,
    active ? `${stage} ${Math.round(job.progress)}%` : null,
    active ? formatElapsedClock(elapsedMs) : null,
  ].filter(Boolean);

  return (
    <li className="say-row fb-unfold" data-room="audio">
      <div className="flex items-start gap-3.5">
        <VoiceFace name={job.voiceName} className={`h-12 w-12 text-[17px] ${active ? "motion-safe:animate-pulse" : ""}`}>
          {job.voiceName.slice(0, 1).toUpperCase()}
        </VoiceFace>
        <div className="min-w-0 flex-1 pt-0.5">
          <p className="line-clamp-2 text-[16px] font-medium leading-[1.35] tracking-[-0.014em] sm:line-clamp-1">{job.textPreview}</p>
          <p className="fb-num mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[14px] text-muted">
            <span className="min-w-0 truncate" role={active ? "status" : undefined}>
              {facts.join(" · ")}
            </span>
            {done && job.expiresAt ? <GenerationExpiryBadge expiresAt={job.expiresAt} nowMs={nowMs} /> : null}
            {/* Speech the AI made says so, here and in the file's details. */}
            {done ? <AiLabel className="!bg-active" /> : null}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {done && job.downloadUrl && !onStage ? (
            <a
              href={job.downloadUrl}
              download={job.fileName}
              aria-label={`Download ${format}`}
              className="inline-flex h-10 items-center gap-2 rounded-full bg-active px-4 text-[14px] font-medium transition-[background-color,transform] duration-200 hover:bg-line-strong active:scale-95"
            >
              <Download size={15} aria-hidden />
              {format}
            </a>
          ) : null}
          {/* A clip that is being read right now can't be taken away. */}
          {job.status !== "synthesizing" && job.status !== "processing_audio" ? (
            <ToolIcon label="Remove audio item" slot="history-remove" disabled={deleting} onClick={onDelete} className="!h-10 !w-10">
              {deleting ? <Loader2 size={17} className="animate-spin" aria-hidden /> : <Trash2 size={17} aria-hidden />}
            </ToolIcon>
          ) : null}
        </div>
      </div>

      {active ? (
        <span aria-hidden className="mt-3.5 block h-2.5 overflow-hidden rounded-full bg-active">
          <span className="block h-full rounded-full transition-[width] duration-700" style={{ width: `${Math.max(3, job.progress)}%`, background: "var(--room)" }} />
        </span>
      ) : null}
      {done && job.audioUrl ? (
        <AudioPlayer
          src={job.audioUrl}
          duration={Math.max(1, job.durationSeconds ?? 1)}
          peaks={job.peaks}
          fileName={job.fileName}
          compact
          flush
          quiet
          className="!-mx-1 mt-1.5 !min-h-[52px] !px-1 !py-1"
        />
      ) : null}
      {failed ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 pl-[62px]">
          <p className="min-w-0 flex-1 basis-[220px] text-[14.5px] leading-[1.45] text-danger">{problem}</p>
          <PaidText
            label="Try again"
            cost={retryCost}
            back={retryBack}
            onRun={onRetry}
            disabled={retrying}
            icon={retrying ? <Loader2 size={15} className="animate-spin" aria-hidden /> : <RotateCcw size={15} aria-hidden />}
          />
        </div>
      ) : null}
    </li>
  );
}
