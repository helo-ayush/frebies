"use client";

import { useState, type ReactNode } from "react";
import { Link2, Minus, Plus, Unlink2 } from "lucide-react";
import Slider from "@/components/arc/slider/slider";
import "@/components/tool/viewer/viewer.css";
import "./tools.css";

/** A number to type into, as big and thin as a result. Up and down step it. */
export function BigNumber({
  value,
  onChange,
  onStep,
  label,
  unit,
  aside,
  steppers = false,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  onStep?: (direction: -1 | 1) => void;
  /** For screen readers. */
  label: string;
  /** Written after it; give a button to make it change. */
  unit?: ReactNode;
  /** A quiet word on the right. */
  aside?: ReactNode;
  /** Round minus and plus keys on the right. */
  steppers?: boolean;
  placeholder?: string;
}) {
  const length = Math.max(1, (value || placeholder || "0").length);
  return (
    <div className="ti-figure">
      <label>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={placeholder}
          aria-label={label}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => onChange(event.target.value.replace(/[^0-9.,]/g, ""))}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (!onStep || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
            event.preventDefault();
            onStep(event.key === "ArrowUp" ? 1 : -1);
          }}
          className="fb-bare ti-input"
          style={{ width: `calc(${length} * (1ch - 0.05em) + 0.12em)` }}
        />
      </label>
      {typeof unit === "string" ? <span className="ti-unit">{unit}</span> : unit}
      {aside ? <span className="ti-aside">{aside}</span> : null}
      {steppers && onStep ? (
        <span className="ti-steps gap-1.5">
          <button type="button" className="app-key" aria-label={`Decrease: ${label}`} onClick={() => onStep(-1)}>
            <Minus size={16} aria-hidden />
          </button>
          <button type="button" className="app-key" aria-label={`Increase: ${label}`} onClick={() => onStep(1)}>
            <Plus size={16} aria-hidden />
          </button>
        </span>
      ) : null}
    </div>
  );
}

/** The bench's knob on a rail. The marks under it are the usual choices; a click on one goes there. */
export function KnobRail({
  label,
  value,
  min,
  max,
  step = 1,
  marks,
  format,
  onChange,
  className = "",
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  marks?: { value: number; label?: string }[];
  format?: (value: number) => string;
  onChange: (value: number) => void;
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
      marks={marks}
      format={format}
      onValueChange={onChange}
      className={`ti-rail ${className}`}
    />
  );
}

/** A percentage: the figure to type into and the knob rail under it. */
export function PercentRail({
  label,
  value,
  min = 10,
  max = 100,
  step = 1,
  marks,
  aside,
  unit = "%",
  onChange,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  /** The usual choices, by number or by name. */
  marks: readonly (number | { value: number; label: string })[];
  aside?: ReactNode;
  unit?: string;
  onChange: (value: number) => void;
}) {
  const set = (next: number) => onChange(Math.min(max, Math.max(min, Math.round(next))));
  return (
    <div>
      <PercentFigure label={label} value={value} unit={unit} aside={aside} min={min} max={max} onChange={onChange} onStep={(direction) => set(value + direction * step)} />
      <KnobRail
        label={label}
        value={value}
        min={min}
        max={max}
        step={step}
        marks={marks.map((mark) => (typeof mark === "number" ? { value: mark, label: String(mark) } : mark))}
        format={(shown) => `${Math.round(shown)}${unit}`}
        onChange={onChange}
        className="mt-1"
      />
    </div>
  );
}

function PercentFigure({
  label,
  value,
  unit,
  aside,
  min,
  max,
  onChange,
  onStep,
}: {
  label: string;
  value: number;
  unit: string;
  aside?: ReactNode;
  min: number;
  max: number;
  onChange: (value: number) => void;
  onStep: (direction: -1 | 1) => void;
}) {
  const [typed, setTyped] = useDraft(String(value));
  return (
    <span
      onBlur={() => {
        // What was typed outside the range is brought into it.
        const number = Number.parseInt(typed, 10);
        if (Number.isFinite(number) && (number < min || number > max)) onChange(Math.min(max, Math.max(min, number)));
        setTyped(null);
      }}
      className="block"
    >
      <BigNumber
        label={label}
        value={typed}
        unit={unit}
        aside={aside}
        onStep={(direction) => {
          setTyped(null);
          onStep(direction);
        }}
        onChange={(raw) => {
          const cleaned = raw.replace(/[^0-9]/g, "").slice(0, 3);
          setTyped(cleaned);
          const number = Number.parseInt(cleaned, 10);
          if (number >= min && number <= max) onChange(number);
        }}
      />
    </span>
  );
}

/** Half-typed text stays as it is typed; otherwise the setting shows. */
function useDraft(value: string): [string, (next: string | null) => void] {
  const [draft, setDraft] = useState<string | null>(null);
  return [draft ?? value, setDraft];
}

/** A width and a height as two big figures, tied together or not. */
export function SizeFields({
  width,
  height,
  linked,
  onWidth,
  onHeight,
  onLink,
  linkLabel = "Lock aspect ratio",
  max,
}: {
  width: string;
  height: string;
  linked: boolean;
  onWidth: (value: string) => void;
  onHeight: (value: string) => void;
  /** Leave out where the shape is set elsewhere. */
  onLink?: () => void;
  linkLabel?: string;
  max?: { width: number; height: number };
}) {
  return (
    <div className="ti-sizes">
      <div className="ti-sides">
        <Side label="Width" value={width} onChange={onWidth} max={max?.width} />
        {onLink ? (
          <button type="button" aria-label={linkLabel} title={linkLabel} aria-pressed={linked} onClick={onLink} className={`vw-key mx-auto ${linked ? "!text-ink" : "is-off"}`}>
            {linked ? <Link2 size={19} strokeWidth={1.9} aria-hidden /> : <Unlink2 size={19} strokeWidth={1.9} aria-hidden />}
          </button>
        ) : (
          <span aria-hidden className="text-center text-[24px] font-light text-faint">×</span>
        )}
        <Side label="Height" value={height} onChange={onHeight} max={max?.height} />
      </div>
    </div>
  );
}

function Side({ label, value, onChange, max }: { label: string; value: string; onChange: (value: string) => void; max?: number }) {
  const [typed, setTyped] = useDraft(value);
  const step = (direction: number) => {
    const next = Math.max(1, (Number.parseInt(value, 10) || 0) + direction);
    setTyped(null);
    onChange(String(max ? Math.min(max, next) : next));
  };
  return (
    <div className="ti-side">
      <span>{label}</span>
      <label>
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          aria-label={`${label} in pixels`}
          value={typed}
          onFocus={(event) => event.currentTarget.select()}
          onBlur={() => setTyped(null)}
          onChange={(event) => {
            const cleaned = event.target.value.replace(/[^0-9]/g, "").slice(0, 6);
            setTyped(cleaned);
            onChange(cleaned);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
            if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
            event.preventDefault();
            step((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1));
          }}
          className="fb-bare ti-input"
        />
      </label>
    </div>
  );
}
