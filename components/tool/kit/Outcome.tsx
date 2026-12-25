"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { roomOf } from "@/components/clay/rooms";
import { Roll } from "@/components/ui/Roll";

/**
 * What the tool did, to read at a glance: one big thin figure, a word for it, and a quiet line. `share` (0 to 1) adds a
 * thick bar in the room's colour: how much is left of what was there. Sits under the main button of the rail.
 */
export function Outcome({ value, figure, word, line, share }: { value: number; figure: string; word: ReactNode; line?: ReactNode; share?: number }) {
  const pathname = usePathname();
  return (
    <span data-room={roomOf(pathname)} className="outcome fb-unfold">
      <span className="flex items-end gap-2.5">
        <span className="app-big !text-[clamp(46px,4.2vw,58px)] text-ink">
          <Roll value={value} text={figure} />
        </span>
        <span className="pb-1.5 text-[15px] leading-tight text-ink">{word}</span>
      </span>
      {typeof share === "number" ? (
        <span aria-hidden className="outcome-bar">
          <span style={{ width: `${Math.max(3, Math.min(1, share) * 100)}%` }} />
        </span>
      ) : null}
      {line ? <span className="fb-num block min-w-0 truncate text-[14px] text-muted">{line}</span> : null}
    </span>
  );
}
