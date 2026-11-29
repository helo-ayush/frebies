"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { ArrowRight, Loader2, SlidersHorizontal, X } from "lucide-react";
import { RailMark } from "@/components/tool/studio/RailControls";
import type { SavedCustomVoice, VoiceId } from "@/components/tool/audio/tts/model";
import { VOICES } from "@/components/tool/audio/tts/model";
import { savedVoiceSampleUrl } from "@/components/tool/audio/tts/voice-clone-utils";
import { formatTime } from "@/components/tool/audio/format";
import { ToolIcon } from "@/components/tool/kit";
import { PaidSlider, PaidToggle } from "@/components/tool/paid/PaidControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import type { PoolStatusSnapshot } from "@/lib/audio/tts-manager";
import {
  DUB_SOURCE_LANGUAGES,
  DUB_TARGET_LANGUAGES,
  DUB_TONES,
  type DubLanguageCode,
  type DubSettings,
  type DubTargetLanguageCode,
  type DubTone,
} from "@/lib/video/dub-types";
import type { ExtractedSpeakerRef } from "./video-audio-utils";

export type DubControlsProps = {
  /** The primary action (run / download). Docked at the top of the rail. */
  action: ReactNode;
  settings: DubSettings;
  onChange: (patch: Partial<DubSettings>) => void;
  speakerRef: ExtractedSpeakerRef | null;
  customUploadRef: ExtractedSpeakerRef | null;
  customUploadFileName: string | null;
  customUploadLoading: boolean;
  onUploadCustomVoiceFile: (file: File) => void;
  onClearCustomVoiceUpload: () => void;
  savedCustomVoices: SavedCustomVoice[];
  activeCustomVoiceId: string | null;
  onSelectCustomVoice: (voiceId: string | null) => void;
  /** Kept for callers; the server state is no longer shown. */
  pool?: PoolStatusSnapshot | null;
};

type VoiceTab = "original" | "mine" | "studio";

const RECENT_TARGET_STORAGE_KEY = "frebies.dub.recentTargetLangs.v1";
const DEFAULT_RECENT_TARGETS: DubTargetLanguageCode[] = ["en", "hi", "es"];

/** Short names for the delivery styles, so the four fit one compact grid. */
const STYLE_NAMES: Record<string, string> = {
  natural: "Natural",
  conversational: "Casual",
  documentary: "Documentary",
  energetic: "Energetic",
};

function readRecentTargets(): DubTargetLanguageCode[] {
  if (typeof window === "undefined") return DEFAULT_RECENT_TARGETS;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(RECENT_TARGET_STORAGE_KEY) || "[]");
    const valid = new Set(DUB_TARGET_LANGUAGES.map((l) => l.code));
    const cleaned = Array.isArray(parsed)
      ? parsed.filter((c): c is DubTargetLanguageCode => typeof c === "string" && valid.has(c as DubTargetLanguageCode))
      : [];
    return Array.from(new Set([...cleaned, ...DEFAULT_RECENT_TARGETS])).slice(0, 3);
  } catch {
    return DEFAULT_RECENT_TARGETS;
  }
}

/** One numbered step of the panel, separated from the next by a hairline. */
function Step({ n, title, aside, children }: { n: number; title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line py-5 first:pt-1">
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="flex items-baseline gap-2.5 text-[13px] font-semibold uppercase tracking-[0.02em]">
          <span className="fb-num text-accent-deep">0{n}</span>
          {title}
        </h3>
        {aside ? <span className="truncate text-[12.5px] text-muted">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** Light tabs: the picked one keeps the coral seam under it, nothing turns black. */
function Tabs<T extends string>({
  label,
  options,
  value,
  onChange,
  boxed = false,
}: {
  label: string;
  options: readonly { value: T; label: string; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  /** A row of light boxes rather than underlined words. */
  boxed?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className={boxed ? "grid grid-cols-2 gap-px border border-line-strong bg-line-strong" : "grid auto-cols-fr grid-flow-col border-b border-line"}
    >
      {options.map((option) => {
        const on = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            title={option.title}
            onClick={() => onChange(option.value)}
            className={`relative h-10 px-1 text-[13.5px] transition-colors ${boxed ? (on ? "bg-white" : "bg-panel") : ""} ${
              on ? "font-semibold text-ink" : "font-medium text-muted hover:text-ink"
            }`}
          >
            {option.label}
            <span
              aria-hidden
              className={`absolute inset-x-0 bottom-0 h-[2px] origin-left bg-accent transition-transform duration-300 ${
                on ? "scale-x-100" : "scale-x-0"
              } ${boxed ? "" : "-mb-px"}`}
            />
          </button>
        );
      })}
    </div>
  );
}

/** The round play key used for every voice in the panel. */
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

/** A voice in a list: play it, pick it. */
function VoiceRow({
  name,
  detail,
  selected,
  playing,
  onPlay,
  onPick,
  end,
}: {
  name: string;
  detail: string;
  selected: boolean;
  playing: boolean;
  onPlay: () => void;
  onPick?: () => void;
  end?: ReactNode;
}) {
  return (
    <div
      className={`flex items-center border-b border-line pl-3 transition-colors last:border-b-0 ${
        selected ? "fb-ed-row-on" : "hover:bg-hover"
      }`}
    >
      <PlayKey playing={playing} label={name} onClick={onPlay} />
      {onPick ? (
        <button
          type="button"
          aria-pressed={selected}
          onClick={onPick}
          className="flex min-w-0 flex-1 items-center gap-3 py-2.5 pl-3 pr-3 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[14px] font-semibold">{name}</span>
            <span className="block truncate text-[12.5px] font-normal text-muted">{detail}</span>
          </span>
          <RailMark on={selected} />
        </button>
      ) : (
        <span className="min-w-0 flex-1 py-2.5 pl-3 pr-2">
          <span className="block truncate text-[14px] font-semibold">{name}</span>
          <span className="block truncate text-[12.5px] text-muted">{detail}</span>
        </span>
      )}
      {end}
    </div>
  );
}

export function DubControls({
  action,
  settings,
  onChange,
  speakerRef,
  customUploadRef,
  customUploadFileName,
  customUploadLoading,
  onUploadCustomVoiceFile,
  onClearCustomVoiceUpload,
  savedCustomVoices,
  activeCustomVoiceId,
  onSelectCustomVoice,
}: DubControlsProps) {
  const fileInput = useRef<HTMLInputElement>(null);
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const [recentTargets, setRecentTargets] = useState<DubTargetLanguageCode[]>(DEFAULT_RECENT_TARGETS);

  useEffect(() => setRecentTargets(readRecentTargets()), []);
  useEffect(() => () => audio.current?.pause(), []);

  const { topTargets, otherTargets } = useMemo(() => {
    const recent = new Set(recentTargets);
    return {
      topTargets: recentTargets
        .map((code) => DUB_TARGET_LANGUAGES.find((l) => l.code === code))
        .filter((l): l is (typeof DUB_TARGET_LANGUAGES)[number] => Boolean(l)),
      otherTargets: DUB_TARGET_LANGUAGES.filter((l) => !recent.has(l.code)),
    };
  }, [recentTargets]);

  function play(key: string, url: string) {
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
  }

  const tab: VoiceTab = activeCustomVoiceId ? "mine" : settings.voiceMode === "preset" ? "studio" : "original";
  const usingUpload = settings.cloneSource === "custom_upload";
  const tabs = [
    { value: "original" as const, label: "Original" },
    ...(savedCustomVoices.length > 0 ? [{ value: "mine" as const, label: "My voices" }] : []),
    { value: "studio" as const, label: "Studio" },
  ];
  const pickTab = (next: VoiceTab) => {
    if (next === "original") {
      onSelectCustomVoice(null);
      onChange({ voiceMode: "clone", cloneSource: customUploadRef ? "custom_upload" : "auto_vad" });
    } else if (next === "mine") {
      const first = savedCustomVoices[0];
      if (!first) return;
      onSelectCustomVoice(first.id);
      onChange({ voiceMode: "clone", cloneSource: "saved_voice" });
    } else {
      onSelectCustomVoice(null);
      onChange({ voiceMode: "preset" });
    }
  };
  const style = DUB_TONES.find((tone) => tone.value === settings.tone);
  const studioVoice = VOICES.find((v) => v.id === settings.voiceId);
  const savedVoice = savedCustomVoices.find((v) => v.id === activeCustomVoiceId);

  return (
    <StudioRail sticky label="Dubbing settings" className="lg:col-start-2 lg:row-span-2 lg:row-start-1" action={action}>
      <input
        ref={fileInput}
        type="file"
        accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.webm"
        tabIndex={-1}
        aria-label="Choose a voice sample"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) onUploadCustomVoiceFile(f);
        }}
        className="sr-only"
      />

      <Step n={1} title="Languages">
        <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2">
          <select
            aria-label="Spoken in"
            value={settings.sourceLanguage}
            onChange={(e) => onChange({ sourceLanguage: e.target.value as DubLanguageCode })}
            className="fb-input cursor-pointer !h-11 !pl-3 text-[14px]"
          >
            <option value="auto">Detect it</option>
            {DUB_SOURCE_LANGUAGES.filter((l) => l.code !== "auto").map((lang) => (
              <option key={lang.code} value={lang.code}>
                {lang.label}
              </option>
            ))}
          </select>
          <ArrowRight size={16} className="text-accent-deep" aria-hidden />
          <select
            aria-label="Dub into"
            value={settings.targetLanguage}
            onChange={(e) => {
              const val = e.target.value as DubTargetLanguageCode;
              const next = [val, ...recentTargets.filter((c) => c !== val)].slice(0, 3);
              setRecentTargets(next);
              try {
                window.localStorage.setItem(RECENT_TARGET_STORAGE_KEY, JSON.stringify(next));
              } catch {
                // The list is only a convenience.
              }
              onChange({ targetLanguage: val });
            }}
            className="fb-input cursor-pointer !h-11 !pl-3 text-[14px]"
          >
            <optgroup label="Recent">
              {topTargets.map((lang) => (
                <option key={lang.code} value={lang.code} disabled={lang.indexttsSupported === false}>
                  {lang.label}
                </option>
              ))}
            </optgroup>
            <optgroup label="All languages">
              {otherTargets.map((lang) => (
                <option key={lang.code} value={lang.code} disabled={lang.indexttsSupported === false}>
                  {lang.label}
                </option>
              ))}
            </optgroup>
          </select>
        </div>
      </Step>

      <Step
        n={2}
        title="Voice"
        aside={tab === "studio" ? studioVoice?.name : tab === "mine" ? savedVoice?.name : "Speaker's own voice"}
      >
        <Tabs label="Voice" options={tabs} value={tab} onChange={(value) => pickTab(value)} />

        <div className="mt-3 border border-line-strong bg-white">
          {tab === "original" ? (
            customUploadLoading ? (
              <p className="flex items-center gap-2 px-3 py-3.5 text-[13.5px] text-muted" role="status">
                <Loader2 size={15} className="animate-spin text-accent-deep" aria-hidden />
                Preparing your recording…
              </p>
            ) : usingUpload && customUploadRef ? (
              <VoiceRow
                name={customUploadFileName || "Your recording"}
                detail={`${customUploadRef.durationSeconds}s of clear speech`}
                selected
                playing={playing === "upload"}
                onPlay={() => play("upload", customUploadRef.previewUrl)}
                end={
                  <ToolIcon label="Remove the recording" slot="sample-remove" className="!border-0" onClick={onClearCustomVoiceUpload}>
                    <X size={15} aria-hidden />
                  </ToolIcon>
                }
              />
            ) : speakerRef ? (
              <VoiceRow
                name="From your file"
                detail={`${formatTime(speakerRef.startSec, true)} – ${formatTime(speakerRef.endSec, true)} · ${speakerRef.durationSeconds}s`}
                selected
                playing={playing === "file"}
                onPlay={() => play("file", speakerRef.previewUrl)}
              />
            ) : (
              <p className="px-3 py-3.5 text-[13.5px] leading-snug text-muted">
                The clearest 20 seconds of speech in your file become the voice.
              </p>
            )
          ) : tab === "mine" ? (
            savedCustomVoices.map((voice) => (
              <VoiceRow
                key={voice.id}
                name={voice.name}
                detail={voice.durationSeconds ? `Cloned · ${voice.durationSeconds.toFixed(1)}s sample` : "Cloned voice"}
                selected={voice.id === activeCustomVoiceId}
                playing={playing === voice.id}
                onPlay={() => play(voice.id, savedVoiceSampleUrl(voice))}
                onPick={() => {
                  onSelectCustomVoice(voice.id);
                  onChange({ voiceMode: "clone", cloneSource: "saved_voice" });
                }}
              />
            ))
          ) : (
            <div className="studio-main max-h-[clamp(200px,32vh,340px)] overflow-y-auto">
              {VOICES.map((voice) => (
                <VoiceRow
                  key={voice.id}
                  name={voice.name}
                  detail={voice.descriptor}
                  selected={settings.voiceId === voice.id}
                  playing={playing === `preset-${voice.id}`}
                  onPlay={() => play(`preset-${voice.id}`, `/api/audio/tts/voices/${voice.id}/sample`)}
                  onPick={() => onChange({ voiceId: voice.id as VoiceId })}
                />
              ))}
            </div>
          )}
        </div>

        {tab === "original" && !customUploadLoading ? (
          <button
            type="button"
            onClick={() =>
              usingUpload ? onChange({ cloneSource: "auto_vad" }) : fileInput.current?.click()
            }
            className="mt-2.5 text-[13px] font-semibold text-accent-deep hover:underline"
          >
            {usingUpload ? "Use the voice from the file instead" : "Use a recording of my own instead"}
          </button>
        ) : null}
      </Step>

      <Step n={3} title="Style" aside={style?.hint}>
        <Tabs
          label="Delivery style"
          boxed
          options={DUB_TONES.map((tone) => ({
            value: tone.value as DubTone,
            label: STYLE_NAMES[tone.value] ?? tone.label,
            title: tone.hint,
          }))}
          value={settings.tone}
          onChange={(tone) => onChange({ tone })}
        />
      </Step>

      <div className="-mx-4 sm:-mx-5">
        <div className="px-4 sm:px-5">
          <RailSection
            icon={SlidersHorizontal}
            title="More options"
            aside={settings.keepBackground ? "Background kept" : "Voice only"}
            defaultOpen={false}
          >
            <div className="space-y-4">
              <PaidToggle
                title="Keep background sound"
                description="Music and room sound stay under the new voice."
                checked={settings.keepBackground}
                onChange={(checked) => onChange({ keepBackground: checked })}
              />
              {settings.keepBackground ? (
                <PaidSlider
                  label="Background level"
                  value={Math.round(settings.backgroundLevel * 100)}
                  min={5}
                  max={85}
                  step={1}
                  suffix="%"
                  left="Subtle"
                  right="Audible"
                  onChange={(v) => onChange({ backgroundLevel: v / 100 })}
                />
              ) : null}
              <PaidToggle
                title="Match original timing"
                description="Longer lines are fitted into their original time slots."
                checked={settings.syncToTimeline}
                onChange={(checked) => onChange({ syncToTimeline: checked })}
              />
            </div>
          </RailSection>
        </div>
      </div>
    </StudioRail>
  );
}
