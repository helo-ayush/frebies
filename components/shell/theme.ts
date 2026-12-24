import { useSyncExternalStore } from "react";

export type ThemeChoice = "light" | "dark" | "system";
export const THEMES: readonly ThemeChoice[] = ["light", "dark", "system"];

const STORE = "frebies:theme";
const EVENT = "frebies:theme";
const DARK = "(prefers-color-scheme: dark)";

/**
 * Sets <html data-app> before the first paint, so a dark page never flashes white.
 * Runs as an inline script in the app's layouts (components/shell/AppTheme.tsx).
 */
export const THEME_SCRIPT = `(function(){var t;try{t=localStorage.getItem("${STORE}")}catch(e){}if(t!=="light"&&t!=="dark")t=matchMedia("${DARK}").matches?"dark":"light";document.documentElement.setAttribute("data-app",t)})()`;

function read(): ThemeChoice {
  try {
    const saved = window.localStorage.getItem(STORE);
    if (saved === "light" || saved === "dark") return saved;
  } catch {
    // Storage can be blocked; follow the device.
  }
  return "system";
}

/** The look on screen for a choice. */
function resolve(choice: ThemeChoice): "light" | "dark" {
  return choice === "system" ? (window.matchMedia(DARK).matches ? "dark" : "light") : choice;
}

export function applyTheme() {
  document.documentElement.setAttribute("data-app", resolve(read()));
}

export function clearTheme() {
  document.documentElement.removeAttribute("data-app");
}

export function setTheme(choice: ThemeChoice) {
  try {
    if (choice === "system") window.localStorage.removeItem(STORE);
    else window.localStorage.setItem(STORE, choice);
  } catch {
    // Without storage the choice lasts until the page is left.
  }
  if (document.documentElement.hasAttribute("data-app")) document.documentElement.setAttribute("data-app", resolve(choice));
  window.dispatchEvent(new Event(EVENT));
}

/** Calls back when the choice changes here, in another tab, or on the device. */
export function onThemeChange(listener: () => void) {
  const query = window.matchMedia(DARK);
  window.addEventListener(EVENT, listener);
  window.addEventListener("storage", listener);
  query.addEventListener("change", listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener("storage", listener);
    query.removeEventListener("change", listener);
  };
}

export function useThemeChoice(): ThemeChoice {
  return useSyncExternalStore(onThemeChange, read, () => "system");
}
