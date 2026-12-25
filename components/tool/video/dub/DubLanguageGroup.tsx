"use client";

import { useState } from "react";
import { ChevronDown, Download, Loader2, Trash2 } from "lucide-react";
import { formatTime } from "@/components/tool/audio/format";
import { GenerationExpiryBadge } from "@/components/tool/GenerationRetentionBadge";
import { ToolIcon, ToolText } from "@/components/tool/kit";
import { AiLabel } from "@/components/tool/paid/AiLabel";
import { getDubLanguageLabel, type DubJobSnapshot } from "@/lib/video/dub-types";
import { DubBar, DubRowHead, DubTake, LanguageLetter } from "./DubRow";

export { LineEditState } from "./LineEditState";

const RUNNING = new Set(["queued", "separating", "waiting_for_server", "transcribing", "translating", "synthesizing", "mixing"]);

export function isDubRunning(job: DubJobSnapshot): boolean {
  return RUNNING.has(job.status);
}

/** The dubs of one multi-language run, in the order their languages were picked. */
export function sortGroup(jobs: DubJobSnapshot[]): DubJobSnapshot[] {
  return [...jobs].sort((a, b) => a.groupOrder - b.groupOrder);
}

function stemOf(job: DubJobSnapshot): string {
  return job.sourceVideoName.replace(/\.[^/.]+$/, "") || "media";
}

/**
 * Downloads every finished language of a run as one zip: each language's audio and subtitles,
 * plus the original subtitles once.
 */
export async function downloadDubsZip(jobs: DubJobSnapshot[], onProgress?: (label: string | null) => void) {
  const done = jobs.filter((j) => j.status === "completed" && j.audioUrl);
  if (done.length === 0) return;
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const stem = stemOf(done[0]);
  try {
    for (let i = 0; i < done.length; i += 1) {
      const job = done[i];
      onProgress?.(`Adding ${getDubLanguageLabel(job.targetLanguage)} (${i + 1} of ${done.length})…`);
      const res = await fetch(job.audioUrl!);
      if (!res.ok) throw new Error(`Could not download the ${getDubLanguageLabel(job.targetLanguage)} audio.`);
      const ext = job.fileName.split(".").pop() || "mp3";
      zip.file(`${stem}-${job.targetLanguage}.${ext}`, await res.arrayBuffer());
      if (job.srtText) zip.file(`${stem}-${job.targetLanguage}.srt`, job.srtText);
    }
    if (done[0].sourceSrtText) zip.file(`${stem}-original.srt`, done[0].sourceSrtText);
    onProgress?.("Making the zip…");
    const blob = await zip.generateAsync({ type: "blob" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${stem}-${done.map((j) => j.targetLanguage).join("-")}.zip`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } finally {
    onProgress?.(null);
  }
}

/** A short state for one language: what it is doing, in plain words. */
function languageState(job: DubJobSnapshot, label: (job: DubJobSnapshot) => string): string {
  if (job.status === "queued") return "Waiting";
  return label(job);
}

/**
 * One multi-language run in the history: a summary row (all languages at once: zip, add to video,
 * delete), and under it one row per language that opens to play, download or attach that language.
 */
export function DubLanguageGroupRow({
  jobs,
  active,
  nowMs,
  canPlayWithVideo,
  statusLabel,
  onPlayWithVideo,
  onAddToVideo,
  onAddAllToVideo,
  onDelete,
  onDownloadText,
  onEditLines,
  zipOnStage = false,
}: {
  jobs: DubJobSnapshot[];
  active: boolean;
  nowMs: number;
  canPlayWithVideo: boolean;
  statusLabel: (job: DubJobSnapshot) => string;
  onPlayWithVideo: (job: DubJobSnapshot) => void;
  onAddToVideo: (job: DubJobSnapshot) => void;
  onAddAllToVideo: (jobs: DubJobSnapshot[]) => void;
  onDelete: (jobs: DubJobSnapshot[]) => void;
  onDownloadText: (content: string, fileName: string) => void;
  onEditLines: (job: DubJobSnapshot) => void;
  /** The run is on the stage, where the big key downloads the same zip. */
  zipOnStage?: boolean;
}) {
  const [zipping, setZipping] = useState<string | null>(null);
  const [zipError, setZipError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const ordered = sortGroup(jobs);
  const first = ordered[0];
  const stem = stemOf(first);
  const done = ordered.filter((j) => j.status === "completed" && j.audioUrl);
  const running = ordered.filter(isDubRunning);
  const failed = ordered.filter((j) => j.status === "failed");
  const current = running.find((j) => j.status !== "queued") ?? running[0] ?? null;
  const overall = Math.round(
    ordered.reduce((sum, j) => sum + (j.status === "completed" || j.status === "failed" ? 100 : j.progress), 0) /
      ordered.length,
  );
  const elapsedMs = Math.max(...ordered.map((j) => j.elapsedMs));
  const latestExpiry = done.length > 0 ? Math.min(...done.map((j) => j.expiresAt)) : null;

  const summary = [
    `${done.length} of ${ordered.length} ready`,
    failed.length > 0 ? `${failed.length} failed` : null,
    `took ${formatTime(elapsedMs / 1000, false)}`,
  ]
    .filter(Boolean)
    .join(", ");

  return (
    <li className="dub-row fb-unfold" data-room="video" data-active={active || undefined}>
      <DubRowHead
        letter={
          <span aria-hidden className="flex shrink-0 [&>*+*]:-ml-1 [&>*]:shadow-[0_0_0_3px_rgb(var(--c-panel))]">
            {ordered.slice(0, 3).map((job) => (
              <LanguageLetter key={job.id} code={job.targetLanguage} small={ordered.length > 1} />
            ))}
          </span>
        }
        title={`${first.sourceVideoName} in ${ordered.length} languages`}
        facts={
          current ? `${getDubLanguageLabel(current.targetLanguage)}: ${languageState(current, statusLabel)}, ${overall}% of all` : summary
        }
        factsTitle={current?.stageLabel}
        live={running.length > 0}
        badge={
          <>
            {latestExpiry && running.length === 0 ? <GenerationExpiryBadge expiresAt={latestExpiry} nowMs={nowMs} /> : null}
            {done.length > 0 ? <AiLabel /> : null}
          </>
        }
        error={zipError ?? undefined}
        actions={
          <>
            {done.length > 0 ? (
              <>
                <ToolText onClick={() => onAddAllToVideo(done)} className="dub-pill">
                  {done.length > 1 ? "Add all to video" : "Add to video"}
                </ToolText>
                {zipOnStage ? null : (
                  <ToolText
                    disabled={Boolean(zipping)}
                    title="Download every finished language as a zip"
                    onClick={() => {
                      setZipError(null);
                      void downloadDubsZip(done, setZipping).catch((err) =>
                        setZipError(err instanceof Error ? err.message : "Could not make the zip."),
                      );
                    }}
                    icon={zipping ? <Loader2 size={16} className="animate-spin" aria-hidden /> : <Download size={16} aria-hidden />}
                    className="dub-pill"
                  >
                    {zipping ? "Zipping" : "All (zip)"}
                  </ToolText>
                )}
              </>
            ) : null}
            <ToolIcon
              label={running.length > 0 ? "Cancel and delete every language" : "Delete every language"}
              slot="history-remove"
              onClick={() => onDelete(ordered)}
              className="!h-11 !w-11"
            >
              <Trash2 size={17} aria-hidden />
            </ToolIcon>
          </>
        }
      />
      {running.length > 0 ? <DubBar value={overall} label="All languages" title={current?.stageLabel} /> : null}
      {zipping ? (
        <p role="status" className="mt-3 text-[14px] text-muted">
          {zipping}
        </p>
      ) : null}

      <ul aria-label="Languages" className="mt-4 space-y-1">
        {ordered.map((job) => {
          const isDone = job.status === "completed" && Boolean(job.audioUrl);
          const expanded = open === job.id && isDone;
          const language = getDubLanguageLabel(job.targetLanguage);
          return (
            <li key={job.id} data-open={expanded || undefined} className="dub-lang">
              <div className="flex min-h-[58px] flex-wrap items-center gap-x-3 gap-y-2 py-2 pl-2 pr-2">
                <button
                  type="button"
                  onClick={() => setOpen(expanded ? null : job.id)}
                  disabled={!isDone}
                  aria-expanded={isDone ? expanded : undefined}
                  className="flex min-h-[42px] min-w-0 flex-1 basis-[170px] items-center gap-3.5 rounded-2xl text-left disabled:cursor-default"
                >
                  <LanguageLetter code={job.targetLanguage} small />
                  <span className="min-w-0 truncate text-[16px] font-medium tracking-[-0.012em]">{language}</span>
                  <span className={`min-w-0 truncate text-[14px] ${job.status === "failed" ? "text-danger" : "text-muted"}`} title={job.stageLabel}>
                    {isDone ? formatTime(job.durationSeconds) : languageState(job, statusLabel)}
                    {isDubRunning(job) && job.status !== "queued" ? `, ${Math.round(job.progress)}%` : ""}
                  </span>
                  {isDone ? (
                    <ChevronDown size={17} aria-hidden className={`shrink-0 text-muted transition-transform duration-300 ${expanded ? "rotate-180" : ""}`} />
                  ) : null}
                </button>
                {isDone ? (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <ToolText onClick={() => onAddToVideo(job)} title={`Add ${language} to the video`} className="dub-pill">
                      Add to video
                    </ToolText>
                    {job.downloadUrl ? (
                      <a href={job.downloadUrl} download={job.fileName} aria-label={`Download the ${language} audio`} className="dub-pill inline-flex items-center gap-2 rounded-full font-medium">
                        <Download size={16} aria-hidden />
                        MP3
                      </a>
                    ) : null}
                  </span>
                ) : null}
                {job.status === "failed" && job.error ? <p className="basis-full pl-[56px] text-[14.5px] leading-[1.45] text-danger">{job.error}</p> : null}
              </div>

              {expanded ? (
                <div className="fb-unfold px-3 pb-3.5">
                  <DubTake
                    job={job}
                    onPlayWithVideo={canPlayWithVideo ? () => onPlayWithVideo(job) : null}
                    onEditLines={() => onEditLines(job)}
                    subtitles={[
                      ...(job.srtText
                        ? [{ label: language, title: `Download the ${language} subtitles`, onTake: () => onDownloadText(job.srtText, `${stem}-${job.targetLanguage}.srt`) }]
                        : []),
                      ...(job.sourceSrtText
                        ? [{ label: "Original", title: "Download the original subtitles", onTake: () => onDownloadText(job.sourceSrtText, `${stem}-original.srt`) }]
                        : []),
                      ...(job.dualSrtText
                        ? [{ label: "Both", title: "Download subtitles in both languages", onTake: () => onDownloadText(job.dualSrtText, `${stem}-${job.targetLanguage}-dual.srt`) }]
                        : []),
                    ]}
                  />
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </li>
  );
}
