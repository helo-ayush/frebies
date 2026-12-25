"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";

/**
 * Collapsible settings group shared by the tool studios. Flat by design: a
 * heading row and its controls, with a hairline before the next group.
 */
export function RailSection({
  title,
  hint,
  defaultOpen = true,
  aside,
  children,
}: {
  title: string;
  hint?: string;
  defaultOpen?: boolean;
  aside?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();

  return (
    <div className={`pt-1.5 first:-mt-3 ${open ? "pb-6" : "pb-0.5"}`}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-controls={id}
        data-slot="section-trigger"
        title={hint}
        className="group flex min-h-[42px] w-full items-center gap-3 text-left"
      >
        <span className="min-w-0 flex-1 truncate text-[16px] font-medium tracking-[-0.014em]">{title}</span>
        {aside ? <span className="fb-num shrink-0 text-[14px] text-muted">{aside}</span> : null}
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-faint transition-transform duration-200 group-hover:text-ink ${open ? "" : "-rotate-90"}`} />
      </button>

      <div id={id} hidden={!open} className="pt-2">
        {children}
      </div>
    </div>
  );
}
