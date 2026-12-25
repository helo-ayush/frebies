"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Clay } from "@/components/clay/Clay";
import { Menu } from "@/components/home/shared";
import "@/components/home/home.css";

/**
 * Shown when the home page throws while it renders, for example on a reply it can't show, instead of Next's
 * bare client error page. The menu stays, so the rest of the site is one click away.
 */
export default function MarketingError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <div className="ld">
      <Menu home={false} />
      <main className="ld-wrap pb-10 pt-3">
        <div data-room="document" data-clay-area className="ld-panel flex min-h-[calc(100svh-120px)] flex-col justify-end p-[clamp(22px,4.4vw,68px)] md:justify-center" style={{ background: "var(--room)" }}>
          {/* Narrow: the object stands over the words. Wide: beside them. */}
          <div className="absolute inset-x-0 bottom-[46%] top-0 md:bottom-0 md:left-[48%]">
            <Clay name="lost" lively playable />
          </div>
          <h1 className="ld-h1 relative max-w-[12ch]">This page didn&apos;t load</h1>
          <p className="ld-lead relative !mt-5 !max-w-[36ch]">
            Something on it stopped working. Your credits and files are safe. Try again, or carry on from the tools.
          </p>
          <div className="relative mt-8 flex flex-wrap gap-2.5">
            <button type="button" onClick={() => retry()} className="ld-btn">
              Try again
            </button>
            <Link href="/dashboard" className="ld-btn is-quiet">
              Open the tools
            </Link>
          </div>
        </div>
      </main>
    </div>
  );
}
