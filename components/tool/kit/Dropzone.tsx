"use client";

import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type DragEvent, type KeyboardEvent, type ReactNode } from "react";
import { Plus } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";

export type DropzoneProps = {
  title: string;
  description?: string;
  buttonLabel: string;
  /** Formats and size limits, e.g. "JPG, PNG, WebP, up to 25 MB". */
  limits?: string;
  /** Quiet privacy line. Shown once, here, and nowhere else in the studio. */
  note?: string;
  onChoose: () => void;
  dragging: boolean;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
  chips?: ReactNode;
  icon?: ReactNode;
  minHeightClass?: string;
  className?: string;
  /** Extra controls under the button, e.g. sample files. */
  children?: ReactNode;
};

/**
 * The empty page of every tool: a room in the colour of its kind of file, with the tool's clay object that opens up
 * when a file is held over it, a line and one button. The whole room is a click and drop target.
 */
export function Dropzone({
  title,
  description,
  buttonLabel,
  limits,
  note,
  onChoose,
  dragging,
  onDragOver,
  onDragLeave,
  onDrop,
  chips,
  minHeightClass = "max-lg:min-h-[max(460px,calc(100svh-var(--fb-bar)-var(--fb-head)-var(--fb-dock,92px)-24px))] lg:min-h-[460px]",
  className = "",
  children,
}: DropzoneProps) {
  const pathname = usePathname();
  const words = useRef<HTMLDivElement>(null);
  // The object stands in the space the words leave free.
  const [base, setBase] = useState(250);
  useEffect(() => {
    const node = words.current;
    if (!node) return;
    const observer = new ResizeObserver(() => setBase(node.offsetHeight));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onChoose();
    }
  }

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={`${title}. ${buttonLabel}`}
      data-slot="dropzone"
      data-room={roomOf(pathname)}
      data-clay-area
      data-light
      data-dragging={dragging || undefined}
      onClick={onChoose}
      onKeyDown={onKeyDown}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`drop-room in-room m-2 lg:m-0 ${minHeightClass} ${className}`}
    >
      <Clay name={pathname} open={dragging} lively playable fit={{ top: 12, base: base + 6 }} />
      <div ref={words} className="drop-words">
        <p className="drop-title">{dragging ? "Let go, I have it." : title}</p>
        {description ? <p className="drop-line">{description}</p> : null}
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onChoose();
          }}
          className="fb-run mt-5 !w-auto min-w-[176px]"
        >
          <span className="fb-run-icon">
            <Plus aria-hidden />
          </span>
          <span className="fb-run-label">{buttonLabel}</span>
        </button>
        {children ? (
          <div className="mt-3" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            {children}
          </div>
        ) : null}
        {chips ? <div className="mt-4 flex flex-wrap justify-center gap-2 max-sm:hidden">{chips}</div> : null}
        <p className="drop-small mt-4">
          <span className="[@media(hover:none)]:hidden">Drop it anywhere here, or paste. </span>
          {limits}
        </p>
        {note ? <p className="drop-small">{note}</p> : null}
      </div>
    </div>
  );
}

/** Capability chip under a dropzone. */
export function DropChip({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full px-3.5 text-[13.5px] [background:color-mix(in_srgb,var(--on-room)_10%,transparent)]">
      {icon}
      {children}
    </span>
  );
}
