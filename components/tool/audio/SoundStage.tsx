"use client";

/**
 * What the sound tools' screens are built from: one centred column of cards on the stage, voices with a small
 * two-tone face, and the drawing that stands in for a transcript.
 */

import type { CSSProperties, DragEventHandler, ReactNode } from "react";
import { ArrowRight, Check, Volume2 } from "lucide-react";
import { DropOver } from "@/components/tool/viewer/DropOver";

/** A real object on the stage: a file, a clip, a transcript. */
export const SOUND_CARD = "rounded-2xl border border-line bg-panel shadow-[var(--soft-shadow)]";

/** The column every stage and list lines up with. */
export const SOUND_COLUMN = "mx-auto w-full max-w-[1000px] px-3 sm:px-6";

/** The kit's history list, with each item as a card of its own. */
export const HISTORY_CARDS =
  "pb-6 pt-3 [&>div:first-child]:!px-1 [&>p]:rounded-2xl [&>p]:border [&>p]:border-line [&>p]:bg-panel [&>ul]:space-y-2.5 [&>ul]:border-t-0 [&>ul>li]:rounded-2xl [&>ul>li]:border [&>ul>li]:border-line [&>ul>li:not(.bg-hover)]:bg-panel [&>ul>li.bg-hover]:border-line-strong";

/** The stage with something on it: cards in a centred column, which scrolls when the window is short. */
export function SoundStage({
  children,
  dragging = false,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  children: ReactNode;
  dragging?: boolean;
  onDragOver?: DragEventHandler<HTMLDivElement>;
  onDragLeave?: DragEventHandler<HTMLDivElement>;
  onDrop?: DragEventHandler<HTMLDivElement>;
}) {
  return (
    <div
      className="relative flex min-h-0 flex-1 flex-col"
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      <div className="studio-main flex min-h-0 flex-1 flex-col lg:overflow-y-auto lg:overflow-x-hidden">
        <div className={`my-auto space-y-3 py-3 sm:py-6 ${SOUND_COLUMN}`}>{children}</div>
      </div>
      {dragging ? <DropOver label="Drop to replace" /> : null}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* From this, to that                                                  */
/* ------------------------------------------------------------------ */

export type OutcomeSide = {
  label: string;
  value: ReactNode;
  /** Quiet words after the value. */
  note?: ReactNode;
  /** The file exists: a green tick. */
  done?: boolean;
};

/**
 * The foot of a file's card: what goes in, an arrow, what comes out. Once there is something to compare, each
 * side is a key that switches what the player above plays.
 */
export function OutcomeRow({
  from,
  to,
  listen,
  label,
}: {
  from: OutcomeSide;
  to: OutcomeSide;
  listen?: { value: "from" | "to"; onChange: (value: "from" | "to") => void };
  label: string;
}) {
  const side = (value: "from" | "to", { label: name, value: text, note, done }: OutcomeSide) => {
    const on = listen?.value === value;
    const body = (
      <>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5 text-[12.5px] leading-[17px] text-faint">
            {name}
            {done ? (
              <span className="grid h-[15px] w-[15px] place-items-center rounded-full bg-success-soft text-success">
                <Check size={11} strokeWidth={3} aria-hidden />
              </span>
            ) : null}
          </span>
          <span className="fb-num mt-0.5 block truncate text-[14px] font-medium">
            {text}
            {note ? <span className="font-normal text-muted max-sm:hidden"> · {note}</span> : null}
          </span>
        </span>
        {listen ? (
          <Volume2 size={16} aria-hidden className={`shrink-0 transition-opacity ${on ? "opacity-100" : "opacity-0"}`} />
        ) : null}
      </>
    );
    const box = "flex min-h-[56px] min-w-0 items-center gap-2 rounded-lg px-3 py-2 text-left";
    return listen ? (
      <button
        type="button"
        aria-pressed={on}
        title={`Listen to the ${name.toLowerCase()} audio`}
        onClick={() => listen.onChange(value)}
        className={`${box} transition-colors ${on ? "bg-active" : "hover:bg-hover"}`}
      >
        {body}
      </button>
    ) : (
      <div className={box}>{body}</div>
    );
  };

  return (
    <div
      role="group"
      aria-label={label}
      className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-2 border-t border-line p-2 sm:px-3"
    >
      {side("from", from)}
      <ArrowRight size={16} aria-hidden className="text-faint" />
      {side("to", to)}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Voices                                                              */
/* ------------------------------------------------------------------ */

// Hues that sit well next to each other; two per face.
const HUES = [16, 34, 48, 92, 150, 172, 196, 212, 340, 4];
const SPEAKER_ORDER = [7, 2, 4, 0, 8, 5, 3];

export function faceStyle(name: string): CSSProperties {
  let hash = 3150;
  for (const letter of name) hash = (Math.imul(hash, 31) + letter.charCodeAt(0)) >>> 0;
  hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d) >>> 0;
  hash = (hash ^ (hash >>> 12)) >>> 0;
  // Numbered speakers sit side by side in a list, so their colours are spread by hand.
  const speaker = /^Speaker (\d+)$/.exec(name);
  const at = speaker ? SPEAKER_ORDER[(Number(speaker[1]) - 1) % SPEAKER_ORDER.length] : hash % HUES.length;
  const first = HUES[at];
  const second = HUES[(at + (speaker ? 9 : 2 + ((hash >>> 8) % 6))) % HUES.length];
  return { "--h": first, "--h2": second, "--x": `${70 + ((hash >>> 16) % 4) * 10}%` } as CSSProperties;
}

/** A voice's small round picture: two soft colours that come from its name. */
export function VoiceFace({
  name,
  children,
  className = "h-9 w-9 text-[13px]",
}: {
  name: string;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      style={faceStyle(name)}
      className={`snd-face fb-num grid shrink-0 place-items-center rounded-full font-semibold leading-none ${className}`}
    >
      {children}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* The transcript that is not there yet                                */
/* ------------------------------------------------------------------ */

const GHOST_LINES = [
  ["Speaker 1", "82%", "56%"],
  ["Speaker 2", "68%", ""],
  ["Speaker 1", "90%", "38%"],
] as const;

/** Three quiet speaker lines: the shape of a transcript, before there is one. `live` while it is being made. */
export function TranscriptGhost({ live = false }: { live?: boolean }) {
  return (
    <span
      aria-hidden
      className="block w-full max-w-[300px] space-y-4 [mask-image:linear-gradient(#000_30%,transparent_105%)]"
    >
      {GHOST_LINES.map(([who, first, second], index) => (
        <span
          key={index}
          className={`flex items-start gap-3 ${live ? "motion-safe:animate-pulse" : ""}`}
          style={live ? { animationDelay: `${index * 220}ms` } : undefined}
        >
          <VoiceFace name={who} className="h-7 w-7" />
          <span className="flex-1 space-y-2 pt-1">
            <span className="block h-2 rounded-full bg-active" style={{ width: first }} />
            {second ? <span className="block h-2 rounded-full bg-active" style={{ width: second }} /> : null}
          </span>
        </span>
      ))}
    </span>
  );
}
