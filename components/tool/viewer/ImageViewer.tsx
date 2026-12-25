"use client";

/**
 * The image viewing window used by every image tool: the picture lies on the stage like a print, with a checker behind
 * transparency, zoom and pan by mouse, trackpad, touch and keyboard, a before/after wipe with a knob that rolls along,
 * and a full-window mode.
 *
 * The result, the original and the wipe always share one rectangle on screen, so switching between them never moves the
 * picture.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { usePathname } from "next/navigation";
import { Grid2x2, ImageOff, Maximize, Minus, Plus, X } from "lucide-react";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";
import { DropOver } from "./DropOver";
import { PillTabs } from "./StageHead";
import "./viewer.css";

export type ViewSource = {
  src: string;
  width: number;
  height: number;
  /** Short name on the tag: "Original", "WebP". */
  label: string;
  /** After the name: usually the file size. */
  note?: string;
  alt?: string;
  /** How the picture sits in its own frame; only matters when their shapes differ. */
  objectFit?: "contain" | "cover" | "fill";
  /** Painted behind the picture instead of the checker. */
  backdrop?: string;
};

export type ViewMode = "after" | "before" | "compare";

/** Where the picture is on the stage, in pixels. */
export type PictureBox = { left: number; top: number; width: number; height: number; /** Screen pixels per picture pixel. */ scale: number };

const MIN_Z = 0.02;
const MAX_Z = 32;
/** Never blow a tiny image up past this just to fill the window. */
const MAX_FIT = 8;

/** Width of the mount around the picture. It lies outside the picture, so no pixel is covered or cut. */
const MOUNT = 7;
/** Half the knob, in pixels: how far it turns as it rolls. */
const KNOB = 29;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
/** Pulled past its edge, the picture gives less and less. */
const rubber = (past: number) => Math.sign(past) * (1 - 1 / ((Math.abs(past) * 0.55) / 90 + 1)) * 90;

type View = { z: number | null; x: number; y: number };
const FIT: View = { z: null, x: 0, y: 0 };

type Gesture = {
  kind: "pan" | "split" | "pinch";
  x: number;
  y: number;
  viewX: number;
  viewY: number;
  z: number;
  dist: number;
  /** The last few places of the pointer, for the speed it is let go with. */
  trail: { t: number; x: number; y: number }[];
};

/** Result / Original / Compare. The picked view slides. */
export function ViewTabs({
  mode,
  onChange,
  afterLabel = "Result",
  beforeLabel = "Original",
  className = "",
}: {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
  afterLabel?: string;
  beforeLabel?: string;
  /** "vw-pill" when it floats over the stage. */
  className?: string;
}) {
  return (
    <PillTabs
      label="Preview"
      value={mode}
      onChange={onChange}
      className={className}
      options={[
        { value: "after", label: afterLabel },
        { value: "before", label: beforeLabel },
        { value: "compare", label: "Compare" },
      ]}
    />
  );
}

/** True once `on` has lasted for `ms`, so work that is over in a blink never flashes a note. */
function useLasting(on: boolean, ms: number) {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!on) {
      setLasting(false);
      return;
    }
    const timer = window.setTimeout(() => setLasting(true), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on && lasting;
}

export function ImageViewer({
  before,
  after = null,
  mode = "after",
  onModeChange,
  busy = false,
  busyLabel,
  progress,
  dragging = false,
  dropLabel = "Drop to add",
  title,
  inDialog = false,
  className = "",
  topRoom = 0,
  lean = false,
  fitTo,
  attach,
  children,
}: {
  before: ViewSource;
  after?: ViewSource | null;
  mode?: ViewMode;
  /** Lets the full-window bar offer the same Result / Original / Compare tabs. */
  onModeChange?: (mode: ViewMode) => void;
  /** Sweeps a scan line over the picture. */
  busy?: boolean;
  busyLabel?: string;
  /** 0 to 1: a bar next to the busy label. */
  progress?: number;
  /** A file is being held over the stage. */
  dragging?: boolean;
  dropLabel?: string;
  /** Shown in the full-window bar. */
  title?: string;
  /** Already filling a dialog: no name note, no full-window key, and a plain wheel zooms. */
  inDialog?: boolean;
  className?: string;
  /** Pixels kept free above the picture, for the tool's own pills. */
  topRoom?: number;
  /** On a phone, keep only the full-window key and leave the bottom edge to the tool. */
  lean?: boolean;
  /** Show the picture as large as it is next to one of this size, and mark that size behind it. */
  fitTo?: { width: number; height: number };
  /** Things fastened to the picture, such as handles. */
  attach?: (box: PictureBox) => ReactNode;
  /** Extra overlay inside the viewport. */
  children?: ReactNode;
}) {
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [view, setView] = useState<View>(FIT);
  const [split, setSplit] = useState(0.5);
  const [checker, setChecker] = useState(true);
  const [full, setFull] = useState(false);
  const [grabbing, setGrabbing] = useState(false);
  const [wiping, setWiping] = useState(false);
  /** Pictures the browser cannot draw: a broken file, or HEIC before it is converted. */
  const [unreadable, setUnreadable] = useState<readonly string[]>([]);
  const help = useId();

  const portRef = useRef<HTMLDivElement | null>(null);

  const shownMode: ViewMode = after ? mode : "before";
  const reference = after ?? before;
  const current = shownMode === "before" ? before : reference;
  const blank = unreadable.includes(current.src);
  const markUnreadable = (src: string) => setUnreadable((list) => (list.includes(src) ? list : [...list, src]));
  const working = useLasting(busy, 260);
  const longJob = useLasting(busy, 520);

  useLayoutEffect(() => {
    const node = portRef.current;
    if (!node) return;
    const measure = () => setBox({ w: node.clientWidth, h: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const narrow = box.w > 0 && box.w < 520;
  const room = full || inDialog ? 0 : topRoom;
  const padX = narrow ? 14 + MOUNT : 44;
  // Room for the name above the picture, and for the knob and the zoom keys below it.
  const padTop = room + (inDialog ? 28 : 54);
  const padBottom = narrow ? (lean && !full ? 106 : 76) : 88;
  const midY = padTop + Math.max(0, box.h - padTop - padBottom) / 2;
  const span = { w: Math.max(reference.width, fitTo?.width ?? 0, 1), h: Math.max(reference.height, fitTo?.height ?? 0, 1) };
  const fit =
    box.w > 0 && box.h > 0
      ? clamp(Math.min((box.w - padX * 2) / span.w, (box.h - padTop - padBottom) / span.h), MIN_Z, MAX_FIT)
      : 0;
  const z = view.z ?? fit;
  const w = reference.width * z;
  const h = reference.height * z;
  const left = (box.w - w) / 2 + view.x;
  const top = midY - h / 2 + view.y;
  const zoomed = view.z !== null;
  /** Screen pixels per pixel of the picture that is actually showing. */
  const scale = w / Math.max(1, current.width);
  const pixelated = scale >= 2;

  const bound = useCallback(
    (next: View): View => {
      if (next.z === null) return FIT;
      const halfW = (reference.width * next.z) / 2;
      const halfH = (reference.height * next.z) / 2;
      const x = Math.max(0, halfW - box.w / 2 + 48);
      return {
        z: next.z,
        x: clamp(next.x, -x, x),
        y: clamp(next.y, Math.min(0, box.h - 48 - midY - halfH), Math.max(0, 48 - midY + halfH)),
      };
    },
    [box.h, box.w, midY, reference.height, reference.width],
  );

  // ---- Movement: keys and buttons glide, the wheel and the hand are followed at once ----
  const motion = useRef(0);
  const live = useRef({ view, fit });
  live.current = { view, fit };
  const stopGlide = () => cancelAnimationFrame(motion.current);
  useEffect(() => () => cancelAnimationFrame(motion.current), []);

  /** Go to `to` in one soft movement. The point it zooms about stays where it is. */
  const glide = useCallback((to: View, ms = 420) => {
    cancelAnimationFrame(motion.current);
    const from = live.current.view;
    const z1 = from.z ?? live.current.fit;
    const z2 = to.z ?? live.current.fit;
    if (!z1 || calm()) {
      setView(to);
      return;
    }
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      if (t >= 1) {
        setView(to);
        return;
      }
      const eased = 1 - (1 - t) ** 4;
      const zt = z1 * (z2 / z1) ** eased;
      const s = Math.abs(z2 - z1) < 1e-6 ? eased : (zt - z1) / (z2 - z1);
      setView({ z: zt, x: from.x + (to.x - from.x) * s, y: from.y + (to.y - from.y) * s });
      motion.current = requestAnimationFrame(step);
    };
    motion.current = requestAnimationFrame(step);
  }, []);

  // A different picture starts from fit; a new render of the same one keeps its place.
  useEffect(() => {
    cancelAnimationFrame(motion.current);
    setView(FIT);
  }, [before.src]);

  /** The view at zoom `next` that keeps the point (px, py), in viewport pixels, where it is. */
  const viewAt = useCallback(
    (from: View, next: number, px?: number, py?: number): View => {
      const z1 = from.z ?? fit;
      const z2 = clamp(next, MIN_Z, MAX_Z);
      if (!z1) return from;
      const cx = (px ?? box.w / 2) - box.w / 2;
      const cy = (py ?? midY) - midY;
      const k = z2 / z1;
      return bound({ z: z2, x: cx - (cx - from.x) * k, y: cy - (cy - from.y) * k });
    },
    [bound, box.w, fit, midY],
  );
  const zoomTo = (next: number, px?: number, py?: number) => glide(viewAt(view, next, px, py));

  const actual = current.width / Math.max(1, reference.width);

  // Ctrl + wheel (and trackpad pinch) zooms. A plain wheel keeps scrolling the
  // page, except in the full window, where there is nothing else to scroll.
  const wheelState = useRef({ z, full: full || inDialog, viewAt });
  wheelState.current = { z, full: full || inDialog, viewAt };
  useEffect(() => {
    const node = portRef.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      const state = wheelState.current;
      if (!event.ctrlKey && !event.metaKey && !state.full) return;
      event.preventDefault();
      cancelAnimationFrame(motion.current);
      const rect = node.getBoundingClientRect();
      const step = Math.exp(-clamp(event.deltaY, -120, 120) * (event.ctrlKey ? 0.0075 : 0.0032));
      setView((from) => state.viewAt(from, state.z * step, event.clientX - rect.left, event.clientY - rect.top));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  // ---- The wipe: the first result of a picture slides in from the right ----
  const wipe = useRef(0);
  const wiped = useRef("");
  const afterSrc = after?.src;
  useEffect(() => {
    if (!afterSrc || shownMode !== "compare" || wiped.current === before.src) return;
    wiped.current = before.src;
    if (calm()) return;
    const start = performance.now();
    const step = (now: number) => {
      const t = Math.min(1, (now - start - 260) / 900);
      if (t > 0) setSplit(1 - 0.5 * (1 - (1 - t) ** 4));
      if (t < 1) wipe.current = requestAnimationFrame(step);
    };
    setSplit(1);
    wipe.current = requestAnimationFrame(step);
  }, [afterSrc, before.src, shownMode]);
  useEffect(() => () => cancelAnimationFrame(wipe.current), []);

  // ---- Pointer: pan, pinch and the wipe --------------------------------------
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<Gesture | null>(null);

  const visLeft = Math.max(0, left);
  const visRight = Math.min(box.w, left + w);
  const visTop = Math.max(0, top);
  const visBottom = Math.min(box.h, top + h);
  const splitX = visLeft + (visRight - visLeft) * split;

  function local(event: ReactPointerEvent) {
    const rect = portRef.current!.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top };
  }

  function moveSplit(x: number) {
    cancelAnimationFrame(wipe.current);
    const span = visRight - visLeft;
    if (span > 0) setSplit(clamp((x - visLeft) / span, 0, 1));
  }

  function onPointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    stopGlide();
    const point = local(event);
    pointers.current.set(event.pointerId, point);

    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()];
      gesture.current = {
        kind: "pinch",
        x: (a.x + b.x) / 2,
        y: (a.y + b.y) / 2,
        viewX: view.x,
        viewY: view.y,
        z,
        dist: Math.hypot(a.x - b.x, a.y - b.y),
        trail: [],
      };
      portRef.current?.setPointerCapture(event.pointerId);
      return;
    }

    const base = { x: point.x, y: point.y, viewX: view.x, viewY: view.y, z, dist: 0, trail: [] };
    const onHandle = (event.target as HTMLElement).closest("[data-split-handle]");
    if (shownMode === "compare" && (onHandle || !zoomed)) {
      gesture.current = { kind: "split", ...base };
      setWiping(true);
      moveSplit(point.x);
    } else if (zoomed) {
      gesture.current = { kind: "pan", ...base };
      setGrabbing(true);
    } else {
      return;
    }
    portRef.current?.setPointerCapture(event.pointerId);
  }

  function onPointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const point = local(event);
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, point);
    const active = gesture.current;
    if (!active) return;

    if (active.kind === "split") {
      moveSplit(point.x);
    } else if (active.kind === "pan") {
      const free = { z: active.z, x: active.viewX + point.x - active.x, y: active.viewY + point.y - active.y };
      const held = bound(free);
      active.trail = [...active.trail.slice(-5), { t: event.timeStamp, x: free.x, y: free.y }];
      setView({ z: active.z, x: held.x + rubber(free.x - held.x), y: held.y + rubber(free.y - held.y) });
    } else if (pointers.current.size >= 2) {
      const [a, b] = [...pointers.current.values()];
      const dist = Math.hypot(a.x - b.x, a.y - b.y);
      const z2 = clamp(active.z * (dist / Math.max(1, active.dist)), MIN_Z, MAX_Z);
      const k = z2 / active.z;
      const cx = active.x - box.w / 2;
      const cy = active.y - midY;
      const mx = (a.x + b.x) / 2 - active.x;
      const my = (a.y + b.y) / 2 - active.y;
      setView(
        z2 <= fit
          ? FIT
          : bound({ z: z2, x: cx - (cx - active.viewX) * k + mx, y: cy - (cy - active.viewY) * k + my }),
      );
    }
  }

  function onPointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    pointers.current.delete(event.pointerId);
    const active = gesture.current;
    gesture.current = null;
    setGrabbing(false);
    setWiping(false);
    if (active?.kind !== "pan") return;
    // Let go in motion, the picture glides on a little; pulled past its edge, it comes back.
    const [first, last] = [active.trail[0], active.trail[active.trail.length - 1]];
    const time = first && last ? last.t - first.t : 0;
    const moving = time > 8 && event.timeStamp - last.t < 60;
    const carry = (from: number, to: number) => (moving ? ((to - from) / time) * 130 : 0);
    if (last) glide(bound({ z: active.z, x: last.x + carry(first.x, last.x), y: last.y + carry(first.y, last.y) }), 520);
  }

  function onDoubleClick(event: ReactMouseEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest("button,[data-split-handle]")) return;
    if (zoomed) {
      glide(FIT);
      return;
    }
    const rect = portRef.current!.getBoundingClientRect();
    const target = actual > fit * 1.05 ? actual : fit * 2;
    zoomTo(target, event.clientX - rect.left, event.clientY - rect.top);
  }

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.target !== event.currentTarget || event.ctrlKey || event.metaKey || event.altKey) return;
    const pan = (dx: number, dy: number) => {
      stopGlide();
      setView((from) => (from.z === null ? from : bound({ z: from.z, x: from.x + dx, y: from.y + dy })));
    };
    switch (event.key) {
      case "+":
      case "=":
        zoomTo(z * 1.25);
        break;
      case "-":
      case "_":
        zoomTo(z / 1.25);
        break;
      case "0":
        glide(FIT);
        break;
      case "1":
        zoomTo(actual);
        break;
      case "ArrowLeft":
        if (!zoomed) return;
        pan(60, 0);
        break;
      case "ArrowRight":
        if (!zoomed) return;
        pan(-60, 0);
        break;
      case "ArrowUp":
        if (!zoomed) return;
        pan(0, 60);
        break;
      case "ArrowDown":
        if (!zoomed) return;
        pan(0, -60);
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  // ---- Full window ------------------------------------------------------------
  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setFull(false);
      }
    };
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    window.addEventListener("keydown", onKey, true);
    portRef.current?.focus({ preventScroll: true });
    return () => {
      document.documentElement.style.overflow = overflow;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [full]);

  const clip = w > 0 ? clamp((splitX - left) / w, 0, 1) * 100 : 50;
  const percent = Math.round(scale * 100);
  const backing = checker ? "fb-checker" : "bg-raised";
  const nameTop = Math.max(room + 10, visTop - MOUNT - 38);
  const handleTop = nameTop;
  const knobY = Math.min(visBottom + 4, box.h - (narrow ? 84 : 96));
  /** Closer to the edge than this, a side's name no longer fits on its side of the line. */
  const flagRoom = narrow ? 84 : 140;
  /** On a phone's stage only the full-window key is left; everything else is in there. */
  const few = lean && narrow && !full && !inDialog;

  return (
    <div
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${
        full ? "fixed inset-0 z-[80] bg-tint" : "relative max-lg:min-h-[max(380px,56svh)]"
      } ${className}`}
      role={full ? "dialog" : undefined}
      aria-modal={full || undefined}
      aria-label={full ? "Image viewer" : undefined}
    >
      {full ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 pt-3 sm:px-4 sm:pt-4">
          <p className="app-h3 min-w-0 flex-1 truncate px-2">{title ?? current.label}</p>
          {after && onModeChange ? (
            <ViewTabs mode={mode} onChange={onModeChange} afterLabel={after.label} beforeLabel={before.label} className="vw-pill max-sm:order-last" />
          ) : null}
          <span className="vw-pill flex p-1">
            <ZoomKey label="Close full window" onClick={() => setFull(false)} slot="viewer-close">
              <X size={18} aria-hidden />
            </ZoomKey>
          </span>
        </div>
      ) : null}

      <div
        ref={portRef}
        tabIndex={0}
        role="group"
        aria-label={`Image viewer, ${current.alt ?? current.label}`}
        aria-describedby={help}
        data-slot="image-viewer"
        data-wiping={wiping || undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onDoubleClick={onDoubleClick}
        onKeyDown={onKeyDown}
        className="vw-port relative min-h-0 min-w-0 flex-1 select-none overflow-hidden outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink"
        style={{
          touchAction: zoomed ? "none" : "pan-y",
          cursor: zoomed ? (grabbing ? "grabbing" : "grab") : shownMode === "compare" ? "ew-resize" : "default",
        }}
      >
        <p id={help} className="sr-only">
          Plus and minus zoom, zero fits, one shows actual size, arrow keys move a zoomed image.
        </p>

        {fitTo && box.w > 0 && !blank ? (
          <span
            aria-hidden
            className="vw-ghost"
            style={{
              left: (box.w - fitTo.width * z) / 2 + view.x,
              top: midY - (fitTo.height * z) / 2 + view.y,
              width: fitTo.width * z,
              height: fitTo.height * z,
            }}
          />
        ) : null}

        {box.w > 0 && !blank ? (
          <div
            className="absolute left-0 top-0"
            style={{ width: w, height: h, transform: `translate(${left}px, ${top}px)` }}
          >
            <div key={before.src} className="vw-print">
              <span aria-hidden className="vw-mount" style={{ inset: -MOUNT }} />
              <span aria-hidden className={`absolute inset-0 rounded-[2px] ${backing}`} />
              {(shownMode !== "after" || !after) && !unreadable.includes(before.src) ? (
                <img
                  src={before.src}
                  alt={before.alt ?? before.label}
                  onError={() => markUnreadable(before.src)}
                  draggable={false}
                  className="absolute inset-0 h-full w-full max-w-none rounded-[2px]"
                  style={{
                    imageRendering: pixelated ? "pixelated" : "auto",
                    objectFit: before.objectFit ?? "contain",
                    background: before.backdrop,
                  }}
                />
              ) : null}
              {after && shownMode !== "before" ? (
                <img
                  src={after.src}
                  alt={after.alt ?? after.label}
                  onError={() => markUnreadable(after.src)}
                  draggable={false}
                  className={`absolute inset-0 h-full w-full max-w-none rounded-[2px] ${shownMode === "compare" ? backing : ""}`}
                  style={{
                    imageRendering: pixelated ? "pixelated" : "auto",
                    objectFit: after.objectFit ?? "contain",
                    background: after.backdrop,
                    clipPath: shownMode === "compare" ? `inset(0 0 0 ${clip}%)` : undefined,
                  }}
                />
              ) : null}
              {working ? (
                <span aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
                  <span className="fb-scanline absolute inset-x-0 top-0 h-full" />
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        {box.w > 0 && !blank ? attach?.({ left, top, width: w, height: h, scale: z }) : null}

        {blank ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-[15px] text-muted">
            <ImageOff size={26} strokeWidth={1.6} aria-hidden />
            {busy ? "Opening the picture…" : "No preview for this file"}
          </div>
        ) : null}

        {/* The wipe: a line from the two names down to the knob, which rolls along under the picture. */}
        {after && shownMode === "compare" && box.w > 0 && !blank ? (
          <div
            data-split-handle
            role="slider"
            tabIndex={0}
            aria-label={`Compare ${before.label} with ${after.label}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(split * 100)}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 0.1 : 0.02;
              if (event.key === "ArrowLeft") setSplit((value) => clamp(value - step, 0, 1));
              else if (event.key === "ArrowRight") setSplit((value) => clamp(value + step, 0, 1));
              else if (event.key === "Home") setSplit(0);
              else if (event.key === "End") setSplit(1);
              else return;
              event.preventDefault();
            }}
            className="vw-handle"
            style={{ left: splitX, top: handleTop, height: Math.max(0, knobY - handleTop) }}
          >
            <span className="vw-flag" data-away={splitX < flagRoom || undefined}>
              {before.label}
              {before.note && !narrow ? <span>{before.note}</span> : null}
            </span>
            <span className="vw-flag" data-away={box.w - splitX < flagRoom || undefined}>
              {after.label}
              {after.note && !narrow ? <span>{after.note}</span> : null}
            </span>
            <i aria-hidden className="vw-line" />
            <span aria-hidden className="vw-knob">
              <i style={{ transform: `rotate(${(splitX - box.w / 2) / KNOB}rad)` }} />
            </span>
          </div>
        ) : inDialog || blank || box.w === 0 || !current.label ? null : (
          <span className="vw-tag vw-pill px-3.5" style={{ left: Math.max(12, left - MOUNT), top: nameTop }}>
            <span className="truncate">{current.label}</span>
            {current.note ? <span className="shrink-0">{current.note}</span> : null}
          </span>
        )}

        {working ? (
          <span className="sr-only" role="status">
            {busyLabel ?? "Working"}
          </span>
        ) : null}
        {longJob ? (
          <BusyPill label={busyLabel ?? "Working"} progress={progress} />
        ) : null}

        {/* Zoom */}
        <div
          role="group"
          aria-label="Zoom"
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
          className={`vw-pill absolute bottom-3 right-3 z-[3] cursor-default items-center gap-0.5 p-1 sm:bottom-4 sm:right-4 ${blank ? "hidden" : "flex"}`}
        >
          {few ? null : (
            <>
              <ZoomKey label="Zoom out" onClick={() => zoomTo(z / 1.25)} className={narrow ? "!hidden" : ""}>
                <Minus size={17} strokeWidth={1.9} aria-hidden />
              </ZoomKey>
              <button
                type="button"
                onClick={() => zoomTo(actual)}
                title="Show actual pixels"
                aria-label={`Zoom ${percent}%. Show actual pixels`}
                className="vw-key fb-num !min-w-[54px] !text-ink"
              >
                {percent}%
              </button>
              <ZoomKey label="Zoom in" onClick={() => zoomTo(z * 1.25)} className={narrow ? "!hidden" : ""}>
                <Plus size={17} strokeWidth={1.9} aria-hidden />
              </ZoomKey>
              <button type="button" onClick={() => glide(FIT)} aria-pressed={!zoomed} className={`vw-key px-3.5 ${zoomed ? "" : "is-on"}`}>
                Fit
              </button>
              <ZoomKey
                label={checker ? "Hide transparency grid" : "Show transparency grid"}
                onClick={() => setChecker((value) => !value)}
                pressed={checker}
              >
                <Grid2x2 size={17} strokeWidth={1.8} aria-hidden />
              </ZoomKey>
            </>
          )}
          {inDialog || full ? null : (
            <ZoomKey label="Open full window" onClick={() => setFull(true)} slot="viewer-open">
              <Maximize size={17} strokeWidth={1.8} aria-hidden />
            </ZoomKey>
          )}
        </div>

        {children}

        {dragging ? <DropOver label={dropLabel} /> : null}
      </div>
    </div>
  );
}

/** A job that takes a moment: the tool's object at work beside the words, with a bar where the real progress is known. */
export function BusyPill({ label, progress }: { label: string; progress?: number }) {
  const pathname = usePathname();
  return (
    <div data-room={roomOf(pathname)} data-clay-area aria-hidden className="vw-busy">
      <span className="vw-object">
        <Clay name={pathname} job={progress ?? 0.5} lively />
      </span>
      <span className="fb-num">{label}</span>
      {typeof progress === "number" ? (
        <span className="vw-bar">
          <span style={{ width: `${clamp(progress, 0.04, 1) * 100}%` }} />
        </span>
      ) : null}
    </div>
  );
}

function ZoomKey({
  children,
  label,
  onClick,
  pressed,
  className = "",
  slot,
}: {
  children: ReactNode;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  className?: string;
  slot?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      title={label}
      data-slot={slot}
      className={`vw-key ${pressed === false ? "is-off" : pressed ? "!text-ink" : ""} ${className}`}
    >
      {children}
    </button>
  );
}
