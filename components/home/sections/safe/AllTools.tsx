"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { categories, creditLabel, tools, toolsForCategory, type CategorySlug } from "@/lib/registry/tools";
import { freeCount, liveCount, Opening } from "../../shared";
import { WORLDS } from "../../objects/worlds";
import type { FollowerHandle } from "./follower";
import { stillOnly, useScene } from "./use-scene";

const ROOM: Record<CategorySlug, (typeof WORLDS)[number]> = { image: WORLDS[0], document: WORLDS[1], audio: WORLDS[2], video: WORLDS[3] };
const soon = tools.length - liveCount;
const count = (n: number) => (n === 1 ? "one" : String(n));

export function AllTools() {
  const section = useRef<HTMLElement>(null), list = useRef<HTMLDivElement>(null), rows = useRef<(HTMLAnchorElement | null)[]>([]);
  const [at, setAt] = useState(-1);
  const order = useMemo(() => categories.flatMap((c) => toolsForCategory(c.slug)), []);
  /** Where the cursor was last, for a drawing that opens while it already rests on a name. */
  const point = useRef<{ x: number; y: number } | null>(null);
  const { handle, ready } = useScene<FollowerHandle>(section, list, async (canvas) => {
    // Only where there is a cursor to follow and room beside the names.
    if (!matchMedia("(hover: hover) and (min-width: 861px)").matches) throw new Error("not here");
    canvas.className = "sf-bit";
    const { createFollower } = await import("./follower");
    return createFollower({
      canvas, list: list.current!, paths: order.map((t) => t.path), calm: stillOnly(),
      gap: (i) => {
        const box = list.current!.getBoundingClientRect(); let from = 0, to = box.width, mid = 0;
        // It is taller than a row, so the names above and below count too.
        for (let k = i - 1; k <= i + 1; k++) {
          const row = rows.current[k]; if (!row) continue;
          from = Math.max(from, row.querySelector(".sf-name")!.getBoundingClientRect().right - box.left + 20);
          to = Math.min(to, row.querySelector(".sf-price")!.getBoundingClientRect().left - box.left - 20);
          if (k === i) { const r = row.getBoundingClientRect(); mid = r.top + r.height / 2 - box.top; }
        }
        return { from, to, mid };
      },
    });
  });

  useEffect(() => { if (at < 0) handle.current?.hide(); }, [at, handle]);
  const now = useRef(at); now.current = at;
  useEffect(() => { if (ready && now.current >= 0) handle.current?.show(now.current, point.current ?? undefined); }, [ready, handle]);

  /** The colour pours in from the edge the cursor came over, and leaves the same way. */
  const edge = (e: PointerEvent<HTMLAnchorElement>) => { const r = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty("--from", e.clientY < r.top + r.height / 2 ? "0%" : "100%"); };

  return (
    <section ref={section} id="tools" className="sf-tools" aria-label="All tools">
      <div className="ld-wrap">
        <Opening title={<>Every tool,{" "}<br />by its name.</>} text={<>{liveCount} are ready and {soon} are on the way. The {freeCount} free ones need no account. The rest run on credits.</>} />
      </div>
      <div ref={list} className="sf-list" onPointerMove={(e) => handle.current?.move(e.clientX, e.clientY)} onPointerLeave={() => setAt(-1)}>
        {categories.map((category) => {
          const room = ROOM[category.slug], own = toolsForCategory(category.slug), free = own.filter((t) => t.tier === "free").length;
          return (
            <div key={category.slug} className="sf-kind" style={{ ["--room" as string]: room.floor, ["--on" as string]: room.ink } as CSSProperties}>
              <div className="sf-kind-name">
                <h3><Link href={`/${category.slug}`}>{category.name}</Link></h3>
                <p>{free === own.length ? "All free" : free ? `${count(free)} of ${own.length} free` : `${count(own.length)} tool${own.length > 1 ? "s" : ""}`}</p>
              </div>
              <ul>
                {own.map((tool) => {
                  const i = order.indexOf(tool);
                  return (
                    <li key={tool.path}>
                      <Link
                        ref={(el) => { rows.current[i] = el; }} href={tool.path} className={`sf-row ${at === i ? "is-on" : ""} ${tool.status === "soon" ? "is-soon" : ""}`}
                        onPointerEnter={(e) => { if (e.pointerType !== "mouse") return; edge(e); setAt(i); point.current = { x: e.clientX, y: e.clientY }; handle.current?.show(i, { ...point.current }); }}
                        onPointerLeave={(e) => { if (e.pointerType === "mouse") edge(e); }}
                        onFocus={(e) => { if (e.currentTarget.matches(":focus-visible")) { setAt(i); point.current = null; handle.current?.show(i); } }}
                        onBlur={() => setAt((v) => (v === i ? -1 : v))}
                      >
                        <span className="sf-flood" aria-hidden />
                        <span className="sf-name">{tool.name}</span>
                        <span className="sf-price">{tool.status === "soon" ? "Soon" : creditLabel(tool, true)}</span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </section>
  );
}
