"use client";

import Link from "next/link";
import { Stage as Objects } from "../objects";
import { freeCount, liveCount, Opening, useJob } from "../shared";

export function Hero() {
  const job = useJob();
  return (
    <section className="ld-wrap pb-[clamp(56px,8vw,110px)] pt-[clamp(28px,4.6vw,64px)]" aria-label="Introduction">
      <Opening
        as="h1"
        title={<>Every tool you need,{" "}<br />mostly free.</>}
        text={<>{liveCount} tools for images, PDFs, audio and video. The {freeCount} free ones run right in your browser, so your files never leave your device.</>}
      >
        <Link href="/dashboard" className="ld-btn">Open the tools</Link>
        <button type="button" className="ld-btn is-quiet" onClick={job.choose}>Choose a file</button>
      </Opening>
      <div className="mt-[clamp(26px,3.4vw,44px)]"><Objects /></div>
    </section>
  );
}
