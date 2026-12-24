"use client";

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { rememberTool } from "@/components/dashboard/recent";
import { sweepHeldFiles } from "@/lib/held-file";
import { CommandMenu } from "./CommandMenu";
import { PointerLight } from "./PointerLight";
import { Sidebar } from "./Sidebar";
import { SIDE_FOLD, SIDE_MAX, SIDE_MIN, SIDE_UNFOLD } from "./sizes";
import { Topbar } from "./Topbar";

const RAIL = 64;
const SIDE_DEFAULT = 256;

function remember(key: string, value: string) {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the choice then lasts for this visit.
  }
}

/** The app's frame: sidebar on the left, a slim top bar, the page under it. */
export function WorkbenchShell({ children }: { children: ReactNode }) {
  const [navOpen, setNavOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [width, setWidth] = useState(SIDE_DEFAULT);
  const [dragging, setDragging] = useState(false);
  /** True while a drag folds or opens the sidebar, so that jump is animated and the rest of the drag is not. */
  const [snapping, setSnapping] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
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
  useEffect(() => {
    try {
      if (window.localStorage.getItem("frebies:sidebar") === "collapsed") setCollapsed(true);
      const saved = Number(window.localStorage.getItem("frebies:sidebar-width"));
      if (saved >= SIDE_MIN && saved <= SIDE_MAX) setWidth(saved);
    } catch {
      // The open sidebar is a fine default.
    }
  }, []);

  const toggleSidebar = useCallback(() => {
    setCollapsed((current) => {
      remember("frebies:sidebar", current ? "expanded" : "collapsed");
      return !current;
    });
  }, []);

  const resize = useCallback((next: number) => {
    const clamped = Math.round(Math.min(SIDE_MAX, Math.max(SIDE_MIN, next)));
    setWidth(clamped);
    remember("frebies:sidebar-width", String(clamped));
  }, []);

  const fold = useCallback((next: boolean) => {
    setCollapsed(next);
    remember("frebies:sidebar", next ? "collapsed" : "expanded");
  }, []);

  // The drag reads the latest state from here: its listeners live as long as the drag does.
  const folded = useRef(collapsed);
  folded.current = collapsed;

  /** The sidebar's edge follows the cursor to `x`; pulled far enough left it folds, pulled back it opens. */
  const dragTo = useCallback(
    (x: number) => {
      const next = folded.current ? x < SIDE_UNFOLD : x < SIDE_FOLD;
      if (next !== folded.current) {
        folded.current = next;
        fold(next);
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

  const still = dragging && !snapping;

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

  return (
    <div
      className="min-h-dvh bg-canvas text-ink"
      style={{ "--fb-side": `${collapsed ? RAIL : width}px` } as CSSProperties}
    >
      <Sidebar
        open={navOpen}
        collapsed={collapsed}
        width={width}
        still={still}
        onDragging={setDragging}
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
        <main>{children}</main>
      </div>

      <PointerLight />
      <CommandMenu open={searchOpen} onClose={() => setSearchOpen(false)} />
    </div>
  );
}
