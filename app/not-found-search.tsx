"use client";

import { useEffect, useState } from "react";
import { Search } from "lucide-react";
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
        className="flex h-12 w-full items-center gap-3 rounded-xl border border-line-strong bg-raised px-4 text-left text-[15px] text-faint transition-colors hover:border-faint"
      >
        <Search size={17} strokeWidth={2} className="shrink-0" aria-hidden />
        Search the tools
      </button>
      <CommandMenu open={open} onClose={() => setOpen(false)} />
    </>
  );
}
