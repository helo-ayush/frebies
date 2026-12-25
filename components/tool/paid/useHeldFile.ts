"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { dropHeldFile, readHeldFile } from "@/lib/held-file";

/** How long the kept copy outlives being picked up, in case the page loads a second time right after. */
const SETTLED_MS = 4000;

/**
 * Puts a file that was carried here on the stage: dropped on the dashboard or the
 * home page, or left behind (with its settings) at the sign-in gate. `file` is what
 * the tool has loaded now.
 */
export function useHeldFile(file: File | null, restore: (file: File, settings: unknown, more: File[]) => void) {
  const pathname = usePathname();
  const latest = useRef({ file, restore });
  latest.current = { file, restore };
  const had = useRef(false);

  useEffect(() => {
    let off = false;
    void readHeldFile(pathname).then((held) => {
      if (off || !held) return;
      // Runs even when the visitor has moved on, or the file would be back on the next visit.
      window.setTimeout(() => {
        // Not a newer one that the sign-in gate left in the meantime.
        void readHeldFile(pathname).then((now) => {
          if (now?.at === held.at) void dropHeldFile(pathname);
        });
      }, SETTLED_MS);
      if (!latest.current.file) latest.current.restore(held.file, held.settings, held.more ?? []);
    });
    return () => {
      off = true;
    };
  }, [pathname]);

  // Taking the file off the stage means it is not wanted later either.
  useEffect(() => {
    if (file) {
      had.current = true;
    } else if (had.current) {
      had.current = false;
      void dropHeldFile(pathname);
    }
  }, [file, pathname]);
}
