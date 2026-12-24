"use client";

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { ChevronDown, CreditCard, LogOut } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { LogoMark } from "@/components/brand/Wordmark";
import { CloseGlyph, PanelGlyph, SearchGlyph, SparkGlyph, ToolGlyph, ToolsGlyph } from "@/components/icons/NavGlyph";
import { SoundToggle } from "@/components/ui/sound";
import { seamLabel } from "@/components/ui/Seam";
import { categories, toolsForCategory, type CategorySlug, type Tool } from "@/lib/registry/tools";
import { FREE_OFFER } from "@/lib/site/offer";
import { ThemeSwitch } from "./ThemeSwitch";
import { useAuthSuffix } from "./Topbar";
import { SIDE_MAX, SIDE_MIN } from "./sizes";

const STORE = "frebies:groups";
type Folded = Partial<Record<CategorySlug, boolean>>;

/** Groups start open; the ones folded by hand stay folded between visits, except the one you are in. */
function useGroups(current: CategorySlug | null) {
  const [folded, setFolded] = useState<Folded>({});

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORE);
      if (saved) setFolded(JSON.parse(saved) as Folded);
    } catch {
      // Storage can be blocked; open groups are fine.
    }
  }, []);

  useEffect(() => {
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

export function Sidebar({
  open,
  collapsed,
  width,
  dragging,
  onDragging,
  onResize,
  onResetWidth,
  onClose,
  onToggle,
  onSearch,
}: {
  open: boolean;
  collapsed: boolean;
  width: number;
  dragging: boolean;
  onDragging: (on: boolean) => void;
  onResize: (width: number) => void;
  onResetWidth: () => void;
  onClose: () => void;
  onToggle: () => void;
  onSearch: () => void;
}) {
  const pathname = usePathname();
  const listRef = useRef<HTMLDivElement | null>(null);
  const drawerRef = useRef<HTMLDivElement | null>(null);
  const current =
    categories.find((category) => pathname === `/${category.slug}` || pathname.startsWith(`/${category.slug}/`))?.slug ??
    null;
  const groups = useGroups(current);
  const [mac, setMac] = useState(false);

  useEffect(() => setMac(/mac|iphone|ipad/i.test(navigator.platform)), []);

  // Keep the current tool in view. Moves this list only, never the page.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!list || !row) return;
    const above = row.getBoundingClientRect().top - list.getBoundingClientRect().top;
    const below = above + row.offsetHeight - list.clientHeight;
    if (above < 0) list.scrollTop += above - 44;
    else if (below > 0) list.scrollTop += below + 44;
  }, [pathname, collapsed]);

  // The drawer takes the focus while it is open and gives it back after.
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    drawerRef.current?.focus();
    return () => before?.focus?.();
  }, [open]);

  const shortcut = mac ? "⌘K" : "Ctrl K";

  return (
    <>
      {/* ---------- Desktop ---------- */}
      <aside
        id="workbench-sidebar"
        aria-label="Tools"
        className={`fixed inset-y-0 left-0 z-40 hidden w-[var(--fb-side)] flex-col border-r border-line bg-side lg:flex ${
          dragging ? "" : "transition-[width] duration-200 motion-reduce:transition-none"
        }`}
      >
        {collapsed ? (
          <>
            <div className="grid h-[var(--fb-bar)] shrink-0 place-items-center">
              <RailKey label="Open the sidebar (Ctrl B)" onClick={onToggle} slot="sidebar-trigger">
                <PanelGlyph collapsed size={19} />
              </RailKey>
            </div>
            <div ref={listRef} onKeyDown={onListKeys} className="flex min-h-0 flex-1 flex-col items-center gap-0.5 overflow-y-auto overscroll-contain pb-3">
              <RailKey label={`Search (${shortcut})`} onClick={onSearch}>
                <SearchGlyph size={18} />
              </RailKey>
              <RailKey label="All tools" href="/dashboard" active={pathname === "/dashboard"}>
                <ToolsGlyph size={18} />
              </RailKey>
              {categories.map((category) => (
                <nav key={category.slug} aria-label={category.name} className="mt-2 flex flex-col gap-0.5 border-t border-line pt-2">
                  {toolsForCategory(category.slug).map((tool) => (
                    <RailKey key={tool.path} label={tool.name} href={tool.path} active={pathname === tool.path}>
                      <ToolGlyph path={tool.path} size={18} />
                    </RailKey>
                  ))}
                </nav>
              ))}
            </div>
          </>
        ) : (
          <>
            <div className="flex h-[var(--fb-bar)] shrink-0 items-center justify-between pl-4 pr-2.5">
              <Brand />
              <button
                type="button"
                onClick={onToggle}
                aria-label="Fold the sidebar"
                aria-expanded
                aria-controls="workbench-sidebar"
                title="Fold the sidebar (Ctrl B)"
                data-slot="sidebar-trigger"
                className="grid h-8 w-8 place-items-center rounded-md text-faint transition-colors hover:bg-hover hover:text-ink"
              >
                <PanelGlyph collapsed={false} size={18} />
              </button>
            </div>
            <Body listRef={listRef} pathname={pathname} groups={groups} shortcut={shortcut} onSearch={onSearch} />
          </>
        )}
        <Account collapsed={collapsed} />
        {collapsed ? null : (
          <ResizeHandle width={width} onDragging={onDragging} onResize={onResize} onReset={onResetWidth} />
        )}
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
          <div className="flex h-[var(--fb-bar)] shrink-0 items-center justify-between pl-4 pr-2">
            <Brand />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close menu"
              className="grid h-10 w-10 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <CloseGlyph size={19} />
            </button>
          </div>
          <Body pathname={pathname} groups={groups} onSearch={onSearch} onNavigate={onClose} roomy />
          <Account collapsed={false} />
        </div>
      </div>
    </>
  );
}

function Brand() {
  return (
    <Link href="/" aria-label="frebies home" className="flex items-center gap-2.5 rounded-md text-ink">
      <LogoMark size={20} />
      <span className="fb-brand text-[15px]">frebies</span>
    </Link>
  );
}

function Body({
  listRef,
  pathname,
  groups,
  shortcut,
  onSearch,
  onNavigate,
  roomy = false,
}: {
  listRef?: React.RefObject<HTMLDivElement>;
  pathname: string;
  groups: ReturnType<typeof useGroups>;
  shortcut?: string;
  onSearch: () => void;
  onNavigate?: () => void;
  /** Taller rows for thumbs. */
  roomy?: boolean;
}) {
  const baseId = useId();
  const row = roomy ? "h-10 text-[15px]" : "h-[34px] text-[14px]";
  const home = pathname === "/dashboard";
  return (
    <>
      <div className="shrink-0 px-2.5 pb-2 pt-1">
        <button
          type="button"
          onClick={onSearch}
          className={`flex w-full items-center gap-2.5 rounded-md border border-line bg-raised px-2.5 text-left text-faint transition-colors hover:border-line-strong ${row}`}
        >
          <SearchGlyph size={16} className="shrink-0" />
          <span className="flex-1">Search</span>
          {shortcut ? <kbd className="font-sans text-[12px]">{shortcut}</kbd> : null}
        </button>
      </div>
      <div ref={listRef} onKeyDown={onListKeys} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-4">
        <Link
          href="/dashboard"
          onClick={onNavigate}
          aria-current={home ? "page" : undefined}
          className={`flex items-center gap-2.5 rounded-md px-2.5 transition-colors ${row} ${
            home ? "bg-active font-medium" : "text-muted hover:bg-hover hover:text-ink"
          }`}
        >
          <ToolsGlyph size={17} className="shrink-0" />
          All tools
        </Link>

        {categories.map((category) => {
          const unfolded = groups.isOpen(category.slug);
          const panelId = `${baseId}-${category.slug}`;
          return (
            <nav key={category.slug} aria-label={category.name} className="mt-4">
              <button
                type="button"
                onClick={() => groups.toggle(category.slug)}
                aria-expanded={unfolded}
                aria-controls={panelId}
                className="group flex h-7 w-full items-center gap-1 max-lg:h-9 rounded-md px-2.5 text-left text-[12.5px] font-medium text-faint transition-colors hover:text-ink"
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

        <nav aria-label="Pricing and policies" className="mt-6 flex flex-wrap gap-x-3 gap-y-1 px-2.5 text-[12.5px] text-faint">
          {PAGE_LINKS.map((link) => (
            <Link key={link.href} href={link.href} onClick={onNavigate} className="transition-colors hover:text-ink">
              {link.label}
            </Link>
          ))}
        </nav>
      </div>
    </>
  );
}

const PAGE_LINKS = [
  { href: "/pricing", label: "Pricing" },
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
        className={`flex items-center gap-2.5 rounded-md px-2.5 transition-colors ${row} ${
          on ? "bg-active font-medium text-ink" : "text-muted hover:bg-hover hover:text-ink"
        }`}
      >
        <ToolGlyph path={tool.path} size={17} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{tool.name}</span>
        {tag ? <span className={`text-[11.5px] font-normal ${on ? "text-muted" : "text-faint"}`}>{tag}</span> : null}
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
  const look = `grid h-9 w-10 shrink-0 place-items-center rounded-md transition-colors ${
    active ? "bg-active text-ink" : "text-muted hover:bg-hover hover:text-ink"
  }`;
  return href ? (
    <Link href={href} title={label} aria-label={label} aria-current={active ? "page" : undefined} className={look}>
      {children}
    </Link>
  ) : (
    <button type="button" title={label} aria-label={label} onClick={onClick} data-slot={slot} className={look}>
      {children}
    </button>
  );
}

/** Who is signed in, the theme and the sounds, in one small menu at the foot of the sidebar. */
function Account({ collapsed }: { collapsed: boolean }) {
  const { isSignedIn, user, signOut } = useAuthSession();
  const authSuffix = useAuthSuffix();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const keyRef = useRef<HTMLButtonElement>(null);
  const menuId = useId();
  const pathname = usePathname();
  const signedIn = Boolean(isSignedIn && user);
  const name = user?.fullName ?? user?.firstName ?? user?.email ?? "Account";

  useEffect(() => setOpen(false), [pathname]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setOpen(false);
      keyRef.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointer);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  return (
    <div ref={rootRef} className={`relative shrink-0 border-t border-line ${collapsed ? "grid place-items-center py-2.5" : "p-2.5"}`}>
      {open ? (
        <div
          id={menuId}
          className="fb-unfold absolute bottom-[calc(100%+6px)] left-2.5 z-50 w-[232px] rounded-xl bg-raised p-1.5 shadow-pop"
        >
          {signedIn && user?.email ? <p className="truncate px-2.5 pb-1.5 pt-1 text-[13px] text-muted">{user.email}</p> : null}
          <div className="flex items-center justify-between gap-3 px-2.5 py-1.5">
            <span className="text-[14px]">Theme</span>
            <ThemeSwitch className="w-[112px] max-lg:w-[136px]" />
          </div>
          <div className="flex items-center justify-between gap-3 px-2.5 py-1">
            <span className="text-[14px]">Sounds</span>
            <SoundToggle
              aria-label="Interface sounds"
              className="grid h-8 w-8 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink max-lg:h-10 max-lg:w-10"
            />
          </div>
          {signedIn ? (
            <div className="mt-1 border-t border-line pt-1">
              <Link href="/account" className="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[14px] transition-colors hover:bg-hover">
                <CreditCard size={16} strokeWidth={1.7} className="text-muted" aria-hidden />
                Credits and account
              </Link>
              <button
                type="button"
                onClick={() => signOut()}
                className="flex h-9 w-full items-center gap-2.5 rounded-md px-2.5 text-left text-[14px] transition-colors hover:bg-hover"
              >
                <LogOut size={16} strokeWidth={1.7} className="text-muted" aria-hidden />
                Sign out
              </button>
            </div>
          ) : (
            <div className="mt-1 border-t border-line pt-1">
              <Link
                href={`/sign-up${authSuffix}`}
                className="flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[14px] transition-colors hover:bg-hover"
              >
                <SparkGlyph size={17} className="text-muted" />
                {FREE_OFFER.lines.join(" ")}
              </Link>
            </div>
          )}
        </div>
      ) : null}

      <button
        ref={keyRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={signedIn ? `${name}: account, theme and sounds` : "Theme and settings"}
        className={`flex items-center gap-2.5 rounded-md text-left transition-colors hover:bg-hover ${open ? "bg-hover" : ""} ${
          collapsed ? "h-9 w-10 justify-center" : "h-11 w-full px-2"
        }`}
      >
        {user?.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={user.imageUrl} alt="" className="h-7 w-7 shrink-0 rounded-full object-cover" />
        ) : (
          <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-active text-[12px] font-semibold">
            {signedIn ? user?.initials : <SparkGlyph size={16} />}
          </span>
        )}
        {collapsed ? null : (
          <>
            <span className="min-w-0 flex-1 truncate text-[14px] font-medium">{signedIn ? name : "Theme and settings"}</span>
            <ChevronDown size={15} className={`shrink-0 text-faint transition-transform ${open ? "" : "rotate-180"}`} aria-hidden />
          </>
        )}
      </button>
    </div>
  );
}

/** The sidebar's edge: drag it, use the arrow keys, or double-click for the usual width. */
function ResizeHandle({
  width,
  onDragging,
  onResize,
  onReset,
}: {
  width: number;
  onDragging: (on: boolean) => void;
  onResize: (width: number) => void;
  onReset: () => void;
}) {
  function start(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0) return;
    event.preventDefault();
    const node = event.currentTarget;
    node.setPointerCapture(event.pointerId);
    onDragging(true);
    const move = (next: PointerEvent) => onResize(next.clientX);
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
      aria-valuemin={SIDE_MIN}
      aria-valuemax={SIDE_MAX}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={start}
      onDoubleClick={onReset}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onResize(width - 12);
        else if (event.key === "ArrowRight") onResize(width + 12);
        else return;
        event.preventDefault();
      }}
      className="group absolute inset-y-0 -right-[5px] z-10 w-[10px] cursor-col-resize touch-none outline-none"
    >
      <span className="absolute inset-y-0 left-[4px] w-[2px] bg-transparent transition-colors group-hover:bg-line-strong group-focus-visible:bg-ink group-active:bg-ink" />
    </div>
  );
}
