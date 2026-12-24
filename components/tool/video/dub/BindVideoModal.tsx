"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { AlertTriangle, CheckCircle2, Cloud, Download, Film, Loader2, UploadCloud, X } from "lucide-react";
import { formatBytes, formatTime } from "@/components/tool/audio/format";
import { Note, ResultButton, ResultCard, ToolText } from "@/components/tool/kit";
import { RailCards } from "@/components/tool/studio/RailControls";
import { buttonClasses } from "@/components/ui/Button";
import {
  getDubLanguageLabel,
  type DubBindAudioMode,
  type DubBindSubtitleMode,
  type DubJobSnapshot,
} from "@/lib/video/dub-types";
import {
  bindDubbedAudioToVideoInBrowser,
  bindManyDubsToVideoInBrowser,
  detectMediaKind,
  verifyVideoMatchesDubDuration,
  type DurationMatchCheck,
} from "./video-audio-utils";
import { apiFetch, newIdempotencyKey, withIdempotencyKey } from "@/lib/worker/client";
import { errorText, isAuthRequired, readWorkerJson } from "@/lib/worker/errors";

export type BindVideoModalProps = {
  job: DubJobSnapshot | null;
  /** Every finished language of a multi-language dub: all of them go into the video at once. */
  groupJobs?: DubJobSnapshot[] | null;
  loadedVideoFile: File | null;
  onClose: () => void;
  /** The sign-in ran out: open the sign-in gate. */
  onAuthRequired?: () => void;
  onDownloadText: (content: string, fileName: string) => void;
  onSavedToVault?: (updatedJob: DubJobSnapshot) => void;
};

const AUDIO_MODE_OPTIONS: {
  id: DubBindAudioMode;
  title: string;
  desc: string;
}[] = [
  {
    id: "keep_both",
    title: "Both tracks",
    desc: "Switch between dubbed and original in your player.",
  },
  {
    id: "mix_ducked",
    title: "Dub over original",
    desc: "The original stays, turned down under the dub.",
  },
  {
    id: "replace",
    title: "Dub only",
    desc: "The original audio is removed.",
  },
];

const SUBTITLE_MODE_OPTIONS: {
  id: DubBindSubtitleMode;
  title: string;
  desc: string;
}[] = [
  { id: "soft_both", title: "Both languages", desc: "Switchable tracks" },
  { id: "soft_translated", title: "Translated", desc: "Switchable track" },
  { id: "soft_original", title: "Original", desc: "Switchable track" },
  { id: "burn_translated", title: "Translated, burned in", desc: "Always visible · slower" },
  { id: "burn_original", title: "Original, burned in", desc: "Always visible · slower" },
  { id: "burn_dual", title: "Both, burned in", desc: "Always visible · slower" },
  { id: "none", title: "No subtitles", desc: "Audio only" },
];

const SECTION_LABEL = "text-[14px] font-medium";

export function BindVideoModal({
  job,
  groupJobs,
  loadedVideoFile,
  onClose,
  onAuthRequired,
  onDownloadText,
  onSavedToVault,
}: BindVideoModalProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [selectedVideo, setSelectedVideo] = useState<File | null>(null);
  const [checking, setChecking] = useState(false);
  const [checkResult, setCheckResult] = useState<DurationMatchCheck | null>(null);
  const [checkError, setCheckError] = useState<string | null>(null);

  const [audioMode, setAudioMode] = useState<DubBindAudioMode>("keep_both");
  const [subtitleMode, setSubtitleMode] = useState<DubBindSubtitleMode>("soft_both");
  /** All-languages mode: one switchable subtitle track per language, or none. */
  const [withSubs, setWithSubs] = useState<"all" | "none">("all");

  const [binding, setBinding] = useState(false);
  const [bindStage, setBindStage] = useState<string | null>(null);
  const [bindError, setBindError] = useState<string | null>(null);
  const [boundResult, setBoundResult] = useState<{
    url: string;
    blob: Blob;
    fileName: string;
    savedToVault?: boolean;
  } | null>(null);
  const [savingVault, setSavingVault] = useState(false);

  async function validateAndSelectVideo(file: File, expectedDuration: number) {
    setCheckError(null);
    setCheckResult(null);
    setBindError(null);
    setBoundResult(null);

    const kind = detectMediaKind(file);
    if (kind !== "video") {
      setCheckError("Please select a video file (MP4, MOV, WebM, or MKV) to bind audio onto.");
      return;
    }

    setSelectedVideo(file);
    setChecking(true);
    try {
      const check = await verifyVideoMatchesDubDuration(file, expectedDuration);
      setCheckResult(check);
    } catch (err) {
      setCheckError(
        err instanceof Error ? err.message : "Could not inspect video duration.",
      );
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    if (!job) {
      setSelectedVideo(null);
      setCheckResult(null);
      setCheckError(null);
      setBoundResult(null);
      return;
    }

    setBoundResult(null);
    setBindError(null);
    setAudioMode(job.keepBackground ? "keep_both" : "keep_both");
    setSubtitleMode(job.sourceSrtText && job.srtText ? "soft_both" : job.srtText ? "soft_translated" : "none");

    if (loadedVideoFile) {
      void validateAndSelectVideo(loadedVideoFile, job.durationSeconds);
    } else {
      setSelectedVideo(null);
      setCheckResult(null);
      setCheckError(null);
    }
  }, [job?.id]);

  if (!job) return null;

  const currentJob = job;
  const multi = groupJobs && groupJobs.length > 1 ? groupJobs.filter((j) => j.audioUrl) : null;
  const targetLabel = multi
    ? multi.map((j) => getDubLanguageLabel(j.targetLanguage)).join(", ")
    : getDubLanguageLabel(currentJob.targetLanguage);
  const sourceLabel = getDubLanguageLabel(currentJob.sourceLanguage);
  const stem = currentJob.sourceVideoName.replace(/\.[^/.]+$/, "") || "video";

  async function handleRunBind() {
    if (!selectedVideo || !checkResult?.matches || !currentJob.audioUrl) return;
    setBinding(true);
    setBindError(null);
    setBindStage("Preparing dubbed audio…");
    try {
      const res = multi
        ? await bindManyDubsToVideoInBrowser({
            sourceVideo: selectedVideo,
            tracks: multi.map((j) => ({
              audioUrl: j.audioUrl!,
              languageCode: j.targetLanguage,
              languageLabel: getDubLanguageLabel(j.targetLanguage),
              srtText: j.srtText || "",
            })),
            withSubtitles: withSubs === "all",
            sourceSrtText: currentJob.sourceSrtText || "",
            sourceLanguageLabel: sourceLabel === "Auto-detect" ? "Original" : sourceLabel,
            onProgress: setBindStage,
          })
        : await bindDubbedAudioToVideoInBrowser({
        sourceVideo: selectedVideo,
        dubbedAudioUrl: currentJob.audioUrl,
        segments: currentJob.segments,
        audioMode,
        subtitleMode,
        sourceSrtText: currentJob.sourceSrtText || "",
        translatedSrtText: currentJob.srtText || "",
        sourceLanguageLabel: sourceLabel === "Auto-detect" ? "Original" : sourceLabel,
        targetLanguageLabel: targetLabel,
        targetLanguageCode: currentJob.targetLanguage,
        backgroundLevel: currentJob.backgroundLevel,
        onProgress: setBindStage,
      });
      setBoundResult(res);
      setBindStage(null);
    } catch (err) {
      setBindStage(null);
      setBindError(err instanceof Error ? err.message : "Browser video binding failed.");
    } finally {
      setBinding(false);
    }
  }

  async function handleSaveToVault() {
    if (!boundResult) return;
    setSavingVault(true);
    setBindError(null);
    try {
      const form = new FormData();
      form.append("file", boundResult.blob, boundResult.fileName);
      form.append("fileName", boundResult.fileName);
      const res = await apiFetch(
        `/api/video/dub/jobs/${encodeURIComponent(currentJob.id)}`,
        withIdempotencyKey({ method: "POST", body: form }, newIdempotencyKey()),
      );
      const data = await readWorkerJson<{ job?: DubJobSnapshot }>(res);
      if (!data.job) throw new Error("Could not upload bound MP4 to vault.");
      setBoundResult((cur) => (cur ? { ...cur, savedToVault: true } : cur));
      onSavedToVault?.(data.job);
    } catch (err) {
      if (isAuthRequired(err) && onAuthRequired) onAuthRequired();
      else setBindError(errorText(err, "Upload failed."));
    } finally {
      setSavingVault(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bind-modal-title"
    >
      <div className="relative flex max-h-[92dvh] w-full max-w-[720px] flex-col overflow-hidden rounded-2xl bg-panel text-ink shadow-pop">
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4 sm:px-6">
          <div className="min-w-0">
            <h3 id="bind-modal-title" className="text-[17px] font-semibold tracking-[-0.01em]">
              {multi ? `Add all ${multi.length} languages to your video` : "Add the dub to your video"}
            </h3>
            <p className="fb-num mt-1 truncate text-[13px] text-muted">
              {currentJob.sourceVideoName} · {formatTime(currentJob.durationSeconds, false)} · {targetLabel}
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close bind dialog"
            data-slot="dialog-close"
            className="-mr-2 grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink"
          >
            <X size={19} aria-hidden />
          </button>
        </div>

        <input
          ref={inputRef}
          type="file"
          accept="video/mp4,video/quicktime,video/webm,video/x-matroska,.mp4,.mov,.webm,.mkv,.m4v"
          tabIndex={-1}
          aria-label="Choose the original video"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void validateAndSelectVideo(f, currentJob.durationSeconds);
          }}
          className="sr-only"
        />
        <div className="studio-main space-y-6 overflow-y-auto p-5 sm:p-6">
          <div>
            <div className="mb-2 flex items-center justify-between gap-2">
              <p className={SECTION_LABEL}>Original video</p>
              {selectedVideo && (
                <ToolText onClick={() => inputRef.current?.click()}>Choose another</ToolText>
              )}
            </div>

            <div
              role={selectedVideo ? undefined : "button"}
              tabIndex={selectedVideo ? undefined : 0}
              aria-label={selectedVideo ? undefined : "Choose the original video"}
              onDragOver={(e: DragEvent) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e: DragEvent) => {
                e.preventDefault();
                setDragging(false);
                const f = e.dataTransfer.files?.[0];
                if (f) void validateAndSelectVideo(f, currentJob.durationSeconds);
              }}
              onClick={() => {
                if (!selectedVideo) inputRef.current?.click();
              }}
              onKeyDown={(e) => {
                if (selectedVideo) return;
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  inputRef.current?.click();
                }
              }}
              className={`rounded-xl border px-4 py-3 transition-colors ${
                dragging
                  ? "border-dashed border-accent bg-accent-soft"
                  : checkResult && !checkResult.matches
                    ? "border-danger bg-danger-soft"
                    : selectedVideo
                      ? "border-line-strong bg-raised"
                      : "cursor-pointer border-dashed border-line-strong hover:bg-hover"
              }`}
            >
              {!selectedVideo ? (
                <div className="flex flex-col items-center py-3 text-center">
                  <UploadCloud size={22} strokeWidth={1.7} className="text-muted" aria-hidden />
                  <p className="mt-2 text-[14px] font-medium">Choose or drop the original video</p>
                  <p className="mt-0.5 text-[13px] text-muted">
                    It should be about {formatTime(currentJob.durationSeconds, false)} long.
                  </p>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Film size={17} className="shrink-0 text-muted" aria-hidden />
                    <div className="min-w-0">
                      <p className="truncate text-[14px] font-medium">{selectedVideo.name}</p>
                      <p className="fb-num mt-0.5 text-[13px] text-muted">
                        {formatBytes(selectedVideo.size)}
                        {checkResult ? ` · ${formatTime(checkResult.videoDuration, false)}` : ""}
                      </p>
                    </div>
                  </div>

                  {checking ? (
                    <span
                      role="status"
                      className="inline-flex items-center gap-2 text-[13.5px] text-muted"
                    >
                      <Loader2 size={13} className="animate-spin" aria-hidden />
                      Checking length…
                    </span>
                  ) : checkResult?.matches ? (
                    <span className="inline-flex items-center gap-2 text-[13px] font-medium text-success">
                      <CheckCircle2 size={16} aria-hidden />
                      Length matches
                    </span>
                  ) : checkResult && !checkResult.matches ? (
                    <span className="inline-flex items-center gap-2 text-[13px] font-medium text-danger">
                      <AlertTriangle size={14} aria-hidden />
                      Length does not match
                    </span>
                  ) : null}
                </div>
              )}
            </div>

            {checkResult && !checkResult.matches && (
              <Note tone="error" className="mt-2">
                {checkResult.message}
              </Note>
            )}

            {checkError && (
              <Note tone="error" className="mt-2">
                {checkError}
              </Note>
            )}
          </div>

          {multi ? (
            <div>
              <p className={`mb-2 ${SECTION_LABEL}`}>Tracks</p>
              <p className="mb-3 text-[13.5px] leading-relaxed text-muted">
                Each language becomes its own audio track ({targetLabel}), followed by the original audio. Your
                player lets you switch between them; {getDubLanguageLabel(multi[0].targetLanguage)} plays first.
              </p>
              <RailCards
                label="Subtitles"
                columns={2}
                value={withSubs}
                options={[
                  { value: "all", label: "Subtitles for every language", note: "Switchable tracks, plus the original" },
                  { value: "none", label: "No subtitles", note: "Audio tracks only" },
                ]}
                onChange={setWithSubs}
              />
            </div>
          ) : (
          <>
          <div>
            <p className={`mb-2 ${SECTION_LABEL}`}>Audio</p>
            <RailCards
              label="Audio"
              columns={3}
              className="max-sm:!grid-cols-1"
              value={audioMode}
              options={AUDIO_MODE_OPTIONS.map((opt) => ({ value: opt.id, label: opt.title, note: opt.desc }))}
              onChange={setAudioMode}
            />
          </div>

          <div>
            <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <p className={SECTION_LABEL}>Subtitles</p>
              {(currentJob.srtText || currentJob.sourceSrtText || currentJob.dualSrtText) && (
                <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-muted">
                  <span className="mr-0.5">Download</span>
                  {currentJob.srtText && (
                    <ToolText
                      onClick={() => onDownloadText(currentJob.srtText, `${stem}-${currentJob.targetLanguage}.srt`)}
                    >
                      Translated
                    </ToolText>
                  )}
                  {currentJob.sourceSrtText && (
                    <ToolText onClick={() => onDownloadText(currentJob.sourceSrtText, `${stem}-original.srt`)}>Original</ToolText>
                  )}
                  {currentJob.dualSrtText && (
                    <ToolText onClick={() => onDownloadText(currentJob.dualSrtText, `${stem}-dual.srt`)}>Both</ToolText>
                  )}
                </div>
              )}
            </div>

            <RailCards
              label="Subtitles"
              columns={2}
              className="[&>button:last-child:nth-child(odd)]:col-span-2"
              value={subtitleMode}
              options={SUBTITLE_MODE_OPTIONS.map((opt) => ({
                value: opt.id,
                label: opt.title,
                note: opt.desc,
                disabled: opt.id !== "none" && !currentJob.srtText && !currentJob.sourceSrtText,
              }))}
              onChange={setSubtitleMode}
            />
          </div>
          </>
          )}
        </div>

        {/* What the key below is doing, or made: always in view. */}
        {bindStage && (
          <p role="status" className="flex shrink-0 items-center gap-2.5 border-t border-line px-5 py-3 text-[14px] font-medium sm:px-6">
            <Loader2 size={16} className="animate-spin" aria-hidden />
            <span>{bindStage}</span>
          </p>
        )}
        {bindError && (
          <div className="shrink-0 border-t border-line px-5 pt-3 sm:px-6">
            <Note tone="error">{bindError}</Note>
          </div>
        )}
        {boundResult && (
          <ResultCard className="sm:!px-2" title="Video ready" meta={`${boundResult.fileName} · ${formatBytes(boundResult.blob.size)}`}>
            {boundResult.blob.size <= 45 * 1024 * 1024 && !boundResult.savedToVault && (
              <ResultButton
                onClick={() => void handleSaveToVault()}
                disabled={savingVault}
                icon={
                  savingVault ? (
                    <Loader2 size={16} className="animate-spin" aria-hidden />
                  ) : (
                    <Cloud size={16} aria-hidden />
                  )
                }
              >
                Keep 24 hours
              </ResultButton>
            )}
            <ResultButton loud href={boundResult.url} filename={boundResult.fileName} icon={<Download size={16} aria-hidden />}>
              Download
            </ResultButton>
          </ResultCard>
        )}

        <div className={`flex flex-wrap items-center justify-between gap-3 px-5 py-4 sm:px-6 ${bindError ? "" : "border-t border-line"}`}>
          <p className="text-[13px] text-muted">Made on this device. Your video is not uploaded.</p>
          <div className="flex items-center gap-2 max-sm:w-full max-sm:[&>*]:flex-1">
            <button type="button" onClick={onClose} className={buttonClasses("secondary", "lg")}>
              Close
            </button>
            <button
              type="button"
              onClick={() => void handleRunBind()}
              disabled={!selectedVideo || !checkResult?.matches || binding || checking}
              aria-busy={binding || undefined}
              className={buttonClasses(boundResult ? "secondary" : "accent", "lg")}
            >
              {binding ? (
                <Loader2 size={15} className="animate-spin" aria-hidden />
              ) : (
                <Film size={15} aria-hidden />
              )}
              {binding ? "Creating video…" : boundResult ? "Create again" : "Create video"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
