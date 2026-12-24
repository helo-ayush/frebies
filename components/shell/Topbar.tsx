"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { MenuGlyph, SearchGlyph } from "@/components/icons/NavGlyph";
import { useAuthSession } from "@/components/auth/AuthContext";
import { BalanceBadge } from "@/components/billing/BalanceBadge";
import { getCategory, getTool } from "@/lib/registry/tools";
import { FREE_OFFER } from "@/lib/site/offer";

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

export function Topbar({
  navOpen,
  onOpenNav,
  onSearch,
  still,
}: {
  navOpen: boolean;
  onOpenNav: () => void;
  onSearch: () => void;
  /** No width animation while the sidebar is being dragged. */
  still: boolean;
}) {
  const name = usePageName();
  const { isSignedIn } = useAuthSession();
  const authSuffix = useAuthSuffix();

  return (
    <header
      className={`fixed right-0 top-0 z-40 flex h-[var(--fb-bar)] items-center gap-2 border-b border-line bg-panel pl-2 pr-3 max-lg:left-0 lg:left-[var(--fb-side)] lg:pl-6 lg:pr-4 ${
        still ? "" : "transition-[left] duration-200 motion-reduce:transition-none"
      }`}
    >
      <button
        type="button"
        onClick={onOpenNav}
        aria-label="Open menu"
        aria-expanded={navOpen}
        aria-controls="workbench-drawer"
        className="grid h-10 w-10 shrink-0 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink lg:hidden"
      >
        <MenuGlyph size={21} />
      </button>

      {name ? <p className="min-w-0 truncate text-[15px] font-semibold">{name}</p> : null}

      <div className="ml-auto flex shrink-0 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={onSearch}
          aria-label="Search tools"
          className="grid h-10 w-10 place-items-center rounded-md text-muted transition-colors hover:bg-hover hover:text-ink lg:hidden"
        >
          <SearchGlyph size={19} />
        </button>
        {isSignedIn ? (
          <BalanceBadge />
        ) : (
          <>
            <Link
              href={`/sign-in${authSuffix}`}
              className="inline-flex h-9 items-center rounded-md px-3 text-[14px] font-medium transition-colors hover:bg-hover"
            >
              Sign in
            </Link>
            <Link href={`/sign-up${authSuffix}`} className="fb-btn !h-9 !px-3.5 max-sm:!hidden">
              {FREE_OFFER.button}
            </Link>
          </>
        )}
      </div>
    </header>
  );
}
