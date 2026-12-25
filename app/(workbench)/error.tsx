"use client";

import { useEffect } from "react";
import Link from "next/link";
import { LostRoom } from "@/components/legal/LostRoom";

/** Shown inside the shell when a page or tool throws, so the index and search stay usable. */
export default function WorkbenchError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[calc(100dvh-var(--fb-bar))] max-w-[1500px] flex-col px-3 pb-3 max-lg:pt-1">
      <LostRoom title="This page stopped working" line="Files you had open stayed on your device. Try again, or pick another tool." className="flex-1">
        <button type="button" onClick={() => retry()} className="fb-run">
          Try again
        </button>
        <Link href="/dashboard" className="lg-soft">
          All tools
        </Link>
      </LostRoom>
    </div>
  );
}
