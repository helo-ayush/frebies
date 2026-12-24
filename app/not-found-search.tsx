"use client";

import { useEffect, useState } from "react";
import { SearchGlyph } from "@/components/icons/NavGlyph";
import { CommandMenu } from "@/components/shell/CommandMenu";

/** The app's search, opened from the 404 page (which has no sidebar to open it from). */
export function NotFoundSearch() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey;
      if (event.key === "/" || (command && event.key.toLowerCase() === "k")) {
        const target = event.target as HTMLElement | null;
        if (!command && target?.closest("input, textarea, [contenteditable]")) return;
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex h-11 w-full items-center gap-2.5 rounded-lg border border-line-strong bg-raised px-3.5 text-left text-[15px] text-faint transition-colors hover:border-faint"
      >
        <SearchGlyph size={18} className="shrink-0" />
        Search the tools
      </button>
      <CommandMenu open={open} onClose={() => setOpen(false)} />
    </>
  );
}
