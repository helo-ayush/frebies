"use client";

import { useEffect, useRef, type ReactNode } from "react";
import "./billing.css";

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
    <details ref={ref} id={id} className="bl-fold scroll-mt-[calc(var(--fb-bar)+16px)]">
      <summary>
        {title}
        <span aria-hidden className="bl-plus" />
      </summary>
      <div className="fb-unfold max-w-[70ch] pb-6 text-[15.5px] leading-[1.6] text-muted">{children}</div>
    </details>
  );
}
