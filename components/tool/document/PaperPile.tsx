"use client";

import type { ReactNode } from "react";
import "./paper.css";

/** A steady "random" number from 0 to 1 for the nth thing, so nothing jumps when the page is drawn again. */
export const chance = (n: number) => {
  const x = Math.sin(n * 127.1 + 11.7) * 43758.5453;
  return x - Math.floor(x);
};

/** Sheets to draw under the top one: a hundred pages look thicker than ten, but not ten times. One page has only its shadow. */
const thickness = (pages: number) => (pages <= 1 ? 1 : Math.min(7, 1 + Math.floor(Math.log2(pages))));

/** Lines of a page that is not drawn yet. */
export function BlankLines() {
  return (
    <span aria-hidden className="ppr-blank">
      {[48, 92, 84, 96, 71, 88, 60].map((width, index) => (
        <span key={index} style={{ width: `${width}%` }} />
      ))}
    </span>
  );
}

/**
 * A document as a pile of paper: its first page on top and more sheets under it the more pages it has, none of them
 * quite straight. Fills the box it is given. `lay` puts the top sheet down another way, e.g. turned.
 */
export function PaperPile({ src, pages, seed = 0, lay }: { src?: string | null; pages: number; seed?: number; lay?: (sheet: ReactNode) => ReactNode }) {
  const under = thickness(pages);
  const sheet = (
    <span className="ppr-sheet block h-full w-full">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" draggable={false} />
      ) : (
        <BlankLines />
      )}
    </span>
  );
  return (
    <span className="ppr-pile block h-full w-full">
      {Array.from({ length: under }, (_, index) => {
        const depth = pages <= 1 ? 0 : under - index;
        return (
          <span
            key={depth}
            aria-hidden
            className="ppr-under"
            style={{ transform: depth ? `translate(${(depth * 1.5).toFixed(1)}px, ${(depth * 2.1).toFixed(1)}px) rotate(${((chance(seed * 9 + depth) - 0.42) * 2.6).toFixed(2)}deg)` : undefined }}
          />
        );
      })}
      {lay ? lay(sheet) : sheet}
    </span>
  );
}
