"use client";

/** The head of every stage: the open file in a pill on the left, and one of a few views in a pill on the right. */

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeftRight, X } from "lucide-react";
import "./viewer.css";

/** One of a few views; the picked one's tint slides. Give it "vw-pill" when it floats over a stage. */
export function PillTabs<T extends string>({
  options,
  value,
  onChange,
  label,
  className = "",
}: {
  options: readonly { value: T; label: ReactNode; title?: string }[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const node = row.current;
    if (!node) return;
    const measure = () => {
      const on = node.querySelector<HTMLElement>('[aria-pressed="true"]');
      if (on && on.offsetWidth) setPill({ left: on.offsetLeft, width: on.offsetWidth });
    };
    measure();
    // Its words may change under it ("Voiceover 40%"), or arrive in another font.
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [value, options.length]);

  return (
    <div ref={row} role="group" aria-label={label} className={`vw-tabs ${className}`}>
      {pill ? <i aria-hidden style={{ width: pill.width, transform: `translateX(${pill.left}px)` }} /> : null}
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} title={option.title} onClick={() => onChange(option.value)}>
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** The open file: what it is, another one in its place, away with it. */
export function FileChip({
  thumb,
  name,
  meta,
  onReplace,
  onRemove,
  removeLabel,
  removeTitle = "Remove",
  className = "",
  children,
}: {
  thumb?: ReactNode;
  name: string;
  meta?: ReactNode;
  onReplace?: () => void;
  onRemove?: () => void;
  removeLabel?: string;
  removeTitle?: string;
  className?: string;
  /** More keys, before Replace. */
  children?: ReactNode;
}) {
  return (
    <div className={`vw-pill vw-file ${className}`} data-thumb={thumb ? "" : undefined}>
      {thumb ? <span className="grid h-9 w-9 shrink-0 place-items-center text-muted">{thumb}</span> : null}
      <p title={name}>
        <span>{name}</span>
        {meta ? <span>{meta}</span> : null}
      </p>
      {children}
      {onReplace ? (
        <button type="button" onClick={onReplace} aria-label="Replace this file" title="Replace this file" className="vw-key">
          <ArrowLeftRight size={16} strokeWidth={1.9} aria-hidden />
        </button>
      ) : null}
      {onRemove ? (
        <button type="button" onClick={onRemove} aria-label={removeLabel ?? `Remove ${name}`} title={removeTitle} data-slot="file-remove" className="vw-key">
          <X size={17} strokeWidth={1.9} aria-hidden />
        </button>
      ) : null}
    </div>
  );
}
