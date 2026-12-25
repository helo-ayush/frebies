"use client";

import { useEffect, useRef, useState } from "react";
import type { ClayHandle } from "@/components/clay/engine";
import "@/components/clay/clay.css";

/**
 * A pile of coins worth `credits`, true to size next to the other piles (./piles.ts). It fills its box and watches the
 * cursor over the nearest [data-clay-area]; coming over that area lets the coins jump once. Without WebGL there is no picture.
 */
export function Pile({ credits, grow = 1 }: { credits: number; grow?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const node = canvas.current!, area = node.closest<HTMLElement>("[data-clay-area]") ?? node.parentElement!;
    let gone = false, handle: ClayHandle | null = null;
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      io.disconnect();
      void Promise.all([import("@/components/clay/engine"), import("./piles")])
        .then(([{ mountClay }, { pileOf }]) => {
          if (gone) return;
          handle = mountClay({ name: pileOf(credits), canvas: node, area, fit: { grow, top: 14, base: 16 }, lively: false, playable: true, onReady: () => !gone && setReady(true) });
        })
        .catch(() => { /* No WebGL: the numbers say it all. */ });
    });
    io.observe(node);
    // The room under a card changes colour with the cursor, and the shadow with it.
    const over = () => { handle?.job(1); handle?.repaint(); }, out = () => { handle?.job(0); handle?.repaint(); };
    area.addEventListener("pointerenter", over);
    area.addEventListener("pointerleave", out);
    return () => {
      gone = true;
      io.disconnect();
      handle?.free();
      area.removeEventListener("pointerenter", over);
      area.removeEventListener("pointerleave", out);
    };
  }, [credits, grow]);

  return (
    <span aria-hidden className={`clay ${ready ? "is-ready" : ""}`}>
      <canvas ref={canvas} />
    </span>
  );
}
