"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  AudioLines,
  Check,
  Clipboard,
  Lock,
  Mic,
  RotateCcw,
  TriangleAlert,
} from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { CreditGate } from "@/components/tool/paid/CreditGate";
import { useCredits } from "@/components/billing/CreditsProvider";
import {
  CreditShortNotice,
  RunCost,
  againLabel,
  ceilingFor,
  creditsBack,
  priceAskFor,
  useRunCredits,
  type PriceAsk,
} from "@/components/billing/RunCredits";
import { durationText } from "@/components/billing/format";
import { minutesDetail } from "@/components/billing/rules";
import { sttCost } from "@/lib/billing/prices";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { asFileList } from "@/lib/held-file";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  DownloadAction,
  FileRow,
  Note,
  PrimaryAction,
  ResultButton,
  SecondaryAction,
  StudioFrame,
  StudioStage,
  ToolTabs,
} from "@/components/tool/kit";
import { Dropzone } from "@/components/tool/kit/Dropzone";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { AudioPlayer } from "@/components/tool/audio/AudioPlayer";
import { useAudioFile } from "@/components/tool/audio/useAudioFile";
import { formatBytes } from "@/components/tool/audio/format";
import { SOUND_CARD, TranscriptGhost } from "@/components/tool/audio/SoundStage";
import { SttControls } from "./SttControls";
import { TranscriptView } from "./TranscriptView";
import { apiFetch, newIdempotencyKey } from "@/lib/worker/client";
import { creditShortfall, errorText, isAbort, isAuthRequired, readWorkerJson, type CreditShortfall } from "@/lib/worker/errors";
import { sttRequest } from "@/lib/worker/paid-requests";
import {
  DEFAULT_STT_SETTINGS,
  STT_LANGUAGES,
  formatSttOutput,
  sttCredits,
  type SttResult,
  type SttSettings,
} from "./model";

/** Reading the transcript by speaker, or changing the text that will be saved. */
type TranscriptMode = "read" | "edit";

const MODES = [
  { value: "read", label: "Read" },
  { value: "edit", label: "Edit" },
] as const;

/** How long after a failed run its credits are surely back on the ledger (the server gives them back as it answers). */
const FAILED_RUN_SETTLE_MS = 1000;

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
  const { isLoaded, isSignedIn } = useAuthSession();
  const { item, error, dragging, inputRef, accept, openPicker, onPick, onDragOver, onDragLeave, onDrop, clear } =
    useAudioFile({ maxSizeMB, maxDurationMin: 30 });
  const [settings, setSettings] = useState<SttSettings>(DEFAULT_STT_SETTINGS);
  const [gateOpen, setGateOpen] = useState(false);
  /** The worker said 402: shown in the gate with both numbers. Nothing is sent again by itself. */
  const [shortfall, setShortfall] = useState<CreditShortfall | null>(null);
  /** The worker said 409: the run costs more than shown. It goes again only from the gate's "Run it". */
  const [priceAsk, setPriceAsk] = useState<PriceAsk | null>(null);
  /** When the last run failed: its credits are on their way back until the balance is read again. */
  const [failedAt, setFailedAt] = useState<number | null>(null);
  const credits = useCredits();

  // The file a guest chose before signing in comes back on the stage.
  useHeldFile(item?.file ?? null, (file, held) => {
    if (held && typeof held === "object") setSettings((current) => ({ ...current, ...(held as SttSettings) }));
    accept(asFileList(file));
  });
  const [status, setStatus] = useState<SttStatus>({ phase: "idle" });
  const [editedText, setEditedText] = useState("");
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<TranscriptMode>("read");
  /** Which line is being spoken, for the reading view. */
  const [spoken, setSpoken] = useState(-1);
  const seekRef = useRef<((seconds: number) => void) | null>(null);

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
    setFailedAt(null);
    setMode("read");
  }, [item?.id]);

  const isEdited = status.phase === "done" && editedText !== formattedText;
  const isRunning = status.phase === "running";
  const isDone = status.phase === "done";
  const isError = status.phase === "error";

  /**
   * Transcribes the file. `confirmed` is the price the person said yes to after the server asked for more
   * (409); otherwise the ceiling is the price on screen.
   */
  async function handleRun(confirmed?: number) {
    if (!item || !isLoaded) return;
    if (!isSignedIn) {
      setGateOpen(true);
      return;
    }

    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    /** What the page showed before this run: a run the server asks a new price for leaves it as it was. */
    const before: SttStatus = status.phase === "running" ? { phase: "idle" } : status;
    setStatus({ phase: "running" });
    setFailedAt(null);
    // One key per click: a resent request is still charged once.
    const idempotencyKey = newIdempotencyKey();
    const ceiling = confirmed ?? ceilingFor(cost);

    try {
      const request = sttRequest(
        { file: item.file, settings },
        { maxCredits: ceiling, idempotencyKey, signal: controller.signal },
      );
      const response = await apiFetch(request.path, request.init);
      const payload = await readWorkerJson<SttResult>(response);
      setStatus({ phase: "done", result: { ...payload, utterances: payload.utterances ?? [] } });
      // Charged (or given back) by now: read the balance again.
      void credits.refresh();
    } catch (err) {
      if (controller.signal.aborted || isAbort(err)) {
        void credits.refresh();
        return;
      }
      const ask = priceAskFor(err, ceiling, (next) => void runRef.current(next), "The server measured your audio");
      if (ask) {
        setStatus(before);
        setPriceAsk(ask);
        setGateOpen(true);
        return;
      }
      const short = creditShortfall(err);
      if (short) {
        setStatus({ phase: "idle" });
        setShortfall(short);
        setGateOpen(true);
        void credits.refresh();
        return;
      }
      if (isAuthRequired(err)) {
        setStatus({ phase: "idle" });
        setGateOpen(true);
        return;
      }
      setStatus({ phase: "error", message: errorText(err, "Transcription failed. Try again.") });
      // Credits held for this run go back now: count them until a read made after that is on screen.
      setFailedAt(Date.now());
      void credits.refresh();
      window.setTimeout(() => void credits.refresh(), FAILED_RUN_SETTLE_MS + 200);
    }
  }
  /** The newest handleRun, for a run said yes to from the gate. */
  const runRef = useRef(handleRun);
  runRef.current = handleRun;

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
        // With tenths, rounded up: the price is per started minute, so 1:00.5 is two of them.
        item.duration ? durationText(item.duration) : "reading…",
        item.sampleRate ? `${(item.sampleRate / 1000).toFixed(1)} kHz` : null,
        item.channels ? (item.channels === 1 ? "mono" : "stereo") : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "";

  const signedOut = isLoaded && !isSignedIn;
  /** What this file costs, once its length is known (the worker measures it again, so "≈"). */
  const cost = item?.duration ? sttCredits(item.duration) : null;
  /** After a failed run, its credits count as spendable until the balance is read again. */
  const back =
    failedAt !== null && cost !== null
      ? creditsBack(
          { amount: cost, since: failedAt + FAILED_RUN_SETTLE_MS },
          { held: credits.balance?.held, readAt: credits.readAt },
        )
      : 0;
  const runCredits = useRunCredits(
    cost,
    item?.duration ? sttCost({ durationSec: Math.max(0, item.duration - 1.5) }) : null,
    back,
  );
  const blockLabel = item && !signedOut ? runCredits.blockLabel : null;
  /** "2 min × 2", shown with the price. */
  const costDetail = item?.duration ? minutesDetail(item.duration, sttCost({ durationSec: 60 })) : null;

  const resultMeta =
    status.phase === "done"
      ? [
          settings.format.toUpperCase(),
          status.result.detectedLanguage ? status.result.detectedLanguage.toUpperCase() : language,
        ]
          .filter(Boolean)
          .join(" · ")
      : "";

  return (
    <>
      <StudioFrame
        id="speech-to-text"
        label="Speech to text studio"
        className="max-lg:bg-panel"
      >
        <StudioStage flush>
          <span aria-hidden className="hidden" data-error={error} />
          {error ? <Note tone="error" className="m-3 shrink-0">{error}</Note> : null}

          {!item ? (
            <Dropzone
              title="Drop audio to transcribe"
              description="Interviews, calls, lectures and voice notes become text or subtitles."
              buttonLabel="Choose audio"
              limits={`MP3, WAV, M4A or OGG · up to ${maxSizeMB} MB and 30 minutes`}
              note="The waveform loads in your browser. Running uploads the audio to be transcribed."
              onChoose={() => openPicker()}
              dragging={dragging}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            />
          ) : (
            <div
              className="relative flex min-h-0 flex-1 flex-col"
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
            >
              <div className="mx-auto flex min-h-0 w-full max-w-[920px] flex-1 flex-col gap-3 p-3 sm:p-6">
                {/* The recording */}
                <div className={`shrink-0 pb-1.5 ${SOUND_CARD}`}>
                  <FileRow
                    flush
                    className="rounded-t-2xl pt-1.5 sm:px-1"
                    icon={<AudioLines size={18} strokeWidth={1.9} aria-hidden />}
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
                    compact
                    flush
                    seekRef={seekRef}
                    onTime={(seconds) =>
                      setSpoken(
                        status.phase === "done" && seconds > 0
                          ? status.result.utterances.findIndex((line) => seconds >= line.start && seconds <= line.end)
                          : -1,
                      )
                    }
                    className="sm:px-1.5"
                  />
                </div>

                {/* The words */}
                <div className={`relative flex min-h-[320px] flex-1 flex-col overflow-hidden lg:min-h-0 ${SOUND_CARD}`}>
                  {status.phase === "idle" && (
                    <StageMessage
                      picture={<TranscriptGhost />}
                      title="Your transcript appears here"
                      detail="Split by speaker, with times. You can edit it before you save it."
                    />
                  )}

                  {isRunning && (
                    <StageMessage
                      role="status"
                      picture={<TranscriptGhost live />}
                      title="Transcribing audio…"
                      detail="You can listen to the recording while you wait."
                    />
                  )}

                  {isError && (
                    <StageMessage
                      role="alert"
                      picture={
                        <span className="grid h-11 w-11 place-items-center rounded-full bg-danger-soft text-danger">
                          <TriangleAlert size={20} aria-hidden />
                        </span>
                      }
                      title="Transcription failed"
                      detail={status.message}
                    >
                      <ResultButton onClick={() => void handleRun()} disabled={runCredits.blocked}>
                        {againLabel("Try again", cost, runCredits, true)}
                      </ResultButton>
                    </StageMessage>
                  )}

                  {isDone && (
                    <>
                      <div className="fb-result flex min-h-[60px] shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-line px-4 py-2.5 sm:px-5">
                        <div role="status" className="min-w-[92px] flex-1">
                          <p className="flex items-center gap-2 text-[14px] font-semibold">
                            Transcript
                            <span className="grid h-[18px] w-[18px] shrink-0 place-items-center rounded-full bg-success-soft text-success">
                              <Check size={12} strokeWidth={3} aria-hidden />
                            </span>
                          </p>
                          <p className="fb-num mt-0.5 truncate text-[13px] text-muted">
                            {[
                              isEdited
                                ? "Edited"
                                : status.result.utterances.length
                                ? `${status.result.utterances.length} ${status.result.utterances.length === 1 ? "line" : "lines"}`
                                : null,
                              resultMeta,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                          </p>
                        </div>
                        {editedText || formattedText ? (
                          <div className="flex items-center gap-2">
                            {isEdited && (
                              <ResultButton
                                onClick={() => setEditedText(formattedText)}
                                icon={<RotateCcw size={15} aria-hidden />}
                                label="Reset edits"
                              />
                            )}
                            <ToolTabs label="Transcript view" options={MODES} value={mode} onChange={setMode} />
                            <ResultButton
                              onClick={handleCopy}
                              disabled={!editedText}
                              icon={copied ? <Check size={15} aria-hidden /> : <Clipboard size={15} aria-hidden />}
                              label={copied ? "Copied!" : "Copy transcript"}
                            >
                              {copied ? "Copied" : "Copy"}
                            </ResultButton>
                          </div>
                        ) : null}
                      </div>

                      {!formattedText && !editedText ? (
                        <StageMessage title="No speech found" detail="No speech was detected in this audio file." />
                      ) : mode === "edit" ? (
                        <textarea
                          value={editedText}
                          onChange={(e) => setEditedText(e.target.value)}
                          aria-label="Transcript text"
                          spellCheck={false}
                          placeholder="Edit transcript before copying or saving…"
                          className="studio-main fb-num min-h-[320px] w-full flex-1 resize-none bg-transparent px-5 py-5 text-[14.5px] leading-[1.7] text-ink !outline-none focus-visible:shadow-[inset_0_0_0_2px_rgb(var(--c-line-strong))] max-sm:text-[16px] sm:px-7 lg:min-h-0"
                        />
                      ) : (
                        <TranscriptView
                          result={status.result}
                          speakers={settings.speakers}
                          text={isEdited || !status.result.utterances.length ? editedText : null}
                          spoken={spoken}
                          onSeek={(seconds) => seekRef.current?.(seconds)}
                        />
                      )}
                    </>
                  )}
                </div>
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
        </StudioStage>

        <StudioRail
          label="Transcript settings"
          action={
            !isDone ? (
              <>
                <PrimaryAction
                  label={item && signedOut ? "Sign in to transcribe" : (blockLabel ?? "Transcribe audio")}
                  busyLabel="Transcribing…"
                  icon={item && signedOut ? <Lock size={18} aria-hidden /> : <Mic size={18} aria-hidden />}
                  busy={isRunning}
                  disabled={!item || isRunning || !isLoaded || Boolean(blockLabel)}
                  onClick={() => void handleRun()}
                  hint={
                    item ? (
                      <RunCost
                        cost={cost}
                        estimate
                        detail={costDetail}
                        fallback={`${sttCost({ durationSec: 60 })} credits per started minute`}
                      />
                    ) : (
                      "Add audio to get started"
                    )
                  }
                />
                {runCredits.notice && cost !== null && !isRunning ? (
                  <CreditShortNotice cost={cost} estimate className="mt-2.5" />
                ) : null}
              </>
            ) : (
              <>
                <DownloadAction
                  label={`Download ${settings.format.toUpperCase()}`}
                  onClick={handleDownload}
                  disabled={!editedText}
                />
                <ActionRow>
                  <SecondaryAction
                    onClick={() => void handleRun()}
                    disabled={runCredits.blocked}
                    icon={<Mic size={14} aria-hidden />}
                  >
                    {againLabel("Re-run", cost, runCredits, true)}
                  </SecondaryAction>
                </ActionRow>
              </>
            )
          }
        >
          <SttControls settings={settings} onPatch={patch} />
        </StudioRail>
      </StudioFrame>

      <CreditGate
        open={gateOpen}
        onClose={() => {
          setGateOpen(false);
          setShortfall(null);
          setPriceAsk(null);
        }}
        shortfall={shortfall}
        priceChange={priceAsk}
        onConfirmPrice={() => {
          const ask = priceAsk;
          setPriceAsk(null);
          setGateOpen(false);
          ask?.run(ask.required);
        }}
        action="transcribe this audio"
        cost={cost}
        estimate
        file={item?.file}
        settings={settings}
      />
    </>
  );
}

/** The middle of the transcript card while there are no words in it. */
function StageMessage({
  picture,
  title,
  detail,
  role,
  children,
}: {
  picture?: ReactNode;
  title: string;
  detail: string;
  role?: "status" | "alert";
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-6 py-10 text-center">
      {picture ? <div className="mb-6 flex w-full justify-center">{picture}</div> : null}
      <div role={role}>
        <p className="text-[15px] font-semibold">{title}</p>
        <p className="mx-auto mt-1.5 max-w-[360px] text-[13.5px] leading-relaxed text-muted [text-wrap:balance]">{detail}</p>
      </div>
      {children ? <div className="mt-5">{children}</div> : null}
    </div>
  );
}
