"use client";

import type { ReactNode } from "react";
import { Check, FileText, Loader2, TriangleAlert } from "lucide-react";
import { Note } from "@/components/tool/kit";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";

const FIELD_LABEL = "block text-[13.5px] font-medium";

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
      <select value={value} onChange={(event) => onChange(event.target.value)} className="fb-input mt-2 cursor-pointer">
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
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  hint?: string;
  inputMode?: "text" | "numeric";
}) {
  return (
    <label className="block">
      <span className={FIELD_LABEL}>{label}</span>
      <input
        type="text"
        value={value}
        inputMode={inputMode}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="fb-input mt-2"
      />
      {hint ? <span className="mt-2 block text-[13px] leading-snug text-faint">{hint}</span> : null}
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
        className="fb-input fb-num mt-2"
      />
    </label>
  );
}

/** The middle column that lists sit in, so they do not stretch over a wide stage. */
export const COLUMN = "mx-auto w-full max-w-[760px]";

/** The document icon in the tile of a `FileRow`. */
export function FileBadge() {
  return <FileText size={18} strokeWidth={1.9} className="text-ink" aria-hidden />;
}

/** A small sheet of paper with the first page on it, and more sheets behind it when there are more pages. */
export function PaperThumb({
  src,
  pages = 1,
  busy = false,
  className = "h-[64px] w-[48px]",
}: {
  src?: string | null;
  pages?: number;
  busy?: boolean;
  className?: string;
}) {
  const edge = "shadow-[0_0_0_1px_rgb(0_0_0/0.14)]";
  return (
    <span aria-hidden className={`relative grid shrink-0 place-items-center ${className}`}>
      <span className="relative block">
        {pages > 2 ? <span className={`absolute inset-0 translate-x-[5px] translate-y-[-4px] rounded-[4px] bg-neutral-300 ${edge}`} /> : null}
        {pages > 1 ? <span className={`absolute inset-0 translate-x-[2.5px] translate-y-[-2px] rounded-[4px] bg-neutral-200 ${edge}`} /> : null}
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" draggable={false} className={`relative block max-h-[60px] max-w-[46px] rounded-[4px] bg-white ${edge}`} />
        ) : (
          <span className={`relative grid h-[58px] w-[42px] place-items-center rounded-[4px] bg-white text-neutral-400 ${edge}`}>
            {busy ? null : <FileText size={18} strokeWidth={1.9} />}
          </span>
        )}
        {busy ? (
          <span className="absolute inset-0 grid place-items-center rounded-[4px] bg-white/60">
            <Loader2 size={16} className="animate-spin text-neutral-600" />
          </span>
        ) : null}
      </span>
    </span>
  );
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

/** What a finished job made: a tick, its name, and one quiet line. */
export function DoneLine({ title, meta }: { title: string; meta?: string }) {
  return (
    <span role="status" className="flex min-w-0 items-center gap-2.5">
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-success-soft text-success">
        <Check size={14} strokeWidth={2.6} aria-hidden />
      </span>
      <span className="min-w-0 truncate text-[14px] font-semibold" title={title}>
        {title}
      </span>
      {meta ? <span className="fb-num shrink-0 text-[13px] text-muted max-sm:hidden">{meta}</span> : null}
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
      <span className="flex flex-col items-center gap-5">
        <span aria-hidden className="block w-[92px] animate-pulse rounded-lg border border-line-strong bg-raised p-3.5 pb-6 motion-reduce:animate-none">
          <GhostLines count={6} />
        </span>
        <span className="flex items-center gap-2 text-[14px] text-muted">
          <Loader2 size={15} className="animate-spin" aria-hidden />
          {children}
        </span>
      </span>
    </div>
  );
}

/** Fills a stage when a file could not be opened. */
export function StageProblem({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-[260px] flex-1 place-items-center p-4 sm:p-6">
      <div role="alert" className="flex max-w-[400px] flex-col items-center text-center">
        <span className="grid h-12 w-12 place-items-center rounded-xl bg-danger-soft text-danger">
          <TriangleAlert size={21} strokeWidth={1.9} aria-hidden />
        </span>
        <p className="mt-4 text-[15px] font-medium leading-relaxed [text-wrap:balance]">{children}</p>
      </div>
    </div>
  );
}
