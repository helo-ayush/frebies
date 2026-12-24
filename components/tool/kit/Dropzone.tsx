"use client";

import { usePathname } from "next/navigation";
import type { DragEvent, KeyboardEvent, ReactNode } from "react";
import { Plus } from "lucide-react";
import { ToolGlyph } from "@/components/icons/NavGlyph";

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
 * The empty state of every studio: one card with the tool's icon, a line, and one
 * button. The whole surface is a click and drop target.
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
  minHeightClass = "max-lg:min-h-[max(440px,calc(100svh-var(--fb-bar)-var(--fb-head)-var(--fb-dock,92px)-24px))] sm:max-lg:min-h-[max(440px,calc(100svh-var(--fb-bar)-var(--fb-head)-var(--fb-dock,92px)-40px))] lg:min-h-[440px]",
  className = "",
  children,
}: DropzoneProps) {
  const pathname = usePathname();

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
      data-dragging={dragging || undefined}
      onClick={onChoose}
      onKeyDown={onKeyDown}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
      className={`group m-3 flex ${minHeightClass} flex-1 sm:m-5 cursor-pointer flex-col rounded-2xl border-2 border-dashed text-center outline-none transition-colors focus-visible:border-ink ${
        dragging ? "border-accent bg-accent-soft" : "border-line-strong bg-panel hover:border-faint/60"
      } ${className}`}
    >
      <div className="flex flex-1 flex-col items-center justify-center px-6 py-8">
        <span className="grid h-14 w-14 place-items-center rounded-2xl bg-hover text-ink">
          <ToolGlyph path={pathname} size={26} />
        </span>

        <p className="mt-5 max-w-[560px] text-[20px] font-semibold tracking-[-0.015em] [text-wrap:balance]">
          {dragging ? "Drop to add" : title}
        </p>
        {description ? (
          <p className="mt-1.5 max-w-[440px] text-[14.5px] leading-[1.5] text-muted [text-wrap:balance]">{description}</p>
        ) : null}

        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            onChoose();
          }}
          className="fb-run mt-6 !w-auto min-w-[200px]"
        >
          <span className="fb-run-icon">
            <Plus aria-hidden />
          </span>
          <span className="fb-run-label">{buttonLabel}</span>
        </button>
        <p className="mt-3 text-[13px] text-faint [@media(hover:none)]:hidden">or drop it here, or paste it</p>

        {children ? (
          <div className="mt-4" onClick={(event) => event.stopPropagation()} onKeyDown={(event) => event.stopPropagation()}>
            {children}
          </div>
        ) : null}
        {chips ? <div className="mt-4 flex flex-wrap justify-center gap-2 max-sm:hidden">{chips}</div> : null}
      </div>

      {limits || note ? (
        <div className="flex flex-wrap items-center justify-center gap-x-5 gap-y-1 px-6 pb-5 text-[13px] text-faint">
          {limits ? <span className="[text-wrap:balance]">{limits}</span> : null}
          {note ? <span className="[text-wrap:balance]">{note}</span> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Capability chip under a dropzone. */
export function DropChip({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-hover px-3 text-[12.5px] text-muted">
      {icon}
      {children}
    </span>
  );
}
