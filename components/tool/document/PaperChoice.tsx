"use client";

import type { ReactNode } from "react";
import "./paper.css";

/** One little sheet of a drawing: `ink` writes lines on it. */
export function MiniSheet({ x, y = 0, w = 20, h = 27, faint = false, lines = 3 }: { x: number; y?: number; w?: number; h?: number; faint?: boolean; lines?: number }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      {faint ? <rect width={w} height={h} rx="2.6" fill="#a08a5c" fillOpacity="0.12" stroke="#a08a5c" strokeOpacity="0.6" strokeWidth="1.2" strokeDasharray="2.6 2.6" /> : <rect width={w} height={h} rx="2.6" fill="#fffdf8" />}
      {faint ? null : Array.from({ length: lines }, (_, index) => (
        <path key={index} d={`M4 ${7.5 + index * 5}h${index % 2 ? w - 12 : w - 8}`} stroke="#dccfb4" strokeWidth="2" strokeLinecap="round" />
      ))}
    </g>
  );
}

/** A few ways to do it, side by side, each one drawn in paper. */
export function PaperChoice<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: readonly { value: T; label: string; title: string; art: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  disabled?: boolean;
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-1.5" style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}>
      {options.map((option, index) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={option.value === value}
          aria-label={option.title}
          title={option.title}
          tabIndex={option.value === value ? 0 : -1}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          onKeyDown={(event) => {
            const by = event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 0;
            if (!by) return;
            event.preventDefault();
            const next = (index + by + options.length) % options.length;
            onChange(options[next].value);
            (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
          }}
          className={`app-key flex min-w-0 flex-col items-center gap-2 px-1 pb-2.5 pt-4 text-[13px] font-medium leading-tight disabled:pointer-events-none ${option.value === value ? "is-on" : ""}`}
        >
          <span aria-hidden className="ppr-mini">
            {option.art}
          </span>
          <span className="max-w-full truncate">{option.label}</span>
        </button>
      ))}
    </div>
  );
}
