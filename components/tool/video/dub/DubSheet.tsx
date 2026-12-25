"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { X } from "lucide-react";
import "./dub.css";

/** A window over the page: a title, what is in it, and its keys always in view. Escape closes it unless it is busy or
 *  `holdEscape` says something would be lost; then only the X does. */
export function DubSheet({
  titleId,
  title,
  facts,
  closeLabel,
  busy = false,
  holdEscape = false,
  onClose,
  width,
  children,
  end,
}: {
  titleId: string;
  title: ReactNode;
  facts: ReactNode;
  closeLabel: string;
  busy?: boolean;
  holdEscape?: boolean;
  onClose: () => void;
  width: number;
  children: ReactNode;
  end: ReactNode;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;

  // The window takes the focus, keeps Tab inside, and gives the focus back.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    sheet.current?.focus({ preventScroll: true });
    return () => before?.focus?.({ preventScroll: true });
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A dialog on top (the sign-in gate) handles its own keys.
      if (document.querySelector("dialog[open]")) return;
      if (event.key === "Escape" && !busy && !holdEscape) close.current();
      if (event.key !== "Tab" || !sheet.current) return;
      const stops = Array.from(sheet.current.querySelectorAll<HTMLElement>("a[href], button:not(:disabled), textarea:not(:disabled), select, input:not([tabindex='-1'])"));
      const first = stops[0];
      const last = stops[stops.length - 1];
      const at = document.activeElement;
      if (event.shiftKey && (at === first || at === sheet.current)) {
        event.preventDefault();
        last?.focus();
      } else if (!event.shiftKey && (at === last || !sheet.current.contains(at))) {
        event.preventDefault();
        first?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, holdEscape]);

  return (
    <div className="dub-veil" role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div ref={sheet} tabIndex={-1} className="dub-sheet" style={{ maxWidth: width }}>
        <div className="dub-sheet-top">
          <div className="min-w-0">
            <h3 id={titleId} className="app-h2">
              {title}
            </h3>
            <p className="fb-num mt-1.5 truncate text-[15px] text-muted">{facts}</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label={closeLabel} data-slot="dialog-close" className="dub-off shrink-0">
            <X size={20} aria-hidden />
          </button>
        </div>
        <div className="dub-sheet-body studio-main">{children}</div>
        {end}
      </div>
    </div>
  );
}
