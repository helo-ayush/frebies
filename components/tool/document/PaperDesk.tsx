"use client";

import { useCallback, useRef, type DragEvent, type ReactNode } from "react";
import { X } from "lucide-react";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { FileChip } from "@/components/tool/viewer/StageHead";
import "./paper.css";

/** Keeps a CSS variable of the desk at the height of one of its bars, so pages never hide under it. */
function useBarHeight(name: string) {
  const watch = useRef<ResizeObserver | null>(null);
  return useCallback(
    (bar: HTMLDivElement | null) => {
      watch.current?.disconnect();
      watch.current = null;
      if (!bar) return;
      const desk = bar.parentElement!;
      const observer = new ResizeObserver(() => desk.style.setProperty(name, `${bar.offsetHeight}px`));
      observer.observe(bar);
      watch.current = observer;
    },
    [name],
  );
}

/**
 * The table the pages lie on once a file is open: the yellow document room, with what you can do to it in cream
 * pills floating over it. Put a `PdfReader` in it, or a `DeskScroll` with sheets.
 */
export function PaperDesk({
  left,
  right,
  foot,
  footUp = false,
  children,
  dropLabel,
  onDragOver,
  onDragLeave,
  onDrop,
}: {
  left?: ReactNode;
  right?: ReactNode;
  /** Floats over the bottom edge. */
  foot?: ReactNode;
  /** The foot stands above the page keys of a reader. */
  footUp?: boolean;
  children: ReactNode;
  /** Said while a file is held over the page; null when none is. */
  dropLabel?: string | null;
  onDragOver?: (event: DragEvent<HTMLDivElement>) => void;
  onDragLeave?: (event: DragEvent<HTMLDivElement>) => void;
  onDrop?: (event: DragEvent<HTMLDivElement>) => void;
}) {
  const head = useBarHeight("--ppr-head");
  const base = useBarHeight("--ppr-base");
  return (
    <div data-room="document" className="ppr-desk" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      {left || right ? (
        <div ref={head} className="ppr-top">
          {left ? <div className="flex min-w-0 max-w-full flex-wrap gap-2">{left}</div> : null}
          {right ? <div className="flex min-w-0 max-w-full flex-wrap gap-2 lg:ml-auto">{right}</div> : null}
        </div>
      ) : null}
      {children}
      {foot ? (
        <div ref={base} className="ppr-foot" data-up={footUp || undefined}>
          {foot}
        </div>
      ) : null}
      {dropLabel ? <DropOver label={dropLabel} /> : null}
    </div>
  );
}

/** The part of the desk that scrolls. */
export function DeskScroll({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`ppr-scroll studio-main flex flex-col ${className}`}>{children}</div>;
}

/** Something to press or read, floating over the desk. */
export function DeskPill({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`ppr-cream ppr-pill ${className}`}>{children}</div>;
}

/** The open file, on the desk's cream paper. */
export function FilePill(props: { name: string; meta?: string; onReplace?: () => void; onRemove?: () => void }) {
  return <FileChip {...props} className="ppr-cream" />;
}

/** How many pages are picked, with all and none at hand. */
export function PickPill({ picked, total, empty, onAll, onNone }: { picked: number; total: number; empty: string; onAll: () => void; onNone: () => void }) {
  return (
    <DeskPill className="!min-h-[54px] !pl-6 !pr-2">
      <span className="fb-num pr-2 text-[14.5px]" aria-live="polite">
        {picked === 0 ? (
          empty
        ) : (
          <>
            <span className="font-medium">{picked}</span> of {total} picked
          </>
        )}
      </span>
      <button type="button" onClick={onAll} disabled={picked === total} className="ppr-key ppr-key-word">
        All
      </button>
      <button type="button" onClick={onNone} disabled={picked === 0} className="ppr-key ppr-key-word">
        None
      </button>
    </DeskPill>
  );
}

/** How far a job on the pages is, where the page keys were: the figure is the real one. */
export function JobPill({ share, children }: { share: number; children: ReactNode }) {
  return (
    <DeskPill className="ppr-land !min-h-[54px] !gap-3.5 !pl-6 !pr-6">
      <span role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share * 100)} aria-label="Progress" className="app-count fb-num pointer-events-none min-w-[2.1ch] text-right">
        {Math.round(Math.min(1, Math.max(0, share)) * 100)}%
      </span>
      <span role="status" className="fb-num truncate text-[14.5px] text-muted">
        {children}
      </span>
    </DeskPill>
  );
}

/** Something the visitor should know, said on a slip of paper: over the desk's edge, or (`over`) over the empty page. */
export function DeskNote({ children, onClose, tone = "info", over = false }: { children: ReactNode; onClose?: () => void; tone?: "info" | "error"; over?: boolean }) {
  const slip = (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={`ppr-cream ppr-land pointer-events-auto flex max-w-[620px] items-center gap-2 rounded-[23px] bg-raised py-1 pl-5 text-[14.5px] leading-snug shadow-[0_1px_2px_rgb(var(--ppr-shade)/0.22),0_18px_32px_-14px_rgb(var(--ppr-shade)/0.75)] ${onClose ? "pr-1" : "pr-5"}`}
    >
      <span className="min-w-0 py-2">{children}</span>
      {onClose ? (
        <button type="button" onClick={onClose} aria-label="Dismiss" title="Dismiss" className="ppr-key">
          <X size={17} strokeWidth={1.9} aria-hidden />
        </button>
      ) : null}
    </div>
  );
  return over ? (
    <div data-room="document" className="pointer-events-none absolute inset-x-0 top-0 z-20 flex justify-center px-5 pt-5">
      {slip}
    </div>
  ) : (
    slip
  );
}

/** A word to press inside a slip or a sentence. */
export const WORD_LINK = "font-medium underline underline-offset-[3px] decoration-1 hover:decoration-2";

/** Coral-handled scissors, cutting downwards. */
export function Scissors({ busy = false }: { busy?: boolean }) {
  const half = (
    <>
      <path d="M13.6 19.5 10.9 39.2c-.1.8 1 1.1 1.4.4l4.6-9.4 1.2-11.4z" fill="#fffaf0" stroke="#5a3a00" strokeOpacity=".35" strokeWidth=".7" strokeLinejoin="round" />
      <ellipse cx="20.6" cy="8.6" rx="6" ry="7.4" transform="rotate(16 20.6 8.6)" fill="none" stroke="#c93c12" strokeWidth="4.6" />
      <ellipse cx="20.3" cy="8.1" rx="6" ry="7.4" transform="rotate(16 20.3 8.1)" fill="none" stroke="#f2552c" strokeWidth="4" />
    </>
  );
  return (
    <svg aria-hidden className="ppr-snip" data-snip={busy || undefined} viewBox="0 0 30 40">
      <g>
        <g transform="translate(30 0) scale(-1 1)">{half}</g>
      </g>
      <g>
        {half}
        <circle cx="15" cy="19.4" r="1.9" fill="#0f5c48" />
      </g>
    </svg>
  );
}
