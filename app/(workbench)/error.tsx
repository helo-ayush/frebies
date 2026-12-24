"use client";

import { useEffect } from "react";
import Link from "next/link";
import { buttonClasses } from "@/components/ui/Button";

/** Shown inside the shell when a page or tool throws, so the index and search stay usable. */
export default function WorkbenchError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="grid min-h-[calc(100dvh-var(--fb-bar))] place-items-center px-6 py-12">
      <div className="max-w-[420px] text-center">
        <h1 className="text-[22px] font-semibold tracking-[-0.015em]">This page stopped working</h1>
        <p className="mt-2 text-[15px] leading-[1.5] text-muted">Files you had open stayed on your device. Try again, or pick another tool.</p>
        <div className="mt-6 flex justify-center gap-2.5">
          <button type="button" onClick={() => retry()} className={buttonClasses("primary", "md")}>
            Try again
          </button>
          <Link href="/dashboard" className={buttonClasses("secondary", "md")}>
            All tools
          </Link>
        </div>
      </div>
    </div>
  );
}
