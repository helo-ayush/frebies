"use client";

import { useRef, useState, type PointerEvent } from "react";
import type { PictureBox } from "@/components/tool/viewer/ImageViewer";
import "@/components/tool/viewer/viewer.css";
import "@/components/tool/compress/tools.css";

export type Corner = "nw" | "ne" | "sw" | "se";

const RIM = "#fff6e8";
const DARK = "#0c3b2e";
const CLAY = "#17694f";
/** Light falls from the top left on every one of them, however they are turned. */
const LIGHT = "rgb(255 255 255 / 0.38)";

/** The dark green corner from the clay object, lying around the outside of the picture's corner. */
export function ClayCorner({ corner }: { corner: Corner }) {
  const x = corner.includes("w") ? -1 : 1;
  const y = corner.includes("n") ? -1 : 1;
  const path = `M${28 + x * 5.5} ${28 - y * 19} V${28 + y * 5.5} H${28 - x * 19}`;
  return (
    <svg aria-hidden width="56" height="56" viewBox="0 0 56 56" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path d={path} stroke={RIM} strokeWidth="14.5" />
      <path d={path} stroke={DARK} strokeWidth="12" />
      <path d={path} stroke={CLAY} strokeWidth="9.4" transform="translate(-0.8 -1)" />
      <path d={path} stroke={LIGHT} strokeWidth="2.2" transform="translate(-2.4 -2.8)" />
    </svg>
  );
}

/** The bar in the middle of a side. */
export function ClayGrip({ side }: { side: "n" | "s" | "e" | "w" }) {
  const upright = side === "e" || side === "w";
  const out = side === "e" || side === "s" ? 5.5 : -5.5;
  const path = upright ? `M${24 + out} 13 V35` : `M13 ${24 + out} H35`;
  return (
    <svg aria-hidden width="48" height="48" viewBox="0 0 48 48" fill="none" strokeLinecap="round">
      <path d={path} stroke={RIM} strokeWidth="13.5" />
      <path d={path} stroke={DARK} strokeWidth="11" />
      <path d={path} stroke={CLAY} strokeWidth="8.4" transform="translate(-0.7 -0.9)" />
      <path d={path} stroke={LIGHT} strokeWidth="2" transform="translate(-2 -2.4)" />
    </svg>
  );
}

/**
 * Four corners to pull a whole picture larger or smaller by. The picture stays in the middle, so a corner follows the
 * hand and the opposite one mirrors it.
 */
export function SizeCorners({
  box,
  width,
  height,
  linked,
  onSize,
}: {
  box: PictureBox;
  /** The size the picture has now, in pixels. */
  width: number;
  height: number;
  /** Keep the shape while pulling. */
  linked: boolean;
  onSize: (width: number, height: number) => void;
}) {
  const drag = useRef<{ cx: number; cy: number; dx: number; dy: number; scale: number; ratio: number } | null>(null);
  const [held, setHeld] = useState<Corner | null>(null);

  function start(event: PointerEvent<HTMLDivElement>, corner: Corner) {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    const port = event.currentTarget.parentElement?.getBoundingClientRect();
    if (!port) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const cx = port.left + port.width / 2;
    const cy = port.top + port.height / 2;
    drag.current = {
      cx,
      cy,
      // The corner is held where it was grabbed, not pulled to the pointer.
      dx: Math.abs(event.clientX - cx) - box.width / 2,
      dy: Math.abs(event.clientY - cy) - box.height / 2,
      scale: box.scale,
      ratio: height / Math.max(1, width),
    };
    setHeld(corner);
  }

  function move(event: PointerEvent<HTMLDivElement>) {
    const at = drag.current;
    if (!at) return;
    const wide = Math.max(1, ((Math.abs(event.clientX - at.cx) - at.dx) * 2) / at.scale);
    const high = Math.max(1, ((Math.abs(event.clientY - at.cy) - at.dy) * 2) / at.scale);
    if (!linked) {
      onSize(Math.round(wide), Math.round(high));
      return;
    }
    const w = Math.max(wide, high / at.ratio);
    onSize(Math.round(w), Math.max(1, Math.round(w * at.ratio)));
  }

  function end() {
    drag.current = null;
    setHeld(null);
  }

  return (
    <div className="absolute z-[4]" style={{ left: box.left, top: box.top, width: box.width, height: box.height, pointerEvents: "none" }}>
      {(["nw", "ne", "sw", "se"] as const).map((corner) => (
        <div
          key={corner}
          className={`ti-clay pointer-events-auto ${corner.includes("n") ? "top-0" : "top-full"} ${corner.includes("w") ? "left-0" : "left-full"} ${
            corner === "nw" || corner === "se" ? "cursor-nwse-resize" : "cursor-nesw-resize"
          }`}
          data-held={held === corner || undefined}
          title="Drag to change the size"
          onPointerDown={(event) => start(event, corner)}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <ClayCorner corner={corner} />
        </div>
      ))}
    </div>
  );
}
