"use client";

import { useEffect } from "react";
import Link from "next/link";
import { Nav } from "@/components/landing/site/Nav";
import { Sq } from "@/components/site/kit";

/**
 * Shown when a page of the landing look (/pricing, /account, the policy pages) throws while it renders, for
 * example on a reply it can't show, instead of Next's bare client error page. The top bar stays, so the rest
 * of the site is one click away.
 */
export default function MarketingError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);

  return (
    <>
      <Nav home={false} />
      <main className="min-h-[70svh] px-[var(--fb-pad)] pb-[clamp(64px,8vw,128px)] pt-[calc(var(--fb-nav)+clamp(44px,6.5vw,104px))]">
        <p className="fb-label flex items-center gap-3">
          <Sq />
          Error //
        </p>
        <h1 className="fb-wide mt-6 max-w-[16ch] text-[clamp(30px,7vw,44px)] md:text-[clamp(44px,5vw,80px)]">
          This page didn&apos;t load
        </h1>
        <p className="mt-6 max-w-[640px] text-[clamp(17px,1.3vw,20px)] leading-[1.5] text-[#3d3c41]">
          Something on it stopped working. Your credits and files are safe. Try again, or carry on from the tools.
        </p>
        <div className="mt-9 flex flex-wrap items-center gap-x-7 gap-y-4">
          <button type="button" onClick={() => retry()} className="fb-btn fb-ear !h-[54px] !px-8" style={{ ["--ear" as string]: "14px" }}>
            Try again
          </button>
          <Link href="/dashboard" className="fb-link">
            Open the tools
          </Link>
        </div>
      </main>
    </>
  );
}
