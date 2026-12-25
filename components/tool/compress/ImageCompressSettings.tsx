"use client";

import type { ReactNode } from "react";
import { Segmented } from "@/components/tool/kit";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { supportsFormat } from "@/lib/image/encode";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import {
  RailColors,
  RailHint,
  RailLabel,
  RailPick,
  RailReset,
} from "@/components/tool/studio/RailControls";
import { BigNumber, KnobRail, PercentRail, SizeFields } from "./BigNumber";
import type {
  CompressGoal,
  CompressSettings,
  OutputFormat,
  ResizeMode,
  TargetUnit,
} from "./model";

export type { CompressSettings };

export const DEFAULT_COMPRESS_SETTINGS: CompressSettings = {
  goal: "target",
  quality: 80,
  targetValue: "100",
  targetUnit: "KB",
  percent: 60,
  format: "auto",
  resize: "original",
  resizeMode: "original",
  scalePercent: 75,
  maxEdgePx: 1600,
  customWidth: 1920,
  customHeight: 1080,
  lockAspect: true,
  keepSmaller: true,
  stripMetadata: true,
  progressive: true,
  sharpen: false,
  sharpenAmount: 0,
  grayscale: false,
  backgroundColor: "#ffffff",
  customColor: "#ffffff",
  preserveAlpha: true,
  subsampling: "Auto",
  colorProfile: "Keep original",
};


const GOAL_OPTIONS: { value: CompressGoal; label: string; title: string }[] = [
  { value: "target", label: "File size", title: "Stay under an exact KB or MB size" },
  { value: "quality", label: "Quality", title: "Pick a quality level" },
  { value: "percent", label: "Percent", title: "Cut a fixed share off every image" },
];

/** A run of sizes from `from` up to, but not with, `to`. */
const run = (from: number, to: number, step: number) => Array.from({ length: Math.round((to - from) / step) }, (_, i) => from + i * step);
/** The sizes the knob stops at, in KB: ten stops from one usual size to the next, so they lie evenly on the rail. */
const SIZES = [
  ...run(20, 50, 5), ...run(50, 100, 5), ...run(100, 200, 10), ...run(200, 500, 30), ...run(500, 1000, 50),
  ...[...run(10, 20, 1), 20, 22, 24, 26, 28, 30, 35, 40, 45, 50].map((tenth) => (tenth / 10) * 1024),
];
const SIZE_MARKS = [50, 100, 200, 500, 1024, 2048].map((kb) => ({ value: SIZES.indexOf(kb), label: kb < 1024 ? String(kb) : `${kb / 1024} MB` }));

/** Where a size sits on the rail; one that was typed can sit between two stops. */
function railOfSize(kb: number) {
  if (kb <= SIZES[0]) return 0;
  const next = SIZES.findIndex((size) => size >= kb);
  if (next < 0) return SIZES.length - 1;
  return next - (SIZES[next] - kb) / (SIZES[next] - SIZES[next - 1]);
}

function sizeAt(stop: number): { targetValue: string; targetUnit: TargetUnit } {
  const kb = SIZES[Math.min(SIZES.length - 1, Math.max(0, Math.round(stop)))];
  return kb >= 1024 ? { targetValue: String(Number((kb / 1024).toFixed(1))), targetUnit: "MB" } : { targetValue: String(kb), targetUnit: "KB" };
}

const QUALITY_MARKS = [20, 40, 65, 80, 90, 100];
const PERCENT_PRESETS = [25, 40, 50, 65, 75, 85];

const FORMAT_OPTIONS: { value: OutputFormat; label: string; description: string }[] = [
  {
    value: "auto",
    label: "Auto",
    description:
      "The smallest format your browser can write, usually WebP.",
  },
  {
    value: "webp",
    label: "WebP",
    description:
      "Smaller than JPG at the same quality, with transparency.",
  },
  {
    value: "jpg",
    label: "JPG",
    description: "Opens everywhere. Clear areas get a solid color.",
  },
  {
    value: "png",
    label: "PNG",
    description: "Lossless, with transparency. Rarely shrinks photos much.",
  },
  {
    value: "avif",
    label: "AVIF",
    description: "Usually the smallest file. Older apps may not open it.",
  },
];

const RESIZE_MODES: { value: ResizeMode; label: string }[] = [
  { value: "original", label: "Keep original" },
  { value: "scale", label: "Scale by %" },
  { value: "maxEdge", label: "Fit long edge" },
  { value: "custom", label: "Exact size" },
];

const BG_COLOR_PRESETS = [
  { label: "White", value: "#ffffff" },
  { label: "Black", value: "#000000" },
  { label: "Grey", value: "#f4f4f4" },
];

const SHARPEN_OPTIONS = [
  { label: "Off", value: 0 },
  { label: "Mild", value: 0.15 },
  { label: "Crisp", value: 0.3 },
  { label: "Heavy", value: 0.45 },
];

function qualityBand(quality: number) {
  if (quality >= 95) return "Maximum detail";
  if (quality >= 85) return "High quality";
  if (quality >= 70) return "Balanced";
  if (quality >= 50) return "Smaller file";
  return "Smallest file";
}

export function ImageCompressSettings({
  settings,
  dimensions,
  originalBytes,
  hasImage,
  onPatch,
  onCustomWidth,
  onCustomHeight,
  onReset,
  action,
}: {
  settings: CompressSettings;
  dimensions: { width: number; height: number } | null;
  originalBytes: number | null;
  hasImage: boolean;
  onPatch: (patch: Partial<CompressSettings>) => void;
  onCustomWidth?: (width: number) => void;
  onCustomHeight?: (height: number) => void;
  onReset: () => void;
  action?: ReactNode;
}) {
  const activeFormatMeta =
    FORMAT_OPTIONS.find((f) => f.value === settings.format) ?? FORMAT_OPTIONS[0];

  const hasCustomOptions =
    !settings.keepSmaller ||
    settings.sharpenAmount > 0 ||
    settings.sharpen ||
    settings.grayscale ||
    !settings.preserveAlpha;

  // Target size calculation in bytes
  const targetValNum = Number.parseFloat(settings.targetValue.replace(",", ".")) || 100;
  const targetBytes = targetValNum * (settings.targetUnit === "MB" ? 1024 * 1024 : 1024);
  const targetEstimatedDelta =
    originalBytes && originalBytes > 0
      ? Math.max(0, Math.round((1 - Math.min(targetBytes, originalBytes) / originalBytes) * 100))
      : null;

  function adjustTarget(delta: number) {
    const cur = Number.parseFloat(settings.targetValue) || 100;
    const next = Math.max(1, cur + delta);
    onPatch({ targetValue: next.toString() });
  }

  const resizeSummary = !hasImage
    ? undefined
    : settings.resizeMode === "scale"
      ? `${settings.scalePercent}%`
      : settings.resizeMode === "maxEdge"
        ? `${settings.maxEdgePx} px`
        : settings.resizeMode === "custom"
          ? `${settings.customWidth} × ${settings.customHeight}`
          : "Original";

  return (
    <StudioRail label="Compression settings" action={action}>
      <section aria-label="Compress by" className="pb-7">
        <Segmented
          label="Compression goal"
          options={GOAL_OPTIONS}
          value={settings.goal}
          onChange={(goal) => onPatch({ goal })}
        />

        <div className="mt-6">
          {settings.goal === "target" && (
            <>
              <BigNumber
                label={`Maximum file size in ${settings.targetUnit}`}
                value={settings.targetValue}
                placeholder="100"
                onChange={(targetValue) => onPatch({ targetValue })}
                onStep={(direction) => adjustTarget(direction * (settings.targetUnit === "MB" ? 0.5 : 10))}
                steppers
                unit={
                  <button
                    type="button"
                    className="ti-unit"
                    aria-label={`Size unit ${settings.targetUnit}. Change to ${settings.targetUnit === "KB" ? "MB" : "KB"}`}
                    title={`Change to ${settings.targetUnit === "KB" ? "MB" : "KB"}`}
                    onClick={() => onPatch({ targetUnit: settings.targetUnit === "KB" ? "MB" : "KB" })}
                  >
                    {settings.targetUnit}
                  </button>
                }
              />
              <KnobRail
                className="mt-1"
                label="Maximum file size"
                min={0}
                max={SIZES.length - 1}
                value={railOfSize(targetBytes / 1024)}
                marks={SIZE_MARKS}
                format={(stop) => {
                  const size = sizeAt(stop);
                  return `${size.targetValue} ${size.targetUnit}`;
                }}
                onChange={(stop) => onPatch(sizeAt(stop))}
              />
              <RailHint>
                {targetEstimatedDelta === null
                  ? "Best quality that fits."
                  : targetEstimatedDelta > 0
                    ? `About ${targetEstimatedDelta}% smaller, in the best quality that fits.`
                    : "The original is already under this size."}{" "}
                Scaled down only if it has to be.
              </RailHint>
            </>
          )}

          {settings.goal === "quality" && (
            <PercentRail
              label="Quality percent"
              value={settings.quality}
              marks={QUALITY_MARKS}
              aside={qualityBand(settings.quality)}
              onChange={(quality) => onPatch({ quality })}
            />
          )}

          {settings.goal === "percent" && (
            <PercentRail
              label="Percentage reduction"
              value={settings.percent}
              max={95}
              marks={PERCENT_PRESETS}
              aside="off every image"
              onChange={(percent) => onPatch({ percent })}
            />
          )}
        </div>
      </section>

      <RailSection title="Output format" aside={activeFormatMeta.label}>
        <Segmented
          label="Output format"
          options={FORMAT_OPTIONS}
          value={settings.format}
          onChange={(format) => onPatch({ format })}
        />
        {/* Chrome shows AVIF but cannot write it; the file is then a WebP, and this says so. */}
        <RailHint>
          {settings.format === "avif" && !supportsFormat("avif")
            ? "This browser cannot write AVIF, so the file is saved as WebP."
            : activeFormatMeta.description}
        </RailHint>

        {(settings.format === "jpg" || !settings.preserveAlpha) && (
          <div className="mt-4">
            <RailLabel value={settings.backgroundColor.toUpperCase()}>Background color</RailLabel>
            <RailColors
              presets={BG_COLOR_PRESETS}
              value={settings.backgroundColor}
              onChange={(backgroundColor) => onPatch({ backgroundColor })}
            />
          </div>
        )}
      </RailSection>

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

        {hasImage && settings.resizeMode === "scale" && (
          <div className="mt-6">
            <PercentRail
              label="Scale percent"
              value={settings.scalePercent}
              marks={[10, 25, 50, 75, 100]}
              aside="of the original"
              onChange={(scalePercent) => onPatch({ scalePercent })}
            />
          </div>
        )}

        {hasImage && settings.resizeMode === "maxEdge" && (
          <div className="mt-4">
            <RailLabel>Longest edge</RailLabel>
            <RailPick
              label="Longest edge"
              value={settings.maxEdgePx}
              options={[2048, 1600, 1200, 800, 600, 400].map((value) => ({ value, label: `${value} px` }))}
              onChange={(maxEdgePx) => onPatch({ maxEdgePx })}
            />
          </div>
        )}

        {hasImage && settings.resizeMode === "custom" && dimensions && (
          <div className="mt-5">
            <SizeFields
              width={String(settings.customWidth)}
              height={String(settings.customHeight)}
              linked={settings.lockAspect}
              linkLabel={settings.lockAspect ? "Unlock aspect ratio" : "Lock aspect ratio"}
              max={{ width: dimensions.width * 2, height: dimensions.height * 2 }}
              onWidth={(value) => Number(value) >= 16 && onCustomWidth?.(Number(value))}
              onHeight={(value) => Number(value) >= 16 && onCustomHeight?.(Number(value))}
              onLink={() => onPatch({ lockAspect: !settings.lockAspect })}
            />
          </div>
        )}
      </RailSection>

      <RailSection
        title="More options"
        aside={hasCustomOptions ? "Customized" : undefined}
        defaultOpen={false}
      >
        <RailLabel>Sharpen</RailLabel>
        <Segmented
          label="Sharpen"
          options={SHARPEN_OPTIONS.map((option) => ({
            value: String(option.value),
            label: option.label,
          }))}
          value={String(settings.sharpenAmount ?? 0)}
          onChange={(value) => onPatch({ sharpenAmount: Number(value), sharpen: Number(value) > 0 })}
        />

        <div className="mt-5 space-y-4">
          <RailSwitch
            label="Keep original if larger"
            description="Never saves a bigger file than you started with."
            checked={settings.keepSmaller}
            onChange={(checked) => onPatch({ keepSmaller: checked })}
          />
          <RailSwitch
            label="Black and white"
            checked={Boolean(settings.grayscale)}
            onChange={(checked) => onPatch({ grayscale: checked })}
          />
          <RailSwitch
            label="Keep transparency"
            checked={settings.preserveAlpha}
            onChange={(checked) => onPatch({ preserveAlpha: checked })}
          />
        </div>
      </RailSection>

      <div className="pt-2">
        <RailReset onClick={onReset} />
      </div>
    </StudioRail>
  );
}
