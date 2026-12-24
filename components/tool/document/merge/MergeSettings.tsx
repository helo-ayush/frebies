"use client";

import { Segmented } from "@/components/tool/kit";
import { RailLabel, RailReset } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSlider } from "@/components/tool/studio/RailSlider";
import { NumberRow, SelectRow, TextRow, ToggleRow } from "../DocumentKit";
import {
  DEFAULT_MERGE_SETTINGS,
  NUMBER_FORMAT_OPTIONS,
  NUMBER_POSITION_OPTIONS,
  type MergeSettings,
} from "./merge-model";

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
  const positionLabel =
    NUMBER_POSITION_OPTIONS.find((option) => option.value === settings.numberPosition)?.label ??
    "Bottom center";

  return (
    <>
      <RailSection title="Merged file">
        <div className="space-y-5">
          <TextRow
            label="File name"
            value={settings.filename}
            onChange={(filename) => onChange({ filename })}
            placeholder={suggestion}
          />
          <ToggleRow
            label="Bookmark each document"
            description="One entry per file in the outline."
            checked={settings.bookmarks}
            onChange={(bookmarks) => onChange({ bookmarks })}
          />
          <ToggleRow
            label="Blank page between documents"
            checked={settings.blankPages}
            onChange={(blankPages) => onChange({ blankPages })}
          />
          <ToggleRow
            label="Page numbers"
            description="Counted across the whole file."
            checked={settings.pageNumbers}
            onChange={(pageNumbers) => onChange({ pageNumbers })}
          />
        </div>

        {settings.pageNumbers && (
          <div className="mt-4 space-y-4">
            <Segmented
              label="Number format"
              options={NUMBER_FORMAT_OPTIONS}
              value={settings.numberFormat}
              onChange={(numberFormat) => onChange({ numberFormat })}
            />
            <div className="grid grid-cols-[minmax(0,1fr)_84px] gap-3">
              <SelectRow
                label="Position"
                options={NUMBER_POSITION_OPTIONS.map((option) => option.label)}
                value={positionLabel}
                onChange={(label) => {
                  const option = NUMBER_POSITION_OPTIONS.find((entry) => entry.label === label);
                  if (option) onChange({ numberPosition: option.value });
                }}
              />
              <NumberRow
                label="Start at"
                min={0}
                max={999}
                value={settings.numberStart}
                onChange={(next) =>
                  onChange({
                    numberStart: Number.isFinite(next) ? Math.max(0, Math.min(999, Math.round(next))) : 1,
                  })
                }
              />
            </div>
            <div>
              <RailLabel value={`${settings.numberSize} pt`}>Size</RailLabel>
              <RailSlider
                label="Page number size"
                value={settings.numberSize}
                min={8}
                max={14}
                onValueChange={(numberSize) => onChange({ numberSize })}
                className=""
              />
            </div>
          </div>
        )}
      </RailSection>

      <RailSection
        title="Document details"
        aside={advancedModified ? "Changed" : undefined}
        defaultOpen={false}
      >
        <div className="space-y-4">
          <TextRow
            label="Title"
            value={settings.title}
            onChange={(title) => onChange({ title })}
            placeholder="From the first PDF"
          />
          <TextRow
            label="Author"
            value={settings.author}
            onChange={(author) => onChange({ author })}
            placeholder="Optional"
          />
          <TextRow
            label="Subject"
            value={settings.subject}
            onChange={(subject) => onChange({ subject })}
            placeholder="Optional"
          />
          <ToggleRow
            label="Keep source metadata"
            description="Fills empty fields from the first PDF."
            checked={settings.keepMetadata}
            onChange={(keepMetadata) => onChange({ keepMetadata })}
          />
          <ToggleRow
            label="Optimize file structure"
            description="A little smaller, same quality."
            checked={settings.optimize}
            onChange={(optimize) => onChange({ optimize })}
          />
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
