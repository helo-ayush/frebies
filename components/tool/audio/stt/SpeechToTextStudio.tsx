"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { Check, Clipboard, Lock, Mic, RotateCcw } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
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
import { minutesDetail } from "@/components/billing/rules";
import { sttCost } from "@/lib/billing/prices";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { asFileList } from "@/lib/held-file";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  DownloadAction,
  PrimaryAction,
  SecondaryAction,
  StudioFrame,
  StudioStage,
} from "@/components/tool/kit";
import { Dropzone } from "@/components/tool/kit/Dropzone";
import { Outcome } from "@/components/tool/kit/Outcome";
import { AudioFileMeta } from "@/components/tool/audio/AudioFileMeta";
import { useAudioFile } from "@/components/tool/audio/useAudioFile";
import { formatTime } from "@/components/tool/audio/format";
import { RoomNote, RoomSwitch, SoundStage } from "@/components/tool/audio/SoundStage";
import { HeardPlayer } from "./HeardPlayer";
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
import "../tts/say.css";
import "./heard.css";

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
  const { item, error, setError, dragging, inputRef, accept, openPicker, onPick, onDragOver, onDragLeave, onDrop, clear } =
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
  useHeldFile(item?.file ?? null, (file, held, more) => {
    if (held && typeof held === "object") setSettings((current) => ({ ...current, ...(held as SttSettings) }));
    accept(asFileList(file, more));
  });
  const [status, setStatus] = useState<SttStatus>({ phase: "idle" });
  const [editedText, setEditedText] = useState("");
  const [copied, setCopied] = useState(false);
  const [mode, setMode] = useState<TranscriptMode>("read");
  /** Which line is being spoken, for the reading view. */
  const [spoken, setSpoken] = useState(-1);
  /** What the recording is doing: heard now, and loud enough for the microphone to notice. */
  const [heard, setHeard] = useState({ playing: false, loud: false });
  const seekRef = useRef<((seconds: number, play?: boolean) => void) | null>(null);
  const pathname = usePathname();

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

  const result = status.phase === "done" ? status.result : null;
  const words = result ? result.transcript.trim().split(/\s+/).filter(Boolean).length : 0;
  const voices = result ? new Set(result.utterances.map((line) => line.speaker)).size : 0;
  const nothingSaid = isDone && !formattedText && !editedText;
  /** The page is on the stage, and the player is one row under it. */
  const page = isDone && !nothingSaid;
  const seconds = useSeconds(isRunning);

  function hear(at: number, playing: boolean, level: number) {
    const lines = status.phase === "done" ? status.result.utterances : [];
    // Between two lines the last one stays lit, so the page doesn't blink.
    let line = -1;
    for (let index = 0; index < lines.length && lines[index].start <= at; index += 1) line = index;
    setSpoken(at > 0 ? line : -1);
    setHeard((last) => {
      const loud = playing && level > 0.25;
      return last.playing === playing && last.loud === loud ? last : { playing, loud };
    });
  }

  const copyKey = (
    <button type="button" onClick={handleCopy} disabled={!editedText} className="heard-key">
      {copied ? <Check size={16} aria-hidden /> : <Clipboard size={16} aria-hidden />}
      <span aria-live="polite">{copied ? "Copied" : "Copy"}</span>
    </button>
  );

  return (
    <>
      <StudioFrame
        id="speech-to-text"
        label="Speech to text studio"
      >
        <StudioStage flush>
          <span aria-hidden className="hidden" data-error={error} />
          {!item ? (
            <div className="relative flex min-h-0 flex-1 flex-col">
              <Dropzone
                title="Drop a recording to read it"
                description="Interviews, calls, lectures and voice notes, as text or subtitles."
                buttonLabel="Choose audio"
                limits={`MP3, WAV, M4A or OGG, up to ${maxSizeMB} MB and 30 minutes`}
                note="It is uploaded when you press Transcribe, not before."
                onChoose={() => openPicker()}
                dragging={dragging}
                onDragOver={onDragOver}
                onDragLeave={onDragLeave}
                onDrop={onDrop}
              />
              {error ? (
                <div data-room="audio" className="in-room absolute inset-x-0 top-0 max-lg:inset-x-2 max-lg:top-2">
                  <RoomNote onClose={() => setError(null)}>{error}</RoomNote>
                </div>
              ) : null}
            </div>
          ) : (
            <SoundStage
              dragging={dragging}
              onDragOver={onDragOver}
              onDragLeave={onDragLeave}
              onDrop={onDrop}
              head={
                <AudioFileMeta item={item} onReplace={() => openPicker()} onRemove={handleStartOver}>
                  {page ? <RoomSwitch label="Transcript view" options={MODES} value={mode} onChange={setMode} /> : null}
                </AudioFileMeta>
              }
              note={error ? <RoomNote onClose={() => setError(null)}>{error}</RoomNote> : null}
            >
              <div data-clay-area className="heard-room">
                {page && result ? (
                  <div className="heard-page">
                    {mode === "edit" ? (
                      <textarea
                        value={editedText}
                        onChange={(e) => setEditedText(e.target.value)}
                        aria-label="Transcript text"
                        spellCheck={false}
                        placeholder="Nothing left. Reset brings the words back."
                        className="fb-bare heard-edit studio-main fb-num"
                      />
                    ) : (
                      <TranscriptView
                        title={item.name.replace(/\.[^.]+$/, "")}
                        keys={copyKey}
                        result={result}
                        speakers={settings.speakers}
                        text={isEdited || !result.utterances.length ? editedText : null}
                        spoken={spoken}
                        playing={heard.playing}
                        onSeek={(at) => seekRef.current?.(at, true)}
                      />
                    )}
                    {mode === "edit" || isEdited ? (
                      <div className="heard-float">
                        {isEdited ? (
                          <button type="button" onClick={() => setEditedText(formattedText)} className="heard-key">
                            <RotateCcw size={16} aria-hidden />
                            Reset edits
                          </button>
                        ) : null}
                        {mode === "edit" ? copyKey : null}
                      </div>
                    ) : null}
                  </div>
                ) : (
                  <>
                    <div className="heard-air">
                      <Clay name={pathname} job={isRunning ? (Math.floor(seconds / 3) % 2 ? 0 : 1) : 0} open={heard.loud} lively playable fit={{ top: 4, base: 8 }} />
                    </div>
                    {isRunning ? (
                      <div role="status" className="heard-words">
                        <p className="say-title">Writing it down…</p>
                        <p className="say-line fb-num">{formatTime(seconds)} so far. You can listen meanwhile.</p>
                      </div>
                    ) : null}
                    {status.phase === "error" ? (
                      <div role="alert" className="heard-words">
                        <p className="say-title">That didn&rsquo;t work.</p>
                        <p className="say-line">{status.message}</p>
                        <button type="button" onClick={() => void handleRun()} disabled={runCredits.blocked} className="snd-key is-pill is-on mt-4">
                          <RotateCcw size={16} aria-hidden />
                          {againLabel("Try again", cost, runCredits, true)}
                        </button>
                      </div>
                    ) : null}
                    {nothingSaid ? (
                      <div role="status" className="heard-words">
                        <p className="say-title">Nobody speaks in this recording.</p>
                        <button type="button" onClick={() => openPicker()} className="snd-key is-pill is-on mt-4">
                          Choose another
                        </button>
                      </div>
                    ) : null}
                  </>
                )}

                <HeardPlayer
                  src={item.url}
                  duration={item.duration}
                  peaks={item.peaks}
                  fileName={item.name}
                  row={page}
                  busy={isRunning}
                  seekRef={seekRef}
                  onHear={hear}
                />
              </div>
            </SoundStage>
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
                        fallback={`${sttCost({ durationSec: 60 })} credits for each started minute`}
                      />
                    ) : (
                      `${sttCost({ durationSec: 60 })} credits for each started minute`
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
                  hint={
                    words > 0 ? (
                      <Outcome
                        value={words}
                        figure={words.toLocaleString()}
                        word={words === 1 ? "word" : "words"}
                        line={[
                          voices > 1 ? `${voices} speakers` : null,
                          result?.detectedLanguage ? languageName(result.detectedLanguage) : language,
                          isEdited ? "edited" : null,
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      />
                    ) : null
                  }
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

/** Counts the seconds while `on`. */
function useSeconds(on: boolean): number {
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    setSeconds(0);
    if (!on) return;
    const from = Date.now();
    const id = window.setInterval(() => setSeconds(Math.floor((Date.now() - from) / 1000)), 250);
    return () => window.clearInterval(id);
  }, [on]);
  return seconds;
}

/** "en" is "English". */
function languageName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}
