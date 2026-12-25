"use client";

import { Field, Segmented } from "@/components/tool/kit";
import { TextRow } from "@/components/tool/document/DocumentKit";
import { RailSection } from "@/components/tool/studio/RailSection";
import { PercentRail } from "@/components/tool/compress/BigNumber";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import { RailLabel, RailPick } from "@/components/tool/studio/RailControls";
import {
  MARGINS,
  ORIENTATIONS,
  PAGE_SIZES,
  PDF_BACKGROUNDS,
  pageSizeMeta,
  type MarginId,
  type PageNumberPosition,
  type PageOrientation,
  type PageSizeId,
  type PdfSettings,
} from "./model";

const ORIENTATION_OPTIONS: { value: PageOrientation; label: string; title?: string }[] = ORIENTATIONS.map((option) => ({
  value: option.id,
  label: option.label,
  title: option.id === "auto" ? "Each page turns to match its image" : undefined,
}));

const MARGIN_OPTIONS: { value: MarginId; label: string; title: string }[] = MARGINS.map((option) => ({
  value: option.id,
  label: option.label,
  title: option.percent ? `${option.percent}% of the page` : "Edge to edge",
}));

const NUMBER_POSITIONS: { value: PageNumberPosition; label: string }[] = [
  { value: "bottom-left", label: "Left" },
  { value: "bottom-center", label: "Center" },
  { value: "bottom-right", label: "Right" },
];

const QUALITY_PRESETS = [
  { label: "Compact", value: 65 },
  { label: "Balanced", value: 82 },
  { label: "Crisp", value: 92 },
];

/** Each paper as it would lie next to the others, in pixels: 1 px is about 6 mm. "Fit image" is a photo. */
const DRAWN: Record<PageSizeId, [width: number, height: number]> = {
  a4: [34, 48],
  letter: [35, 45],
  a5: [24, 34],
  legal: [35, 57],
  fit: [44, 32],
};

export function PdfControls({
  settings,
  onPatch,
  pageCount,
}: {
  settings: PdfSettings;
  onPatch: (patch: Partial<PdfSettings>) => void;
  pageCount: number;
}) {
  const size = pageSizeMeta(settings.pageSize);
  const fitsImage = settings.pageSize === "fit";
  const paper = PDF_BACKGROUNDS.find((one) => one.id === settings.background);

  return (
    <div className="space-y-7">
      <Field label="Paper size" hint={size.detail}>
        <div role="group" aria-label="Paper size" data-room="image" className="tp-sizes">
          {PAGE_SIZES.map((option) => {
            const [width, height] = DRAWN[option.id];
            return (
              <button
                key={option.id}
                type="button"
                aria-pressed={settings.pageSize === option.id}
                title={option.detail}
                onClick={() => onPatch({ pageSize: option.id })}
              >
                <span aria-hidden style={{ width, height }} />
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      </Field>

      {fitsImage ? null : (
        <>
          <Field label="Orientation">
            <Segmented
              label="Page orientation"
              options={ORIENTATION_OPTIONS}
              value={settings.orientation}
              onChange={(orientation) => onPatch({ orientation })}
            />
          </Field>

          <Field label="Margin">
            <Segmented label="Page margin" options={MARGIN_OPTIONS} value={settings.margin} onChange={(margin) => onPatch({ margin })} />
          </Field>

          <RailSwitch
            label="Fill the page"
            description={settings.fit === "cover" ? "The edges of the image are trimmed." : undefined}
            checked={settings.fit === "cover"}
            onChange={(on) => onPatch({ fit: on ? "cover" : "contain" })}
          />
        </>
      )}

      <div>
        <RailSection
          title="Paper and numbers"
          defaultOpen={false}
          aside={settings.pageNumbers ? "Numbered" : settings.background === "white" ? undefined : paper?.label}
        >
          <div className="space-y-6">
            <div>
              <RailLabel>Paper color</RailLabel>
              <RailPick
                label="Paper color"
                columns={3}
                value={settings.background}
                options={PDF_BACKGROUNDS.map((background) => ({
                  value: background.id,
                  label: (
                    <>
                      <span aria-hidden className="h-4 w-4 shrink-0 rounded-full border border-line-strong" style={{ background: background.value }} />
                      {background.label}
                    </>
                  ),
                }))}
                onChange={(background) => onPatch({ background })}
              />
            </div>

            <div>
              <RailSwitch
                label="Page numbers"
                description={`1 / ${pageCount || 1} at the foot of each page.`}
                checked={settings.pageNumbers}
                onChange={(checked) => onPatch({ pageNumbers: checked })}
              />
              {settings.pageNumbers ? (
                <Segmented
                  label="Page number position"
                  className="mt-3"
                  options={NUMBER_POSITIONS}
                  value={settings.pageNumberPosition}
                  onChange={(pageNumberPosition) => onPatch({ pageNumberPosition })}
                />
              ) : null}
            </div>
          </div>
        </RailSection>

        <RailSection title="Name and quality" defaultOpen={false} aside={settings.grayscale ? "B&W" : `${settings.quality}%`}>
          <div className="space-y-6">
            <TextRow label="File name" value={settings.filename} maxLength={60} onChange={(filename) => onPatch({ filename })} placeholder="images" end=".pdf" />

            <div>
              <PercentRail
                label="PDF image quality"
                aside="quality"
                value={settings.quality}
                min={50}
                max={100}
                marks={QUALITY_PRESETS}
                onChange={(quality) => onPatch({ quality })}
              />
            </div>

            <RailSwitch
              label="Black and white"
              description="Clean gray pages from photos of paper."
              checked={settings.grayscale}
              onChange={(checked) => onPatch({ grayscale: checked })}
            />
          </div>
        </RailSection>
      </div>
    </div>
  );
}
