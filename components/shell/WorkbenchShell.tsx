"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { rememberTool } from "@/components/dashboard/recent";
import { sweepHeldFiles } from "@/lib/held-file";
import { CommandMenu } from "./CommandMenu";
import { PointerLight } from "./PointerLight";
import { Sidebar } from "./Sidebar";
import { SIDE_STATE, SIDE_WIDTH, remember, useBeforePaint } from "./panels";
import { SIDE_FOLD, SIDE_MAX, SIDE_MIN, SIDE_RAIL, SIDE_UNFOLD } from "./sizes";
import { Topbar } from "./Topbar";

const SIDE_DEFAULT = 256;

/** The app's frame: sidebar on the left, a slim top bar, the page under it. */
export function WorkbenchShell({ children }: { children: ReactNode }) {
  const [navOpen, setNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = useState(SIDE_DEFAULT);
  /** The saved size is known. Until then <html> has it (./panels.ts), so the page never shows another one first. */
  const [ready, setReady] = useState(false);
  /** That size has been painted, so changes from here on may be animated. */
  const [settled, setSettled] = useState(false);
  const [dragging, setDragging] = useState(false);
  /** True while a drag folds or opens the sidebar, so that jump is animated and the rest of the drag is not. */
  const [snapping, setSnapping] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    setNavOpen(false);
    setSearchOpen(false);
    rememberTool(pathname);
  }, [pathname]);

  useEffect(() => {
    const query = window.matchMedia("(min-width: 1024px)");
    const onChange = () => {
      if (query.matches) setNavOpen(false);
    };
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const node = contentRef.current;
    if (node) (node as HTMLElement & { inert: boolean }).inert = navOpen;
    if (!navOpen) return;

    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setNavOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [navOpen]);

  // Files left at the sign-in gate are gone after an hour.
  useEffect(() => {
    void sweepHeldFiles();
  }, []);

  // The sidebar comes back the way it was left.
  useBeforePaint(() => {
    try {
      if (window.localStorage.getItem(SIDE_STATE) === "collapsed") setCollapsed(true);
      const saved = Number(window.localStorage.getItem(SIDE_WIDTH));
      if (saved >= SIDE_MIN && saved <= SIDE_MAX) setWidth(saved);
    } catch {
      // The open sidebar is a fine default.
    }
    setReady(true);
    const frame = window.setTimeout(() => setSettled(true), 60);
    return () => window.clearTimeout(frame);
  }, []);

  const toggleSidebar = useCallback(() => {
    setCollapsed((current) => {
      remember(SIDE_STATE, current ? "expanded" : "collapsed");
      return !current;
    });
  }, []);

  const resize = useCallback((next: number) => {
    const clamped = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, next)));
    setWidth(clamped);
    remember(SIDE_WIDTH, String(clamped));
  }, []);

  const fold = useCallback((next: boolean) => {
    setCollapsed(next);
    remember(SIDE_STATE, next ? "collapsed" : "expanded");
  }, []);

  // The drag reads the latest state from here: its listeners live as long as the drag does.
  const folded = useRef(collapsed);
  /** The width a drag started from: a sidebar folded by dragging opens to it again. */
  const before = useRef(width);
  folded.current = collapsed;

  /** The sidebar's edge follows the cursor to `x`; pulled far enough left it folds, pulled back it opens. */
  const dragTo = useCallback(
    (x: number) => {
      const next = folded.current ? x < SIDE_UNFOLD : x < SIDE_FOLD;
      if (next !== folded.current) {
        folded.current = next;
        fold(next);
        if (next) resize(before.current);
        setSnapping(true);
      }
      if (!next) resize(x);
    },
    [fold, resize],
  );

  useEffect(() => {
    if (!snapping) return;
    const timer = window.setTimeout(() => setSnapping(false), 220);
    return () => window.clearTimeout(timer);
  }, [snapping, collapsed]);

  const still = !settled || (dragging && !snapping);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const command = event.metaKey || event.ctrlKey;
      if (command && event.key.toLowerCase() === "b") {
        event.preventDefault();
        toggleSidebar();
        return;
      }
      if (command && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setSearchOpen(true);
        return;
      }
      const target = event.target as HTMLElement | null;
      if (event.key === "/" && !command && !target?.closest("input, textarea, select, [contenteditable]")) {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [toggleSidebar]);

  /** From the first key of the page straight past the menu. The page can take the focus only for this moment. */
  const skipMenu = () => {
    const main = mainRef.current;
    if (!main) return;
    main.tabIndex = -1;
    main.addEventListener("blur", () => main.removeAttribute("tabindex"), { once: true });
    main.focus({ preventScroll: true });
  };

  return (
    <div
      className="min-h-dvh bg-canvas text-ink"
      style={ready ? ({ "--fb-side": `${collapsed ? SIDE_RAIL : width}px` } as CSSProperties) : undefined}
    >
      <button
        type="button"
        onClick={skipMenu}
        className="sr-only focus-visible:not-sr-only focus-visible:!fixed focus-visible:left-3 focus-visible:top-2 focus-visible:z-[90] focus-visible:!h-11 focus-visible:rounded-full focus-visible:bg-ink focus-visible:!px-5 focus-visible:text-[15px] focus-visible:font-medium focus-visible:text-on-ink"
      >
        Skip the menu
      </button>
      <Sidebar
        open={navOpen}
        ready={ready}
        collapsed={collapsed}
        width={width}
        still={still}
        onDragging={(on) => {
          if (on) before.current = width;
          setDragging(on);
        }}
        onDrag={dragTo}
        onResize={resize}
        onFold={fold}
        onResetWidth={() => {
          fold(false);
          resize(SIDE_DEFAULT);
        }}
        onClose={() => setNavOpen(false)}
      />
      <Topbar
        navOpen={navOpen}
        collapsed={collapsed}
        onToggleSidebar={toggleSidebar}
        onOpenNav={() => setNavOpen(true)}
        onSearch={() => setSearchOpen(true)}
        still={still}
      />

      <div
        ref={contentRef}
        aria-hidden={navOpen || undefined}
        className={`pt-[var(--fb-bar)] lg:pl-[var(--fb-side)] ${
          dragging ? "select-none" : ""
        } ${still ? "" : "transition-[padding] duration-200 motion-reduce:transition-none"}`}
      >
        <main ref={mainRef} className="outline-none">
          {children}
        </main>
      </div>

      <PointerLight />
      <CommandMenu open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
