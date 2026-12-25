"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";

/**
 * For jobs that take more than a moment: the tool's room, its object doing the job exactly as far as the real job is,
 * and the percentage in big thin figures. Without `progress` (0 to 1) it shows only the words.
 */
export function Working({ label, detail, progress, children, className = "" }: { label: string; detail?: ReactNode; progress?: number | null; children?: ReactNode; className?: string }) {
  const pathname = usePathname();
  const share = typeof progress === "number" ? Math.min(1, Math.max(0, progress)) : null;
  return (
    <div data-room={roomOf(pathname)} data-clay-area className={`drop-room in-room !cursor-default ${className}`} role="status" aria-live="polite">
      <Clay name={pathname} job={share ?? 0.5} lively playable fit={{ top: 12, base: share === null ? 150 : 210 }} />
      <div className="drop-words !pb-9">
        {share === null ? null : <p className="app-big">{Math.round(share * 100)}%</p>}
        <p className="drop-title mt-2 !text-[clamp(22px,2vw,28px)]">{label}</p>
        {detail ? <p className="drop-line">{detail}</p> : null}
        {children ? <div className="mt-4">{children}</div> : null}
      </div>
    </div>
  );
}
