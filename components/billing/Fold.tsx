"use client";

import { ChevronDown } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

/** One line that opens to its text. A link to its `id` opens it too. */
export function Fold({ id, title, children }: { id?: string; title: string; children: ReactNode }) {
  const ref = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (!id) return;
    const openIfLinked = () => {
      if (window.location.hash !== `#${id}` || !ref.current) return;
      ref.current.open = true;
      ref.current.scrollIntoView({ block: "start" });
    };
    openIfLinked();
    window.addEventListener("hashchange", openIfLinked);
    return () => window.removeEventListener("hashchange", openIfLinked);
  }, [id]);

  return (
    <details ref={ref} id={id} className="group scroll-mt-[calc(var(--fb-bar)+16px)]">
      <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-5 rounded-md py-3 text-[15px] font-medium [&::-webkit-details-marker]:hidden">
        {title}
        <ChevronDown
          size={17}
          aria-hidden
          className="shrink-0 text-faint transition-transform duration-200 group-open:rotate-180 group-hover:text-ink"
        />
      </summary>
      <div className="pb-5 text-[14.5px] leading-[1.6] text-muted">{children}</div>
    </details>
  );
}
