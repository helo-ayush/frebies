"use client";

import type { ReactNode } from "react";
import { Download, RotateCcw, Trash2 } from "lucide-react";
import { PaidAgainIcon } from "@/components/billing/RunCredits";
import { formatRemainingHoursVerbose, formatRemainingWindow, getRetentionTone } from "@/lib/storage/retention";
import { formatBytes, formatElapsedClock, upscaleJobCredits, type UpscaleJobSnapshot, type UpscaleJobStatus } from "./model";

export const ACTIVE_STATUSES = new Set<UpscaleJobStatus>(["queued", "waiting_for_server", "upscaling", "post_processing"]);

/** Plain-language job states. The server's own stage text stays in the tooltip. */
export const STATUS_LABELS: Record<UpscaleJobStatus, string> = {
  queued: "Waiting its turn",
  waiting_for_server: "Starting the server",
  upscaling: "Upscaling",
  post_processing: "Saving",
  completed: "Ready",
  failed: "Failed",
};

/** "21h 59m left"; it turns coral, then red, as the file's last hours run out. */
function TimeLeft({ expiresAt, nowMs }: { expiresAt: number; nowMs: number }) {
  const tone = getRetentionTone(expiresAt, nowMs);
  return (
    <span
      title={formatRemainingHoursVerbose(expiresAt, nowMs)}
      className={`whitespace-nowrap ${tone === "healthy" ? "" : tone === "warning" ? "text-accent-text" : "text-danger"}`}
    >
      {formatRemainingWindow(expiresAt, nowMs).replace("remaining", "left")}
    </span>
  );
}

/** Everything upscaled in the last 24 hours, as prints on a shelf. */
export function UpscaleShelf({
  jobs,
  shownId,
  nowMs,
  backFor,
  onOpen,
  onAgain,
  onDelete,
}: {
  jobs: readonly UpscaleJobSnapshot[];
  /** The one on the stage. */
  shownId: string | null;
  nowMs: number;
  /** Credits a failed run is still giving back. */
  backFor: (job: UpscaleJobSnapshot) => number;
  onOpen: (id: string) => void;
  onAgain: (job: UpscaleJobSnapshot) => void;
  onDelete: (id: string) => void;
}) {
  return (
    <ul className="up-shelf">
      {jobs.map((job) => {
        const running = ACTIVE_STATUSES.has(job.status);
        const failed = job.status === "failed";
        const open = job.status === "completed" && job.outputUrl;
        const bits: ReactNode[] = [
          job.format.toUpperCase(),
          job.byteLength ? formatBytes(job.byteLength) : null,
          job.tier === "pro" ? "Best detail" : "Fast",
          running ? formatElapsedClock(nowMs - job.createdAt) : null,
          job.status === "completed" && job.expiresAt ? <TimeLeft key="left" expiresAt={job.expiresAt} nowMs={nowMs} /> : null,
        ].filter(Boolean);
        return (
          <li key={job.id} data-shown={shownId === job.id || undefined} className="up-card">
            <div className="relative">
              {open ? (
                <button type="button" onClick={() => onOpen(job.id)} aria-label={`Compare ${job.sourceFileName} with its original`} title="Compare with the original" className="up-photo fb-checker">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={job.outputUrl!} alt="" loading="lazy" decoding="async" draggable={false} />
                </button>
              ) : running ? (
                <div data-room="image" title={job.stageLabel} className="up-photo up-going">
                  <p className="app-big fb-num">{Math.round(job.progress)}%</p>
                  <p>{STATUS_LABELS[job.status]}…</p>
                  <div role="progressbar" aria-label={STATUS_LABELS[job.status]} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(job.progress)}>
                    <span style={{ width: `${Math.max(4, job.progress)}%` }} />
                  </div>
                </div>
              ) : (
                <div className="up-photo up-lost">
                  <p>{failed ? job.error || "Upscale failed." : "The picture is not there anymore."}</p>
                </div>
              )}
              {running ? null : (
                <div className="up-keys vw-pill">
                  {open && job.downloadUrl ? (
                    <a href={job.downloadUrl} download={job.fileName} aria-label={`Download ${job.fileName}`} title="Download" className="vw-key">
                      <Download size={17} strokeWidth={1.9} aria-hidden />
                    </a>
                  ) : null}
                  {/* A new paid run: it asks first, with its price. */}
                  <PaidAgainIcon
                    label={`Upscale ${job.sourceFileName} again`}
                    title={`Upscale ${job.sourceFileName} again?`}
                    cost={upscaleJobCredits(job)}
                    back={backFor(job)}
                    onRun={() => onAgain(job)}
                  >
                    <RotateCcw size={16} strokeWidth={1.9} aria-hidden />
                  </PaidAgainIcon>
                  <button type="button" data-slot="history-remove" onClick={() => onDelete(job.id)} aria-label={`Delete ${job.sourceFileName}`} title="Delete" className="vw-key">
                    <Trash2 size={16} strokeWidth={1.9} aria-hidden />
                  </button>
                </div>
              )}
            </div>
            <p className="mt-3 truncate text-[15px] font-medium" title={job.sourceFileName}>{job.sourceFileName}</p>
            <p className="fb-num mt-0.5 text-[13.5px] text-muted" title={`${job.modelLabel}, ${job.precision}${running ? "" : `, took ${formatElapsedClock(job.elapsedMs)}`}`}>
              {job.originalWidth || "?"} × {job.originalHeight || "?"} to {job.width || "?"} × {job.height || "?"}
            </p>
            <p className="fb-num text-[13.5px] text-muted">{bits.flatMap((bit, index) => (index ? [", ", bit] : [bit]))}</p>
          </li>
        );
      })}
    </ul>
  );
}
