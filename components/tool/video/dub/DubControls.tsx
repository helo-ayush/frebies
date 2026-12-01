"use client";

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowRight, Plus, SlidersHorizontal, X } from "lucide-react";
import type { SavedCustomVoice } from "@/components/tool/audio/tts/model";
import { PaidSlider, PaidToggle } from "@/components/tool/paid/PaidControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import type { PoolStatusSnapshot } from "@/lib/audio/tts-manager";
import {
  DUB_SOURCE_LANGUAGES,
  DUB_TARGET_LANGUAGES,
  DUB_TONES,
  MAX_DUB_LANGUAGES_PER_RUN,
  type DubLanguageCode,
  type DubSettings,
  type DubTargetLanguageCode,
  type DubTone,
} from "@/lib/video/dub-types";
import { DubCast, type CastEntry, type ScriptSpeaker } from "./DubCast";

export type DubControlsProps = {
  /** The primary action (run / download). Docked at the top of the rail. */
  action: ReactNode;
  settings: DubSettings;
  onChange: (patch: Partial<DubSettings>) => void;
  /** One voice per speaker, in the order they first talk. */
  cast: CastEntry[];
  onCast: (cast: CastEntry[]) => void;
  savedCustomVoices: SavedCustomVoice[];
  /** Speakers found in the script, when there is one. */
  scriptSpeakers: ScriptSpeaker[];
  onSeek?: (sec: number) => void;
  /** Kept for callers; the server state is no longer shown. */
  pool?: PoolStatusSnapshot | null;
};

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

export function DubControls({
  action,
  settings,
  onChange,
  cast,
  onCast,
  savedCustomVoices,
  scriptSpeakers,
  onSeek,
}: DubControlsProps) {
  const [recentTargets, setRecentTargets] = useState<DubTargetLanguageCode[]>(DEFAULT_RECENT_TARGETS);
  useEffect(() => setRecentTargets(readRecentTargets()), []);

  const { topTargets, otherTargets } = useMemo(() => {
    const recent = new Set(recentTargets);
    return {
      topTargets: recentTargets
        .map((code) => DUB_TARGET_LANGUAGES.find((l) => l.code === code))
        .filter((l): l is (typeof DUB_TARGET_LANGUAGES)[number] => Boolean(l)),
      otherTargets: DUB_TARGET_LANGUAGES.filter((l) => !recent.has(l.code)),
    };
  }, [recentTargets]);
  const style = DUB_TONES.find((tone) => tone.value === settings.tone);
  const extras = settings.extraTargetLanguages ?? [];
  const pickedCount = 1 + extras.length;
  const addable = DUB_TARGET_LANGUAGES.filter(
    (l) => l.indexttsSupported !== false && l.code !== settings.targetLanguage && !extras.includes(l.code),
  );

  return (
    <StudioRail sticky label="Dubbing settings" className="lg:col-start-2 lg:row-span-2 lg:row-start-1" action={action}>
      <Step n={1} title="Languages" aside={pickedCount > 1 ? `${pickedCount} languages` : undefined}>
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
              // The main language is never also an extra one.
              onChange({ targetLanguage: val, extraTargetLanguages: extras.filter((c) => c !== val) });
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

        {/* More languages from the same upload: the voice is separated and transcribed once for all of them. */}
        {extras.length > 0 ? (
          <ul aria-label="Also dub into" className="mt-2 flex flex-wrap gap-1.5">
            {extras.map((code) => {
              const lang = DUB_TARGET_LANGUAGES.find((l) => l.code === code);
              return (
                <li
                  key={code}
                  className="inline-flex h-8 items-center gap-1 border border-line-strong bg-white pl-2.5 pr-1 text-[13px] font-medium"
                >
                  {lang?.label ?? code}
                  <button
                    type="button"
                    aria-label={`Remove ${lang?.label ?? code}`}
                    onClick={() => onChange({ extraTargetLanguages: extras.filter((c) => c !== code) })}
                    className="grid h-6 w-6 place-items-center text-muted transition-colors hover:text-ink"
                  >
                    <X size={13} aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        ) : null}
        {pickedCount < MAX_DUB_LANGUAGES_PER_RUN ? (
          <label className="relative mt-2 flex h-9 cursor-pointer items-center gap-1.5 text-[13px] font-medium text-accent-deep hover:underline">
            <Plus size={14} aria-hidden />
            {extras.length > 0 ? "Add another language" : "Dub into more languages at once"}
            <select
              aria-label="Add a language"
              value=""
              onChange={(e) => {
                const val = e.target.value as DubTargetLanguageCode;
                if (val) onChange({ extraTargetLanguages: [...extras, val] });
              }}
              className="absolute inset-0 cursor-pointer opacity-0"
            >
              <option value="">Add a language</option>
              {addable.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        {extras.length > 0 ? (
          <p className="mt-1 text-[12.5px] leading-snug text-muted">
            {pickedCount} languages. The voice is separated and transcribed once, then each language is translated
            and voiced in turn.
          </p>
        ) : null}
      </Step>

      <Step n={2} title="Voices" aside={cast.length === 1 ? "1 speaker" : `${cast.length} speakers`}>
        <DubCast
          cast={cast}
          onCast={onCast}
          saved={savedCustomVoices}
          scriptSpeakers={scriptSpeakers}
          onSeek={onSeek}
        />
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

      <div className="border-t border-[#e5e7eb] pt-4">
        <PaidToggle
          title="Retain background audio"
          description="Keep music and SFX behind the voice. Turn OFF for vocals-only audio to skip background removal and dub faster."
          checked={settings.keepBackground}
          onChange={(checked) => onChange({ keepBackground: checked })}
        />
      </div>

      <div className="-mx-4 sm:-mx-5">
        <div className="px-4 sm:px-5">
          <RailSection
            icon={SlidersHorizontal}
            title="More options"
            aside={settings.keepBackground ? "Background kept" : "Vocals only (fast)"}
            defaultOpen={false}
          >
            <div className="space-y-4">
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
