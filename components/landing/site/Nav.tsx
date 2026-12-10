"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useScroll, useSpring } from "framer-motion";
import { useAuthSession } from "@/components/auth/AuthContext";
import { BalanceBadge } from "@/components/billing/BalanceBadge";
import { LogoMark } from "@/components/brand/Wordmark";
import { ToolGlyph } from "@/components/icons/NavGlyph";
import { categories, tools, toolsForCategory } from "@/lib/registry/tools";
import { Arrow, EASE, Roll } from "@/components/site/kit";

const LINKS = [
  { id: "journey", label: "How it works" },
  { id: "pricing", label: "Pricing" },
  { id: "faq", label: "Questions" },
];
const SECTIONS = ["tools", ...LINKS.map((link) => link.id)];

/**
 * The landing page's top bar. On other pages (`home={false}`) the section links lead back to the
 * landing page's sections instead of anchors on the current page.
 */
export function Nav({ home = true }: { home?: boolean }) {
  const { isSignedIn } = useAuthSession();
  // Off the landing page, "Pricing" goes to the pricing page itself (on /pricing it stays put), not back to the
  // landing page's summary of it.
  const sectionHref = (id: string) => (home ? `#${id}` : id === "pricing" ? "/pricing" : `/#${id}`);
  const [scrolled, setScrolled] = useState(false);
  const [section, setSection] = useState<string | null>(null);
  const [tray, setTray] = useState(false);
  const [menu, setMenu] = useState(false);
  const closeTimer = useRef<number | undefined>(undefined);
  const headerRef = useRef<HTMLElement>(null);

  const { scrollYProgress } = useScroll();
  const progress = useSpring(scrollYProgress, { stiffness: 160, damping: 32, mass: 0.3 });

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 6);
      const probe = window.innerHeight * 0.4;
      let current: string | null = null;
      for (const id of SECTIONS) {
        const node = document.getElementById(id);
        if (!node) continue;
        const box = node.getBoundingClientRect();
        if (box.top <= probe && box.bottom > probe) current = id;
      }
      setSection(current);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const closeAll = useCallback(() => {
    setTray(false);
    setMenu(false);
  }, []);

  useEffect(() => {
    if (!tray && !menu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeAll();
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!headerRef.current?.contains(event.target as Node)) closeAll();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown);
    };
  }, [tray, menu, closeAll]);

  useEffect(() => {
    if (!menu) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [menu]);

  const openTray = () => {
    window.clearTimeout(closeTimer.current);
    setTray(true);
  };
  const leaveTray = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setTray(false), 160);
  };

  const solid = scrolled || tray || menu;
  const marker = (id: string) => (
    <span
      aria-hidden
      className={`absolute -left-[15px] top-1/2 -mt-[3.5px] h-[7px] w-[7px] bg-[var(--fb-coral)] transition-transform duration-300 ${
        section === id ? "scale-100" : "scale-0"
      }`}
    />
  );

  return (
    <header
      ref={headerRef}
      className={`fixed inset-x-0 top-0 z-50 transition-colors duration-300 ${solid ? "bg-[var(--fb-bg)]" : ""}`}
    >
      <div
        className={`relative flex h-[var(--fb-nav)] items-center justify-between gap-3 border-b px-[var(--fb-pad)] transition-colors duration-300 min-[400px]:gap-6 ${
          solid ? "border-[var(--fb-line)]" : "border-transparent"
        }`}
      >
        <Link href="/" aria-label="frebies home" className="flex items-center gap-2.5" onClick={closeAll}>
          <LogoMark />
          <span className="fb-wide text-[19px] lowercase leading-none">frebies</span>
        </Link>

        <div className="flex items-center gap-3 min-[400px]:gap-[clamp(18px,2vw,34px)]">
          <nav aria-label="Main navigation" className="hidden items-center gap-[clamp(18px,2vw,34px)] lg:flex">
            <div onPointerEnter={openTray} onPointerLeave={leaveTray}>
              <button
                type="button"
                aria-expanded={tray}
                aria-controls="tools-tray"
                onClick={() => setTray((value) => !value)}
                className="relative flex h-[var(--fb-nav)] items-center text-[14px] uppercase"
              >
                {marker("tools")}
                <Roll>Tools</Roll>
                <svg
                  aria-hidden
                  width="9"
                  height="9"
                  viewBox="0 0 10 10"
                  className={`ml-2 transition-transform duration-300 ${tray ? "rotate-45" : ""}`}
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <path d="M5 0v10M0 5h10" />
                </svg>
              </button>
            </div>
            {LINKS.map((link) => (
              <a key={link.id} href={sectionHref(link.id)} className="relative flex items-center text-[14px] uppercase">
                {marker(link.id)}
                <Roll>{link.label}</Roll>
              </a>
            ))}
            {!isSignedIn && (
              <Link href="/sign-in" className="flex items-center text-[14px] uppercase">
                <Roll>Sign in</Roll>
              </Link>
            )}
          </nav>

          {/* Phones have no room for it here; their menu links to the account page instead. */}
          {isSignedIn ? <BalanceBadge size="lg" className="max-sm:hidden" /> : null}

          <Link
            href="/dashboard"
            className="fb-btn fb-ear !h-[44px] max-sm:!px-4 max-sm:!text-[13px]"
            style={{ ["--ear" as string]: "12px" }}
          >
            {/* Under 400 px the long label would push the menu button off the screen. */}
            <span className="max-[399px]:hidden">{isSignedIn ? "Open studio" : "Open the tools"}</span>
            <span className="min-[400px]:hidden">{isSignedIn ? "Studio" : "Tools"}</span>
          </Link>

          <button
            type="button"
            aria-label={menu ? "Close menu" : "Open menu"}
            aria-expanded={menu}
            onClick={() => setMenu((value) => !value)}
            className="relative grid h-11 w-11 place-items-center lg:hidden"
          >
            <span className={`absolute h-[2px] w-6 bg-current transition-transform duration-300 ${menu ? "rotate-45" : "-translate-y-[5px]"}`} />
            <span className={`absolute h-[2px] w-6 bg-current transition-transform duration-300 ${menu ? "-rotate-45" : "translate-y-[5px]"}`} />
          </button>
        </div>

        <motion.span
          aria-hidden
          style={{ scaleX: progress, originX: 0 }}
          className="absolute inset-x-0 -bottom-px h-[2px] bg-[var(--fb-coral)]"
        />
      </div>

      {/* Tools tray */}
      <AnimatePresence>
        {tray && (
          <motion.div
            id="tools-tray"
            onPointerEnter={openTray}
            onPointerLeave={leaveTray}
            initial={{ clipPath: "inset(0 0 100% 0)" }}
            animate={{ clipPath: "inset(0 0 0% 0)" }}
            exit={{ clipPath: "inset(0 0 100% 0)" }}
            transition={{ duration: 0.45, ease: EASE }}
            className="absolute inset-x-0 top-full hidden border-b border-[var(--fb-line)] bg-[var(--fb-panel)] lg:block"
          >
            <div className="grid grid-cols-4">
              {categories.map((category, index) => (
                <div
                  key={category.slug}
                  className={`flex flex-col px-[var(--fb-pad)] pb-9 pt-7 ${index > 0 ? "border-l border-[var(--fb-line)]" : ""}`}
                >
                  <Link
                    href={`/${category.slug}`}
                    onClick={closeAll}
                    className="fb-wide flex items-baseline justify-between text-[19px] hover:text-[var(--fb-coral)]"
                  >
                    {category.name}
                    <Arrow />
                  </Link>
                  <ul className="mt-5">
                    {toolsForCategory(category.slug).map((tool) => (
                      <li key={tool.path} className="border-t border-[var(--fb-line)]">
                        <Link
                          href={tool.path}
                          onClick={closeAll}
                          className="group flex items-center gap-3 py-2.5 text-[15px] transition-[padding] duration-300 hover:pl-2"
                        >
                          <ToolGlyph
                            path={tool.path}
                            size={18}
                            className="shrink-0 text-[var(--fb-muted)] transition-colors group-hover:text-[var(--fb-coral)]"
                          />
                          <span className="flex-1">{tool.name}</span>
                          <span className="fb-label !text-[12px]">
                            {tool.status === "soon" ? "Preview" : tool.tier === "free" ? "Free" : "AI"}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                  {index === categories.length - 1 && (
                    <Link
                      href="/dashboard"
                      onClick={closeAll}
                      className="fb-btn fb-ear mt-auto !h-[76px] !justify-between"
                      style={{ ["--ear" as string]: "20px" }}
                    >
                      All {tools.length} tools
                      <Arrow size={18} />
                    </Link>
                  )}
                </div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Phone menu */}
      <AnimatePresence>
        {menu && (
          <motion.div
            initial={{ clipPath: "inset(0 0 100% 0)" }}
            animate={{ clipPath: "inset(0 0 0% 0)" }}
            exit={{ clipPath: "inset(0 0 100% 0)" }}
            transition={{ duration: 0.5, ease: EASE }}
            className="absolute inset-x-0 top-full flex h-[calc(100svh-var(--fb-nav))] flex-col overflow-y-auto bg-[var(--fb-bg)] lg:hidden"
          >
            <div className="flex-1">
              {categories.map((category, index) => (
                <Link
                  key={category.slug}
                  href={`/${category.slug}`}
                  onClick={closeAll}
                  className="flex items-center justify-between border-b border-[var(--fb-line)] px-[var(--fb-pad)] py-5"
                >
                  <motion.span
                    initial={{ y: 24, opacity: 0 }}
                    animate={{ y: 0, opacity: 1 }}
                    transition={{ delay: 0.12 + index * 0.05, duration: 0.5, ease: EASE }}
                    className="fb-wide text-[26px]"
                  >
                    {category.name}
                  </motion.span>
                  <span className="fb-label">{toolsForCategory(category.slug).length}</span>
                </Link>
              ))}
              <div className="grid grid-cols-2">
                {[...LINKS.map((link) => ({ href: sectionHref(link.id), label: link.label })), ...(isSignedIn ? [{ href: "/account", label: "Your credits" }] : [{ href: "/sign-in", label: "Sign in" }])].map(
                  (link) => (
                    <a
                      key={link.href}
                      href={link.href}
                      onClick={closeAll}
                      className="border-b border-r border-[var(--fb-line)] px-[var(--fb-pad)] py-4 text-[14px] uppercase even:border-r-0"
                    >
                      {link.label}
                    </a>
                  ),
                )}
              </div>
            </div>
            <Link
              href="/dashboard"
              onClick={closeAll}
              className="flex items-center justify-between bg-[var(--fb-coral-deep)] px-[var(--fb-pad)] py-6 text-[15px] font-semibold uppercase text-white"
            >
              All {tools.length} tools
              <Arrow size={18} />
            </Link>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}
