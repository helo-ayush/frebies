"use client";

/**
 * What the sound tools' screens are built from: the green room a sound stands in, and voices with a small two-tone face.
 */

import { usePathname } from "next/navigation";
import { useEffect, useState, type CSSProperties, type DragEventHandler, type ReactNode } from "react";
import { X } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { PillTabs } from "@/components/tool/viewer/StageHead";
import "@/components/tool/document/paper.css";
import "./sound.css";

/**
 * The green room: the stage with a sound in it. The file's name and keys at the top (`head`), the sound itself below.
 * `cover` lies over all of it while something long is going on, so the player underneath keeps its place.
 */
export function SoundStage({
  children,
  head,
  note,
  cover,
  dragging = false,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  children: ReactNode;
  head?: ReactNode;
  note?: ReactNode;
  cover?: ReactNode;
  dragging?: boolean;
  onDragOver?: DragEventHandler<HTMLDivElement>;
  onDragLeave?: DragEventHandler<HTMLDivElement>;
  onDrop?: DragEventHandler<HTMLDivElement>;
}) {
  return (
    <div data-room="audio" className="snd-room in-room" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {head}
      {note}
      {children}
      {cover ? <div className="snd-cover">{cover}</div> : null}
      {dragging ? <DropOver label="Drop to replace" /> : null}
    </div>
  );
}

/** What went wrong, in one sentence, with a way on. */
export function RoomNote({ children, action, onClose }: { children: ReactNode; action?: ReactNode; onClose?: () => void }) {
  return (
    <div role="alert" className="snd-note">
      <span className="min-w-0 flex-1 py-1.5">{children}</span>
      {action}
      {onClose ? (
        <button type="button" onClick={onClose} aria-label="Close this message" className="snd-key">
          <X size={17} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}

/** A file that could not be opened: the empty room again, saying so, with a way on. */
export function RoomFailure({ title, children, action }: { title: string; children: ReactNode; action: ReactNode }) {
  const pathname = usePathname();
  return (
    <div data-room={roomOf(pathname)} data-clay-area className="drop-room in-room !cursor-default">
      <Clay name={pathname} lively fit={{ top: 12, base: 230 }} />
      <div className="drop-words !pb-10" role="alert">
        <p className="drop-title">{title}</p>
        <p className="drop-line">{children}</p>
        <div className="mt-5 flex flex-wrap items-center justify-center gap-2">{action}</div>
      </div>
    </div>
  );
}

/** True once `on` has lasted a moment, so quick jobs do not flash their working state. */
export function useLater(on: boolean, wait = 300) {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!on) {
      setLate(false);
      return;
    }
    const timer = window.setTimeout(() => setLate(true), wait);
    return () => window.clearTimeout(timer);
  }, [on, wait]);
  return on && late;
}

/** Two versions of the same sound to listen to, on the cream paper of the room; `plain` on a stage without a colour. */
export function RoomSwitch<T extends string>({
  plain = false,
  ...tabs
}: {
  options: readonly { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  plain?: boolean;
}) {
  return <PillTabs {...tabs} className={`snd-switch vw-pill ${plain ? "" : "ppr-cream"}`} />;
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
