"use client";

import { useEffect, useState } from "react";
import { tools } from "@/lib/registry/tools";
import { Clay } from "./Clay";
import { loadPiece } from "./objects";
import { roomOf } from "./rooms";

/** A shadow that is right on any light surface: black, and as strong as the one on a neutral card. */
const BARE = { background: "none", borderRadius: 0, "--clay-shade": "#000", "--clay-depth": "0.262", "--clay-floor": "#f1efec" };

/** /lab?only=image  or  /lab?one=/image/compress  (&job=0.5) (&open=1) (&plain=1) (&w=420&h=260) (&grow=1.1) (&still=1: no room and a plain shadow, for the still pictures). An event "lab" with { job, open } changes them without a reload. */
export function Lab() {
  const [q, setQ] = useState<URLSearchParams | null>(null);
  const [set, setSet] = useState<{ job?: number; open?: boolean }>({});
  useEffect(() => {
    setQ(new URLSearchParams(location.search));
    const hear = (e: Event) => setSet((e as CustomEvent).detail);
    window.addEventListener("lab", hear);
    return () => window.removeEventListener("lab", hear);
  }, []);
  // The stills need the shape of every object next to its picture.
  useEffect(() => {
    if (!q?.get("still")) return;
    (window as unknown as { shapeOf: unknown }).shapeOf = async (name: string) => { const p = (await loadPiece(name))(); return p.across / p.tall; };
  }, [q]);
  if (!q) return null;
  const one = q.get("one"), only = q.get("only"), extras = (q.get("extra") ?? "").split(",").filter(Boolean);
  const names = one ? [one] : [...tools.map((t) => t.path).filter((p) => !only || p.startsWith(`/${only}/`)), ...extras];
  const w = Number(q.get("w")) || (one ? 900 : 360), h = Number(q.get("h")) || (one ? 560 : 230), job = q.get("job"), lively = !!one, still = !!q.get("still");
  return (
    <div className="flex flex-wrap gap-4 p-5">
      {names.map((n) => (
        <div key={n} data-clay-area data-name={n} data-room={q.get("plain") ? "plain" : roomOf(n)} tabIndex={0} style={{ width: w, height: h, position: "relative", borderRadius: 18, overflow: "hidden", background: "var(--room)", ...(still ? BARE : {}) }}>
          <Clay name={n} eager={job === null} job={set.job ?? Number(job ?? 0)} open={set.open ?? !!q.get("open")} lively={lively} playable fit={{ grow: Number(q.get("grow")) || 1 }} />
          {still ? null : <b style={{ position: "absolute", left: 12, top: 10, font: "500 12px sans-serif", color: "var(--on-room)" }}>{n}</b>}
        </div>
      ))}
    </div>
  );
}
