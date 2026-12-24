"use client";

import type { ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";

/** Small round key that plays or stops a voice sample. */
export function SampleKey({
  label,
  title,
  playing,
  loading = false,
  onToggle,
}: {
  label: string;
  title?: string;
  playing: boolean;
  loading?: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      data-sound="none"
      aria-label={label}
      aria-pressed={playing}
      title={title}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
      data-playing={playing || undefined}
      className={`grid h-9 w-9 shrink-0 place-items-center rounded-full border transition-colors max-lg:h-10 max-lg:w-10 ${
        playing ? "border-ink bg-ink text-on-ink" : "border-line-strong bg-raised text-ink hover:bg-active"
      }`}
    >
      {loading ? (
        <Loader2 size={14} className="animate-spin" aria-hidden />
      ) : playing ? (
        <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" fill="currentColor">
          <rect x="1" y="1" width="8" height="8" rx="1.5" />
        </svg>
      ) : (
        <svg aria-hidden width="12" height="12" viewBox="0 0 12 12" fill="currentColor" className="translate-x-[0.5px]">
          <path d="M3 1.6c0-.6.7-1 1.2-.7l6 4.4c.5.3.5 1 0 1.4l-6 4.4c-.5.3-1.2 0-1.2-.7z" />
        </svg>
      )}
    </button>
  );
}

/** One voice in a list: hear it on the left, pick it with the rest of the row. */
export function VoiceRow({
  name,
  detail,
  title,
  selected,
  sample,
  progress = null,
  onPick,
  end,
}: {
  name: string;
  detail: string;
  title?: string;
  selected: boolean;
  /** The play key, or an icon when there is nothing to hear. */
  sample: ReactNode;
  /** 0 to 1 while the sample plays. */
  progress?: number | null;
  onPick: () => void;
  /** Extra keys at the end of the row. */
  end?: ReactNode;
}) {
  return (
    <div
      className={`relative flex items-center overflow-hidden rounded-lg pl-2 transition-colors ${end ? "pr-1" : ""} ${
        selected ? "bg-active" : "hover:bg-hover"
      }`}
    >
      {sample}
      <button
        type="button"
        aria-pressed={selected}
        title={title}
        onClick={onPick}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-3 pr-3 text-left focus-visible:!outline-offset-[-2px]"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium">{name}</span>
          <span className="block truncate text-[12.5px] text-muted">{detail}</span>
        </span>
        {selected ? <Check size={16} strokeWidth={2.2} className="shrink-0" aria-hidden /> : null}
      </button>
      {end}
      {progress !== null ? (
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 h-[2px] rounded-full bg-accent transition-[width] duration-200"
          style={{ width: `${Math.max(4, progress * 100)}%` }}
        />
      ) : null}
    </div>
  );
}
