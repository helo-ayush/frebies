"use client";

import type { ReactNode } from "react";
import { FileText } from "lucide-react";
import { Note } from "@/components/tool/kit";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import "./paper.css";

const FIELD_LABEL = "block text-[14px] font-medium";
/** A soft field without a box around it (`fb-bare`: the rail's bordered look stays off). */
export const FIELD = "fb-bare ppr-field";

export function SelectRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="block">
      <span className={FIELD_LABEL}>{label}</span>
      <select value={value} onChange={(event) => onChange(event.target.value)} className={`${FIELD} mt-2`}>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export function ToggleRow({
  label,
  description,
  checked,
  onChange,
}: {
  label: string;
  description?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <RailSwitch label={label} description={description} checked={checked} onChange={onChange} />;
}

export function TextRow({
  label,
  value,
  onChange,
  placeholder,
  hint,
  inputMode,
  end,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  inputMode?: "text" | "numeric";
  /** Stands in the field after the text, e.g. ".pdf". */
  end?: string;
  maxLength?: number;
}) {
  return (
    <label className="block min-w-0">
      <span className={FIELD_LABEL}>{label}</span>
      <span className="relative mt-2 block">
        <input
          type="text"
          value={value}
          inputMode={inputMode}
          maxLength={maxLength}
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          spellCheck={false}
          className={`${FIELD} ${end ? "!pr-14" : ""}`}
        />
        {end ? <span className="pointer-events-none absolute right-4 top-1/2 -translate-y-1/2 text-[14px] text-muted">{end}</span> : null}
      </span>
      {/* Shift and click mean nothing to a finger. */}
      {hint ? <span className="mt-2 block truncate text-[13px] leading-snug text-faint [@media(hover:none)]:hidden">{hint}</span> : null}
    </label>
  );
}

/** A short "this is a preview" note used beside run buttons. */
export function PreviewNote({ children }: { children: ReactNode }) {
  return <Note tone="warn">{children}</Note>;
}

/** A number with the same caption as the other fields. */
export function NumberRow({
  label,
  value,
  min,
  max,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="block min-w-0">
      <span className={FIELD_LABEL}>{label}</span>
      <input
        type="number"
        min={min}
        max={max}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className={`${FIELD} fb-num mt-2`}
      />
    </label>
  );
}

/** The document icon in the tile of a `FileRow`. */
export function FileBadge() {
  return <FileText size={18} strokeWidth={1.9} className="text-ink" aria-hidden />;
}

/** A file name that gets shorter in the middle, so "-part-3.pdf" stays readable. */
export function FileName({ name, tail = 9, className = "" }: { name: string; tail?: number; className?: string }) {
  const cut = Math.max(0, name.length - tail);
  return (
    <span className={`flex min-w-0 whitespace-pre ${className}`} title={name}>
      <span className="truncate">{name.slice(0, cut)}</span>
      <span className="shrink-0">{name.slice(cut)}</span>
    </span>
  );
}

const GHOST = [58, 92, 84, 96, 71, 88, 94, 63, 90, 78, 86, 48];

/** Lines of text still to come. With `progress` they fill in from the top as the reading goes on; the line being filled is coral. */
export function GhostLines({ count = 7, progress, className = "" }: { count?: number; progress?: number; className?: string }) {
  const reached = progress === undefined ? -1 : progress * count;
  return (
    <span aria-hidden className={`flex flex-col gap-[9px] ${className}`}>
      {GHOST.slice(0, count).map((width, index) => (
        <span key={index} className="block h-[7px] overflow-hidden rounded-full bg-active" style={{ width: `${width}%` }}>
          {progress !== undefined ? (
            <span
              className={`block h-full rounded-full transition-[width,background-color] duration-300 ease-out motion-reduce:transition-none ${
                Math.floor(reached) === index ? "bg-accent" : "bg-faint/50"
              }`}
              style={{ width: `${Math.max(0, Math.min(1, reached - index)) * 100}%` }}
            />
          ) : null}
        </span>
      ))}
    </span>
  );
}

/** Fills a stage while a file is being read. */
export function StageWait({ children }: { children: ReactNode }) {
  return (
    <div role="status" className="grid min-h-[260px] flex-1 place-items-center p-6">
      <span className="flex flex-col items-center gap-6">
        <span aria-hidden className="ppr-sheet ppr-land block w-[124px] p-5 pb-9">
          <GhostLines count={7} className="[&>span]:!bg-[#ece4d6]" />
        </span>
        <span className="text-[15px]">{children}</span>
      </span>
    </div>
  );
}

/** Fills a stage when a file could not be opened: what is wrong, and a way on. */
export function StageProblem({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="grid min-h-[260px] flex-1 place-items-center p-6">
      <div role="alert" className="flex max-w-[440px] flex-col items-center text-center">
        <span aria-hidden className="ppr-sheet ppr-land relative mb-8 block h-[132px] w-[98px] [rotate:-7deg]">
          <svg viewBox="0 0 98 132" fill="none" stroke="#f2552c" strokeWidth="9" strokeLinecap="round" className="absolute inset-0">
            <path d="M34 51l30 30M64 51 34 81" />
          </svg>
        </span>
        <p className="app-h2 !text-[clamp(20px,1.8vw,25px)] [text-wrap:balance]">{children}</p>
        {action ? <div className="mt-6">{action}</div> : null}
      </div>
    </div>
  );
}
