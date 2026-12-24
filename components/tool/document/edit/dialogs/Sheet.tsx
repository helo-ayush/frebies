"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import { BarButton, TRACK, segment } from "../ui";

/** The frame of every panel of the editor. */
export function Sheet({
  title,
  open,
  onClose,
  width = 620,
  children,
  foot,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  width?: number;
  children: ReactNode;
  /** Stays in view however long the panel gets. */
  foot?: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      // The first thing in it is the close key: no ring around that before a key was pressed.
      if (document.activeElement?.matches('[data-slot="viewer-close"]')) dialog.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      aria-label={title}
      onClose={onClose}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="m-auto max-h-[calc(100dvh-24px)] max-w-none overflow-hidden rounded-2xl bg-panel p-0 text-ink shadow-pop outline-none focus-visible:outline-none"
      style={{ width: `min(${width}px, calc(100vw - 24px))` }}
    >
      {open ? (
        <div className="flex max-h-[calc(100dvh-26px)] flex-col">
          <div className="flex h-14 shrink-0 items-center justify-between pl-6 pr-3">
            <p className="text-[16px] font-semibold tracking-[-0.015em]">{title}</p>
            <BarButton label="Close" slot="viewer-close" onClick={() => ref.current?.close()} >
              <X size={17} aria-hidden />
            </BarButton>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>
          {foot ? <div className="shrink-0 border-t border-line px-6 py-3.5">{foot}</div> : null}
        </div>
      ) : null}
    </dialog>
  );
}

export function Part({ title, children, className = "" }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`px-6 pb-6 first:pt-1 ${className}`}>
      {title ? <p className="mb-2.5 text-[13.5px] font-semibold">{title}</p> : null}
      {children}
    </div>
  );
}

/** A few choices side by side. */
export function Choice<T extends string>({
  label,
  value,
  onChange,
  options,
  className = "",
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: readonly { value: T; label: ReactNode; title?: string }[];
  className?: string;
}) {
  // A long list reads better as single keys than as one track.
  const many = options.length > 5;
  return (
    <div
      role="group"
      aria-label={label}
      className={`${many ? "flex flex-wrap gap-1.5" : `max-w-full flex-wrap !inline-flex ${options.length === 4 ? "max-sm:!grid max-sm:grid-cols-2" : ""} ${TRACK}`} ${className}`}
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          title={option.title}
          data-sound="select"
          onClick={() => onChange(option.value)}
          className={
            many
              ? `min-h-9 rounded-md border px-3 text-[13.5px] transition-colors ${
                  value === option.value ? "fb-ed-tile-on font-medium" : "border-line-strong bg-raised hover:bg-hover"
                }`
              : segment(value === option.value)
          }
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

export function Tick({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-start gap-2.5 py-1 text-[13.5px] leading-snug">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-[2px] h-4 w-4 shrink-0 accent-ink"
      />
      <span>{children}</span>
    </label>
  );
}
