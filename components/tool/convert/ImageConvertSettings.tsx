"use client";

import { useState, type ReactNode } from "react";
import { Segmented } from "@/components/tool/kit";
import { BigNumber, KnobRail, PercentRail, SizeFields } from "@/components/tool/compress/BigNumber";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import {
  RailCards,
  RailColors,
  RailHint,
  RailLabel,
  RailPick,
  RailReset,
} from "@/components/tool/studio/RailControls";
import {
  FORMAT_INFO,
  FORMAT_LABEL,
  type EncodeFormat,
} from "@/lib/image/encode";

export type ResizeMode = "original" | "scale" | "maxEdge" | "custom";

export type ConvertSettings = {
  format: EncodeFormat;
  quality: number;
  losslessMode: boolean;
  icoSize: number;
  preserveAlpha: boolean;
  backgroundColor: string;
  customColor: string;
  resizeMode: ResizeMode;
  scalePercent: number;
  maxEdgePx: number;
  customWidth: number;
  customHeight: number;
  lockAspect: boolean;
  sharpenAmount: number;
  grayscale: boolean;
};

const QUALITY_MARKS = [20, 40, 65, 80, 90, 100];

const BG_COLOR_PRESETS = [
  { label: "White", value: "#ffffff" },
  { label: "Black", value: "#000000" },
  { label: "Grey", value: "#f4f4f4" },
];

const ICO_SIZES = [
  { value: 256, usage: "HD desktop" },
  { value: 128, usage: "App icon" },
  { value: 64, usage: "Hi-DPI web" },
  { value: 48, usage: "Windows" },
  { value: 32, usage: "Favicon" },
  { value: 16, usage: "Browser tab" },
];

const RESIZE_MODES: { value: ResizeMode; label: string }[] = [
  { value: "original", label: "Keep original" },
  { value: "scale", label: "Scale by %" },
  { value: "maxEdge", label: "Fit long edge" },
  { value: "custom", label: "Exact size" },
];

const SHARPEN_OPTIONS = [
  { label: "Off", value: 0 },
  { label: "Mild", value: 0.15 },
  { label: "Crisp", value: 0.3 },
];

/** One line on what each format is for. */
const FORMAT_NOTE: Record<EncodeFormat, string> = {
  jpeg: "Opens everywhere. Best for photos.",
  png: "Lossless, with transparency. Best for logos and screenshots.",
  webp: "Small files for the web, with transparency.",
  avif: "The smallest files. Older apps may not open it.",
  svg: "Your image wrapped in an SVG file. It is not traced into shapes.",
  tiff: "Uncompressed, for print and archives.",
  bmp: "Uncompressed Windows bitmap.",
  ico: "Icons for websites and Windows.",
  tga: "Uncompressed textures for games and 3D.",
  gif: "256 colors, opens everywhere.",
  eps: "For Illustrator, InDesign and print shops.",
};

/** The widest grid whose last row is full, or nearly. */
function gridColumns(count: number) {
  return count % 5 === 0 ? 5 : count % 4 === 0 || count % 4 === 3 ? 4 : count % 3 === 0 ? 3 : 5;
}

function qualityBand(quality: number) {
  if (quality >= 95) return "Maximum detail";
  if (quality >= 85) return "High quality";
  if (quality >= 70) return "Balanced";
  if (quality >= 50) return "Smaller file";
  return "Smallest file";
}

/** The longest side in pixels, typed or set with the knob. */
function LongEdge({ value, longest, stops, onChange }: { value: number; longest: number; stops: number[]; onChange: (value: number) => void }) {
  const least = Math.min(16, longest);
  const step = Math.max(1, Math.round(longest / 100));
  /** Half-typed text stays as it is typed; otherwise the setting shows. */
  const [draft, setDraft] = useState<string | null>(null);
  const set = (next: number) => {
    setDraft(null);
    onChange(Math.min(longest, Math.max(least, Math.round(next))));
  };
  return (
    <>
      <span onBlur={() => setDraft(null)} className="block">
        <BigNumber
          label="Longest edge in pixels"
          value={draft ?? String(value)}
          unit="px"
          aside="longest side"
          onStep={(direction) => set(value + direction * step)}
          onChange={(raw) => {
            const cleaned = raw.replace(/[^0-9]/g, "").slice(0, 6);
            setDraft(cleaned);
            const typed = Number.parseInt(cleaned, 10);
            if (typed > 0) onChange(Math.min(longest, typed));
          }}
        />
      </span>
      <KnobRail
        className="mt-1"
        label="Longest edge"
        value={value}
        min={least}
        max={longest}
        marks={stops.map((stop) => ({ value: stop, label: stop === longest ? "Full" : String(stop) }))}
        format={(shown) => `${Math.round(shown)} px`}
        onChange={set}
      />
    </>
  );
}

export function ImageConvertSettings({
  settings,
  available,
  dimensions,
  targetSize,
  longestEdge,
  hasImage,
  onPatch,
  onCustomWidth,
  onCustomHeight,
  onReset,
  action,
}: {
  settings: ConvertSettings;
  available: EncodeFormat[];
  dimensions: { width: number; height: number } | null;
  targetSize: { width: number; height: number } | null;
  longestEdge: number;
  hasImage: boolean;
  onPatch: (patch: Partial<ConvertSettings>) => void;
  onCustomWidth: (value: number) => void;
  onCustomHeight: (value: number) => void;
  onReset: () => void;
  action?: ReactNode;
}) {
  const formatInfo = FORMAT_INFO[settings.format];
  const isLossy = formatInfo.lossy && !settings.losslessMode;
  const dimensionsChanged =
    Boolean(dimensions && targetSize) &&
    (targetSize!.width !== dimensions!.width || targetSize!.height !== dimensions!.height);

  const needsFill = !settings.preserveAlpha || !formatInfo.supportsTransparency;
  const fillName =
    BG_COLOR_PRESETS.find(
      (preset) => preset.value.toLowerCase() === settings.backgroundColor.toLowerCase(),
    )?.label ?? settings.backgroundColor.toUpperCase();

  const edgeValue = Math.min(longestEdge, settings.maxEdgePx);
  const edgePresets = [
    ...[0.25, 0.5, 0.75]
      .map((fraction) => Math.max(16, Math.round(longestEdge * fraction)))
      .filter((value, index, list) => list.indexOf(value) === index && value < longestEdge),
    longestEdge,
  ];
  const resizeSummary = !hasImage
    ? undefined
    : settings.resizeMode === "scale"
      ? `${settings.scalePercent}%`
      : settings.resizeMode === "maxEdge"
        ? `${edgeValue} px`
        : settings.resizeMode === "custom"
          ? `${settings.customWidth} × ${settings.customHeight}`
          : "Original";

  const adjustments = [
    settings.sharpenAmount > 0 ? "Sharpen" : null,
    settings.grayscale ? "B&W" : null,
  ].filter(Boolean);

  return (
    <StudioRail label="Conversion settings" action={action}>
      <section aria-label="Convert to" className="pb-7">
        <div
          role="group"
          aria-label="Output format"
          className="grid gap-1.5"
          style={{ gridTemplateColumns: `repeat(${gridColumns(available.length)}, minmax(0, 1fr))` }}
        >
          {available.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === settings.format}
              title={FORMAT_INFO[option].hint}
              onClick={() => onPatch({ format: option })}
              className={`app-key ti-format ${option === settings.format ? "is-on" : ""}`}
            >
              {FORMAT_INFO[option].label}
            </button>
          ))}
        </div>

        <RailHint>{FORMAT_NOTE[settings.format]}</RailHint>

        {settings.format === "ico" && (
          <div className="mt-4">
            <RailLabel value="Always square">Icon size</RailLabel>
            <RailCards
              columns={3}
              label="Icon size"
              value={settings.icoSize}
              options={ICO_SIZES.map((size) => ({
                value: size.value,
                label: `${size.value} px`,
                note: size.usage,
              }))}
              onChange={(icoSize) => onPatch({ icoSize })}
            />
            <RailHint>Centered on a square, never stretched.</RailHint>
          </div>
        )}
      </section>

      <RailSection title="Quality" aside={isLossy ? qualityBand(settings.quality) : "Lossless"}>
        {isLossy ? (
          <PercentRail label="Quality" value={settings.quality} marks={QUALITY_MARKS} onChange={(quality) => onPatch({ quality })} />
        ) : !formatInfo.lossy ? (
          <p className="text-[14px] leading-[1.5] text-muted">
            {formatInfo.label} has no quality to set.{" "}
            {settings.format === "ico" ? "Pick a smaller icon" : "Resize the image"} for a smaller file.
          </p>
        ) : null}

        {formatInfo.supportsLosslessToggle ? (
          <div className={isLossy ? "mt-5" : ""}>
            <RailSwitch
              label="Lossless"
              description="Every pixel kept, larger file."
              checked={settings.losslessMode}
              onChange={(checked) => onPatch({ losslessMode: checked })}
            />
          </div>
        ) : null}
      </RailSection>

      {/* ICO output is always one of the square icon sizes above. */}
      {settings.format !== "ico" && (
        <RailSection title="Resize" aside={resizeSummary} defaultOpen={false}>
          <RailPick
            columns={2}
            label="Resize mode"
            value={settings.resizeMode}
            disabled={!hasImage}
            options={RESIZE_MODES}
            onChange={(resizeMode) => onPatch({ resizeMode })}
          />

          {!hasImage ? <RailHint>Add an image to set its size.</RailHint> : null}

          {hasImage && settings.resizeMode === "scale" ? (
            <div className="mt-6">
              <PercentRail
                label="Scale percent"
                value={settings.scalePercent}
                marks={[10, 25, 50, 75, 100]}
                aside="of the original"
                onChange={(scalePercent) => onPatch({ scalePercent })}
              />
            </div>
          ) : null}

          {hasImage && settings.resizeMode === "maxEdge" ? (
            <div className="mt-6">
              <LongEdge value={edgeValue} longest={longestEdge} stops={edgePresets} onChange={(maxEdgePx) => onPatch({ maxEdgePx })} />
            </div>
          ) : null}

          {hasImage && settings.resizeMode === "custom" ? (
            <div className="mt-4">
              <SizeFields
                width={String(settings.customWidth || dimensions?.width || 1)}
                height={String(settings.customHeight || dimensions?.height || 1)}
                linked={settings.lockAspect}
                linkLabel={settings.lockAspect ? "Unlock aspect ratio" : "Lock aspect ratio"}
                max={dimensions ?? undefined}
                onWidth={(value) => Number(value) > 0 && onCustomWidth(Number(value))}
                onHeight={(value) => Number(value) > 0 && onCustomHeight(Number(value))}
                onLink={() => onPatch({ lockAspect: !settings.lockAspect })}
              />
              <RailHint>
                Up to {dimensions?.width ?? 1} × {dimensions?.height ?? 1} px, the size of the original.
              </RailHint>
            </div>
          ) : null}

          {dimensions && targetSize && dimensionsChanged ? (
            <p className="mt-3.5 flex items-baseline justify-between gap-3 text-[14px]">
              <span className="text-muted">Output size</span>
              <span className="fb-num font-medium">
                <span className="font-normal text-faint line-through">
                  {dimensions.width} × {dimensions.height}
                </span>{" "}
                → {targetSize.width} × {targetSize.height} px
              </span>
            </p>
          ) : null}
        </RailSection>
      )}

      <RailSection
        title="Background"
        aside={needsFill ? fillName : "Transparent"}
        defaultOpen={false}
      >
        {formatInfo.supportsTransparency ? (
          <RailSwitch
            label="Keep transparency"
            checked={settings.preserveAlpha}
            onChange={(checked) => onPatch({ preserveAlpha: checked })}
          />
        ) : (
          <p className="text-[14px] leading-[1.5] text-muted">
            {formatInfo.label} has no transparency. Clear areas get this color.
          </p>
        )}

        {needsFill ? (
          <div className="mt-3.5">
            <RailColors
              presets={BG_COLOR_PRESETS}
              value={settings.backgroundColor}
              onChange={(value) => onPatch({ backgroundColor: value, customColor: value })}
            />
          </div>
        ) : null}
      </RailSection>

      <RailSection
        title="Adjustments"
        aside={adjustments.length > 0 ? adjustments.join(" · ") : undefined}
        defaultOpen={false}
      >
        <RailLabel>Sharpen</RailLabel>
        <Segmented
          label="Sharpen"
          options={SHARPEN_OPTIONS.map((option) => ({
            value: String(option.value),
            label: option.label,
          }))}
          value={String(settings.sharpenAmount)}
          onChange={(value) => onPatch({ sharpenAmount: Number(value) })}
        />

        <div className="mt-5">
          <RailSwitch
            label="Black and white"
            checked={settings.grayscale}
            onChange={(checked) => onPatch({ grayscale: checked })}
          />
        </div>
      </RailSection>

      <div className="pt-2">
        <RailReset onClick={onReset} />
      </div>
    </StudioRail>
  );
}
