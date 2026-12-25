"use client";

import { useEffect, useState } from "react";
import { tools } from "@/lib/registry/tools";
import { Clay } from "./Clay";
import { roomOf } from "./rooms";

/** /lab?only=image  or  /lab?one=/image/compress  (&job=0.5) (&open=1) (&plain=1) (&w=420&h=260) */
export function Lab() {
  const [q, setQ] = useState<URLSearchParams | null>(null);
  useEffect(() => setQ(new URLSearchParams(location.search)), []);
  if (!q) return null;
  const one = q.get("one"), only = q.get("only"), extras = (q.get("extra") ?? "").split(",").filter(Boolean);
  const names = one ? [one] : [...tools.map((t) => t.path).filter((p) => !only || p.startsWith(`/${only}/`)), ...extras];
  const w = Number(q.get("w")) || (one ? 900 : 360), h = Number(q.get("h")) || (one ? 560 : 230), job = q.get("job"), lively = !!one;
  return (
    <div className="flex flex-wrap gap-4 p-5">
      {names.map((n) => (
        <div key={n} data-clay-area data-name={n} data-room={q.get("plain") ? "plain" : roomOf(n)} tabIndex={0} style={{ width: w, height: h, position: "relative", borderRadius: 18, overflow: "hidden", background: "var(--room)" }}>
          <Clay name={n} eager={job === null} job={Number(job ?? 0)} open={!!q.get("open")} lively={lively} playable />
          <b style={{ position: "absolute", left: 12, top: 10, font: "500 12px sans-serif", color: "var(--on-room)" }}>{n}</b>
        </div>
      ))}
    </div>
  );
}
