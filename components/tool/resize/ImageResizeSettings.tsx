"use client";

import { useState } from "react";
import type { ReactNode } from "react";
import type { CSSProperties } from "react";
import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw } from "lucide-react";
import { Field, Note, Segmented } from "@/components/tool/kit";
import { PercentRail, SizeFields } from "@/components/tool/compress/BigNumber";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import { RailCards, RailHint, RailLabel, RailPick, RailReset } from "@/components/tool/studio/RailControls";
import {
  CROP_RATIOS,
  RESIZE_FORMATS,
  formatLabel,
  isLossyFormat,
  ratioLabel,
  type Background,
  type CropRatioId,
  type FitMode,
  type ResizeMode,
  type ResizeSettings,
} from "./model";

export type { ResizeSettings };

const MODE_OPTIONS: { value: ResizeMode; label: string }[] = [
  { value: "crop", label: "Crop" },
  { value: "dimensions", label: "Exact size" },
  { value: "percent", label: "Percent" },
];

const FIT_OPTIONS: { value: FitMode; label: string; hint: string }[] = [
  {
    value: "fill",
    label: "Crop to fill",
    hint: "Fills the new size and trims whatever does not fit.",
  },
  {
    value: "fit",
    label: "Pad",
    hint: "Keeps the whole image and pads the empty space with a color.",
  },
  {
    value: "stretch",
    label: "Stretch",
    hint: "Forces the new size. The image will look squashed if the shape differs.",
  },
];

const POPULAR_PRESETS = [
  { label: "Full HD", detail: "1920 × 1080", width: 1920, height: 1080 },
  { label: "2K QHD", detail: "2560 × 1440", width: 2560, height: 1440 },
  { label: "Social OG", detail: "1200 × 630", width: 1200, height: 630 },
  { label: "Square post", detail: "1080 × 1080", width: 1080, height: 1080 },
  { label: "Portrait", detail: "1080 × 1350", width: 1080, height: 1350 },
  { label: "Story / Reel", detail: "1080 × 1920", width: 1080, height: 1920 },
  { label: "HD", detail: "1280 × 720", width: 1280, height: 720 },
  { label: "Web banner", detail: "800 × 600", width: 800, height: 600 },
];

const PERCENT_MARKS = [25, 50, 75, 100, 150, 200];

const QUALITY_MARKS = [20, 40, 65, 80, 90, 100];

const BG_PRESETS: { id: Background; label: string; swatch: string }[] = [
  { id: "transparent", label: "None", swatch: "fb-checker !bg-[length:9px_9px]" },
  { id: "white", label: "White", swatch: "bg-white" },
  { id: "black", label: "Black", swatch: "bg-black" },
  { id: "custom", label: "Custom", swatch: "bg-[conic-gradient(#f2552c,#f5c542,#3aa76d,#3a7bd5,#8a4fd3,#f2552c)]" },
];

/** Each ratio at the size it is drawn on its key. */
const RATIO_BOXES: Record<CropRatioId, [number, number]> = {
  free: [28, 24],
  "1:1": [26, 26],
  "4:5": [23, 29],
  "16:9": [36, 20],
  "3:2": [33, 22],
  "9:16": [18, 32],
};

/** What was done, for a change every image works out for itself. */
export type SizeLead = {
  /** The side changed by hand; with the shape locked, the other one follows it. */
  lead?: "width" | "height";
  /** Turned by this many degrees. */
  turn?: number;
  /** Mirrored as it lies now: left to right, or top to bottom. */
  mirror?: "x" | "y";
};

export function ImageResizeSettings({
  settings,
  onPatch,
  onReset,
  sourceWidth,
  sourceHeight,
  outputWidth,
  outputHeight,
  upscaling,
  capped,
  cropWidth,
  cropHeight,
  onCropSize,
  everyone = 0,
  single = false,
  action,
}: {
  settings: ResizeSettings;
  onPatch: (patch: Partial<ResizeSettings>, by?: SizeLead) => void;
  onReset: () => void;
  sourceWidth: number;
  sourceHeight: number;
  outputWidth: number;
  outputHeight: number;
  upscaling: boolean;
  capped: boolean;
  cropWidth: number;
  cropHeight: number;
  /** Set the crop by numbers. */
  onCropSize: (size: { width?: number; height?: number }) => void;
  /** How many images a change goes to, while they all lie on the table. */
  everyone?: number;
  /** One image of a batch is open: its size and turns are its own. */
  single?: boolean;
  action?: ReactNode;
}) {
  const [showAllPresets, setShowAllPresets] = useState(false);
  const lossy = isLossyFormat(settings.format);
  const sourceRatio = sourceWidth && sourceHeight ? sourceWidth / sourceHeight : 1;

  function changeSide(raw: string, lead: "width" | "height") {
    const other = lead === "width" ? "height" : "width";
    const cleaned = raw.replace(/[^0-9]/g, "");
    const number = Number.parseInt(cleaned, 10);
    if (!settings.linked || !sourceRatio || !Number.isFinite(number) || number <= 0) {
      onPatch({ [lead]: cleaned }, { lead });
      return;
    }
    const follow = Math.max(1, Math.round(lead === "width" ? number / sourceRatio : number * sourceRatio));
    onPatch({ [lead]: cleaned, [other]: String(follow) }, { lead });
  }

  function applyPreset(width: number, height: number) {
    onPatch({
      mode: "dimensions",
      width: String(width),
      height: String(height),
      linked: false,
    });
  }

  const activeFit = FIT_OPTIONS.find((option) => option.value === settings.fit) ?? FIT_OPTIONS[0];
  const activeFormat = RESIZE_FORMATS.find((format) => format.value === settings.format);

  return (
    <StudioRail label="Resize & crop settings" action={action}>
      <div className="space-y-7 pb-7">
        <Segmented
          label="Resize mode"
          options={MODE_OPTIONS}
          value={settings.mode}
          onChange={(mode) => onPatch({ mode })}
        />

        {everyone > 1 || single ? (
          <p className="!mt-3.5 text-[14px] text-muted">{everyone > 1 ? `Changes all ${everyone} images` : "Size and turns for this image only"}</p>
        ) : null}

        {settings.mode === "crop" && (
          <section aria-label="Aspect ratio">
            {everyone > 1 || !cropWidth ? null : (
              <div className="mb-6">
                <SizeFields
                  width={String(cropWidth || "")}
                  height={String(cropHeight || "")}
                  linked={settings.cropRatio !== "free"}
                  max={sourceWidth ? { width: sourceWidth, height: sourceHeight } : undefined}
                  onWidth={(value) => Number(value) > 0 && onCropSize({ width: Number(value) })}
                  onHeight={(value) => Number(value) > 0 && onCropSize({ height: Number(value) })}
                />
              </div>
            )}
            <div role="group" aria-label="Aspect ratio" className="grid grid-cols-3 gap-1.5">
              {CROP_RATIOS.map((ratio) => {
                const [w, h] = RATIO_BOXES[ratio.id];
                return (
                  <button
                    key={ratio.id}
                    type="button"
                    aria-pressed={ratio.id === settings.cropRatio}
                    onClick={() => onPatch({ cropRatio: ratio.id })}
                    className={`app-key ti-ratio ${ratio.id === settings.cropRatio ? "is-on" : ""}`}
                  >
                    <span aria-hidden className={`ti-shape ${ratio.id === "free" ? "is-free" : ""}`} style={{ width: w, height: h }} />
                    <b>
                      {ratio.label} <span>{ratio.hint}</span>
                    </b>
                  </button>
                );
              })}
            </div>
          </section>
        )}

        {settings.mode === "dimensions" && (
          <>
            <div>
              <SizeFields
                width={settings.width}
                height={settings.height}
                linked={settings.linked}
                onWidth={(value) => changeSide(value, "width")}
                onHeight={(value) => changeSide(value, "height")}
                onLink={() => onPatch({ linked: !settings.linked })}
              />
              <RailHint>
                {everyone > 1 && settings.linked
                  ? "Every image keeps its own shape."
                  : `${ratioLabel(outputWidth, outputHeight)}${settings.linked ? ", shape locked" : ""}`}
              </RailHint>
            </div>

            <Field
              label="Presets"
              hint={
                <button
                  type="button"
                  onClick={() => setShowAllPresets(!showAllPresets)}
                  aria-expanded={showAllPresets}
                  className="-my-1 rounded-sm py-1 text-[14px] font-medium text-muted transition-colors hover:text-ink"
                >
                  {showAllPresets ? "Show fewer" : "Show all"}
                </button>
              }
            >
              <RailCards
                label="Size presets"
                value={`${settings.width}x${settings.height}`}
                options={(showAllPresets ? POPULAR_PRESETS : POPULAR_PRESETS.slice(0, 4)).map((preset) => ({
                  value: `${preset.width}x${preset.height}`,
                  label: preset.label,
                  note: preset.detail,
                }))}
                onChange={(key) => {
                  const [width, height] = key.split("x").map(Number);
                  applyPreset(width, height);
                }}
              />
            </Field>

            <Field label="If the shape changes">
              <Segmented
                label="Fit behavior"
                options={FIT_OPTIONS}
                value={settings.fit}
                onChange={(fit) => onPatch({ fit })}
              />
              <RailHint>{activeFit.hint}</RailHint>

              {settings.fit === "fit" && (
                <div className="mt-4">
                  <RailLabel>Padding color</RailLabel>
                  <RailPick
                    label="Padding color"
                    columns={2}
                    value={settings.background}
                    options={BG_PRESETS.map((bg) => ({
                      value: bg.id,
                      label: (
                        <>
                          <span aria-hidden className={`h-4 w-4 shrink-0 rounded-full border border-line-strong ${bg.swatch}`} />
                          {bg.label}
                        </>
                      ),
                    }))}
                    onChange={(background) => onPatch({ background })}
                  />
                  {settings.background === "custom" && (
                    <div className="mt-2 flex items-center gap-2">
                      <input
                        type="color"
                        value={settings.customBackground || "#ffffff"}
                        onChange={(event) => onPatch({ customBackground: event.target.value })}
                        aria-label="Custom padding color"
                        className="h-10 w-14 cursor-pointer"
                      />
                      <input
                        type="text"
                        value={settings.customBackground || "#ffffff"}
                        onChange={(event) => onPatch({ customBackground: event.target.value })}
                        placeholder="#ffffff"
                        aria-label="Custom padding color as hex"
                        className="h-10 min-w-0 flex-1 px-3 text-[14px]"
                      />
                    </div>
                  )}
                </div>
              )}
            </Field>
          </>
        )}

        {settings.mode === "percent" && (
          <PercentRail
            label="Scale percent"
            value={settings.percent}
            max={200}
            marks={PERCENT_MARKS}
            aside="of the original"
            onChange={(percent) => onPatch({ percent })}
          />
        )}

        {settings.mode !== "crop" && (
          <div className="space-y-3">
            <RailSwitch
              label="Never upscale"
              checked={settings.neverUpscale}
              onChange={(checked) => onPatch({ neverUpscale: checked })}
            />
            {capped && (
              <Note>
                Held at {outputWidth} × {outputHeight} px, the largest size the original allows. Turn off
                “Never upscale” to go bigger.
              </Note>
            )}
            {upscaling && (
              <Note tone="warn">This is larger than the original, so it will look softer.</Note>
            )}
          </div>
        )}
      </div>

      <div>
        <RailSection
          title="Rotate & flip"
          defaultOpen
          aside={[settings.rotation ? `${settings.rotation}°` : null, settings.flipX || settings.flipY ? "Mirrored" : null].filter(Boolean).join(" · ") || undefined}
        >
          <div className="grid grid-cols-4 gap-1.5">
            <TurnKey label="Rotate 90° counter-clockwise" caption="Left" nudge="rotate(-50deg)" onClick={() => onPatch({}, { turn: -90 })}>
              <RotateCcw size={21} strokeWidth={1.6} aria-hidden />
            </TurnKey>
            <TurnKey label="Rotate 90° clockwise" caption="Right" nudge="rotate(50deg)" onClick={() => onPatch({}, { turn: 90 })}>
              <RotateCw size={21} strokeWidth={1.6} aria-hidden />
            </TurnKey>
            <TurnKey label="Flip horizontally" caption="Mirror" nudge="scaleX(-1)" onClick={() => onPatch({}, { mirror: "x" })}>
              <FlipHorizontal2 size={21} strokeWidth={1.6} aria-hidden />
            </TurnKey>
            <TurnKey label="Flip vertically" caption="Flip" nudge="scaleY(-1)" onClick={() => onPatch({}, { mirror: "y" })}>
              <FlipVertical2 size={21} strokeWidth={1.6} aria-hidden />
            </TurnKey>
          </div>
        </RailSection>

        <RailSection
          title="Format & quality"
          defaultOpen={false}
          aside={`${formatLabel(settings.format)}${lossy ? ` · ${settings.quality}%` : " · Lossless"}`}
        >
          <div className="space-y-5">
            <div>
              <RailLabel>Format</RailLabel>
              <Segmented
                label="Format"
                value={settings.format}
                options={RESIZE_FORMATS.map((fmt) => ({ value: fmt.value, label: fmt.label, title: fmt.hint }))}
                onChange={(format) => onPatch({ format })}
              />
              {activeFormat ? <RailHint>{activeFormat.hint}</RailHint> : null}
            </div>

            {lossy && (
              <PercentRail label="Output quality" value={settings.quality} marks={QUALITY_MARKS} aside="quality" onChange={(quality) => onPatch({ quality })} />
            )}

            <div className="space-y-4">
              <RailSwitch
                label="Sharpen"
                description="Brings back edge detail that shrinking softens."
                checked={settings.sharpen}
                onChange={(checked) => onPatch({ sharpen: checked })}
              />
              <RailSwitch
                label="Grayscale"
                checked={Boolean(settings.grayscale)}
                onChange={(checked) => onPatch({ grayscale: checked })}
              />
              <RailSwitch
                label="Strip metadata"
                description="Removes camera model, GPS and timestamps."
                checked={settings.removeMetadata}
                onChange={(checked) => onPatch({ removeMetadata: checked })}
              />
            </div>
          </div>
        </RailSection>
      </div>

      <div className="pt-2">
        <RailReset onClick={onReset} />
      </div>
    </StudioRail>
  );
}

function TurnKey({
  label,
  caption,
  nudge,
  onClick,
  children,
}: {
  label: string;
  caption: string;
  /** What its drawing does under the cursor: a hint of the turn. */
  nudge: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      title={label}
      style={{ "--nudge": nudge } as CSSProperties}
      className="app-key ti-turn"
    >
      {children}
      <span>{caption}</span>
    </button>
  );
}
