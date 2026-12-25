"use client";

import { useEffect, useRef, useState, type DragEvent } from "react";
import { Check, Cloud, Download, Film, Loader2 } from "lucide-react";
import { formatBytes, formatTime } from "@/components/tool/audio/format";
import { Note, Segmented, ToolText } from "@/components/tool/kit";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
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
import { DubSheet } from "./DubSheet";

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

const AUDIO_MODES: { value: DubBindAudioMode; label: string; line: string }[] = [
  { value: "keep_both", label: "Both, to switch", line: "Two tracks. Your player lets you change between the dub and the original." },
  { value: "mix_ducked", label: "Mixed", line: "The original plays quietly under the dub." },
  { value: "replace", label: "Dub only", line: "The original sound is removed." },
];

/** Which words, and whether they are part of the picture: together one of the seven subtitle modes. */
type Words = "both" | "translated" | "original" | "none";
const WORDS: { value: Words; label: string }[] = [
  { value: "both", label: "Both" },
  { value: "translated", label: "Translated" },
  { value: "original", label: "Original" },
  { value: "none", label: "None" },
];
const wordsOf = (mode: DubBindSubtitleMode): Words =>
  mode === "none" ? "none" : mode === "soft_both" || mode === "burn_dual" ? "both" : mode.endsWith("translated") ? "translated" : "original";
const modeOf = (words: Words, burned: boolean): DubBindSubtitleMode =>
  words === "none" ? "none" : burned ? (words === "both" ? "burn_dual" : `burn_${words}`) : `soft_${words}`;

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
  /** The switch is remembered while "None" is picked. */
  const [burned, setBurned] = useState(false);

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
    setAudioMode("keep_both");
    setBurned(false);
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

  const words = wordsOf(subtitleMode);
  const hasWords = Boolean(currentJob.srtText || currentJob.sourceSrtText);
  const facts = `${currentJob.sourceVideoName}, ${formatTime(currentJob.durationSeconds, false)}, ${targetLabel}`;

  return (
    <DubSheet
      titleId="bind-modal-title"
      title={multi ? `Put all ${multi.length} languages in your video` : `Put the ${targetLabel} dub in your video`}
      facts={facts}
      closeLabel="Close bind dialog"
      holdEscape={binding || savingVault || Boolean(boundResult)}
      onClose={onClose}
      width={680}
      end={
        <div className="dub-sheet-end">
          <div className="min-w-0 flex-1 basis-[220px]">
            {bindError ? (
              <Note tone="error">{bindError}</Note>
            ) : bindStage ? (
              <p role="status" className="flex items-center gap-2.5 text-[15px] font-medium">
                <Loader2 size={18} className="shrink-0 animate-spin" aria-hidden />
                {bindStage}
              </p>
            ) : boundResult ? (
              <p role="status" className="min-w-0">
                <span className="app-big !text-[34px]">{formatBytes(boundResult.blob.size)}</span>
                <span className="mt-1 block truncate text-[14px] text-muted">{boundResult.fileName}</span>
              </p>
            ) : (
              <p className="text-[14.5px] leading-[1.45] text-muted">Made on this device. Your video is not uploaded.</p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full">
            {boundResult && boundResult.blob.size <= 45 * 1024 * 1024 ? (
              <button type="button" onClick={() => void handleSaveToVault()} disabled={savingVault || boundResult.savedToVault} className="dub-go is-calm">
                {savingVault ? <Loader2 size={18} className="animate-spin" aria-hidden /> : boundResult.savedToVault ? <Check size={18} aria-hidden /> : <Cloud size={18} aria-hidden />}
                {boundResult.savedToVault ? "Kept 24 hours" : "Keep 24 hours"}
              </button>
            ) : null}
            {boundResult ? (
              <>
                <button type="button" onClick={() => void handleRunBind()} disabled={!checkResult?.matches || binding || checking} aria-busy={binding || undefined} className="dub-go is-calm">
                  Create again
                </button>
                <a href={boundResult.url} download={boundResult.fileName} className="dub-go">
                  <Download size={18} aria-hidden />
                  Download
                </a>
              </>
            ) : (
              <button
                type="button"
                onClick={() => void handleRunBind()}
                disabled={!selectedVideo || !checkResult?.matches || binding || checking}
                aria-busy={binding || undefined}
                className="dub-go"
              >
                {binding ? <Loader2 size={18} className="animate-spin" aria-hidden /> : <Film size={18} aria-hidden />}
                {binding ? "Creating video…" : "Create video"}
              </button>
            )}
          </div>
        </div>
      }
    >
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
      <div className="space-y-8">
        <div
          data-room="video"
          data-over={dragging || undefined}
          className="dub-film in-room"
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
        >
          {selectedVideo ? <FilmPicture file={selectedVideo} /> : null}
          <div className="min-w-0 flex-1 basis-[180px]">
            <p className="truncate text-[16px] font-medium tracking-[-0.012em]">{selectedVideo ? selectedVideo.name : "Choose or drop the original video"}</p>
            <p className="fb-num mt-0.5 flex items-center gap-2 text-[14.5px]" style={{ color: "var(--on-room-2)" }} role={checking ? "status" : undefined}>
              {!selectedVideo
                ? `It should be about ${formatTime(currentJob.durationSeconds, false)} long.`
                : checking
                  ? "Checking its length…"
                  : checkResult
                    ? `${formatTime(checkResult.videoDuration, false)}, ${checkResult.matches ? "the same length as the dub" : "not as long as the dub"}`
                    : formatBytes(selectedVideo.size)}
              {checkResult?.matches && !checking ? <Check size={16} strokeWidth={2.8} aria-hidden /> : null}
            </p>
          </div>
          <button type="button" onClick={() => inputRef.current?.click()} className="snd-key is-pill">
            {selectedVideo ? "Choose another" : "Choose a video"}
          </button>
        </div>
        {checkResult && !checkResult.matches ? (
          <Note tone="error" className="!mt-3">
            {checkResult.message}
          </Note>
        ) : null}
        {checkError ? (
          <Note tone="error" className="!mt-3">
            {checkError}
          </Note>
        ) : null}

        {multi ? (
          <div>
            <p className="mb-3 text-[16px] font-medium">Subtitles</p>
            <Segmented
              label="Subtitles"
              value={withSubs}
              options={[
                { value: "all", label: "For every language" },
                { value: "none", label: "None" },
              ]}
              onChange={setWithSubs}
            />
            <p className="mt-3 text-[14.5px] leading-[1.45] text-muted">
              Every language is a track of its own, then the original. {getDubLanguageLabel(multi[0].targetLanguage)} plays first.
            </p>
          </div>
        ) : (
          <>
            <div>
              <p className="mb-3 text-[16px] font-medium">Sound</p>
              <Segmented label="Audio" value={audioMode} options={AUDIO_MODES.map(({ value, label }) => ({ value, label }))} onChange={setAudioMode} />
              <p className="mt-3 text-[14.5px] leading-[1.45] text-muted">{AUDIO_MODES.find((mode) => mode.value === audioMode)?.line}</p>
            </div>

            <div>
              <p className="mb-3 text-[16px] font-medium">Subtitles</p>
              <Segmented
                label="Subtitles"
                value={words}
                options={hasWords ? WORDS : WORDS.slice(3)}
                onChange={(next) => setSubtitleMode(modeOf(next, burned))}
              />
              {words === "none" ? null : (
                <div className="mt-4">
                  <RailSwitch
                    label="Always visible, as part of the picture (slower)"
                    checked={burned}
                    onChange={(on) => {
                      setBurned(on);
                      setSubtitleMode(modeOf(words, on));
                    }}
                  />
                </div>
              )}
              {hasWords ? (
                <div className="dub-group mt-5">
                  <span>As files</span>
                  {currentJob.srtText ? (
                    <ToolText onClick={() => onDownloadText(currentJob.srtText, `${stem}-${currentJob.targetLanguage}.srt`)} className="dub-pill">
                      Translated
                    </ToolText>
                  ) : null}
                  {currentJob.sourceSrtText ? (
                    <ToolText onClick={() => onDownloadText(currentJob.sourceSrtText, `${stem}-original.srt`)} className="dub-pill">
                      Original
                    </ToolText>
                  ) : null}
                  {currentJob.dualSrtText ? (
                    <ToolText onClick={() => onDownloadText(currentJob.dualSrtText, `${stem}-dual.srt`)} className="dub-pill">
                      Both
                    </ToolText>
                  ) : null}
                </div>
              ) : null}
            </div>
          </>
        )}
      </div>
    </DubSheet>
  );
}

/** A still of the picked video, so it is plain which one it is. */
function FilmPicture({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return url ? <video src={`${url}#t=0.5`} muted playsInline preload="metadata" aria-hidden tabIndex={-1} /> : null;
}
