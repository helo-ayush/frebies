"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, Coins, LayoutGrid, X } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { LogoMark } from "@/components/brand/Wordmark";
import { roomOf } from "@/components/clay/rooms";
import { AppIcon } from "@/components/icons/AppIcon";
import { seamLabel } from "@/components/ui/Seam";
import { categories, toolsForCategory, type CategorySlug, type Tool } from "@/lib/registry/tools";
import { CreditMeter } from "./CreditMeter";
import { useAuthSuffix } from "./Topbar";
import { SIDE_GROUPS as STORE, SIDE_SCROLL, SIDE_SCROLL_SCRIPT, useBeforePaint } from "./panels";
import { SIDE_MAX, SIDE_MIN } from "./sizes";

type Folded = Partial<Record<CategorySlug, boolean>>;

/** Groups start open; the ones folded by hand stay folded between visits, except the one you are in. */
function useGroups(current: CategorySlug | null) {
  const [folded, setFolded] = useState<Folded>({});

  useBeforePaint(() => {
    try {
      const saved = window.localStorage.getItem(STORE);
      if (saved) setFolded(JSON.parse(saved) as Folded);
    } catch {
      // Storage can be blocked; open groups are fine.
    }
  }, []);

  useBeforePaint(() => {
    if (current) setFolded((now) => (now[current] ? { ...now, [current]: false } : now));
  }, [current]);

  const toggle = useCallback((slug: CategorySlug) => {
    setFolded((now) => {
      const next = { ...now, [slug]: !now[slug] };
      try {
        window.localStorage.setItem(STORE, JSON.stringify(next));
      } catch {
        // Ignore blocked storage.
      }
      return next;
    });
  }, []);

  return { isOpen: (slug: CategorySlug) => !folded[slug], toggle };
}

/** Up and down move between the rows, Home and End jump to the ends. */
function onListKeys(event: KeyboardEvent<HTMLElement>) {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("a[href], button")].filter((row) => row.offsetParent !== null);
  const at = rows.indexOf(document.activeElement as HTMLElement);
  if (at < 0) return;
  event.preventDefault();
  const next =
    event.key === "Home" ? 0 : event.key === "End" ? rows.length - 1 : at + (event.key === "ArrowDown" ? 1 : -1);
  rows[Math.min(rows.length - 1, Math.max(0, next))]?.focus();
}

/** One soft highlight that glides from row to row under the mouse. Rows ask for it with data-glide. */
function useGlide() {
  const [spot, setSpot] = useState<{ top: number; height: number; on: boolean } | null>(null);
  return {
    on: {
      onPointerOver: (event: ReactPointerEvent<HTMLElement>) => {
        if (event.pointerType !== "mouse") return;
        const row = (event.target as Element).closest<HTMLElement>("[data-glide]");
        const list = event.currentTarget;
        if (!row) {
          setSpot((now) => (now ? { ...now, on: false } : now));
          return;
        }
        const top = row.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop;
        setSpot({ top, height: row.offsetHeight, on: true });
      },
      onPointerLeave: () => setSpot((now) => (now ? { ...now, on: false } : now)),
    },
    mark: spot ? (
      <span
        aria-hidden
        className={`pointer-events-none absolute left-3 right-3 top-0 rounded-full bg-active/70 transition-[transform,opacity] duration-200 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none ${
          spot.on ? "" : "opacity-0"
        }`}
        style={{ height: spot.height, transform: `translateY(${spot.top}px)` }}
      />
    ) : null,
  };
}

export function Sidebar({
  open,
  ready,
  collapsed,
  width,
  still,
  onDragging,
  onDrag,
  onResize,
  onFold,
  onResetWidth,
  onClose,
}: {
  open: boolean;
  /** False until the saved size is known: both looks are then in the page and app/app-theme.css shows the right one. */
  ready: boolean;
  collapsed: boolean;
  width: number;
  /** No width animation: the edge is following the cursor. */
  still: boolean;
  onDragging: (on: boolean) => void;
  /** The edge was dragged to this x; far enough left folds the sidebar. */
  onDrag: (x: number) => void;
  onResize: (width: number) => void;
  onFold: (folded: boolean) => void;
  onResetWidth: () => void;
  onClose: () => void;
}) {
  const pathname = usePathname();
  const listRef = useRef<HTMLDivElement | null>(null);
  const keysRef = useRef<HTMLDivElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const current =
    categories.find((category) => pathname === `/${category.slug}` || pathname.startsWith(`/${category.slug}/`))?.slug ??
    null;
  const groups = useGroups(current);

  // Keep the current tool in view. Moves this list only, never the page.
  useEffect(() => {
    if (!ready) return;
    const list = collapsed ? keysRef.current : listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !row) return;
    const above = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const below = above + row.offsetHeight - list.clientHeight;
    if (above < 0) list.scrollTop += above - 44;
    else if (below > 0) list.scrollTop += below + 44;
  }, [pathname, collapsed, ready]);

  // Where the list was scrolled to outlasts a full page load.
  useEffect(() => {
    const save = () => {
      try {
        window.sessionStorage.setItem(SIDE_SCROLL, String((keysRef.current ?? listRef.current)?.scrollTop ?? 0));
      } catch {
        // The list then starts at the top.
      }
    };
    window.addEventListener("pagehide", save);
    return () => window.removeEventListener("pagehide", save);
  }, []);

  // The drawer takes the focus while it is open and gives it back after.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    drawerRef.current?.focus();
    return () => before?.focus?.();
  }, [open]);

  return (
    <>
      {/* ---------- Desktop ---------- */}
      <aside
        id="workbench-sidebar"
        aria-label="Tools"
        className={`fixed inset-y-0 left-0 z-40 hidden w-[var(--fb-side)] flex-col bg-side lg:flex ${
          still ? "" : "transition-[width] duration-200 motion-reduce:transition-none"
        }`}
      >
        {collapsed || !ready ? (
          <div className={ready ? "contents" : "side-early-folded"}>
            <Link href="/" aria-label="frebies home" title="frebies" className="grid h-[var(--fb-bar)] shrink-0 place-items-center text-ink">
              <LogoMark size={21} />
            </Link>
            <div ref={keysRef} data-side-list onKeyDown={onListKeys} className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto overscroll-contain pb-3">
              <RailKey label="All tools" href="/dashboard" active={pathname === "/dashboard"}>
                <LayoutGrid size={18} strokeWidth={1.9} aria-hidden />
              </RailKey>
              {categories.map((category) => (
                <nav key={category.slug} aria-label={category.name} className="mt-1.5 flex flex-col gap-0.5 border-t border-line pt-2">
                  {toolsForCategory(category.slug).map((tool) => (
                    <RailKey key={tool.path} label={tool.name} href={tool.path} active={pathname === tool.path}>
                      <AppIcon path={tool.path} size={18} />
                    </RailKey>
                  ))}
                </nav>
              ))}
            </div>
            <Foot collapsed />
          </div>
        ) : null}
        {collapsed && ready ? null : (
          <div className={ready ? "contents" : "side-early-open"}>
            <div className="flex h-[var(--fb-bar)] shrink-0 items-center px-5">
              <Brand />
            </div>
            <Body listRef={listRef} pathname={pathname} groups={groups} />
            <Foot collapsed={false} />
          </div>
        )}
        {ready ? null : <script dangerouslySetInnerHTML={{ __html: SIDE_SCROLL_SCRIPT }} />}
        <ResizeHandle
          width={width}
          collapsed={collapsed}
          onDragging={onDragging}
          onDrag={onDrag}
          onResize={onResize}
          onFold={onFold}
          onReset={onResetWidth}
        />
      </aside>

      {/* ---------- Phone drawer ---------- */}
      <div className={`fixed inset-0 z-50 lg:hidden ${open ? "" : "pointer-events-none"}`} aria-hidden={!open || undefined}>
        <button
          type="button"
          tabIndex={-1}
          aria-label="Close menu"
          onClick={onClose}
          className={`absolute inset-0 bg-black/40 transition-opacity duration-200 motion-reduce:transition-none ${open ? "" : "opacity-0"}`}
        />
        <div
          ref={drawerRef}
          id="workbench-drawer"
          role="dialog"
          aria-modal="true"
          aria-label="Menu"
          tabIndex={-1}
          className={`absolute inset-y-0 left-0 flex w-[min(300px,86vw)] flex-col bg-side shadow-pop outline-none transition-[transform,visibility] duration-200 ease-out motion-reduce:transition-none ${
            open ? "" : "invisible -translate-x-full"
          }`}
        >
          <div className="flex h-[var(--fb-bar)] shrink-0 items-center justify-between pl-5 pr-2">
            <Brand />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close menu"
              className="grid h-10 w-10 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <X size={19} strokeWidth={1.9} aria-hidden />
            </button>
          </div>
          <Body pathname={pathname} groups={groups} onNavigate={onClose} roomy />
          <Foot collapsed={false} onNavigate={onClose} />
        </div>
      </div>
    </>
  );
}

function Brand() {
  return (
    <Link href="/" aria-label="frebies home" className="flex items-center gap-2.5 rounded-md text-ink">
      <LogoMark size={21} />
      <span className="fb-brand text-[18px]">frebies</span>
    </Link>
  );
}

function Body({
  listRef,
  pathname,
  groups,
  onNavigate,
  roomy = false,
}: {
  listRef?: React.RefObject<HTMLDivElement>;
  pathname: string;
  groups: ReturnType<typeof useGroups>;
  onNavigate?: () => void;
  /** Taller rows for thumbs. */
  roomy?: boolean;
}) {
  const glide = useGlide();
  const baseId = useId();
  const row = roomy ? "h-11 text-[15px]" : "h-9 text-[14px]";
  const home = pathname === "/dashboard";
  return (
      <div ref={listRef} data-side-list onKeyDown={onListKeys} {...glide.on} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-6 pt-1 [mask-image:linear-gradient(#000_calc(100%-24px),transparent)]">
        {glide.mark}
        <Link
          href="/dashboard"
          onClick={onNavigate}
          aria-current={home ? "page" : undefined}
          data-glide
          className={`relative flex items-center gap-2.5 rounded-full px-3 transition-colors ${row} ${
            home ? "bg-ink font-medium text-on-ink" : "text-muted hover:text-ink"
          }`}
        >
          <LayoutGrid size={17} strokeWidth={1.9} className="shrink-0" aria-hidden />
          All tools
        </Link>

        {categories.map((category) => {
          const unfolded = groups.isOpen(category.slug);
          const panelId = `${baseId}-${category.slug}`;
          return (
            <nav key={category.slug} aria-label={category.name} className="mt-5">
              <button
                type="button"
                onClick={() => groups.toggle(category.slug)}
                aria-expanded={unfolded}
                aria-controls={panelId}
                className="group flex h-7 w-full items-center gap-1 max-lg:h-9 rounded-full px-3 text-left text-[13px] font-medium text-faint transition-colors hover:text-ink"
              >
                {category.name}
                <ChevronDown
                  size={14}
                  aria-hidden
                  className={`transition-[transform,opacity] duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 ${
                    unfolded ? "opacity-0" : "-rotate-90"
                  }`}
                />
              </button>
              <div
                id={panelId}
                data-group={category.slug}
                className={`grid transition-[grid-template-rows] duration-200 ease-out motion-reduce:transition-none ${
                  unfolded ? "grid-rows-[1fr]" : "grid-rows-[0fr]"
                }`}
              >
                <ul className={`min-h-0 space-y-px overflow-hidden ${unfolded ? "" : "invisible"}`}>
                  {toolsForCategory(category.slug).map((tool) => (
                    <ToolRow key={tool.path} tool={tool} on={pathname === tool.path} row={row} onNavigate={onNavigate} />
                  ))}
                </ul>
              </div>
            </nav>
          );
        })}

        <nav aria-label="Policies" className="mt-6 flex flex-wrap gap-x-3 gap-y-1 px-2.5 text-[13px] text-faint">
          {PAGE_LINKS.map((link) => (
            <Link key={link.href} href={link.href} onClick={onNavigate} className="transition-colors hover:text-ink">
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
  );
}

const PAGE_LINKS = [
  { href: "/terms", label: "Terms" },
  { href: "/privacy", label: "Privacy" },
  { href: "/refund-policy", label: "Refunds" },
  { href: "/contact", label: "Contact" },
];

function ToolRow({ tool, on, row, onNavigate }: { tool: Tool; on: boolean; row: string; onNavigate?: () => void }) {
  const tag = tool.status === "soon" ? "Soon" : tool.tier === "credits" ? "AI" : null;
  return (
    <li>
      <Link
        href={tool.path}
        onClick={onNavigate}
        aria-current={on ? "page" : undefined}
        title={`${tool.name} (${tool.status === "soon" ? "Coming soon" : seamLabel(tool)})`}
        data-glide
        data-room={roomOf(tool.path)}
        className={`relative flex items-center gap-2.5 rounded-full pl-3 pr-2.5 transition-colors ${row} ${
          on ? "side-on font-medium" : "text-muted hover:text-ink"
        }`}
      >
        <AppIcon path={tool.path} size={17} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{tool.name}</span>
        {tag ? <span className={`text-[13px] ${on ? "text-[color:var(--on-room-2)]" : "text-faint"}`}>{tag}</span> : null}
      </Link>
    </li>
  );
}

function RailKey({
  label,
  href,
  active = false,
  onClick,
  slot,
  children,
}: {
  label: string;
  href?: string;
  active?: boolean;
  onClick?: () => void;
  slot?: string;
  children: ReactNode;
}) {
  const look = `grid h-9 w-10 shrink-0 place-items-center rounded-full transition-colors ${
    active ? "side-on" : "text-muted hover:bg-hover hover:text-ink"
  }`;
  return href ? (
    <Link href={href} title={label} aria-label={label} aria-current={active ? "page" : undefined} data-room={roomOf(href)} className={look}>
      {children}
    </Link>
  ) : (
    <button type="button" title={label} aria-label={label} onClick={onClick} data-slot={slot} className={look}>
      {children}
    </button>
  );
}

/** The foot of the sidebar: what signing up gives (signed out), and the prices. */
function Foot({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const { isLoaded, isSignedIn } = useAuthSession();
  const authSuffix = useAuthSuffix();
  const pathname = usePathname();
  const pricing = pathname === "/pricing";

  if (collapsed) {
    return (
      <div className="grid shrink-0 place-items-center pb-3 pt-1">
        <RailKey label="Pricing" href="/pricing" active={pricing}>
          <Coins size={18} strokeWidth={1.9} aria-hidden />
        </RailKey>
      </div>
    );
  }
  return (
    <div className="shrink-0 space-y-1.5 p-3 pt-2">
      {isLoaded && !isSignedIn ? (
        <CreditMeter href={`/sign-up${authSuffix}`} onNavigate={onNavigate} />
      ) : null}
      <Link
        href="/pricing"
        onClick={onNavigate}
        aria-current={pricing ? "page" : undefined}
        className={`flex h-9 items-center gap-2.5 rounded-full px-3 text-[14px] transition-colors max-lg:h-10 ${
          pricing ? "bg-ink text-on-ink" : "text-muted hover:bg-hover hover:text-ink"
        }`}
      >
        <Coins size={17} strokeWidth={1.9} className="shrink-0" aria-hidden />
        Pricing
      </Link>
    </div>
  );
}

/** The sidebar's edge: drag it (far left folds the sidebar, back opens it), use the arrow keys, or double-click for the usual width. */
function ResizeHandle({
  width,
  collapsed,
  onDragging,
  onDrag,
  onResize,
  onFold,
  onReset,
}: {
  width: number;
  collapsed: boolean;
  onDragging: (on: boolean) => void;
  onDrag: (x: number) => void;
  onResize: (width: number) => void;
  onFold: (folded: boolean) => void;
  onReset: () => void;
}) {
  function start(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const node = event.currentTarget;
    node.setPointerCapture(event.pointerId);
    onDragging(true);
    const move = (next: PointerEvent) => onDrag(next.clientX);
    const stop = () => {
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", stop);
      node.removeEventListener("pointercancel", stop);
      onDragging(false);
    };
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", stop);
    node.addEventListener("pointercancel", stop);
  }
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-valuemin={0}
      aria-valuemax={SIDE_MAX}
      aria-valuenow={collapsed ? 0 : width}
      aria-valuetext={collapsed ? "Folded" : `${width} pixels`}
      title={collapsed ? "Drag right to open" : undefined}
      tabIndex={0}
      onPointerDown={start}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft" && !collapsed) {
          if (width <= SIDE_MIN) onFold(true);
          else onResize(width - 12);
        } else if (event.key === "ArrowRight") {
          if (collapsed) onFold(false);
          else onResize(width + 12);
        } else return;
        event.preventDefault();
      }}
      className="group absolute inset-y-0 -right-[5px] z-10 w-[10px] cursor-col-resize touch-none outline-none"
    >
      <span className="absolute inset-y-0 left-[4px] w-[2px] bg-transparent transition-colors group-hover:bg-line-strong group-focus-visible:bg-ink group-active:bg-ink" />
    </div>
  );
}
