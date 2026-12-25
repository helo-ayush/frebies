"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowRightLeft, X } from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { TextRow } from "@/components/tool/document/DocumentKit";
import { RailSection } from "@/components/tool/studio/RailSection";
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
import { RailHint, RailPick } from "@/components/tool/studio/RailControls";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import { AudioDropzone } from "@/components/tool/audio/AudioDropzone";
import { AudioFileMeta } from "@/components/tool/audio/AudioFileMeta";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { RoomFailure, RoomNote, RoomSwitch, SoundStage, useLater } from "@/components/tool/audio/SoundStage";
import { fileFormatLabel, formatBytes } from "@/components/tool/audio/format";
import { asFileList } from "@/lib/held-file";
import {
  AUDIO_FORMATS,
  BIT_DEPTHS,
  BITRATES,
  DEFAULT_CONVERTER_SETTINGS,
  SAMPLE_RATES,
  bitrateLabel,
  estimateOutputBytes,
  formatName,
  isLossless,
  safeOutputName,
  supportsVbr,
  type AudioFormat,
  type BitDepth,
  type ChannelMode,
  type ConverterSettings,
} from "./model";
import { convertAudio } from "./engine";
import { AudioCancelled, failureMessage } from "./local-engine";
import { readingLabel, useAudioSource } from "./useAudioSource";

type Phase = "idle" | "running" | "done" | "error";

type ConversionOutcome = {
  url: string;
  size: number;
  duration: number;
  /** The part of the original it holds, 0 to 1: less than all of it when silence was trimmed. */
  view: [number, number];
  format: AudioFormat;
  baseName: string;
  release: () => void;
};

const STRUCTURAL_KEYS: (keyof ConverterSettings)[] = [
  "format",
  "bitrate",
  "vbr",
  "sampleRate",
  "channels",
  "bitDepth",
  "normalize",
  "trimSilence",
  "metadata",
  "title",
  "artist",
];

const FORMAT_NOTES: Record<AudioFormat, string> = {
  mp3: "Plays everywhere. Small files.",
  wav: "Uncompressed and lossless. Large files.",
  m4a: "AAC audio. Best for iPhone, Mac and iTunes.",
  ogg: "Open format. Good for the web and games.",
};

/** What the picked bitrate is good for. */
const BITRATE_NOTES: Record<number, string> = {
  64: "Enough for speech. The smallest file.",
  96: "Clear speech, small files.",
  128: "Fine for music on the go.",
  192: "Good for music.",
  320: "Keeps the most detail.",
};

const RATE_OPTIONS = SAMPLE_RATES.map((rate) => ({ value: String(rate.value), label: rate.label.replace(" kHz", ""), title: rate.label }));

const FORMAT_OPTIONS = AUDIO_FORMATS.map((format) => ({
  value: format.value,
  label: format.label,
  title: format.hint,
}));

const DEPTH_OPTIONS = BIT_DEPTHS.map((depth) => ({
  value: String(depth.value),
  label: depth.label,
  title: depth.hint,
}));

const CHANNEL_OPTIONS: { value: ChannelMode; label: string }[] = [
  { value: "stereo", label: "Stereo" },
  { value: "mono", label: "Mono" },
];

export function AudioConverterStudio() {
  const { item, error, setError, dragging, inputRef, accept, openPicker, onPick, onDragOver, onDragLeave, onDrop, clear, engine } =
    useAudioSource();
  useHeldFile(item?.file ?? null, (file, _settings, more) => accept(asFileList(file, more)));
  const [settings, setSettings] = useState<ConverterSettings>(DEFAULT_CONVERTER_SETTINGS);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState({ value: 0, label: "Preparing…" });
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<ConversionOutcome | null>(null);
  const [stale, setStale] = useState(false);
  const [listen, setListen] = useState<"after" | "before">("after");

  const resultRef = useRef<ConversionOutcome | null>(null);
  const runIdRef = useRef(0);

  resultRef.current = result;

  function revokeResult() {
    if (resultRef.current) {
      resultRef.current.release();
      resultRef.current = null;
    }
    setResult(null);
  }

  // A new source file invalidates any previous conversion (the file hook has already stopped its run).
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

  const lossless = isLossless(settings.format);
  const vbrAvailable = supportsVbr(settings.format);
  const vbrOn = settings.vbr && vbrAvailable;
  // What the labels and the size estimate describe: VBR only counts where the format has it.
  const shown: ConverterSettings = settings.vbr === vbrOn ? settings : { ...settings, vbr: false };
  const sourceFormat = item ? fileFormatLabel(item.file) : "—";
  const estimated = item ? estimateOutputBytes(shown, item.duration) : 0;
  const busy = phase === "running";
  const reading = Boolean(item?.decoding);
  const canRun = Boolean(item?.analysis && !busy);
  const decodeFailed = Boolean(item && !item.decoding && !item.analysis);
  const advancedSummary = `${SAMPLE_RATES.find((rate) => rate.value === settings.sampleRate)?.label} · ${settings.channels}`;

  function patch(next: Partial<ConverterSettings>) {
    setSettings((current) => ({ ...current, ...next }));
    if (STRUCTURAL_KEYS.some((key) => next[key] !== undefined)) setStale(true);
    setRunError(null);
  }

  async function runConversion() {
    const analysis = item?.analysis;
    if (!item || !analysis || busy || !canRun) return;
    const usedSettings = { ...settings };
    setPhase("running");
    setProgress({ value: 0, label: "Preparing…" });
    setRunError(null);
    setStale(false);
    const runId = ++runIdRef.current;

    try {
      const converted = await convertAudio(engine(), item.file, analysis, usedSettings, (value, label) => {
        if (runIdRef.current === runId) setProgress({ value, label });
      });
      if (runIdRef.current !== runId) {
        converted.output.release();
        return;
      }
      const total = analysis.duration || 1;
      const outcome: ConversionOutcome = {
        url: converted.output.url,
        size: converted.output.size,
        duration: Math.max(0, converted.end - converted.start),
        view: [converted.start / total, Math.min(1, converted.end / total)],
        format: usedSettings.format,
        baseName: item.name.replace(/\.[^.]+$/, ""),
        release: converted.output.release,
      };
      revokeResult();
      resultRef.current = outcome;
      setResult(outcome);
      setListen("after");
      setPhase("done");
      setProgress({ value: 1, label: "Done" });
    } catch (conversionError) {
      if (conversionError instanceof AudioCancelled || runIdRef.current !== runId) {
        if (runIdRef.current === runId) setPhase("idle");
        return;
      }
      setRunError(failureMessage(conversionError, "convert"));
      setPhase("error");
    }
  }

  function cancelRun() {
    runIdRef.current += 1;
    engine().cancel();
    setPhase("idle");
    setProgress({ value: 0, label: "Preparing…" });
  }

  function startOver() {
    clear();
    setRunError(null);
  }

  const downloadName = result
    ? `${safeOutputName(settings.outputName, result.baseName)}.${result.format}`
    : "";
  const target = `${formatName(settings.format)} · ${bitrateLabel(shown)}`;
  const estimateDelta = item ? comparedWith(item.size, estimated) : "";
  const estimateLine =
    item && estimated > 0
      ? `About ${formatBytes(estimated)}${estimateDelta ? ` · ${estimateDelta}` : ""}`
      : null;
  const resultDelta = item && result ? comparedWith(item.size, result.size) : "";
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
    <StudioFrame id="audio-convert" className="max-lg:bg-panel" label="Audio conversion studio">
      <StudioStage flush>
        <span
          aria-hidden
          className="hidden"
          data-success={result && !stale ? `converted-${runIdRef.current}` : undefined}
          data-error={runError ?? (decodeFailed ? "decode-failed" : error ?? undefined)}
        />

        {!item ? (
          <AudioDropzone
            title="Drop audio to convert"
            description="Listen to it first, then pick the format you need."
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
                      { value: "after", label: `New ${formatName(result.format)}` },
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
              fileName={item.name}
              keepPosition={item.id}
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
        label="Audio conversion settings"
        action={
          showDownload && result ? (
            <>
              <DownloadAction
                href={result.url}
                filename={downloadName}
                label={`Download ${result.format.toUpperCase()}`}
                hint={
                  <Outcome
                    value={result.size}
                    figure={formatBytes(result.size)}
                    word={formatName(result.format)}
                    line={resultDelta || null}
                    share={item && result.size < item.size ? result.size / item.size : undefined}
                  />
                }
              />
            </>
          ) : (
            <>
              <PrimaryAction
                label={item ? `Convert to ${target}` : "Convert audio"}
                busyLabel={busy ? stageLabel(progress.label) : readingLabel(item?.stage)}
                icon={<ArrowRightLeft aria-hidden />}
                busy={busy || reading}
                progress={busy ? progress.value : reading ? item?.progress : undefined}
                disabled={!canRun}
                onClick={() => void runConversion()}
                hint={
                  !item
                    ? "Add an audio file to get started"
                    : decodeFailed
                      ? "This file can't be read. Try another one."
                      : stale && result
                        ? "Settings changed. Convert again to apply them."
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
          <Field label="Format">
            <Segmented
              label="Output format"
              options={FORMAT_OPTIONS}
              value={settings.format}
              onChange={(format) => patch({ format })}
            />
            <RailHint>{FORMAT_NOTES[settings.format]}</RailHint>
          </Field>

          {lossless ? (
            <Field label="Bit depth">
              <Segmented
                label="Bit depth"
                options={DEPTH_OPTIONS}
                value={String(settings.bitDepth)}
                onChange={(depth) => patch({ bitDepth: Number(depth) as BitDepth })}
              />
              <RailHint>{settings.bitDepth === 16 ? "Plays everywhere." : "For files you will keep editing."}</RailHint>
            </Field>
          ) : (
            <Field label="Bitrate" hint={vbrOn ? "variable" : "kbps"}>
              <RailPick
                label="Bitrate"
                columns={5}
                value={vbrOn ? null : settings.bitrate}
                options={BITRATES.map((bitrate) => ({
                  value: bitrate,
                  label: bitrate,
                  ariaLabel: `${bitrate} kbps`,
                }))}
                onChange={(bitrate) => patch({ bitrate, vbr: false })}
              />
              <RailHint>{vbrOn ? "Spends less on quiet and simple passages." : BITRATE_NOTES[settings.bitrate]}</RailHint>
              {vbrAvailable ? (
                <div className="mt-4">
                  <RailSwitch label="Variable bitrate" checked={settings.vbr} onChange={(vbr) => patch({ vbr })} />
                </div>
              ) : null}
            </Field>
          )}

          <div>
            <RailSection title="More options" aside={advancedSummary} defaultOpen={false}>
              <div className="space-y-6">
                <Field label="Sample rate" hint="kHz">
                  <Segmented
                    label="Sample rate"
                    options={RATE_OPTIONS}
                    value={String(settings.sampleRate)}
                    onChange={(rate) => patch({ sampleRate: Number(rate) })}
                  />
                </Field>

                <Field label="Channels">
                  <Segmented
                    label="Channels"
                    options={CHANNEL_OPTIONS}
                    value={settings.channels}
                    onChange={(channels) => patch({ channels })}
                  />
                </Field>

                <RailSwitch
                  label="Even out the volume"
                  description="Lifts the loudest moment to a standard level."
                  checked={settings.normalize}
                  onChange={(normalize) => patch({ normalize })}
                />
                <RailSwitch
                  label="Trim silence"
                  description="Cuts the quiet at the start and the end."
                  checked={settings.trimSilence}
                  onChange={(trimSilence) => patch({ trimSilence })}
                />
                <RailSwitch
                  label="Title and artist"
                  description="Written into the file, where the format allows."
                  checked={settings.metadata}
                  onChange={(metadata) => patch({ metadata })}
                />

                {settings.metadata && (
                  <div className="grid grid-cols-2 gap-2">
                    <TextRow label="Title" value={settings.title} onChange={(title) => patch({ title })} placeholder="Untitled" />
                    <TextRow label="Artist" value={settings.artist} onChange={(artist) => patch({ artist })} placeholder="Unknown" />
                  </div>
                )}

                <TextRow
                  label="File name"
                  value={settings.outputName}
                  onChange={(outputName) => patch({ outputName })}
                  placeholder={item ? item.name.replace(/\.[^.]+$/, "") : "converted"}
                  end={`.${settings.format}`}
                />
              </div>
            </RailSection>
            <p className="mt-3 text-[13.5px] leading-[1.5] text-faint">The audio engine comes once, about 32 MB.</p>
          </div>
        </div>
      </StudioRail>
    </StudioFrame>
  );
}

/** "Converting to MP3 · 40%" → "Converting to MP3": the button shows the percentage itself. */
function stageLabel(label: string): string {
  if (/engine/i.test(label)) return "Getting ready";
  return label.replace(/\s*·\s*\d+%$/, "").replace(/…$/, "") || "Working";
}

/** "86% smaller than the original", or nothing when a size is unknown. */
function comparedWith(sourceBytes: number, targetBytes: number): string {
  if (sourceBytes <= 0 || targetBytes <= 0) return "";
  const times = targetBytes / sourceBytes;
  if (times >= 2) return `${times.toFixed(times < 10 ? 1 : 0)}× the size of the original`;
  const delta = Math.round((times - 1) * 100);
  if (delta === 0) return "same size as the original";
  return `${Math.abs(delta)}% ${delta < 0 ? "smaller" : "larger"} than the original`;
}
