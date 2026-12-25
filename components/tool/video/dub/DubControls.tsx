"use client";

import type { ReactNode } from "react";
import type { SavedCustomVoice } from "@/components/tool/audio/tts/model";
import { RailPick } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSlider } from "@/components/tool/studio/RailSlider";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import type { PoolStatusSnapshot } from "@/lib/audio/tts-manager";
import { DUB_TONES, type DubSettings, type DubTone } from "@/lib/video/dub-types";
import { DubCast, type CastEntry, type ScriptSpeaker } from "./DubCast";
import { LanguagePick } from "./LanguagePick";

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

/** Short names for the delivery styles, so the four fit one compact grid. */
const STYLE_NAMES: Partial<Record<DubTone, string>> = {
  conversational: "Casual",
};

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
  const count = 1 + (settings.extraTargetLanguages?.length ?? 0);
  const styleName = (tone: DubTone) => STYLE_NAMES[tone] ?? DUB_TONES.find((entry) => entry.value === tone)?.label ?? tone;
  const sound = settings.keepBackground ? `Music at ${Math.round(settings.backgroundLevel * 100)}%` : "Voice only";

  return (
    <StudioRail sticky label="Dubbing settings" className="lg:col-start-2 lg:row-span-2 lg:row-start-1" action={action}>
      <RailSection title="Dub into" aside={count > 1 ? `${count} languages` : undefined}>
        <LanguagePick settings={settings} onChange={onChange} />
      </RailSection>

      <RailSection title="Voices" aside={cast.length === 1 ? "1 speaker" : `${cast.length} speakers`}>
        <DubCast cast={cast} onCast={onCast} saved={savedCustomVoices} scriptSpeakers={scriptSpeakers} onSeek={onSeek} />
      </RailSection>

      <RailSection title="Style" aside={styleName(settings.tone)} defaultOpen={false}>
        <RailPick
          label="Delivery style"
          columns={2}
          options={DUB_TONES.map((tone) => ({ value: tone.value as DubTone, label: styleName(tone.value), title: tone.hint }))}
          value={settings.tone}
          onChange={(tone) => onChange({ tone })}
        />
      </RailSection>

      <RailSection title="Sound and timing" aside={sound} defaultOpen={false}>
        <div className="space-y-5">
          <RailSwitch label="Keep music and background" checked={settings.keepBackground} onChange={(checked) => onChange({ keepBackground: checked })} />
          {settings.keepBackground ? (
            <div className="fb-unfold">
              <p className="flex items-end justify-between gap-3">
                <span className="pb-1 text-[14px] text-muted">How loud it stays</span>
                <span className="app-big !text-[34px]">{Math.round(settings.backgroundLevel * 100)}%</span>
              </p>
              <RailSlider
                label="Background level"
                value={Math.round(settings.backgroundLevel * 100)}
                min={5}
                max={85}
                step={1}
                onValueChange={(value) => onChange({ backgroundLevel: value / 100 })}
              />
            </div>
          ) : null}
          <RailSwitch label="Fit each line in its original time" checked={settings.syncToTimeline} onChange={(checked) => onChange({ syncToTimeline: checked })} />
        </div>
      </RailSection>
    </StudioRail>
  );
}
