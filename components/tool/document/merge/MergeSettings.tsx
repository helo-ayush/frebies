"use client";

import { Segmented } from "@/components/tool/kit";
import { RailLabel, RailReset, RailStepper } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSlider } from "@/components/tool/studio/RailSlider";
import { TextRow, ToggleRow } from "../DocumentKit";
import {
  DEFAULT_MERGE_SETTINGS,
  NUMBER_FORMAT_OPTIONS,
  NUMBER_POSITION_OPTIONS,
  type MergeSettings,
  type NumberPosition,
} from "./merge-model";

/** Where the number stands on the little page. */
const SPOT: Record<NumberPosition, { x: number; y: number }> = {
  "bottom-center": { x: 17, y: 38 },
  "bottom-right": { x: 26, y: 38 },
  "top-center": { x: 17, y: 8 },
};

export function MergeSettings({
  settings,
  onChange,
  onReset,
  suggestion,
  advancedModified,
}: {
  settings: MergeSettings;
  onChange: (patch: Partial<MergeSettings>) => void;
  onReset: () => void;
  suggestion: string;
  advancedModified: boolean;
}) {
  const changed = JSON.stringify(settings) !== JSON.stringify(DEFAULT_MERGE_SETTINGS);
  const start = (next: number) => onChange({ numberStart: Number.isFinite(next) ? Math.max(0, Math.min(999, Math.round(next))) : 1 });

  return (
    <>
      <RailSection title="The new file">
        <div className="space-y-6">
          <TextRow label="Name" value={settings.filename} onChange={(filename) => onChange({ filename })} placeholder={suggestion} />
          <ToggleRow label="Page numbers" checked={settings.pageNumbers} onChange={(pageNumbers) => onChange({ pageNumbers })} />
          {settings.pageNumbers ? (
            <div className="fb-unfold space-y-5 pb-2">
              <div role="radiogroup" aria-label="Where the number goes" className="grid grid-cols-3 gap-1.5">
                {NUMBER_POSITION_OPTIONS.map((option) => {
                  const on = settings.numberPosition === option.value;
                  const spot = SPOT[option.value];
                  return (
                    <button
                      key={option.value}
                      type="button"
                      role="radio"
                      aria-checked={on}
                      onClick={() => onChange({ numberPosition: option.value })}
                      className={`app-key flex flex-col items-center gap-2 pb-2.5 pt-3.5 text-[13px] font-medium ${on ? "is-on" : ""}`}
                    >
                      <svg aria-hidden width="34" height="46" viewBox="0 0 34 46" className="overflow-visible [filter:drop-shadow(0_4px_4px_rgb(40_25_0/0.2))]">
                        <rect width="34" height="46" rx="3.5" fill="#fffdf8" />
                        <path d="M7 16h20M7 22h16M7 28h18" stroke="#e3d6bd" strokeWidth="2.6" strokeLinecap="round" />
                        <circle cx={spot.x} cy={spot.y} r="3.4" fill="#f2552c" />
                      </svg>
                      {option.label.replace("Bottom center", "Bottom").replace("Bottom right", "Corner").replace("Top center", "Top")}
                    </button>
                  );
                })}
              </div>
              <Segmented label="Number format" options={NUMBER_FORMAT_OPTIONS} value={settings.numberFormat} onChange={(numberFormat) => onChange({ numberFormat })} />
              <div>
                <RailLabel>Start at</RailLabel>
                <RailStepper label="First page number" min={0} max={999} value={settings.numberStart} onChange={(value) => start(Number.parseInt(value, 10))} onStep={(by) => start(settings.numberStart + by)} />
              </div>
              <div>
                <RailLabel value={`${settings.numberSize} pt`}>Size</RailLabel>
                <RailSlider label="Page number size" value={settings.numberSize} min={8} max={14} onValueChange={(numberSize) => onChange({ numberSize })} className="" />
              </div>
            </div>
          ) : null}
          <ToggleRow label="Blank page between files" checked={settings.blankPages} onChange={(blankPages) => onChange({ blankPages })} />
          <ToggleRow label="Bookmark for each file" checked={settings.bookmarks} onChange={(bookmarks) => onChange({ bookmarks })} />
        </div>
      </RailSection>

      <RailSection title="Document details" aside={advancedModified ? "Changed" : undefined} defaultOpen={false}>
        <div className="space-y-5">
          <TextRow label="Title" value={settings.title} onChange={(title) => onChange({ title })} placeholder="From the first PDF" />
          <TextRow label="Author" value={settings.author} onChange={(author) => onChange({ author })} placeholder="Optional" />
          <TextRow label="Subject" value={settings.subject} onChange={(subject) => onChange({ subject })} placeholder="Optional" />
          <ToggleRow label="Fill the rest from the first PDF" checked={settings.keepMetadata} onChange={(keepMetadata) => onChange({ keepMetadata })} />
          <ToggleRow label="Pack the file tighter" checked={settings.optimize} onChange={(optimize) => onChange({ optimize })} />
        </div>
      </RailSection>

      {changed ? (
        <div className="pt-3">
          <RailReset onClick={onReset} label="Reset settings" />
        </div>
      ) : null}
    </>
  );
}
