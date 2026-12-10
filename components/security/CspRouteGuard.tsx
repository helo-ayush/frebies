"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";

/**
 * Some pages are served with a different Content-Security-Policy (see public/_headers):
 * - /image/*: HEIC photos are decoded by heic2any, whose worker needs 'unsafe-eval';
 * - /document/edit-pdf: the same, plus printing a PDF from a blob: frame;
 * - /pricing and /account ("billing"): the only pages that may load Razorpay Checkout (its script and
 *   payment window, and the payment and clipboard permissions that window needs).
 * A page keeps the policy of the document it was first loaded with, so moving into one of these
 * pages from another part of the site has to be a full page load, not a client-side move.
 */
export type CspZone = "base" | "image" | "edit-pdf" | "billing";

export function cspZone(pathname: string): CspZone {
  if (pathname.startsWith("/image/")) return "image";
  if (pathname === "/document/edit-pdf" || pathname.startsWith("/document/edit-pdf/")) return "edit-pdf";
  if (/^\/(pricing|account)(\/|$)/.test(pathname)) return "billing";
  return "base";
}

/** True when moving from a page loaded in `loaded` to `target` needs a full page load. */
export function needsFullLoad(loaded: CspZone, target: CspZone): boolean {
  return target !== "base" && target !== loaded;
}

export function CspRouteGuard() {
  const pathname = usePathname();
  const loadedZone = useRef<CspZone | null>(null);

  // Links: turn the client-side move into a normal page load before Next's router sees the click.
  useEffect(() => {
    loadedZone.current = cspZone(window.location.pathname);
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      let url: URL;
      try {
        url = new URL(anchor.href, window.location.href);
      } catch {
        return;
      }
      if (url.origin !== window.location.origin) return;
      if (!needsFullLoad(loadedZone.current ?? "base", cspZone(url.pathname))) return;
      event.preventDefault();
      event.stopPropagation();
      window.location.assign(url.href);
    };
    window.addEventListener("click", onClick, true);
    return () => window.removeEventListener("click", onClick, true);
  }, []);

  // Anything else (router.push, back and forward): load the page again once it is there.
  useEffect(() => {
    const loaded = loadedZone.current;
    if (!loaded || !pathname) return;
    if (needsFullLoad(loaded, cspZone(pathname)) && cspZone(window.location.pathname) === cspZone(pathname)) {
      window.location.reload();
    }
  }, [pathname]);

  return null;
}
