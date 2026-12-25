"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_GENERATION_TTL_HOURS } from "@/lib/storage/retention";
import { freeCount, useJob } from "../../shared";
import type { BoxHandle } from "./box";
import { stillOnly, useScene } from "./use-scene";

const HOURS = DEFAULT_GENERATION_TTL_HOURS;

/** "tomorrow at 18:42": when something made at this moment would expire. Kept right by the visitor's own clock. */
function useExpiry() {
  const [when, setWhen] = useState("");
  useEffect(() => {
    const tell = () => {
      const then = new Date(Date.now() + HOURS * 3600_000), days = Math.round((new Date(then).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / 86_400_000);
      const day = days === 0 ? "today" : days === 1 ? "tomorrow" : then.toLocaleDateString("en", { weekday: "long" });
      setWhen(`${day} at ${then.toLocaleTimeString("en", { hour: "numeric", minute: "2-digit" })}`);
    };
    tell(); const id = window.setInterval(tell, 15_000);
    return () => window.clearInterval(id);
  }, []);
  return when;
}

export function Safe() {
  const job = useJob();
  const section = useRef<HTMLElement>(null), area = useRef<HTMLDivElement>(null);
  const when = useExpiry();
  const { handle, ready, bare } = useScene<BoxHandle>(section, area, async (canvas) => {
    const { createBox } = await import("./box");
    return createBox({ canvas, area: area.current!, calm: stillOnly(), floor: "#f8e9d0", shade: "#7a4a1c", onReady: () => {} });
  });
  useEffect(() => {
    if (!ready) return;
    const { file, kind } = job;
    if (!file || !kind) { handle.current?.wear(file ? { name: file.name } : null); return; }
    let old = false;
    void import("../../objects/read-file").then(({ wear }) => wear(file, kind)).then((content) => { if (!old) handle.current?.wear({ ...content, name: file.name }); });
    return () => { old = true; };
  }, [job.file, job.kind, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <section ref={section} id="private" className={`sf-safe ${bare ? "is-bare" : ""}`} aria-label="Where your files go">
      <div ref={area} className={`sf-box ${ready ? "is-ready" : ""}`} aria-hidden />
      <div className="ld-wrap sf-safe-grid">
        <div className="sf-safe-words">
          <h2 className="ld-h2">The free tools keep your file in the box.</h2>
          <p className="ld-lead">All {freeCount} of them work inside this browser tab. The file is opened, changed and saved on your own device, and nothing is uploaded.</p>
          <button type="button" className={`ld-btn sf-tug ${ready ? "" : "is-off"}`} onClick={() => handle.current?.tug()}>Try to pull it out</button>
          <hr />
          <h2 className="ld-h2">The AI tools have to send it.</h2>
          <p className="ld-lead">They need more than a browser can do, so your file goes to our server and to the companies that run the models. On our server the file and the result both expire after {HOURS} hours and are then deleted. A few dubbing files stay until you delete the dub.</p>
          <p className="ld-lead sf-when">{when ? <>Something you make now expires <span>{when}</span>.</> : "\u00a0"}</p>
          <Link href="/privacy#retention" className="sf-link">How long we keep things</Link>
        </div>
      </div>
    </section>
  );
}
