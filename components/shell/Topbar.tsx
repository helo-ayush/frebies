"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Menu, PanelLeft, Search } from "lucide-react";
import { useAuthSession } from "@/components/auth/AuthContext";
import { BalanceBadge } from "@/components/billing/BalanceBadge";
import { getCategory, getTool } from "@/lib/registry/tools";
import { UserMenu } from "./UserMenu";

/** Where to come back to after signing in. */
export function useAuthSuffix() {
  const pathname = usePathname();
  if (!pathname || pathname === "/dashboard" || pathname.startsWith("/sign-")) return "";
  return `?redirect_url=${encodeURIComponent(pathname)}`;
}

const PAGE_NAMES: Record<string, string> = {
  dashboard: "All tools",
  account: "Your credits",
  pricing: "Pricing",
  about: "About",
  contact: "Contact",
  terms: "Terms",
  privacy: "Privacy",
  "refund-policy": "Refunds",
  "shipping-policy": "Delivery",
};

/** The page's name. Tool pages put theirs here themselves (components/tool/ToolHeader.tsx). */
function usePageName(): string | null {
  const parts = usePathname().split("/").filter(Boolean);
  if (getTool(parts[0] ?? "", parts[1] ?? "")) return null;
  return PAGE_NAMES[parts[0]] ?? getCategory(parts[0] ?? "")?.name ?? null;
}

const ICON_KEY = "place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink";

export function Topbar({
  navOpen,
  collapsed,
  onOpenNav,
  onToggleSidebar,
  onSearch,
  still,
}: {
  navOpen: boolean;
  collapsed: boolean;
  onOpenNav: () => void;
  onToggleSidebar: () => void;
  onSearch: () => void;
  /** No width animation while the sidebar is being dragged. */
  still: boolean;
}) {
  const name = usePageName();
  // The dashboard has its own, bigger search.
  const dashboard = usePathname() === "/dashboard";
  const { isSignedIn } = useAuthSession();
  const authSuffix = useAuthSuffix();
  const [mac, setMac] = useState(false);

  useEffect(() => setMac(/mac|iphone|ipad/i.test(navigator.platform)), []);

  return (
    <header
      className={`fixed right-0 top-0 z-40 grid h-[var(--fb-bar)] grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-line bg-panel pl-2 pr-2.5 max-lg:left-0 lg:left-[var(--fb-side)] lg:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] lg:pl-3 lg:pr-4 ${
        still ? "" : "transition-[left] duration-200 motion-reduce:transition-none"
      }`}
    >
      <div className="flex min-w-0 items-center gap-2">
        <button
          type="button"
          onClick={onOpenNav}
          aria-label="Open menu"
          aria-expanded={navOpen}
          aria-controls="workbench-drawer"
          className={`grid h-10 w-10 shrink-0 lg:hidden ${ICON_KEY}`}
        >
          <Menu size={20} strokeWidth={1.9} aria-hidden />
        </button>
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={collapsed ? "Open the sidebar" : "Fold the sidebar"}
          aria-expanded={!collapsed}
          aria-controls="workbench-sidebar"
          title={`${collapsed ? "Open" : "Fold"} the sidebar (Ctrl B)`}
          data-slot="sidebar-trigger"
          className={`hidden h-9 w-9 shrink-0 lg:grid ${ICON_KEY}`}
        >
          <PanelLeft size={18} strokeWidth={1.9} aria-hidden />
        </button>
        {name ? <p className="min-w-0 truncate text-[14.5px] font-semibold">{name}</p> : null}
      </div>

      <button
        type="button"
        onClick={onSearch}
        aria-label="Search tools"
        className={`hidden h-9 w-[clamp(220px,22vw,340px)] items-center gap-2.5 rounded-lg border border-line bg-canvas px-3 text-left text-[13.5px] text-faint transition-colors hover:border-line-strong hover:text-muted lg:flex ${dashboard ? "lg:invisible" : ""}`}
      >
        <Search size={16} strokeWidth={2} className="shrink-0" aria-hidden />
        <span className="flex-1">Search tools</span>
        <Keys keys={[mac ? "⌘" : "Ctrl", "K"]} />
      </button>

      <div className="flex shrink-0 items-center justify-end gap-1 sm:gap-1.5">
        <button type="button" onClick={onSearch} aria-label="Search tools" className={`grid h-10 w-10 lg:hidden ${ICON_KEY} ${dashboard ? "!hidden" : ""}`}>
          <Search size={19} strokeWidth={1.9} aria-hidden />
        </button>
        {isSignedIn ? <BalanceBadge className="mr-1" /> : null}
        <UserMenu />
        {isSignedIn ? null : (
          <>
            <Link
              href={`/sign-in${authSuffix}`}
              className="inline-flex h-9 items-center whitespace-nowrap rounded-md px-3 text-[13.5px] font-semibold transition-colors hover:bg-hover max-sm:hidden"
            >
              Sign in
            </Link>
            <Link href={`/sign-up${authSuffix}`} className="fb-btn whitespace-nowrap">
              Sign up
            </Link>
          </>
        )}
      </div>
    </header>
  );
}

/** A keyboard shortcut as small keycaps. */
export function Keys({ keys }: { keys: string[] }) {
  return (
    <span className="flex gap-1" aria-hidden>
      {keys.map((key) => (
        <kbd key={key} className="grid h-5 min-w-5 place-items-center rounded-[5px] border border-line bg-raised px-1 font-sans text-[11px] font-medium text-muted">
          {key}
        </kbd>
      ))}
    </span>
  );
}
