"use client";

import type { ReactNode } from "react";
import { Check, Loader2 } from "lucide-react";
import { faceStyle } from "@/components/tool/audio/SoundStage";
import "./say.css";

/** The voice's face, which plays or stops its sample. A ring runs round it while it speaks. */
export function SampleKey({
  voice,
  label,
  title,
  playing,
  loading = false,
  progress = null,
  onToggle,
  size,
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
  /** Its width, when it is not the usual 48. */
  size?: number;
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
      style={{ ...faceStyle(voice), ...(size ? { width: size, height: size } : null) }}
      className="say-face snd-face"
    >
      {playing ? (
        <svg aria-hidden viewBox="0 0 44 44" className="absolute -inset-1 h-[calc(100%+8px)] w-[calc(100%+8px)] -rotate-90 text-accent" fill="none" strokeWidth="2.6">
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
        <Loader2 size={17} className="animate-spin" aria-hidden />
      ) : playing ? (
        <svg aria-hidden width="13" height="13" viewBox="0 0 10 10" fill="currentColor">
          <rect x="1" y="1" width="8" height="8" rx="2" />
        </svg>
      ) : (
        <svg aria-hidden width="15" height="15" viewBox="0 0 12 12" fill="currentColor" className="translate-x-[1px]">
          <path d="M3 1.6c0-.6.7-1 1.2-.7l6 4.4c.5.3.5 1 0 1.4l-6 4.4c-.5.3-1.2 0-1.2-.7z" />
        </svg>
      )}
    </button>
  );
}

/** One person in a list of voices: press the face to hear them, the name to pick them. */
export function VoiceRow({
  name,
  detail,
  title,
  selected,
  sample,
  onPick,
  end,
  alone = true,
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
  /** Paints its own soft seat when picked. A list with a sliding seat turns this off. */
  alone?: boolean;
}) {
  return (
    <div className={`say-person ${end ? "pr-2" : ""} ${selected && alone ? "is-alone" : ""}`}>
      {sample}
      <button type="button" aria-pressed={selected} title={title} onClick={onPick} className="say-pick">
        <span className="min-w-0 flex-1">
          <span className="say-name">{name}</span>
          <span className="say-how">{detail}</span>
        </span>
        {selected ? (
          <span aria-hidden className="say-tick">
            <Check size={14} strokeWidth={3} />
          </span>
        ) : null}
      </button>
      {end}
    </div>
  );
}
