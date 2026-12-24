"use client";

import { useState } from "react";
import { ChevronDown, Download, Film, Languages, Loader2, Pencil, RefreshCw, Trash2 } from "lucide-react";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { formatBytes, formatTime } from "@/components/tool/audio/format";
import { GenerationExpiryBadge } from "@/components/tool/GenerationRetentionBadge";
import { JobBar, HistoryButton, HistoryRow, HistoryThumb } from "@/components/tool/kit/History";
import { Note, ToolIcon, ToolText } from "@/components/tool/kit";
import { AiLabel } from "@/components/tool/paid/AiLabel";
import { getDubLanguageLabel, type DubJobSnapshot } from "@/lib/video/dub-types";

const RUNNING = new Set(["queued", "separating", "waiting_for_server", "transcribing", "translating", "synthesizing", "mixing"]);

export function isDubRunning(job: DubJobSnapshot): boolean {
  return RUNNING.has(job.status);
}

/** Shows that changed lines are being voiced, or why the last change failed. */
export function LineEditState({ job }: { job: DubJobSnapshot }) {
  if (job.editing) {
    return (
      <p role="status" className="flex items-center gap-2 text-[13px] text-ink">
        <Loader2 size={14} className="animate-spin" aria-hidden />
        {job.stageLabel}
      </p>
    );
  }
  if (job.lastEditError) return <Note tone="error">{job.lastEditError}</Note>;
  return null;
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
    formatTime(elapsedMs / 1000, false),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <HistoryRow
      active={active}
      thumb={
        <HistoryThumb>
          {running.length > 0 ? (
            <Loader2 size={18} className="animate-spin" aria-hidden />
          ) : (
            <Languages size={18} aria-hidden />
          )}
        </HistoryThumb>
      }
      title={`${first.sourceVideoName} → ${ordered.length} languages`}
      badge={
        <>
          {latestExpiry && running.length === 0 ? <GenerationExpiryBadge expiresAt={latestExpiry} nowMs={nowMs} /> : null}
          {done.length > 0 ? <AiLabel /> : null}
        </>
      }
      meta={summary}
      progress={running.length > 0 ? overall : undefined}
      progressLabel={
        current ? `${getDubLanguageLabel(current.targetLanguage)} · ${languageState(current, statusLabel)}` : undefined
      }
      progressTitle={current?.stageLabel}
      error={zipError ?? undefined}
      actions={
        <>
          {done.length > 0 ? (
            <>
              <HistoryButton
                onClick={() => onAddAllToVideo(done)}
                icon={<Film size={14} aria-hidden />}
                label={done.length > 1 ? `Add all ${done.length} languages to the video` : "Add to video"}
              >
                {done.length > 1 ? "Add all to video" : "Add to video"}
              </HistoryButton>
              {zipOnStage ? null : (
              <HistoryButton
                disabled={Boolean(zipping)}
                onClick={() => {
                  setZipError(null);
                  void downloadDubsZip(done, setZipping).catch((err) =>
                    setZipError(err instanceof Error ? err.message : "Could not make the zip."),
                  );
                }}
                icon={zipping ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <Download size={14} aria-hidden />}
                label="Download every finished language as a zip"
              >
                {zipping ? "Zipping" : "All (zip)"}
              </HistoryButton>
              )}
            </>
          ) : null}
          <ToolIcon
            label={running.length > 0 ? "Cancel and delete every language" : "Delete every language"}
            slot="history-remove"
            onClick={() => onDelete(ordered)}
          >
            <Trash2 size={15} aria-hidden />
          </ToolIcon>
        </>
      }
    >
      {zipping ? (
        <p role="status" className="px-4 pb-2 text-[13px] text-muted">
          {zipping}
        </p>
      ) : null}
      <ul aria-label="Languages" className="mb-2 px-2 sm:px-4 lg:pl-[64px]">
        {ordered.map((job) => {
          const isDone = job.status === "completed" && Boolean(job.audioUrl);
          const isRunning = isDubRunning(job);
          const expanded = open === job.id && isDone;
          const language = getDubLanguageLabel(job.targetLanguage);
          return (
            <li key={job.id} className={`rounded-lg ${expanded ? "bg-hover" : ""}`}>
              <div className="flex min-h-[48px] flex-wrap items-center gap-x-3 gap-y-2 px-2 py-1.5">
                <button
                  type="button"
                  onClick={() => setOpen(expanded ? null : job.id)}
                  disabled={!isDone}
                  aria-expanded={isDone ? expanded : undefined}
                  className="flex min-h-[36px] min-w-0 flex-1 basis-[160px] items-center gap-2 rounded-md text-left disabled:cursor-default"
                >
                  <ChevronDown
                    size={15}
                    aria-hidden
                    className={`shrink-0 text-muted transition-transform ${expanded ? "" : "-rotate-90"} ${isDone ? "" : "invisible"}`}
                  />
                  <span className="truncate text-[14px] font-medium">{language}</span>
                  <span
                    className={`min-w-0 truncate text-[13px] ${
                      job.status === "failed" ? "text-danger" : "text-muted"
                    }`}
                    title={job.stageLabel}
                  >
                    {isDone ? "Ready" : languageState(job, statusLabel)}
                  </span>
                </button>
                {isDone ? (
                  <span className="flex shrink-0 items-center gap-1.5">
                    <HistoryButton onClick={() => onAddToVideo(job)} icon={<Film size={14} aria-hidden />} label={`Add ${language} to video`}>
                      Video
                    </HistoryButton>
                    {job.downloadUrl ? (
                      <HistoryButton
                        href={job.downloadUrl}
                        filename={job.fileName}
                        icon={<Download size={14} aria-hidden />}
                        label={`Download the ${language} audio`}
                      >
                        Audio
                      </HistoryButton>
                    ) : null}
                  </span>
                ) : null}
                {isRunning && job.status !== "queued" ? (
                  <JobBar value={job.progress} label={`${language} progress`} className="mb-2 ml-[23px] flex-1 basis-[calc(100%-23px)]" />
                ) : null}
                {job.status === "failed" && job.error ? (
                  <p className="basis-full pl-[23px] text-[13px] text-danger">{job.error}</p>
                ) : null}
              </div>

              {expanded ? (
                <div className="space-y-3 px-3 pb-3">
                  <AudioPlayer
                    src={job.audioUrl!}
                    duration={Math.max(1, job.durationSeconds)}
                    peaks={job.peaks}
                    fileName={job.fileName}
                    formatLabel={`MP3${job.byteLength ? ` · ${formatBytes(job.byteLength)}` : ""}`}
                    compact
                    tone="light"
                  />
                  <LineEditState job={job} />
                  <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
                    {canPlayWithVideo ? (
                      <ToolText onClick={() => onPlayWithVideo(job)} icon={<RefreshCw size={14} aria-hidden />}>
                        Play with the video
                      </ToolText>
                    ) : null}
                    {job.editable ? (
                      <ToolText onClick={() => onEditLines(job)} disabled={job.editing} icon={<Pencil size={14} aria-hidden />}>
                        Edit lines
                      </ToolText>
                    ) : null}
                    {job.srtText ? <span className="ml-1">Subtitles</span> : null}
                    {job.srtText ? (
                      <ToolText onClick={() => onDownloadText(job.srtText, `${stem}-${job.targetLanguage}.srt`)}>
                        {language}
                      </ToolText>
                    ) : null}
                    {job.sourceSrtText ? (
                      <ToolText onClick={() => onDownloadText(job.sourceSrtText, `${stem}-original.srt`)}>Original</ToolText>
                    ) : null}
                    {job.dualSrtText ? (
                      <ToolText onClick={() => onDownloadText(job.dualSrtText, `${stem}-${job.targetLanguage}-dual.srt`)}>
                        Both
                      </ToolText>
                    ) : null}
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    </HistoryRow>
  );
}
