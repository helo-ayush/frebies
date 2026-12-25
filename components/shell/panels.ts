import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { RAIL_FOLD, RAIL_MAX, RAIL_MIN, RAIL_UNFOLD, SIDE_MAX, SIDE_MIN, SIDE_RAIL, STAGE_MIN } from "./sizes";

/**
 * How the two side panels were left: the sidebar (left) and a tool's controls (right).
 *
 * Moving to some pages is a full page load (components/security/CspRouteGuard.tsx), so PANELS_SCRIPT puts the
 * saved sizes on <html> before the first paint. Without it the panels would show their usual size first and
 * then jump to the saved one. app/app-theme.css reads what it leaves there.
 */
export const SIDE_STATE = "frebies:sidebar";
export const SIDE_WIDTH = "frebies:sidebar-width";
export const SIDE_GROUPS = "frebies:groups";
export const SIDE_SCROLL = "frebies:sidebar-scroll";
const RAIL_STATE = "frebies:controls";
const RAIL_WIDTH = "frebies:controls-width";

export const PANELS_SCRIPT = `(function(){try{var d=document.documentElement,s=localStorage,n=Number(s.getItem("${SIDE_WIDTH}"));if(s.getItem("${SIDE_STATE}")==="collapsed"){d.setAttribute("data-side","folded");d.style.setProperty("--fb-side","${SIDE_RAIL}px")}else if(n>=${SIDE_MIN}&&n<=${SIDE_MAX})d.style.setProperty("--fb-side",n+"px");var g=JSON.parse(s.getItem("${SIDE_GROUPS}")||"{}"),c=location.pathname.split("/")[1];d.setAttribute("data-side-groups",Object.keys(g).filter(function(k){return g[k]&&k!==c}).join(" "));n=Number(s.getItem("${RAIL_WIDTH}"));if(n>=${RAIL_MIN}&&n<=${RAIL_MAX})d.style.setProperty("--fb-rail-size",n+"px");if(s.getItem("${RAIL_STATE}")==="folded")d.setAttribute("data-rail","folded")}catch(e){}})()`;

/** Runs right after the sidebar's list, so the list is where it was left before it is ever seen. */
export const SIDE_SCROLL_SCRIPT = `(function(){try{var y=Number(sessionStorage.getItem("${SIDE_SCROLL}"));if(y)document.querySelectorAll("#workbench-sidebar [data-side-list]").forEach(function(e){e.scrollTop=y})}catch(e){}})()`;

export const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function remember(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch {
    // Storage can be blocked; the choice then lasts for this visit.
  }
}

/* ---------- The controls panel ----------
   Its size lives on <html>, not in React state, so dragging it never redraws the tool. */

type Rail = { folded: boolean; /** null: the usual width. */ width: number | null };
const USUAL: Rail = { folded: false, width: null };
let rail: Rail = USUAL;
let railRead = false;
const listeners = new Set<() => void>();

function readRail(): Rail {
  if (railRead) return rail;
  railRead = true;
  try {
    const width = Number(window.localStorage.getItem(RAIL_WIDTH));
    rail = {
      folded: window.localStorage.getItem(RAIL_STATE) === "folded",
      width: width >= RAIL_MIN && width <= RAIL_MAX ? width : null,
    };
  } catch {
    // The usual open panel is a fine default.
  }
  return rail;
}

function showRail() {
  const root = document.documentElement;
  const { folded, width } = readRail();
  if (folded) root.setAttribute("data-rail", "folded");
  else root.removeAttribute("data-rail");
  if (width === null) root.style.removeProperty("--fb-rail-size");
  else root.style.setProperty("--fb-rail-size", `${width}px`);
}

function setRail(next: Rail) {
  rail = next;
  railRead = true;
  remember(RAIL_STATE, next.folded ? "folded" : null);
  remember(RAIL_WIDTH, next.width === null ? null : String(next.width));
  showRail();
  listeners.forEach((listener) => listener());
}

export function foldRail(folded: boolean) {
  if (readRail().folded !== folded) setRail({ ...rail, folded });
}

export function resetRail() {
  setRail(USUAL);
}

/** The nearest width that keeps room for the work beside the panel, in a studio `space` pixels wide. */
export function fitRail(width: number, space: number): number {
  const most = Math.max(RAIL_MIN, Math.min(RAIL_MAX, space - STAGE_MIN));
  return Math.round(Math.min(most, Math.max(RAIL_MIN, width)));
}

export function resizeRail(width: number, space: number) {
  setRail({ folded: false, width: fitRail(width, space) });
}

/**
 * The panel's edge was dragged to `width`: pushed far enough right it folds, pulled back it opens. True when it
 * did either. `before` is the width the drag started from (null: the usual one), kept for when it opens again.
 */
export function dragRail(width: number, space: number, before: number | null): boolean {
  const was = readRail().folded;
  const folded = was ? width < RAIL_UNFOLD : width < RAIL_FOLD;
  if (folded && !was) setRail({ folded: true, width: before });
  else if (!folded) resizeRail(width, space);
  return folded !== was;
}

export function useRail(): Rail {
  // Covers pages reached without a page load, where the inline script did not run.
  useBeforePaint(showRail, []);
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    readRail,
    () => USUAL,
  );
}

