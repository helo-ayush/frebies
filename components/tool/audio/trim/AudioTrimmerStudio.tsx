"use client";

import { useEffect, useRef, useState } from "react";
import { Scissors, X } from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { RailSlider } from "@/components/tool/studio/RailSlider";
import {
  ActionRow,
  DownloadAction,
  Field,
  PrimaryAction,
  SecondaryAction,
  Segmented,
  StudioFrame,
  StudioStage,
} from "@/components/tool/kit";
import { Outcome } from "@/components/tool/kit/Outcome";
import { Working } from "@/components/tool/kit/Working";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailHint, RailLabel, RailPick, RailReset } from "@/components/tool/studio/RailControls";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import { AudioDropzone } from "@/components/tool/audio/AudioDropzone";
import { AudioFileMeta } from "@/components/tool/audio/AudioFileMeta";
import { AudioPlayer, type AudioSelection } from "@/components/tool/audio/AudioPlayer";
import { RoomFailure, RoomNote, RoomSwitch, SoundStage, useLater } from "@/components/tool/audio/SoundStage";
import {
  estimateEncodedBytes,
  estimatePcmBytes,
  fileFormatLabel,
  formatBytes,
  formatTime,
  parseTimeInput,
} from "@/components/tool/audio/format";
import { asFileList } from "@/lib/held-file";
import {
  DEFAULT_TRIM_SETTINGS,
  TRIM_BITRATES,
  TRIM_FORMATS,
  trimFormatName,
  type TrimFormat,
  type TrimSettings,
} from "./model";
import { AudioCancelled, failureMessage } from "../converter/local-engine";
import { readingLabel, useAudioSource } from "../converter/useAudioSource";
import { trimAudio } from "./engine";

type Phase = "idle" | "running" | "done" | "error";

type TrimOutcome = {
  url: string;
  size: number;
  duration: number;
  /** Where it was in the original, 0 to 1. */
  view: [number, number];
  format: TrimFormat;
  bitrate: number;
  baseName: string;
  release: () => void;
};

const STRUCTURAL_KEYS: (keyof TrimSettings)[] = [
  "format",
  "bitrate",
  "fadeIn",
  "fadeOut",
  "metadata",
];

const FORMAT_NOTES: Record<TrimFormat, string> = {
  mp3: "Plays everywhere. Small files.",
  wav: "Uncompressed and lossless. Large files.",
  m4a: "AAC audio. Best for iPhone, Mac and iTunes.",
  ogg: "Open format. Good for the web and games.",
};

const BITRATE_NOTES: Record<number, string> = { 128: "speech", 192: "music", 320: "best" };

const FORMAT_OPTIONS = TRIM_FORMATS.map((format) => ({
  value: format.value,
  label: format.label,
  title: format.hint,
}));

export function AudioTrimmerStudio() {
  const { item, error, setError, dragging, inputRef, accept, openPicker, onPick, onDragOver, onDragLeave, onDrop, clear, engine } =
    useAudioSource();
  useHeldFile(item?.file ?? null, (file, _settings, more) => accept(asFileList(file, more)));
  const [settings, setSettings] = useState<TrimSettings>(DEFAULT_TRIM_SETTINGS);
  const [selection, setSelection] = useState<AudioSelection | null>(null);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState({ value: 0, label: "Preparing…" });
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<TrimOutcome | null>(null);
  const [stale, setStale] = useState(false);
  const [listen, setListen] = useState<"before" | "after">("before");
  const initializedRef = useRef<string | null>(null);

  const resultRef = useRef<TrimOutcome | null>(null);
  const runIdRef = useRef(0);

  resultRef.current = result;

  function revokeResult() {
    if (resultRef.current) {
      resultRef.current.release();
      resultRef.current = null;
    }
    setResult(null);
  }

  // A fresh source file starts with a 20%–80% selection.
  useEffect(() => {
    if (!item) {
      setSelection(null);
      initializedRef.current = null;
      return;
    }
    if (item.duration <= 0 || initializedRef.current === item.id) return;
    initializedRef.current = item.id;
    const start = Math.max(0, item.duration * 0.2);
    const end = Math.min(item.duration, Math.max(start + 0.2, item.duration * 0.8));
    setSelection({ start, end });
  }, [item]);

  // A new source file invalidates any previous trim (the file hook has already stopped its run).
  useEffect(() => {
    runIdRef.current += 1;
    revokeResult();
    setPhase("idle");
    setRunError(null);
    setStale(false);
    setProgress({ value: 0, label: "Preparing…" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id]);

  useEffect(
    () => () => {
      resultRef.current?.release();
    },
    [],
  );

  const trimDuration = selection ? Math.max(0, selection.end - selection.start) : 0;
  const estimated = item
    ? settings.format === "wav"
      ? estimatePcmBytes(
          trimDuration,
          item.sampleRate || 44100,
          item.channels || 2,
          item.analysis?.pcm?.bits ?? 16,
        )
      : estimateEncodedBytes(trimDuration, settings.bitrate)
    : 0;
  const minGap = item ? Math.min(0.2, item.duration / 20) : 0.2;
  const sourceFormat = item ? fileFormatLabel(item.file) : "—";
  const lossless = settings.format === "wav";
  const busy = phase === "running";
  const reading = Boolean(item?.decoding);
  const canRun = Boolean(item?.analysis && selection && trimDuration > 0 && !busy);
  const decodeFailed = Boolean(item && !item.decoding && !item.analysis);

  function patch(next: Partial<TrimSettings>) {
    setSettings((current) => ({ ...current, ...next }));
    if (STRUCTURAL_KEYS.some((key) => next[key] !== undefined)) setStale(true);
    setRunError(null);
  }

  function updateSelection(next: AudioSelection) {
    setSelection(next);
    setStale(true);
  }

  function resetSelection() {
    if (!item) return;
    updateSelection({
      start: item.duration * 0.2,
      end: Math.min(item.duration, Math.max(item.duration * 0.2 + 0.2, item.duration * 0.8)),
    });
  }

  async function runTrim() {
    const analysis = item?.analysis;
    if (!item || !analysis || !selection || busy || !canRun) return;
    const usedSelection = { ...selection };
    const usedSettings = { ...settings };
    setPhase("running");
    setProgress({ value: 0, label: "Preparing…" });
    setRunError(null);
    setStale(false);
    const runId = ++runIdRef.current;

    try {
      const output = await trimAudio(
        engine(),
        item.file,
        analysis,
        usedSelection,
        usedSettings,
        item.name,
        (value, label) => {
          if (runIdRef.current === runId) setProgress({ value, label });
        },
      );
      if (runIdRef.current !== runId) {
        output.release();
        return;
      }
      const total = item.duration || 1;
      const outcome: TrimOutcome = {
        url: output.url,
        size: output.size,
        duration: usedSelection.end - usedSelection.start,
        view: [usedSelection.start / total, usedSelection.end / total],
        format: usedSettings.format,
        bitrate: usedSettings.bitrate,
        baseName: item.name.replace(/\.[^.]+$/, ""),
        release: output.release,
      };
      revokeResult();
      resultRef.current = outcome;
      setResult(outcome);
      setListen("after");
      setPhase("done");
      setProgress({ value: 1, label: "Done" });
    } catch (trimError) {
      if (trimError instanceof AudioCancelled || runIdRef.current !== runId) {
        if (runIdRef.current === runId) setPhase("idle");
        return;
      }
      setRunError(failureMessage(trimError, "trim"));
      setPhase("error");
    }
  }

  function cancelRun() {
    runIdRef.current += 1;
    engine().cancel();
    setPhase("idle");
    setProgress({ value: 0, label: "Preparing…" });
  }

  /** Back to the handles, without the file that was made. */
  function discardResult() {
    revokeResult();
    setPhase("idle");
    setStale(false);
    setListen("before");
  }

  function startOver() {
    clear();
    setRunError(null);
  }

  const downloadName = result ? `${result.baseName}-trimmed.${result.format}` : "";
  const estimateLine =
    item && estimated > 0
      ? `About ${formatBytes(estimated)} · ${lossless ? "lossless" : `${settings.bitrate} kbps`}`
      : null;
  const showDownload = Boolean(result && !stale && !busy);

  const problem =
    runError && phase === "error"
      ? runError
      : decodeFailed
        ? (item?.problem ?? "This file could not be read in your browser. Try an MP3, WAV, M4A or OGG file.")
        : null;

  // Only what takes longer than a moment is shown at work.
  const stage = busy ? progress.label : reading ? (item?.stage ?? "") : "";
  const gettingEngine = /engine/i.test(stage);
  const showEngine = useLater(gettingEngine);
  const showJob = useLater((busy || reading) && !gettingEngine);
  const share = busy ? progress.value : (item?.progress ?? 0);
  const after = listen === "after" ? result : null;

  return (
    <StudioFrame id="audio-trim" className="max-lg:bg-panel" label="Audio trimming studio">
      <StudioStage flush>
        <span
          aria-hidden
          className="hidden"
          data-success={result && !stale ? `trimmed-${runIdRef.current}` : undefined}
          data-error={runError ?? (decodeFailed ? "decode-failed" : error ?? undefined)}
        />

        {!item ? (
          <AudioDropzone
            title="Drop audio to trim"
            description="Slide the two handles, listen, and save the part between them."
            buttonLabel="Choose audio"
            limits="MP3, WAV, M4A or OGG · no size limit"
            problem={error}
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          />
        ) : (
          <SoundStage
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            head={
              <AudioFileMeta item={item} formatLabel={sourceFormat} onReplace={() => openPicker()} onRemove={startOver}>
                {result ? (
                  <RoomSwitch
                    label="Listen to"
                    options={[
                      { value: "before", label: "Original" },
                      { value: "after", label: "Trimmed" },
                    ]}
                    value={listen}
                    onChange={setListen}
                  />
                ) : null}
              </AudioFileMeta>
            }
            note={
              error ? (
                <RoomNote onClose={() => setError(null)}>{error}</RoomNote>
              ) : runError ? (
                <RoomNote onClose={() => setRunError(null)}>{runError}</RoomNote>
              ) : null
            }
            cover={
              decodeFailed ? (
                <RoomFailure
                  title="That file won’t open."
                  action={
                    <>
                      <button type="button" onClick={() => openPicker()} className="fb-run !w-auto">
                        Choose another
                      </button>
                      <button type="button" onClick={() => accept(asFileList(item.file))} className="snd-key is-pill !h-[46px]">
                        Try again
                      </button>
                    </>
                  }
                >
                  {item.problem ?? "This file could not be read in your browser. Try an MP3, WAV, M4A or OGG file."}
                </RoomFailure>
              ) : showEngine ? (
                <Working
                  label="Getting the audio engine"
                  detail="It comes once, about 32 MB. Your audio stays on this device."
                  progress={share}
                />
              ) : null
            }
          >
            <AudioPlayer
              src={after ? after.url : item.url}
              duration={after ? after.duration : item.duration}
              peaks={item.peaks}
              view={after?.view}
              fileName={after ? "Trimmed audio" : item.name}
              selection={after ? undefined : (selection ?? undefined)}
              onSelectionChange={after ? undefined : updateSelection}
              loopSelection={!after}
              fades={after ? undefined : { in: settings.fadeIn, out: settings.fadeOut }}
              job={showJob ? { value: share, label: busy ? stageLabel(progress.label) : "Reading audio" } : null}
              cheer={result?.url}
            />
          </SoundStage>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="audio/mpeg,audio/wav,audio/x-wav,audio/mp4,audio/x-m4a,audio/ogg,.mp3,.wav,.m4a,.ogg"
          tabIndex={-1}
          aria-label="Choose an audio file"
          className="sr-only"
          onChange={onPick}
        />
      </StudioStage>

      <StudioRail
        label="Trim settings"
        action={
          showDownload && result ? (
            <>
              <DownloadAction
                href={result.url}
                filename={downloadName}
                label={`Download ${result.format.toUpperCase()}`}
                hint={
                  <Outcome
                    value={result.duration}
                    figure={formatTime(result.duration, true)}
                    word="kept"
                    line={`${formatBytes(result.size)} · ${formatTime(Math.max(0, item!.duration - result.duration), true)} cut away`}
                    share={result.view[1] - result.view[0]}
                  />
                }
              />
              <ActionRow className="max-lg:hidden">
                <SecondaryAction onClick={discardResult} icon={<Scissors size={14} aria-hidden />}>
                  Change the cut
                </SecondaryAction>
              </ActionRow>
            </>
          ) : (
            <>
              <PrimaryAction
                label={
                  item && selection
                    ? `Trim to ${formatTime(trimDuration, true)} · ${trimFormatName(settings.format)}`
                    : "Trim audio"
                }
                busyLabel={busy ? stageLabel(progress.label) : readingLabel(item?.stage)}
                icon={<Scissors aria-hidden />}
                busy={busy || reading}
                progress={busy ? progress.value : reading ? item?.progress : undefined}
                disabled={!canRun}
                onClick={() => void runTrim()}
                hint={
                  !item
                    ? "Add an audio file to get started"
                    : decodeFailed
                      ? "This file can't be read. Try another one."
                      : stale && result
                        ? "Changed. Trim again to update the file."
                        : (estimateLine ?? "Reading audio…")
                }
              />
              {busy ? (
                <ActionRow>
                  <SecondaryAction onClick={cancelRun} icon={<X size={13} aria-hidden />}>
                    Cancel
                  </SecondaryAction>
                </ActionRow>
              ) : null}
            </>
          )
        }
      >
        <div className="space-y-7">
          {item && !decodeFailed ? (
            <div>
              <RailLabel value={`${selection ? formatTime(trimDuration, true) : "0:00.0"} of ${formatTime(item.duration, true)}`}>
                Keep
              </RailLabel>
              <div className="grid grid-cols-2 gap-2">
                <TimeField
                  label="Start"
                  value={selection?.start ?? 0}
                  min={0}
                  max={selection ? Math.max(0, selection.end - minGap) : 0}
                  disabled={!selection}
                  onCommit={(value) => {
                    if (selection) updateSelection({ ...selection, start: value });
                  }}
                />
                <TimeField
                  label="End"
                  value={selection?.end ?? 0}
                  min={selection ? Math.min(selection.start + minGap, selection.end) : 0}
                  max={item.duration}
                  disabled={!selection}
                  onCommit={(value) => {
                    if (selection) updateSelection({ ...selection, end: value });
                  }}
                />
              </div>
              {item.duration ? (
                <div className="-mb-3 mt-1.5">
                  <RailReset label="Reset the handles" onClick={resetSelection} />
                </div>
              ) : null}
            </div>
          ) : null}

          <Field label="Format">
            <Segmented
              label="Output format"
              options={FORMAT_OPTIONS}
              value={settings.format}
              onChange={(format) => patch({ format })}
            />
            <RailHint>{FORMAT_NOTES[settings.format]}</RailHint>
          </Field>

          {!lossless ? (
            <Field label="Bitrate" hint="kbps">
              <RailPick
                label="Bitrate"
                columns={3}
                value={settings.bitrate}
                options={TRIM_BITRATES.map((bitrate) => ({
                  value: bitrate,
                  label: bitrate,
                  note: BITRATE_NOTES[bitrate],
                  ariaLabel: `${bitrate} kbps, ${BITRATE_NOTES[bitrate]}`,
                }))}
                onChange={(bitrate) => patch({ bitrate })}
              />
            </Field>
          ) : null}

          <div className="space-y-3">
            <FadeSlider label="Fade in" value={settings.fadeIn} onChange={(fadeIn) => patch({ fadeIn })} />
            <FadeSlider label="Fade out" value={settings.fadeOut} onChange={(fadeOut) => patch({ fadeOut })} />
          </div>

          <div>
            <RailSection title="More options" defaultOpen={false}>
              <RailSwitch
                label="Name the track"
                description="Saves the file name as its title."
                checked={settings.metadata}
                onChange={(metadata) => patch({ metadata })}
              />
            </RailSection>
            <p className="mt-3 text-[13.5px] leading-[1.5] text-faint">The audio engine comes once, about 32 MB.</p>
          </div>
        </div>
      </StudioRail>
    </StudioFrame>
  );
}

/** "Trimming to MP3 · 40%" → "Trimming to MP3": the button shows the percentage itself. */
function stageLabel(label: string): string {
  if (/engine/i.test(label)) return "Getting ready";
  return label.replace(/\s*·\s*\d+%$/, "").replace(/…$/, "") || "Working";
}

/** Typed times: seconds ("95.5"), m:ss.d ("1:35.5"), or h:mm:ss.d for long files ("1:02:03.5"). */
function parseClock(text: string): number | null {
  const match = text.trim().match(/^(\d+):(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?$/);
  if (!match) return parseTimeInput(text);
  const [, hours, minutes, secs, fraction] = match;
  return Number(hours) * 3600 + Number(minutes) * 60 + Number(secs) + (fraction ? Number(`0.${fraction}`) : 0);
}

/** One editable edge of the part to keep. */
function TimeField({
  label,
  value,
  min,
  max,
  disabled,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(formatTime(value, true));

  useEffect(() => {
    setText(formatTime(value, true));
  }, [value]);

  function commit() {
    const parsed = parseClock(text);
    if (parsed === null) {
      setText(formatTime(value, true));
      return;
    }
    const next = Math.min(Math.max(min, parsed), max);
    setText(formatTime(next, true));
    onCommit(next);
  }

  /** The up and down keys move it like the handle: 0.1 s, or 1 s with Shift. */
  function nudge(by: number) {
    onCommit(Math.min(Math.max(min, value + by), max));
  }

  return (
    <label className="block min-w-0 cursor-text rounded-[18px] bg-hover px-4 pb-2 pt-3 transition-shadow focus-within:shadow-[inset_0_0_0_1.5px_rgb(var(--c-ink))]">
      <span className="block text-[13.5px] text-muted">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={text}
        disabled={disabled}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          nudge((event.shiftKey ? 1 : 0.1) * (event.key === "ArrowUp" ? 1 : -1));
        }}
        aria-label={`${label} time`}
        className="fb-bare app-count fb-num h-11 w-full min-w-0 !bg-transparent !text-[28px] outline-none disabled:opacity-50"
      />
    </label>
  );
}

function FadeSlider({
  label,
  value,
  onChange,
}: {
  label: string;
  value: number;
  onChange: (value: number) => void;
}) {
  return (
    <div>
      <RailLabel className="!mb-0" value={`${value.toFixed(1)} s`}>
        {label}
      </RailLabel>
      <RailSlider label={label} value={value} min={0} max={3} step={0.1} onValueChange={onChange} className="" />
    </div>
  );
}
