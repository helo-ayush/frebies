"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Plus, Search, Trash2, X } from "lucide-react";
import { Field, Note, Segmented, ToolIcon } from "@/components/tool/kit";
import { PaidSlider, PaidToggle } from "@/components/tool/paid/PaidControls";
import { RailCards, RailReset } from "@/components/tool/studio/RailControls";
import { buttonClasses } from "@/components/ui/Button";
import { VoiceFace } from "@/components/tool/audio/SoundStage";
import { SampleKey, VoiceRow } from "./VoiceRow";
import { savedVoiceSampleUrl } from "./voice-clone-utils";
import {
  DEFAULT_TTS_SETTINGS,
  DRAMA_EXPRESSION_TAGS,
  TTS_BITRATES,
  TTS_LANGUAGES,
  TTS_STYLES,
  VOICES,
  type SavedCustomVoice,
  type TtsFormat,
  type TtsLanguage,
  type TtsSettings,
  type TtsStyle,
  type VoiceCategory,
  type VoiceId,
} from "./model";
import { voiceSampleUrl } from "@/lib/worker/client";

/* ------------------------------------------------------------------ */
/* Shared bits                                                         */
/* ------------------------------------------------------------------ */

export type SettingsTab = "voice" | "mood" | "output";

const round2 = (value: number) => Math.round(value * 100) / 100;

/* ------------------------------------------------------------------ */
/* Tab bar                                                             */
/* ------------------------------------------------------------------ */

const TAB_META: { id: SettingsTab; label: string }[] = [
  { id: "voice", label: "Voice" },
  { id: "mood", label: "Delivery" },
  { id: "output", label: "Output" },
];

/** The kit's Segmented look, with tab roles: each key opens a panel. */
export function SettingsTabs({
  value,
  onChange,
}: {
  value: SettingsTab;
  onChange: (tab: SettingsTab) => void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const index = TAB_META.findIndex((tab) => tab.id === value);
    const step = event.key === "ArrowRight" ? 1 : -1;
    const next = TAB_META[(index + step + TAB_META.length) % TAB_META.length];
    onChange(next.id);
    document.getElementById(`tts-tab-${next.id}`)?.focus();
  }

  return (
    <div
      role="tablist"
      aria-label="Voice settings"
      onKeyDown={onKeyDown}
      className="relative isolate grid auto-cols-fr grid-flow-col rounded-lg bg-active p-[3px]"
    >
      <span
        aria-hidden
        className="absolute inset-y-[3px] left-[3px] -z-[1] rounded-md bg-key transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none"
        style={{
          width: `calc((100% - 6px) / ${TAB_META.length})`,
          transform: `translateX(${TAB_META.findIndex((tab) => tab.id === value) * 100}%)`,
        }}
      />
      {TAB_META.map((tab) => {
        const selected = value === tab.id;
        return (
          <button
            key={tab.id}
            type="button"
            role="tab"
            id={`tts-tab-${tab.id}`}
            aria-selected={selected}
            aria-controls={`tts-panel-${tab.id}`}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(tab.id)}
            className={`h-8 min-w-0 truncate rounded-md px-1.5 text-[13.5px] font-medium transition-colors max-lg:h-10 ${
              selected ? "text-ink" : "text-muted hover:text-ink"
            }`}
          >
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

export function TabPanel({
  tab,
  active,
  children,
}: {
  tab: SettingsTab;
  active: SettingsTab;
  children: ReactNode;
}) {
  if (tab !== active) return null;
  return (
    <div
      role="tabpanel"
      id={`tts-panel-${tab}`}
      aria-labelledby={`tts-tab-${tab}`}
      className="space-y-6"
    >
      {children}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Emotion cue bar (sits directly under the script)                     */
/* ------------------------------------------------------------------ */

/** Small pill that drops a delivery cue into the text. */
export const CUE_PILL =
  "inline-flex h-8 shrink-0 items-center rounded-full bg-hover px-3 text-[13px] text-muted transition-colors hover:bg-active hover:text-ink active:bg-line-strong max-lg:h-10 max-lg:px-3.5";

export function CueBar({ onInsertTag }: { onInsertTag: (tag: string) => void }) {
  return (
    <div
      role="group"
      aria-label="Insert an emotion cue"
      className="flex items-center gap-1.5 max-lg:-mx-4 max-lg:overflow-x-auto max-lg:px-4 max-lg:[scrollbar-width:none] lg:flex-wrap"
    >
      <span className="mr-1.5 shrink-0 text-[13px] text-muted">Add a cue</span>
      {DRAMA_EXPRESSION_TAGS.map((item) => (
        <button
          key={item.tag}
          type="button"
          title={`Insert ${item.tag} at the cursor`}
          onClick={() => onInsertTag(item.tag)}
          className={CUE_PILL}
        >
          {item.label}
        </button>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Voice tab                                                           */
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
  onPatch,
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
  onPatch: (patch: Partial<TtsSettings>) => void;
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [category, setCategory] = useState<VoiceCategory>("all");
  const [query, setQuery] = useState("");
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);
  const [sampleProgress, setSampleProgress] = useState(0);
  const [sampleError, setSampleError] = useState<string | null>(null);

  const stopPreview = () => {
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
    audio.onerror = () => {
      setPlayingKey(null);
      setLoadingKey(null);
      setSampleProgress(0);
      setSampleError("Could not play voice sample.");
    };

    audio.src = src;
    audio.load();
    void audio.play().catch(() => {
      setPlayingKey(null);
      setLoadingKey(null);
      setSampleProgress(0);
      setSampleError("Could not play voice sample.");
    });
  };

  const visibleVoices = useMemo(() => {
    const q = query.trim().toLowerCase();
    return VOICES.filter((entry) => {
      if (VOICES.length > 6 && category !== "all" && entry.category !== category) {
        return false;
      }
      if (!q) return true;
      return (
        entry.name.toLowerCase().includes(q) ||
        entry.descriptor.toLowerCase().includes(q) ||
        entry.hint.toLowerCase().includes(q)
      );
    });
  }, [category, query]);

  return (
    <>
      <div>
        {VOICES.length > 6 && (
          <div className="mb-3 space-y-2.5">
            <div className="relative">
              <Search
                size={16}
                className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint"
                aria-hidden
              />
              <input
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={`Search ${VOICES.length} voices`}
                aria-label="Search voices"
                className="fb-input !pl-9 !pr-10"
              />
              {query && (
                <button
                  type="button"
                  aria-label="Clear voice search"
                  onClick={() => setQuery("")}
                  className="absolute right-0.5 top-0.5 grid h-9 w-9 place-items-center rounded-md text-muted transition-colors hover:text-ink"
                >
                  <X size={16} aria-hidden />
                </button>
              )}
            </div>

            <div
              className="-mx-1 flex gap-0.5 overflow-x-auto px-1 [scrollbar-width:none]"
              role="group"
              aria-label="Filter voices by type"
            >
              {VOICE_CATEGORY_TABS.map((tab) => {
                const selected = category === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setCategory(tab.id)}
                    className={`h-8 shrink-0 rounded-full px-2.5 text-[13px] font-medium transition-colors max-lg:h-10 max-lg:px-3.5 ${
                      selected ? "bg-active text-ink" : "text-muted hover:bg-hover hover:text-ink"
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div
          // The last row fades, so the list reads as longer than its box.
          className="studio-main -mx-2 max-h-[clamp(240px,40vh,420px)] space-y-0.5 overflow-y-auto pb-5 pt-1 [mask-image:linear-gradient(#000_calc(100%-36px),transparent)]"
          role="group"
          aria-label="Built-in voices"
        >
          {visibleVoices.length === 0 ? (
            <p className="px-4 py-8 text-center text-[14px] text-muted">
              No voices match &ldquo;{query.trim()}&rdquo;.
            </p>
          ) : (
            visibleVoices.map((entry) => {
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
                  sample={
                    <SampleKey
                      voice={entry.name}
                      progress={isPlaying ? sampleProgress : null}
                      label={isPlaying ? `Stop ${entry.name} sample` : `Play ${entry.name} sample`}
                      title={isPlaying ? "Stop sample" : `Hear ${entry.name}`}
                      playing={isPlaying}
                      loading={loadingKey === sampleKey}
                      onToggle={() => toggleSample(sampleKey, voiceSampleUrl(entry.id))}
                    />
                  }
                />
              );
            })
          )}
        </div>

        {sampleError && (
          <Note tone="error" className="mt-2">
            {sampleError}
          </Note>
        )}
      </div>

      <Field label="Your own voice" hint={savedClones.length ? `${savedClones.length} of 4 saved` : undefined}>
        {savedClones.length > 0 && (
          <ul className="-mx-2 mb-3 space-y-0.5">
            {savedClones.map((entry) => {
              const cloneSampleKey = `clone:${entry.id}`;
              const isClonePlaying = playingKey === cloneSampleKey;

              return (
                <li key={entry.id}>
                  <VoiceRow
                    name={entry.name}
                    detail={`Cloned${entry.durationLabel ? ` · ${entry.durationLabel} sample` : ""}`}
                    selected={activeCloneId === entry.id}
                    onPick={() => onPickClone(entry.id)}
                    sample={
                      entry.audioBase64 ? (
                        <SampleKey
                          voice={entry.name}
                          progress={isClonePlaying ? sampleProgress : null}
                          label={isClonePlaying ? `Stop ${entry.name} sample` : `Play ${entry.name} sample`}
                          title={isClonePlaying ? "Stop sample" : `Hear ${entry.name}`}
                          playing={isClonePlaying}
                          loading={loadingKey === cloneSampleKey}
                          onToggle={() => toggleSample(cloneSampleKey, savedVoiceSampleUrl(entry))}
                        />
                      ) : (
                        <VoiceFace name={entry.name}>{entry.name.slice(0, 1).toUpperCase()}</VoiceFace>
                      )
                    }
                    end={
                      <ToolIcon
                        label={`Delete cloned voice ${entry.name}`}
                        slot="clone-remove"
                        onClick={() => onDeleteClone(entry.id)}
                      >
                        <Trash2 size={15} aria-hidden />
                      </ToolIcon>
                    }
                  />
                </li>
              );
            })}
          </ul>
        )}

        {/* Open, the cloner has its own close key. */}
        {clonerOpen ? null : (
          <button
            type="button"
            aria-expanded={false}
            onClick={onToggleCloner}
            className={buttonClasses("secondary", "md", "!h-10 w-full")}
          >
            <Plus size={15} aria-hidden />
            Clone a voice
          </button>
        )}

        {cloner}
      </Field>

      <Field label="Language">
        <select
          value={settings.language}
          aria-label="Language"
          onChange={(e) => onPatch({ language: e.target.value as TtsLanguage })}
          className="fb-input cursor-pointer"
        >
          {TTS_LANGUAGES.map((language) => (
            <option key={language.value} value={language.value}>
              {language.label}
            </option>
          ))}
        </select>
      </Field>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Delivery tab                                                        */
/* ------------------------------------------------------------------ */

const STYLE_HINTS: Record<TtsStyle, string> = {
  neutral: "Even and clear",
  conversational: "Like a chat",
  narration: "Calm and steady",
  cheerful: "Upbeat and warm",
};

export function MoodPanel({
  settings,
  onPatch,
}: {
  settings: TtsSettings;
  onPatch: (patch: Partial<TtsSettings>) => void;
}) {
  return (
    <>
      <Field label="Speaking style">
        <RailCards
          label="Speaking style"
          value={settings.style}
          options={TTS_STYLES.map((style) => ({
            value: style.value as TtsStyle,
            label: style.label,
            note: STYLE_HINTS[style.value as TtsStyle],
          }))}
          onChange={(style) => onPatch({ style })}
        />
      </Field>

      <PaidSlider
        label="Speed"
        value={settings.speed}
        min={0.75}
        max={1.5}
        step={0.05}
        suffix="×"
        onChange={(speed) => onPatch({ speed: round2(speed) })}
        left="Slower"
        right="Faster"
      />

      <PaidSlider
        label="Pitch"
        value={settings.pitch}
        min={0.75}
        max={1.5}
        step={0.05}
        suffix="×"
        onChange={(pitch) => onPatch({ pitch: round2(pitch) })}
        left="Deeper"
        right="Brighter"
      />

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
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Output tab                                                          */
/* ------------------------------------------------------------------ */

const FORMAT_OPTIONS: { value: TtsFormat; label: string }[] = [
  { value: "mp3", label: "MP3" },
  { value: "wav", label: "WAV" },
];

export function OutputPanel({
  settings,
  onPatch,
}: {
  settings: TtsSettings;
  onPatch: (patch: Partial<TtsSettings>) => void;
}) {
  return (
    <>
      <Field label="File format" hint={settings.format === "mp3" ? "Smaller files" : "Lossless, larger files"}>
        <Segmented
          label="File format"
          options={FORMAT_OPTIONS}
          value={settings.format}
          onChange={(format) => onPatch({ format })}
        />
      </Field>

      {settings.format === "mp3" && (
        <Field label="MP3 quality">
          <Segmented
            label="MP3 quality"
            options={TTS_BITRATES.map((bitrate) => ({
              value: String(bitrate),
              label: `${bitrate} kbps`,
            }))}
            value={String(settings.bitrate)}
            onChange={(bitrate) => onPatch({ bitrate: Number(bitrate) })}
          />
        </Field>
      )}

      <div className="space-y-5 border-t border-line pt-5">
        <PaidToggle
          title="Pause between paragraphs"
          description="Adds a natural breath when a paragraph ends."
          checked={settings.paragraphPauses}
          onChange={(paragraphPauses) => onPatch({ paragraphPauses })}
        />
        <PaidToggle
          title="Read numbers and dates clearly"
          description="Expands percentages, currency and dates."
          checked={settings.emphasizeNumbers}
          onChange={(emphasizeNumbers) => onPatch({ emphasizeNumbers })}
        />
        <PaidToggle
          title="Embed file info"
          description="Stores the voice name and script title in the file."
          checked={settings.metadata}
          onChange={(metadata) => onPatch({ metadata })}
        />
      </div>
    </>
  );
}
