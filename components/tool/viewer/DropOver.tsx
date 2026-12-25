"use client";

import { usePathname } from "next/navigation";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";

/** Covers a stage while a file is held over it: the tool's room again, with its object ready to catch. */
export function DropOver({ label = "Drop to add" }: { label?: string }) {
  const pathname = usePathname();
  return (
    <div className="pointer-events-none absolute inset-0 z-30 p-2 lg:p-0">
      <div data-room={roomOf(pathname)} data-clay-area className="drop-room h-full !min-h-0">
        <Clay name={pathname} open fit={{ top: 12, base: 96 }} />
        <p className="drop-title pb-9">{label}</p>
      </div>
    </div>
  );
}
