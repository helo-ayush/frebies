"use client";

import type { ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { faceStyle } from "@/components/tool/audio/SoundStage";

/** The voice's face, which plays or stops its sample. A ring runs round it while it plays. */
export function SampleKey({
  voice,
  label,
  title,
  playing,
  loading = false,
  progress = null,
  onToggle,
}: {
  /** Its name, for the colours. */
  voice: string;
  label: string;
  title?: string;
  playing: boolean;
  loading?: boolean;
  /** 0 to 1 while the sample plays. */
  progress?: number | null;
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
      style={faceStyle(voice)}
      className="snd-face relative grid h-9 w-9 shrink-0 place-items-center rounded-full transition-transform duration-150 hover:scale-105 active:scale-95 motion-reduce:transition-none max-lg:h-10 max-lg:w-10"
    >
      {playing ? (
        <svg aria-hidden viewBox="0 0 44 44" className="absolute -inset-1 -rotate-90 text-accent" fill="none" strokeWidth="2.5">
          <circle cx="22" cy="22" r="20" className="stroke-line-strong" />
          <circle
            cx="22"
            cy="22"
            r="20"
            pathLength={1}
            stroke="currentColor"
            strokeLinecap="round"
            strokeDasharray={`${Math.max(0.03, progress ?? 0)} 1`}
          />
        </svg>
      ) : null}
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
  onPick,
  end,
}: {
  name: string;
  detail: string;
  title?: string;
  selected: boolean;
  /** The play key, or an icon when there is nothing to hear. */
  sample: ReactNode;
  onPick: () => void;
  /** Extra keys at the end of the row. */
  end?: ReactNode;
}) {
  return (
    <div
      className={`flex items-center rounded-lg pl-2 transition-colors ${end ? "pr-1" : ""} ${
        selected ? "bg-active" : "hover:bg-hover"
      }`}
    >
      {sample}
      <button
        type="button"
        aria-pressed={selected}
        title={title}
        onClick={onPick}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-2 pl-3 pr-3 text-left max-lg:py-2.5 focus-visible:!outline-offset-[-2px]"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium leading-[19px]">{name}</span>
          <span className="block truncate text-[12.5px] leading-[17px] text-muted">{detail}</span>
        </span>
        {selected ? <Check size={16} strokeWidth={2.2} className="shrink-0" aria-hidden /> : null}
      </button>
      {end}
    </div>
  );
}
