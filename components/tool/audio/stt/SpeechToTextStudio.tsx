"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AudioLines,
  Check,
  Clipboard,
  Download,
  FileText,
  Loader2,
  Mic,
  RotateCcw,
  X,
} from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  FileRow,
  Note,
  PrimaryAction,
  ResultButton,
  ResultCard,
  SecondaryAction,
  StartOverAction,
  StudioFrame,
  StudioStage,
} from "@/components/tool/kit";
import { DropChip, Dropzone } from "@/components/tool/kit/Dropzone";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { useAudioFile } from "@/components/tool/audio/useAudioFile";
import { fileFormatLabel, formatBytes, formatTime } from "@/components/tool/audio/format";
import { SttControls } from "./SttControls";
import { apiFetch } from "@/lib/worker/client";
import {
  DEFAULT_STT_SETTINGS,
  STT_LANGUAGES,
  formatSttOutput,
  type SttResult,
  type SttSettings,
} from "./model";

type SttStatus =
  | { phase: "idle" }
  | { phase: "running" }
  | { phase: "done"; result: SttResult }
  | { phase: "error"; message: string };

function downloadTranscript(text: string, filename: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    a.remove();
  }, 500);
}

export function SpeechToTextStudio({ maxSizeMB = 50 }: { maxSizeMB?: number }) {
  const { item, error, dragging, inputRef, openPicker, onPick, onDragOver, onDragLeave, onDrop, clear } =
    useAudioFile({ maxSizeMB, maxDurationMin: 30 });
  const [settings, setSettings] = useState<SttSettings>(DEFAULT_STT_SETTINGS);
  const [status, setStatus] = useState<SttStatus>({ phase: "idle" });
  const [editedText, setEditedText] = useState("");
  const [copied, setCopied] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();

  const language = STT_LANGUAGES.find((entry) => entry.value === settings.language)?.label ?? "Auto-detect";

  function patch(next: Partial<SttSettings>) {
    setSettings((current) => ({ ...current, ...next }));
  }

  const formattedText = useMemo(() => {
    if (status.phase !== "done") return "";
    return formatSttOutput(status.result, settings);
  }, [status, settings]);

  useEffect(() => {
    if (status.phase === "done") {
      setEditedText(formattedText);
    } else {
      setEditedText("");
    }
  }, [status.phase, formattedText]);

  // Reset transcript when the audio file changes or is cleared
  useEffect(() => {
    abortRef.current?.abort();
    setStatus({ phase: "idle" });
    setEditedText("");
  }, [item?.id]);

  const isEdited = status.phase === "done" && editedText !== formattedText;
  const isRunning = status.phase === "running";
  const isDone = status.phase === "done";
  const isError = status.phase === "error";

  async function handleRun() {
    if (!item) return;

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setStatus({ phase: "running" });

    try {
      const formData = new FormData();
      formData.append("file", item.file);
      formData.append("settings", JSON.stringify(settings));

      const response = await apiFetch("/api/audio/stt", {
        method: "POST",
        body: formData,
        signal: controller.signal,
      });

      const payload = (await response.json().catch(() => null)) as
        | (SttResult & { error?: string })
        | null;

      if (!response.ok) {
        throw new Error(payload?.error || `Transcription failed (${response.status}).`);
      }

      if (!payload) {
        throw new Error("Empty response from transcription service.");
      }

      setStatus({ phase: "done", result: payload });
    } catch (err) {
      if (controller.signal.aborted) return;
      const message = err instanceof Error ? err.message : "Transcription failed.";
      setStatus({ phase: "error", message });
    }
  }

  function handleCopy() {
    if (!isDone || !editedText) return;
    navigator.clipboard.writeText(editedText).then(() => {
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    });
  }

  function handleDownload() {
    if (!isDone || !editedText) return;
    const base = item?.name.replace(/\.[^.]+$/, "") ?? "transcript";
    downloadTranscript(editedText, `${base}.${settings.format}`);
  }

  function handleStartOver() {
    abortRef.current?.abort();
    clear();
    setStatus({ phase: "idle" });
    setEditedText("");
  }

  const fileMeta = item
    ? [
        formatBytes(item.size),
        item.duration ? formatTime(item.duration) : "reading…",
        item.sampleRate ? `${(item.sampleRate / 1000).toFixed(1)} kHz` : null,
        item.channels ? (item.channels === 1 ? "mono" : "stereo") : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const resultMeta =
    status.phase === "done"
      ? [
          settings.format.toUpperCase(),
          status.result.detectedLanguage ? status.result.detectedLanguage.toUpperCase() : language,
          isEdited ? "Edited" : null,
        ]
          .filter(Boolean)
          .join(" · ")
      : "";

  return (
    <StudioFrame id="speech-to-text" label="Speech to text studio">
      <StudioStage flush>
        <span aria-hidden className="hidden" data-error={error} />

        {!item ? (
          <Dropzone
            title="Drop audio to transcribe"
            description="Interviews, calls, lectures and voice notes become text or subtitles."
            buttonLabel="Choose audio"
            limits={`MP3, WAV, M4A or OGG · up to ${maxSizeMB} MB and 30 minutes`}
            note="Waveform loads in your browser. Audio is transcribed when you run."
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            chips={
              <>
                <DropChip>TXT · SRT · VTT</DropChip>
                <DropChip>Speaker labels</DropChip>
                <DropChip>Timestamps</DropChip>
              </>
            }
          />
        ) : (
          <div
            className="relative flex min-h-0 flex-1 flex-col"
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <FileRow
              flush
              className="shrink-0 border-b border-line"
              icon={<AudioLines size={17} aria-hidden />}
              name={item.name}
              meta={fileMeta}
              onReplace={() => openPicker()}
              onRemove={handleStartOver}
            />

            <AudioPlayer
              src={item.url}
              duration={item.duration}
              peaks={item.peaks}
              fileName={item.name}
              formatLabel={fileFormatLabel(item.file)}
              className="min-h-[260px] lg:max-h-[42%] lg:min-h-[230px]"
            />

            <div className="fb-corners relative flex min-h-[240px] flex-1 flex-col border-t border-line bg-panel">
              {status.phase === "idle" && (
                <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
                  <span className="grid h-12 w-12 shrink-0 place-items-center bg-ink text-white">
                    <FileText size={22} strokeWidth={1.6} aria-hidden />
                  </span>
                  <p className="fb-wide mt-5 text-[19px]">The transcript lands here</p>
                  <p className="mt-3 max-w-[320px] text-[14.5px] leading-relaxed text-muted">
                    {settings.format.toUpperCase()} · {language}
                    {settings.speakers ? " · speaker labels" : ""}
                  </p>
                </div>
              )}

              {isRunning && (
                <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 py-8 text-center">
                  <Loader2 size={28} className="animate-spin text-accent" aria-hidden />
                  <p className="text-[14.5px] font-medium">Transcribing audio…</p>
                  <p className="max-w-[280px] text-[13px] text-muted">
                    Generating {settings.format.toUpperCase()} transcript
                    {settings.speakers ? " with speaker labels" : ""}.
                  </p>
                </div>
              )}

              {isError && (
                <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-8 text-center">
                  <span className="grid h-12 w-12 shrink-0 place-items-center bg-danger-soft text-danger">
                    <X size={22} aria-hidden />
                  </span>
                  <div>
                    <p className="text-[15px] font-semibold">Transcription failed</p>
                    <p className="mt-2 max-w-[320px] text-[13px] leading-relaxed text-muted">
                      {status.message}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleRun}
                    className="mt-1 inline-flex h-9 items-center gap-2 border border-line-strong px-4 text-[12.5px] font-medium uppercase transition-colors hover:border-ink hover:bg-ink hover:text-white"
                  >
                    Try again
                  </button>
                </div>
              )}

              {isDone && (
                <div className="flex min-h-0 flex-1 flex-col">
                  <ResultCard
                    title={
                      status.result.utterances.length
                        ? `${status.result.utterances.length} segment${status.result.utterances.length === 1 ? "" : "s"} transcribed`
                        : "Transcript ready"
                    }
                    meta={resultMeta}
                  >
                    {isEdited && (
                      <ResultButton
                        onClick={() => setEditedText(formattedText)}
                        icon={<RotateCcw size={14} aria-hidden />}
                        loud={false}
                        label="Reset edits"
                      >
                        Reset
                      </ResultButton>
                    )}
                    {(editedText || formattedText) && (
                      <>
                        <ResultButton
                          onClick={handleCopy}
                          disabled={!editedText}
                          icon={copied ? <Check size={15} aria-hidden /> : <Clipboard size={15} aria-hidden />}
                          loud={false}
                          label={copied ? "Copied!" : "Copy transcript"}
                        >
                          {copied ? "Copied" : "Copy"}
                        </ResultButton>
                        <ResultButton
                          onClick={handleDownload}
                          disabled={!editedText}
                          icon={<Download size={15} aria-hidden />}
                          loud
                          label={`Download .${settings.format}`}
                        >
                          Save
                        </ResultButton>
                      </>
                    )}
                  </ResultCard>

                  {formattedText || editedText ? (
                    <div className="relative flex min-h-0 flex-1 flex-col">
                      <textarea
                        value={editedText}
                        onChange={(e) => setEditedText(e.target.value)}
                        aria-label="Transcript text"
                        spellCheck={false}
                        placeholder="Edit transcript before copying or saving…"
                        className="min-h-0 w-full flex-1 resize-none bg-transparent p-5 text-[13.5px] leading-relaxed font-mono text-ink outline-none selection:bg-accent/20"
                      />
                    </div>
                  ) : (
                    <div className="flex flex-1 items-center justify-center p-6 text-center">
                      <p className="text-[14px] text-muted">No speech was detected in this audio file.</p>
                    </div>
                  )}
                </div>
              )}
            </div>

            {dragging ? <DropOver label="Drop to replace" /> : null}
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.wav,.m4a,.ogg"
          tabIndex={-1}
          aria-label="Choose an audio file to transcribe"
          className="sr-only"
          onChange={onPick}
        />

        {error ? <Note tone="error" className="m-3 shrink-0">{error}</Note> : null}
      </StudioStage>

      <StudioRail
        label="Transcript settings"
        action={
          !isDone ? (
            <>
              <PrimaryAction
                label="Transcribe audio"
                busyLabel="Transcribing…"
                icon={<Mic size={18} aria-hidden />}
                busy={isRunning}
                disabled={!item || isRunning}
                onClick={handleRun}
              />
              {item && (
                <ActionRow>
                  <StartOverAction onClick={handleStartOver} />
                </ActionRow>
              )}
            </>
          ) : (
            <>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={!editedText}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-2 border border-line-strong bg-panel px-3 text-[12.5px] font-medium uppercase transition-colors hover:border-ink hover:bg-ink hover:text-white disabled:pointer-events-none disabled:opacity-40"
                >
                  {copied ? <Check size={14} aria-hidden /> : <Clipboard size={14} aria-hidden />}
                  {copied ? "Copied!" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={!editedText}
                  className="inline-flex h-11 flex-1 items-center justify-center gap-2 border border-ink bg-ink px-3 text-[12.5px] font-medium uppercase text-white transition-colors hover:bg-transparent hover:text-ink disabled:pointer-events-none disabled:opacity-40"
                >
                  <Download size={14} aria-hidden />
                  Save .{settings.format}
                </button>
              </div>
              <ActionRow>
                <StartOverAction onClick={handleStartOver} />
                <SecondaryAction onClick={handleRun} icon={<Mic size={14} aria-hidden />}>
                  Re-run
                </SecondaryAction>
              </ActionRow>
            </>
          )
        }
      >
        <div className="space-y-7">
          <SttControls settings={settings} onPatch={patch} />
        </div>
      </StudioRail>
    </StudioFrame>
  );
}
