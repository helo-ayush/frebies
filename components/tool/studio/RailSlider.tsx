"use client";

import Slider from "@/components/arc/slider/slider";
import "@/components/tool/viewer/viewer.css";
import "@/components/tool/compress/tools.css";

/** The clay knob on a rail, a size smaller than in `KnobRail`, for settings whose label and value stand above it. */
export function RailSlider({
  label,
  value,
  min,
  max,
  step = 1,
  disabled = false,
  onValueChange,
  className = "mt-1",
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  disabled?: boolean;
  onValueChange: (value: number) => void;
  className?: string;
}) {
  return (
    <Slider
      label={label}
      hideHeader
      value={value}
      min={min}
      max={max}
      step={step}
      disabled={disabled}
      onValueChange={onValueChange}
      className={`ti-rail is-small ${className}`}
    />
  );
}
