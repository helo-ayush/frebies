"use client";

import {
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { ClayCorner, ClayGrip, type Corner } from "./ClayCorner";
import { cropPixels, cropRatioValue, type CropRatioId, type CropRect } from "./model";

type DragMode =
  | "move"
  | "n"
  | "s"
  | "e"
  | "w"
  | "nw"
  | "ne"
  | "sw"
  | "se";

type DragState = {
  mode: DragMode;
  startX: number;
  startY: number;
  base: CropRect;
  containerWidth: number;
  containerHeight: number;
};

const CORNERS: { mode: Corner; label: string; at: string; cursor: string }[] = [
  { mode: "nw", label: "Resize top-left", at: "left-0 top-0", cursor: "cursor-nwse-resize" },
  { mode: "ne", label: "Resize top-right", at: "left-full top-0", cursor: "cursor-nesw-resize" },
  { mode: "sw", label: "Resize bottom-left", at: "left-0 top-full", cursor: "cursor-nesw-resize" },
  { mode: "se", label: "Resize bottom-right", at: "left-full top-full", cursor: "cursor-nwse-resize" },
];

/** The four sides: a strip along the whole edge to grab, and a bar of clay in its middle. */
const SIDES: { mode: DragMode; label: string; strip: string; at: string; cursor: string }[] = [
  { mode: "n", label: "Drag top border", strip: "inset-x-3 -top-2 h-4", at: "left-1/2 top-0", cursor: "cursor-ns-resize" },
  { mode: "s", label: "Drag bottom border", strip: "inset-x-3 -bottom-2 h-4", at: "left-1/2 top-full", cursor: "cursor-ns-resize" },
  { mode: "w", label: "Drag left border", strip: "inset-y-3 -left-2 w-4", at: "left-0 top-1/2", cursor: "cursor-ew-resize" },
  { mode: "e", label: "Drag right border", strip: "inset-y-3 -right-2 w-4", at: "left-full top-1/2", cursor: "cursor-ew-resize" },
];

export function CropCanvas({
  src,
  naturalWidth,
  naturalHeight,
  crop,
  ratioId,
  stageWidth,
  stageHeight,
  onChange,
  className = "",
}: {
  src: string;
  naturalWidth: number;
  naturalHeight: number;
  crop: CropRect;
  ratioId: CropRatioId;
  stageWidth?: number;
  stageHeight?: number;
  onChange: (crop: CropRect) => void;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const [held, setHeld] = useState<DragMode | null>(null);

  const imageAspect = naturalWidth && naturalHeight ? naturalWidth / naturalHeight : 1;
  const ratio = cropRatioValue(ratioId);
  const normRatio = ratio ? ratio / imageAspect : null;
  const pixels = cropPixels(crop, naturalWidth || 1, naturalHeight || 1);

  // Exact pixel size fit within stage viewport so vertical and horizontal images scale cleanly
  const cropScale =
    stageWidth && stageHeight && naturalWidth && naturalHeight
      ? Math.min(stageWidth / naturalWidth, stageHeight / naturalHeight)
      : null;
  const containerW = cropScale ? Math.round(naturalWidth * cropScale) : undefined;
  const containerH = cropScale ? Math.round(naturalHeight * cropScale) : undefined;
  const boxW = (containerW ?? 0) * crop.width;
  const boxH = (containerH ?? 0) * crop.height;

  // Drag start handler for borders, corners and the move area
  function startDrag(event: ReactPointerEvent<HTMLElement>, mode: DragMode) {
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;

    event.preventDefault();
    event.stopPropagation();
    container.setPointerCapture(event.pointerId);
    setHeld(mode);

    dragRef.current = {
      mode,
      startX: event.clientX,
      startY: event.clientY,
      base: crop,
      containerWidth: rect.width,
      containerHeight: rect.height,
    };
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag) return;
    event.preventDefault();

    const dx = (event.clientX - drag.startX) / drag.containerWidth;
    const dy = (event.clientY - drag.startY) / drag.containerHeight;

    const next = calculateNextCrop(drag.base, drag.mode, dx, dy, normRatio, drag.containerWidth, drag.containerHeight);
    onChange(next);
  }

  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!dragRef.current) return;
    dragRef.current = null;
    setHeld(null);
    if (containerRef.current?.hasPointerCapture(event.pointerId)) {
      containerRef.current.releasePointerCapture(event.pointerId);
    }
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const step = event.shiftKey ? 0.05 : 0.01;
    let dx = 0;
    let dy = 0;
    if (event.key === "ArrowLeft") dx = -step;
    else if (event.key === "ArrowRight") dx = step;
    else if (event.key === "ArrowUp") dy = -step;
    else if (event.key === "ArrowDown") dy = step;
    else return;
    event.preventDefault();

    onChange({
      ...crop,
      x: clamp(crop.x + dx, 0, 1 - crop.width),
      y: clamp(crop.y + dy, 0, 1 - crop.height),
    });
  }

  // Safe percentage boundaries for CSS
  const leftPct = `${clamp(crop.x * 100, 0, 100)}%`;
  const topPct = `${clamp(crop.y * 100, 0, 100)}%`;
  const widthPct = `${clamp(crop.width * 100, 1, 100)}%`;
  const heightPct = `${clamp(crop.height * 100, 1, 100)}%`;
  const bottomPct = `${clamp((1 - (crop.y + crop.height)) * 100, 0, 100)}%`;
  const rightPct = `${clamp((1 - (crop.x + crop.width)) * 100, 0, 100)}%`;

  return (
    <div className={`relative flex h-full min-h-0 w-full select-none items-center justify-center ${className}`}>
      {/* The picture, at exactly the size it fits the stage */}
      <div
        ref={containerRef}
        style={{
          width: containerW ? `${containerW}px` : undefined,
          height: containerH ? `${containerH}px` : undefined,
          aspectRatio: !containerW && naturalWidth && naturalHeight ? `${naturalWidth} / ${naturalHeight}` : undefined,
          maxWidth: "100%",
          maxHeight: "100%",
        }}
        className="relative shrink-0 touch-none select-none"
        onPointerMove={onPointerMove}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
        onLostPointerCapture={endDrag}
      >
        <div className="vw-print">
          <span aria-hidden className="vw-mount" style={{ inset: -7 }} />
          <span aria-hidden className="fb-checker absolute inset-0 rounded-[2px]" />
          <img
            src={src}
            alt="Picture to crop"
            draggable={false}
            className="pointer-events-none absolute inset-0 block h-full w-full select-none rounded-[2px] object-fill"
          />
        </div>

        {/* Everything outside the crop, dimmed */}
        <div aria-hidden className="pointer-events-none absolute inset-0 z-10">
          <div className="ti-crop-shade inset-x-0 top-0" style={{ height: topPct }} />
          <div className="ti-crop-shade inset-x-0 bottom-0" style={{ height: bottomPct }} />
          <div className="ti-crop-shade left-0" style={{ top: topPct, height: heightPct, width: leftPct }} />
          <div className="ti-crop-shade right-0" style={{ top: topPct, height: heightPct, width: rightPct }} />
        </div>

        {/* The crop */}
        <div
          role="group"
          aria-label={`Crop box: ${pixels.width} by ${pixels.height} pixels. Arrow keys move it.`}
          tabIndex={0}
          onKeyDown={onKeyDown}
          data-held={held ?? undefined}
          className="ti-crop absolute z-20 select-none outline-none"
          style={{ left: leftPct, top: topPct, width: widthPct, height: heightPct }}
        >
          <span aria-hidden className="ti-crop-line pointer-events-none" />
          <span aria-hidden className="ti-thirds pointer-events-none" />

          <div
            className={`absolute inset-0 z-10 ${held === "move" ? "cursor-grabbing" : "cursor-grab"}`}
            onPointerDown={(event) => startDrag(event, "move")}
            title="Drag to move the crop"
          />

          {SIDES.map((side) => (
            <div
              key={side.mode}
              className={`absolute z-20 touch-none ${side.strip} ${side.cursor}`}
              title={side.label}
              onPointerDown={(event) => startDrag(event, side.mode)}
            />
          ))}
          {SIDES.map((side) => {
            const along = side.mode === "n" || side.mode === "s" ? boxW : boxH;
            // On a small crop the corners need the room.
            return along < 150 ? null : (
              <div
                key={side.mode}
                className={`ti-clay is-side ${side.at} ${side.cursor}`}
                data-held={held === side.mode || undefined}
                title={side.label}
                onPointerDown={(event) => startDrag(event, side.mode)}
              >
                <ClayGrip side={side.mode as "n" | "s" | "e" | "w"} />
              </div>
            );
          })}
          {CORNERS.map((corner) => (
            <div
              key={corner.mode}
              className={`ti-clay ${corner.at} ${corner.cursor}`}
              data-held={held === corner.mode || undefined}
              title={corner.label}
              onPointerDown={(event) => startDrag(event, corner.mode)}
            >
              <ClayCorner corner={corner.mode} />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/**
 * Calculates next crop coordinates during drag.
 * Fully supports both Free-form (drag any border/corner freely) and Fixed Ratio (1:1, 16:9, etc.).
 */
function calculateNextCrop(
  base: CropRect,
  mode: DragMode,
  dx: number,
  dy: number,
  normRatio: number | null,
  containerW: number,
  containerH: number,
): CropRect {
  // Move Entire Box
  if (mode === "move") {
    return {
      ...base,
      x: clamp(base.x + dx, 0, 1 - base.width),
      y: clamp(base.y + dy, 0, 1 - base.height),
    };
  }

  const minW = Math.max(0.03, 24 / containerW);
  const minH = Math.max(0.03, 24 / containerH);

  // -------------------------------------------------------------
  // 1. FREE-FORM DRAGGING (normRatio === null)
  // -------------------------------------------------------------
  if (!normRatio) {
    let left = base.x;
    let top = base.y;
    let right = base.x + base.width;
    let bottom = base.y + base.height;

    if (mode.includes("w")) left = clamp(base.x + dx, 0, right - minW);
    if (mode.includes("e")) right = clamp(base.x + base.width + dx, left + minW, 1);
    if (mode.includes("n")) top = clamp(base.y + dy, 0, bottom - minH);
    if (mode.includes("s")) bottom = clamp(base.y + base.height + dy, top + minH, 1);

    return {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    };
  }

  // -------------------------------------------------------------
  // 2. FIXED RATIO DRAGGING (normRatio !== null)
  // -------------------------------------------------------------
  // When an edge is dragged (n, s, e, w) in fixed ratio mode:
  if (mode === "e" || mode === "w") {
    const isW = mode === "w";
    const anchorX = isW ? base.x + base.width : base.x;
    const desiredW = isW ? base.width - dx : base.width + dx;
    const maxW = Math.min(isW ? anchorX : 1 - anchorX, normRatio);
    const newW = clamp(desiredW, Math.max(minW, minH * normRatio), maxW);
    const newH = newW / normRatio;
    const centerY = base.y + base.height / 2;
    const newY = clamp(centerY - newH / 2, 0, 1 - newH);
    const newX = isW ? anchorX - newW : anchorX;
    return { x: newX, y: newY, width: newW, height: newH };
  }

  if (mode === "n" || mode === "s") {
    const isN = mode === "n";
    const anchorY = isN ? base.y + base.height : base.y;
    const desiredH = isN ? base.height - dy : base.height + dy;
    const maxH = Math.min(isN ? anchorY : 1 - anchorY, 1 / normRatio);
    const newH = clamp(desiredH, Math.max(minH, minW / normRatio), maxH);
    const newW = newH * normRatio;
    const centerX = base.x + base.width / 2;
    const newX = clamp(centerX - newW / 2, 0, 1 - newW);
    const newY = isN ? anchorY - newH : anchorY;
    return { x: newX, y: newY, width: newW, height: newH };
  }

  // Corner Dragging in Fixed Ratio (nw, ne, sw, se)
  const isWest = mode.includes("w");
  const isNorth = mode.includes("n");
  const anchorX = isWest ? base.x + base.width : base.x;
  const anchorY = isNorth ? base.y + base.height : base.y;

  const desiredW = isWest ? base.width - dx : base.width + dx;
  const desiredFromH = (isNorth ? base.height - dy : base.height + dy) * normRatio;
  const chosenW = Math.max(desiredW, desiredFromH);

  const maxW = Math.min(
    isWest ? anchorX : 1 - anchorX,
    (isNorth ? anchorY : 1 - anchorY) * normRatio,
  );
  const effectiveMinW = Math.max(minW, minH * normRatio);
  const newWidth = clamp(chosenW, effectiveMinW, Math.max(effectiveMinW, maxW));
  const newHeight = newWidth / normRatio;

  const x = isWest ? anchorX - newWidth : anchorX;
  const y = isNorth ? anchorY - newHeight : anchorY;

  return {
    x: clamp(x, 0, 1 - newWidth),
    y: clamp(y, 0, 1 - newHeight),
    width: newWidth,
    height: newHeight,
  };
}
