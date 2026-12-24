"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown, type LucideIcon } from "lucide-react";

/**
 * Collapsible settings group shared by the tool studios. Flat by design: a
 * heading row and its controls, with a hairline before the next group.
 */
export function RailSection({
  icon: Icon,
  title,
  hint,
  defaultOpen = true,
  aside,
  children,
}: {
  icon?: LucideIcon;
  title: string;
  hint?: string;
  defaultOpen?: boolean;
  aside?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const id = useId();

  return (
    <div className={`-mx-4 border-b border-line px-4 pt-2 first:-mt-3 last:border-b-0 sm:-mx-5 sm:px-5 ${open ? "pb-5" : "pb-2"}`}>
      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        aria-controls={id}
        data-slot="section-trigger"
        title={hint}
        className="group flex min-h-[40px] w-full items-center gap-3 text-left"
      >
        {Icon ? <Icon size={16} strokeWidth={1.7} className="shrink-0 text-muted" aria-hidden /> : null}
        <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{title}</span>
        {aside ? <span className="fb-num shrink-0 text-[13px] text-faint">{aside}</span> : null}
        <ChevronDown size={16} aria-hidden className={`shrink-0 text-faint transition-transform duration-200 group-hover:text-ink ${open ? "" : "-rotate-90"}`} />
      </button>

      <div id={id} hidden={!open} className="pt-2">
        {children}
      </div>
    </div>
  );
}
