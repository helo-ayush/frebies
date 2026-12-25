"use client";

import { useRef, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { PanelRightOpen } from "lucide-react";
import { roomOf } from "@/components/clay/rooms";
import { dragRail, fitRail, foldRail, resetRail, resizeRail, useRail } from "@/components/shell/panels";
import { RAIL_MAX, RAIL_MIN } from "@/components/shell/sizes";
import { ActionDock } from "@/components/tool/kit";

/**
 * Settings rail for tool studios. By default it fills a fixed-height studio and
 * scrolls on its own. With `sticky` its content pins below the top bar instead,
 * for studios that grow with their content.
 *
 * `action` is the primary action: pinned above the settings on desktop and
 * docked to the bottom of the screen on phones, so it is always in reach.
 * `footer` pins secondary output actions below the settings.
 *
 * On desktop its left edge can be dragged; pushed far right the rail folds to a
 * strip that opens it again. The controls stay mounted while folded, so nothing
 * that was set or is running is lost.
 */
export function StudioRail({
  children,
  label = "Tool settings",
  className = "",
  sticky = false,
  action,
  footer,
  pinActionOnMobile = true,
}: {
  children: ReactNode;
  label?: string;
  className?: string;
  sticky?: boolean;
  action?: ReactNode;
  footer?: ReactNode;
  pinActionOnMobile?: boolean;
}) {
  const asideRef = useRef<HTMLElement>(null);
  // What is picked in the rail wears the colour of the tool's room.
  const room = roomOf(usePathname());
  const { folded, width: saved } = useRail();
  /** The last press on the strip was a drag, so its click must not open the rail again. */
  const dragged = useRef(false);

  const space = () => asideRef.current?.parentElement?.clientWidth ?? window.innerWidth;
  /** The width it has or is moving to. */
  const width = () => (saved === null ? asideRef.current?.offsetWidth ?? RAIL_MIN : fitRail(saved, space()));

  function startDrag(event: ReactPointerEvent<HTMLElement>) {
    if (event.button !== 0) return;
    const node = event.currentTarget;
    const root = document.documentElement;
    const from = event.clientX;
    // The cursor keeps its distance to the edge, so the edge doesn't jump on the first move.
    const grip = from - (asideRef.current?.getBoundingClientRect().left ?? from);
    const right = asideRef.current?.getBoundingClientRect().right ?? window.innerWidth;
    const before = saved;
    let timer = 0;
    dragged.current = false;
    node.setPointerCapture(event.pointerId);
    const move = (next: PointerEvent) => {
      if (!dragged.current) {
        if (Math.abs(next.clientX - from) < 4) return;
        dragged.current = true;
        root.setAttribute("data-rail-drag", "");
      }
      const jumped = dragRail(right - next.clientX + grip, space(), before);
      if (!jumped) return;
      // Folding and opening are animated; the rest of the drag follows the cursor.
      root.setAttribute("data-rail-drag", "snap");
      window.clearTimeout(timer);
      timer = window.setTimeout(() => root.hasAttribute("data-rail-drag") && root.setAttribute("data-rail-drag", ""), 220);
    };
    const stop = () => {
      window.clearTimeout(timer);
      root.removeAttribute("data-rail-drag");
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", stop);
      node.removeEventListener("pointercancel", stop);
    };
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", stop);
    node.addEventListener("pointercancel", stop);
  }

  return (
    <aside
      ref={asideRef}
      aria-label={label}
      data-room={room}
      className={`relative flex min-h-0 min-w-0 flex-col bg-canvas ${
        sticky ? "" : "lg:h-full"
      } ${className}`}
    >
      <div
        className={`rail-body flex min-h-0 flex-col ${
          sticky ? "lg:sticky lg:top-[var(--fb-bar)] lg:max-h-[calc(100dvh-var(--fb-bar))]" : "flex-1"
        }`}
      >
        {action ? <ActionDock pinned={pinActionOnMobile}>{action}</ActionDock> : null}
        <div
          tabIndex={0}
          className="studio-rail min-h-0 flex-1 px-4 pb-6 pt-4 outline-none sm:px-5 lg:overflow-y-auto lg:focus-visible:ring-2 lg:focus-visible:ring-inset lg:focus-visible:ring-accent"
        >
          {children}
        </div>
        {footer ? <div className="shrink-0 bg-canvas px-4 py-4 sm:px-5">{footer}</div> : null}
      </div>

      <button
        type="button"
        aria-expanded={false}
        onPointerDown={startDrag}
        onClick={() => {
          if (!dragged.current) foldRail(false);
          dragged.current = false;
        }}
        className="rail-strip group absolute inset-0 cursor-pointer touch-none text-muted transition-colors hover:bg-hover hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
      >
        <span className="sticky top-[var(--fb-bar)] flex flex-col items-center gap-3 pt-5">
          <PanelRightOpen size={18} strokeWidth={1.9} aria-hidden className="transition-transform duration-200 group-hover:-translate-x-0.5 motion-reduce:transition-none" />
          <span className="whitespace-nowrap text-[13px] font-semibold [writing-mode:vertical-rl]">Expand to view controls</span>
        </span>
      </button>

      <RailEdge folded={folded} saved={saved} width={width} space={space} onStart={startDrag} />
    </aside>
  );
}

/** The rail's edge: drag it (far right folds the rail, back opens it), use the arrow keys, or double-click for the usual width. */
function RailEdge({
  folded,
  saved,
  width,
  space,
  onStart,
}: {
  folded: boolean;
  saved: number | null;
  width: () => number;
  space: () => number;
  onStart: (event: ReactPointerEvent<HTMLElement>) => void;
}) {
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Controls width"
      aria-valuemin={0}
      aria-valuemax={RAIL_MAX}
      aria-valuenow={folded ? 0 : saved ?? RAIL_MIN}
      aria-valuetext={folded ? "Folded" : saved ? `${saved} pixels` : "Usual width"}
      title={folded ? "Drag left to open" : undefined}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        onStart(event);
      }}
      onDoubleClick={resetRail}
      onKeyDown={(event) => {
        if (event.key === "ArrowRight" && !folded) {
          if (width() <= RAIL_MIN) foldRail(true);
          else resizeRail(width() - 12, space());
        } else if (event.key === "ArrowLeft") {
          if (folded) foldRail(false);
          else resizeRail(width() + 12, space());
        } else return;
        event.preventDefault();
      }}
      className="group absolute inset-y-0 -left-[6px] z-10 hidden w-[10px] cursor-col-resize touch-none outline-none lg:block"
    >
      <span className="absolute inset-y-0 left-[4px] w-[2px] bg-transparent transition-colors group-hover:bg-line-strong group-focus-visible:bg-ink group-active:bg-ink" />
    </div>
  );
}
