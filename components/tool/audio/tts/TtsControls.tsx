"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Plus, Search, Trash2, X } from "lucide-react";
import { Segmented, ToolIcon } from "@/components/tool/kit";
import { RailPick, RailReset } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSlider } from "@/components/tool/studio/RailSlider";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import { VoiceFace } from "@/components/tool/audio/SoundStage";
import { SampleKey, VoiceRow } from "./VoiceRow";
import { savedVoiceSampleUrl } from "./voice-clone-utils";
import {
  DEFAULT_TTS_SETTINGS,
  TTS_BITRATES,
  TTS_LANGUAGES,
  TTS_STYLES,
  VOICES,
  type SavedCustomVoice,
  type TtsFormat,
  type TtsSettings,
  type TtsStyle,
  type VoiceCategory,
  type VoiceId,
} from "./model";
import { voiceSampleUrl } from "@/lib/worker/client";
import "./say.css";

const round2 = (value: number) => Math.round(value * 100) / 100;

/** Small pill that drops a delivery cue into the text (the dubbing script uses it too). */
export const CUE_PILL =
  "inline-flex h-9 shrink-0 items-center rounded-full bg-hover px-3.5 text-[14px] text-muted transition-[background-color,color,transform] duration-200 hover:bg-active hover:text-ink active:scale-90 max-lg:h-10";

/* ------------------------------------------------------------------ */
/* Voices                                                              */
/* ------------------------------------------------------------------ */

const VOICE_CATEGORY_TABS: { id: VoiceCategory; label: string }[] = [
  { id: "all", label: "All" },
  { id: "narration", label: "Narration" },
  { id: "conversational", label: "Natural" },
  { id: "storytelling", label: "Stories" },
  { id: "documentary", label: "Deep" },
];

export function VoicePanel({
  settings,
  activeCloneId,
  savedClones,
  clonerOpen,
  cloner,
  onPickPreset,
  onPickClone,
  onDeleteClone,
  onToggleCloner,
}: {
  settings: TtsSettings;
  activeCloneId: string | null;
  savedClones: SavedCustomVoice[];
  clonerOpen: boolean;
  cloner: ReactNode;
  onPickPreset: (id: VoiceId) => void;
  onPickClone: (id: string) => void;
  onDeleteClone: (id: string) => void;
  onToggleCloner: () => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  /** The sample asked for last: a slower one that gives up later must not stop it. */
  const wanted = useRef<string | null>(null);
  const [category, setCategory] = useState<VoiceCategory>("all");
  const [query, setQuery] = useState("");
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [sampleProgress, setSampleProgress] = useState(0);
  const [sampleError, setSampleError] = useState<string | null>(null);

  const stopPreview = () => {
    wanted.current = null;
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.currentTime = 0;
    }
    setPlayingKey(null);
    setLoadingKey(null);
    setSampleProgress(0);
  };

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  const toggleSample = (key: string, src: string) => {
    setSampleError(null);
    if (playingKey === key || loadingKey === key) {
      stopPreview();
      return;
    }

    stopPreview();
    wanted.current = key;
    setLoadingKey(key);

    const audio = audioRef.current ?? new Audio();
    audioRef.current = audio;

    audio.onplaying = () => {
      setLoadingKey((cur) => (cur === key ? null : cur));
      setPlayingKey(key);
    };
    audio.ontimeupdate = () => {
      if (audio.duration && Number.isFinite(audio.duration) && audio.duration > 0) {
        setSampleProgress(Math.min(1, audio.currentTime / audio.duration));
      }
    };
    audio.onended = () => {
      setPlayingKey(null);
      setLoadingKey(null);
      setSampleProgress(0);
    };
    const giveUp = () => {
      if (wanted.current !== key) return;
      stopPreview();
      setSampleError("This sample would not play. Try again in a moment.");
    };
    audio.onerror = giveUp;

    audio.src = src;
    audio.load();
    void audio.play().catch(giveUp);
  };

  const visibleVoices = useMemo(() => {
    const q = query.trim().toLowerCase();
    return VOICES.filter((entry) => {
      if (category !== "all" && entry.category !== category) return false;
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.descriptor.toLowerCase().includes(q) ||
        entry.hint.toLowerCase().includes(q)
      );
    });
  }, [category, query]);

  // The soft seat under the picked voice slides to the next one.
  const seat = activeCloneId ? -1 : visibleVoices.findIndex((entry) => entry.id === settings.voice);
  const lastSeat = useRef(0);
  if (seat >= 0) lastSeat.current = seat;

  return (
    <div>
      <div className="app-search say-find">
        <Search size={17} className="shrink-0 text-faint" aria-hidden />
        <input
          type="text"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`Search ${VOICES.length} voices`}
          aria-label="Search voices"
          className="fb-bare"
        />
        {query ? (
          <button type="button" aria-label="Clear voice search" onClick={() => setQuery("")}>
            <X size={17} aria-hidden />
          </button>
        ) : null}
      </div>

      <div className="say-kinds mt-2" role="group" aria-label="Filter voices by type">
        {VOICE_CATEGORY_TABS.map((tab) => (
          <button key={tab.id} type="button" aria-pressed={category === tab.id} onClick={() => setCategory(tab.id)}>
            {tab.label}
          </button>
        ))}
      </div>

      <div className="say-people mt-1.5">
        <div className="say-list" role="group" aria-label="Built-in voices">
          {visibleVoices.length === 0 ? (
            <p className="px-3 py-8 text-center text-[15px] text-muted">
              No voice called &ldquo;{query.trim()}&rdquo;.{" "}
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setCategory("all");
                }}
                className="font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
              >
                Show all
              </button>
            </p>
          ) : (
            <div className="relative isolate">
              <span aria-hidden className="say-seat" style={{ transform: `translateY(${lastSeat.current * 64}px)`, opacity: seat >= 0 ? 1 : 0 }} />
              {visibleVoices.map((entry) => {
                const sampleKey = `preset:${entry.id}`;
                const isPlaying = playingKey === sampleKey;
                return (
                  <VoiceRow
                    key={entry.id}
                    name={entry.name}
                    detail={entry.descriptor}
                    title={entry.hint}
                    selected={!activeCloneId && settings.voice === entry.id}
                    onPick={() => onPickPreset(entry.id)}
                    alone={false}
                    sample={
                      <SampleKey
                        voice={entry.name}
                        progress={isPlaying ? sampleProgress : null}
                        label={isPlaying ? `Stop ${entry.name} sample` : `Play ${entry.name} sample`}
                        title={isPlaying ? "Stop" : `Hear ${entry.name}`}
                        playing={isPlaying}
                        loading={loadingKey === sampleKey}
                        onToggle={() => toggleSample(sampleKey, voiceSampleUrl(entry.id))}
                      />
                    }
                  />
                );
              })}
            </div>
          )}
        </div>

        {sampleError ? (
          <p role="alert" className="px-2 pb-2 text-[14px] leading-[1.45] text-danger">
            {sampleError}
          </p>
        ) : null}

        {savedClones.map((entry) => {
          const cloneSampleKey = `clone:${entry.id}`;
          const isClonePlaying = playingKey === cloneSampleKey;
          return (
            <VoiceRow
              key={entry.id}
              name={entry.name}
              detail={`Cloned${entry.durationLabel ? ` from ${entry.durationLabel}` : ""}`}
              selected={activeCloneId === entry.id}
              onPick={() => onPickClone(entry.id)}
              sample={
                entry.audioBase64 ? (
                  <SampleKey
                    voice={entry.name}
                    progress={isClonePlaying ? sampleProgress : null}
                    label={isClonePlaying ? `Stop ${entry.name} sample` : `Play ${entry.name} sample`}
                    title={isClonePlaying ? "Stop" : `Hear ${entry.name}`}
                    playing={isClonePlaying}
                    loading={loadingKey === cloneSampleKey}
                    onToggle={() => toggleSample(cloneSampleKey, savedVoiceSampleUrl(entry))}
                  />
                ) : (
                  <VoiceFace name={entry.name} className="h-12 w-12 text-[17px]">
                    {entry.name.slice(0, 1).toUpperCase()}
                  </VoiceFace>
                )
              }
              end={
                <ToolIcon label={`Delete cloned voice ${entry.name}`} slot="clone-remove" onClick={() => onDeleteClone(entry.id)} className="!h-10 !w-10">
                  <Trash2 size={16} aria-hidden />
                </ToolIcon>
              }
            />
          );
        })}

        {/* The next person in the list is yours to add. Open, the cloner has its own close key. */}
        {clonerOpen ? null : (
          <button type="button" aria-expanded={false} aria-label="Clone a voice" onClick={onToggleCloner} className="say-person say-add">
            <span className="say-new">
              <Plus size={20} aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <span className="say-name">Clone a voice</span>
              <span className="say-how">
                {savedClones.length ? `${savedClones.length} of 4 saved` : "Yours, from a short recording"}
              </span>
            </span>
          </button>
        )}
      </div>

      {cloner}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Language, delivery and the file: folded until they are needed       */
/* ------------------------------------------------------------------ */

const FORMAT_OPTIONS: { value: TtsFormat; label: string }[] = [
  { value: "mp3", label: "MP3" },
  { value: "wav", label: "WAV" },
];

export function MoreSettings({
  settings,
  onPatch,
}: {
  settings: TtsSettings;
  onPatch: (patch: Partial<TtsSettings>) => void;
}) {
  const language = TTS_LANGUAGES.find((item) => item.value === settings.language)?.label ?? settings.language;
  const style = TTS_STYLES.find((item) => item.value === settings.style)?.label ?? settings.style;
  const mp3 = settings.format === "mp3";

  return (
    <div>
      <RailSection title="Language" aside={language} defaultOpen={false}>
        <RailPick
          label="Language"
          columns={2}
          options={TTS_LANGUAGES}
          value={settings.language}
          onChange={(value) => onPatch({ language: value })}
        />
      </RailSection>

      <RailSection title="Delivery" aside={settings.speed === 1 ? style : `${style}, ${settings.speed}×`} defaultOpen={false}>
        <RailPick
          label="Speaking style"
          columns={2}
          options={TTS_STYLES}
          value={settings.style}
          onChange={(value: TtsStyle) => onPatch({ style: value })}
        />
        <Dial label="Speed" value={settings.speed} onChange={(speed) => onPatch({ speed })} />
        <Dial label="Pitch" value={settings.pitch} onChange={(pitch) => onPatch({ pitch })} />
        <RailReset
          label="Reset style, speed and pitch"
          onClick={() =>
            onPatch({
              speed: DEFAULT_TTS_SETTINGS.speed,
              pitch: DEFAULT_TTS_SETTINGS.pitch,
              style: DEFAULT_TTS_SETTINGS.style,
            })
          }
        />
      </RailSection>

      <RailSection title="Output" aside={mp3 ? `MP3, ${settings.bitrate} kbps` : "WAV"} defaultOpen={false}>
        <Segmented label="File format" options={FORMAT_OPTIONS} value={settings.format} onChange={(format) => onPatch({ format })} />
        {mp3 ? (
          <RailPick
            label="MP3 quality in kbps"
            className="mt-2"
            options={TTS_BITRATES.map((bitrate) => ({ value: bitrate, label: bitrate, note: "kbps" }))}
            value={settings.bitrate}
            onChange={(bitrate) => onPatch({ bitrate })}
          />
        ) : null}
        <div className="mt-5 space-y-4">
          <RailSwitch
            label="Pause between paragraphs"
            checked={settings.paragraphPauses}
            onChange={(paragraphPauses) => onPatch({ paragraphPauses })}
          />
          <RailSwitch
            label="Say numbers and dates in full"
            checked={settings.emphasizeNumbers}
            onChange={(emphasizeNumbers) => onPatch({ emphasizeNumbers })}
          />
          <RailSwitch
            label="Voice and title in the file info"
            checked={settings.metadata}
            onChange={(metadata) => onPatch({ metadata })}
          />
        </div>
      </RailSection>
    </div>
  );
}

/** Speed or pitch: a big thin number over its slider. */
function Dial({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  return (
    <div className="mt-4">
      <div className="flex items-end justify-between">
        <span className="pb-1 text-[15px]">{label}</span>
        <span aria-hidden className="app-big !text-[32px]">
          {value.toFixed(2)}
          <span className="text-[20px]">×</span>
        </span>
      </div>
      <RailSlider label={label} value={value} min={0.75} max={1.5} step={0.05} onValueChange={(next) => onChange(round2(next))} />
    </div>
  );
}
