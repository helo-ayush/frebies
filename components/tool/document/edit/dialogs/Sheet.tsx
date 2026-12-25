"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { X } from "lucide-react";
import { TRACK, segment } from "../ui";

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
  /** False once it was closed from outside: the browser reports that late, maybe when it is open again. */
  const wanted = useRef(false);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    wanted.current = open;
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
      onClose={(event) => {
        if (wanted.current && !event.currentTarget.open) onClose();
      }}
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) event.currentTarget.close();
      }}
      className="ped-dialog"
      style={{ "--ped-wide": `${width}px` } as CSSProperties}
    >
      {open ? (
        <>
          <SheetHead title={title} onClose={() => ref.current?.close()} />
          <div className={`min-h-0 flex-1 overflow-y-auto overscroll-contain pt-1 ${foot ? "" : "ped-long"}`}>{children}</div>
          {foot ? <div className="ped-foot">{foot}</div> : null}
        </>
      ) : null}
    </dialog>
  );
}

/** The name of a dialog, big and thin, and the key that closes it. */
export function SheetHead({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="flex shrink-0 items-center justify-between gap-4 pb-4 pl-8 pr-5 pt-6 max-sm:pb-4 max-sm:pl-5 max-sm:pr-3 max-sm:pt-4">
      <p className="app-h2 !text-[clamp(24px,2.4vw,31px)]">{title}</p>
      <button type="button" aria-label="Close" title="Close" data-slot="viewer-close" onClick={onClose} className="ped-round !h-10 !min-w-10 !px-0">
        <X size={20} strokeWidth={1.6} aria-hidden />
      </button>
    </div>
  );
}

export function Part({ title, children, className = "" }: { title?: string; children: ReactNode; className?: string }) {
  return (
    <div className={`px-8 pb-6 max-sm:px-5 ${className}`}>
      {title ? <p className="mb-3 text-[14px] font-medium text-muted">{title}</p> : null}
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
              ? "ped-tile min-h-10 !rounded-full px-4 text-[14px] font-medium"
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
    <label className="flex cursor-pointer items-start gap-3 py-1.5 text-[14px] leading-snug">
      <input
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="ped-check"
      />
      <span>{children}</span>
    </label>
  );
}
