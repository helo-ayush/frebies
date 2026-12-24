"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, Mic, Plus, Square, Upload, X } from "lucide-react";
import { RailMark } from "@/components/tool/studio/RailControls";
import type { SavedCustomVoice, VoiceId } from "@/components/tool/audio/tts/model";
import { VOICES } from "@/components/tool/audio/tts/model";
import { savedVoiceSampleUrl } from "@/components/tool/audio/tts/voice-clone-utils";
import { formatTime } from "@/components/tool/audio/format";
import { normalizeCustomCloneAudioFile } from "./video-audio-utils";
import { voiceSampleUrl } from "@/lib/worker/client";

/** What one speaker sounds like in the dub. */
export type CastVoice =
  | { kind: "auto" }
  | { kind: "studio"; voiceId: VoiceId }
  | { kind: "saved"; voiceId: string }
  | {
      kind: "custom";
      name: string;
      audioBase64: string;
      text: string;
      previewUrl: string;
      durationSeconds: number;
    };

/** One speaker of the cast. Speakers are matched in the order they first talk. */
export type CastEntry = { id: string; voice: CastVoice };

export const newCastEntry = (voice: CastVoice = { kind: "auto" }): CastEntry => ({
  id: `spk_${Math.random().toString(36).slice(2, 9)}`,
  voice,
});

/** What the dubbing server is sent for each speaker. */
export function castToSpeakerVoices(cast: CastEntry[], saved: SavedCustomVoice[]) {
  return cast.map((entry, speaker) => {
    const voice = entry.voice;
    if (voice.kind === "studio") return { speaker, source: "studio" as const, voiceId: voice.voiceId };
    if (voice.kind === "custom")
      return { speaker, source: "custom" as const, audioBase64: voice.audioBase64, text: voice.text, name: voice.name };
    if (voice.kind === "saved") {
      const own = saved.find((s) => s.id === voice.voiceId);
      if (own) return { speaker, source: "custom" as const, audioBase64: own.audioBase64, text: own.text, name: own.name };
    }
    return { speaker, source: "auto" as const };
  });
}

/**
 * Whether a dub with this cast copies anyone's voice, so it needs the consent box: a speaker kept in their own
 * voice, a saved or recorded voice, or a speaker the script shows who is not on the cast (anyone not on it is
 * cloned from the file). A cast of studio voices only copies nobody's voice.
 */
export function castCopiesVoice(cast: readonly CastEntry[], scriptSpeakers: readonly { speaker: number }[] = []): boolean {
  if (cast.some((entry) => entry.voice.kind !== "studio")) return true;
  return scriptSpeakers.some((s) => s.speaker >= cast.length);
}

/** One key for the voices picked: changing any of them takes back the consent given for the old ones. */
export function castVoiceKey(cast: readonly CastEntry[]): string {
  return cast
    .map((entry) => {
      const voice = entry.voice;
      if (voice.kind === "studio") return `studio:${voice.voiceId}`;
      if (voice.kind === "saved") return `saved:${voice.voiceId}`;
      if (voice.kind === "custom") return `custom:${voice.previewUrl}`;
      return "own";
    })
    .join("|");
}

type Tab = "auto" | "saved" | "studio" | "custom";

/** A speaker of the script: when they first talk. */
export type ScriptSpeaker = { speaker: number; firstSec: number; lines: number };

function PlayKey({ playing, label, onClick }: { playing: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      data-sound="none"
      aria-label={playing ? `Stop ${label}` : `Play ${label}`}
      data-playing={playing || undefined}
      onClick={onClick}
      className="fb-play fb-play-sm h-8 w-8 shrink-0"
    >
      {playing ? (
        <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
          <path d="M1 1h8v8H1z" />
        </svg>
      ) : (
        <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="currentColor">
          <path d="M3 .8 11 6l-8 5.2z" />
        </svg>
      )}
    </button>
  );
}

function Row({
  name,
  detail,
  selected,
  playing,
  onPlay,
  onPick,
}: {
  name: string;
  detail: string;
  selected: boolean;
  playing: boolean;
  onPlay: () => void;
  onPick: () => void;
}) {
  return (
    <div
      className={`flex items-center border-b border-line pl-2.5 transition-colors last:border-b-0 ${
        selected ? "fb-ed-row-on" : "hover:bg-hover"
      }`}
    >
      <PlayKey playing={playing} label={name} onClick={onPlay} />
      <button
        type="button"
        aria-pressed={selected}
        onClick={onPick}
        className="flex min-w-0 flex-1 items-center gap-3 py-2 pl-2.5 pr-3 text-left"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-semibold">{name}</span>
          <span className="block truncate text-[12px] font-normal text-muted">{detail}</span>
        </span>
        <RailMark on={selected} />
      </button>
    </div>
  );
}

/** Records from the microphone until stopped, then hands back the recording as a file. */
function useRecorder(onDone: (file: File) => void) {
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [problem, setProblem] = useState<string | null>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const timer = useRef<number | undefined>(undefined);
  useEffect(
    () => () => {
      window.clearInterval(timer.current);
      recorder.current?.stream.getTracks().forEach((t) => t.stop());
    },
    [],
  );
  const start = async () => {
    setProblem(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      const chunks: Blob[] = [];
      rec.ondataavailable = (e) => e.data.size > 0 && chunks.push(e.data);
      rec.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        window.clearInterval(timer.current);
        setRecording(false);
        const type = rec.mimeType || "audio/webm";
        const ext = type.includes("ogg") ? "ogg" : type.includes("mp4") ? "m4a" : "webm";
        onDone(new File([new Blob(chunks, { type })], `Recording.${ext}`, { type }));
      };
      recorder.current = rec;
      rec.start();
      setSeconds(0);
      setRecording(true);
      timer.current = window.setInterval(() => {
        setSeconds((s) => {
          // A minute is plenty for a voice: stop by itself.
          if (s + 1 >= 60) rec.state === "recording" && rec.stop();
          return s + 1;
        });
      }, 1000);
    } catch {
      setProblem("The microphone could not be used. Allow it in the browser, or upload a file instead.");
    }
  };
  const stop = () => recorder.current?.state === "recording" && recorder.current.stop();
  return { recording, seconds, problem, start, stop };
}

function SpeakerCard({
  index,
  entry,
  open,
  canRemove,
  saved,
  scriptSpeaker,
  playing,
  onPlay,
  onToggle,
  onChange,
  onRemove,
  onSeek,
}: {
  index: number;
  entry: CastEntry;
  open: boolean;
  canRemove: boolean;
  saved: SavedCustomVoice[];
  scriptSpeaker?: ScriptSpeaker;
  playing: string | null;
  onPlay: (key: string, url: string) => void;
  onToggle: () => void;
  onChange: (voice: CastVoice) => void;
  onRemove: () => void;
  onSeek?: (sec: number) => void;
}) {
  const voice = entry.voice;
  const [tab, setTab] = useState<Tab>(voice.kind);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const takeFile = async (file: File) => {
    setBusy(true);
    setProblem(null);
    try {
      const ref = await normalizeCustomCloneAudioFile(file);
      onChange({
        kind: "custom",
        name: file.name.replace(/\.[^/.]+$/, "").slice(0, 40) || "Recording",
        audioBase64: ref.audioBase64,
        text: ref.text,
        previewUrl: ref.previewUrl,
        durationSeconds: ref.durationSeconds,
      });
    } catch (err) {
      setProblem(err instanceof Error ? err.message : "That recording could not be used.");
    } finally {
      setBusy(false);
    }
  };
  const recorder = useRecorder((file) => void takeFile(file));

  const studio = voice.kind === "studio" ? VOICES.find((v) => v.id === voice.voiceId) : null;
  const own = voice.kind === "saved" ? saved.find((s) => s.id === voice.voiceId) : null;
  const summary =
    voice.kind === "studio"
      ? `${studio?.name ?? "Studio voice"} · studio`
      : voice.kind === "saved"
        ? `${own?.name ?? "Saved voice"} · my voice`
        : voice.kind === "custom"
          ? `${voice.name} · ${voice.durationSeconds}s recording`
          : "Their own voice, cloned";
  const preview: { key: string; url: string } | null =
    voice.kind === "studio"
      ? { key: `studio-${voice.voiceId}`, url: voiceSampleUrl(voice.voiceId) }
      : voice.kind === "saved" && own
        ? { key: own.id, url: savedVoiceSampleUrl(own) }
        : voice.kind === "custom"
          ? { key: `custom-${entry.id}`, url: voice.previewUrl }
          : null;

  const tabs: { value: Tab; label: string }[] = [
    { value: "auto", label: "Own voice" },
    ...(saved.length > 0 ? [{ value: "saved" as const, label: "My voices" }] : []),
    { value: "studio", label: "Studio" },
    { value: "custom", label: "Custom" },
  ];

  return (
    <div className={`border bg-raised ${open ? "border-ink" : "border-line-strong"}`}>
      <div className="flex items-center gap-2.5 py-2 pl-2.5 pr-1.5">
        {preview ? (
          <PlayKey playing={playing === preview.key} label={summary} onClick={() => onPlay(preview.key, preview.url)} />
        ) : (
          <span className="fb-num grid h-8 w-8 shrink-0 place-items-center border border-line-strong text-[12.5px] font-semibold">
            {index + 1}
          </span>
        )}
        <button type="button" onClick={onToggle} aria-expanded={open} className="min-w-0 flex-1 text-left">
          <span className="block text-[13.5px] font-semibold">Speaker {index + 1}</span>
          <span className="block truncate text-[12px] text-muted">{summary}</span>
        </button>
        {scriptSpeaker && onSeek ? (
          <button
            type="button"
            onClick={() => onSeek(scriptSpeaker.firstSec)}
            title="Hear where this speaker first talks"
            className="fb-num shrink-0 px-1.5 text-[12px] text-accent-deep hover:underline"
          >
            {formatTime(scriptSpeaker.firstSec, true)}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onToggle}
          className="h-8 shrink-0 px-2 text-[12.5px] font-semibold text-accent-deep hover:underline"
        >
          {open ? "Done" : "Change"}
        </button>
        {canRemove ? (
          <button
            type="button"
            aria-label={`Remove speaker ${index + 1}`}
            data-slot="speaker-remove"
            onClick={onRemove}
            className="grid h-8 w-8 shrink-0 place-items-center text-muted hover:text-danger"
          >
            <X size={14} aria-hidden />
          </button>
        ) : null}
      </div>

      {open ? (
        <div className="border-t border-line">
          <div role="radiogroup" aria-label={`Voice for speaker ${index + 1}`} className="grid auto-cols-fr grid-flow-col border-b border-line">
            {tabs.map((t) => {
              const on = tab === t.value;
              return (
                <button
                  key={t.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => {
                    setTab(t.value);
                    if (t.value === "auto") onChange({ kind: "auto" });
                  }}
                  className={`relative h-9 text-[12.5px] transition-colors ${on ? "font-semibold text-ink" : "font-medium text-muted hover:text-ink"}`}
                >
                  {t.label}
                  <span
                    aria-hidden
                    className={`absolute inset-x-0 -bottom-px h-[2px] origin-left bg-accent transition-transform duration-300 ${on ? "scale-x-100" : "scale-x-0"}`}
                  />
                </button>
              );
            })}
          </div>

          {tab === "auto" ? (
            <p className="px-3 py-3 text-[13px] leading-snug text-muted">
              The clearest stretch of this speaker talking alone, 12 to 22 seconds, becomes their voice.
            </p>
          ) : tab === "saved" ? (
            <div className="max-h-[220px] overflow-y-auto">
              {saved.map((s) => (
                <Row
                  key={s.id}
                  name={s.name}
                  detail={s.durationSeconds ? `${s.durationSeconds.toFixed(1)}s sample` : "Saved voice"}
                  selected={voice.kind === "saved" && voice.voiceId === s.id}
                  playing={playing === s.id}
                  onPlay={() => onPlay(s.id, savedVoiceSampleUrl(s))}
                  onPick={() => onChange({ kind: "saved", voiceId: s.id })}
                />
              ))}
            </div>
          ) : tab === "studio" ? (
            <div className="studio-main max-h-[240px] overflow-y-auto">
              {VOICES.map((v) => (
                <Row
                  key={v.id}
                  name={v.name}
                  detail={v.descriptor}
                  selected={voice.kind === "studio" && voice.voiceId === v.id}
                  playing={playing === `studio-${v.id}`}
                  onPlay={() => onPlay(`studio-${v.id}`, voiceSampleUrl(v.id))}
                  onPick={() => onChange({ kind: "studio", voiceId: v.id as VoiceId })}
                />
              ))}
            </div>
          ) : (
            <div className="p-3">
              <input
                ref={fileInput}
                type="file"
                accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.webm"
                tabIndex={-1}
                aria-label={`Voice sample for speaker ${index + 1}`}
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) void takeFile(f);
                }}
              />
              {busy ? (
                <p className="flex items-center gap-2 text-[13px] text-muted" role="status">
                  <Loader2 size={14} className="animate-spin text-accent-deep" aria-hidden />
                  Preparing the voice…
                </p>
              ) : (
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => (recorder.recording ? recorder.stop() : void recorder.start())}
                    className={`inline-flex h-10 items-center justify-center gap-2 border text-[13px] font-medium transition-colors ${
                      recorder.recording ? "fb-ed-tile-on text-accent-deep" : "border-line-strong hover:border-ink"
                    }`}
                  >
                    {recorder.recording ? <Square size={13} aria-hidden /> : <Mic size={14} aria-hidden />}
                    {recorder.recording ? `Stop · ${recorder.seconds}s` : "Record"}
                  </button>
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    className="inline-flex h-10 items-center justify-center gap-2 border border-line-strong text-[13px] font-medium transition-colors hover:border-ink"
                  >
                    <Upload size={14} aria-hidden />
                    Upload
                  </button>
                </div>
              )}
              <p className="mt-2 text-[12px] leading-snug text-muted">
                {voice.kind === "custom"
                  ? `Using “${voice.name}”, ${voice.durationSeconds}s. Record or upload again to replace it.`
                  : "10 to 30 seconds of one person talking clearly, without music."}
              </p>
              {recorder.problem || problem ? (
                <p className="mt-1.5 text-[12px] text-danger">{recorder.problem || problem}</p>
              ) : null}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/** The cast: one voice per speaker, matched in the order they first talk. */
export function DubCast({
  cast,
  onCast,
  saved,
  scriptSpeakers,
  onSeek,
}: {
  cast: CastEntry[];
  onCast: (cast: CastEntry[]) => void;
  saved: SavedCustomVoice[];
  /** Speakers found in the script, when there is one. */
  scriptSpeakers: ScriptSpeaker[];
  onSeek?: (sec: number) => void;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => () => audio.current?.pause(), []);

  const play = (key: string, url: string) => {
    audio.current?.pause();
    if (playing === key) {
      setPlaying(null);
      return;
    }
    const next = new Audio(url);
    next.onended = () => setPlaying(null);
    next.onerror = () => setPlaying(null);
    void next.play().catch(() => setPlaying(null));
    audio.current = next;
    setPlaying(key);
  };

  const found = scriptSpeakers.length;
  let note: ReactNode = "Anyone else who talks gets their own voice, cloned from the file.";
  if (found > cast.length) {
    note = (
      <>
        The script has {found} speakers.{" "}
        <button
          type="button"
          onClick={() => onCast([...cast, ...Array.from({ length: found - cast.length }, () => newCastEntry())])}
          className="font-semibold text-accent-deep hover:underline"
        >
          Add {found - cast.length} more
        </button>{" "}
        or leave them to be cloned.
      </>
    );
  }

  return (
    <div>
      <div className="space-y-1.5">
        {cast.map((entry, i) => (
          <SpeakerCard
            key={entry.id}
            index={i}
            entry={entry}
            open={openId === entry.id}
            canRemove={cast.length > 1}
            saved={saved}
            scriptSpeaker={scriptSpeakers.find((s) => s.speaker === i)}
            playing={playing}
            onPlay={play}
            onToggle={() => setOpenId((cur) => (cur === entry.id ? null : entry.id))}
            onChange={(voice) => onCast(cast.map((c) => (c.id === entry.id ? { ...c, voice } : c)))}
            onRemove={() => onCast(cast.filter((c) => c.id !== entry.id))}
            onSeek={onSeek}
          />
        ))}
      </div>
      <button
        type="button"
        onClick={() => {
          const next = newCastEntry();
          onCast([...cast, next]);
          setOpenId(next.id);
        }}
        disabled={cast.length >= 12}
        className="mt-2 inline-flex h-9 w-full items-center justify-center gap-2 border border-dashed border-line-strong text-[13px] font-medium text-muted transition-colors hover:border-ink hover:text-ink disabled:opacity-40"
      >
        <Plus size={14} aria-hidden />
        Add a speaker
      </button>
      <p className="mt-2 text-[12px] leading-snug text-muted">
        Speakers are matched in the order they first talk. {note}
      </p>
    </div>
  );
}
