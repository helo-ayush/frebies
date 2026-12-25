"use client";

import { useEffect, useLayoutEffect } from "react";
import { PANELS_SCRIPT } from "./panels";
import { THEME_SCRIPT, applyTheme, clearTheme, onThemeChange } from "./theme";

const useBeforePaint = typeof window === "undefined" ? useEffect : useLayoutEffect;

/**
 * Puts the app's light or dark look (app/app-theme.css) on the page while it is mounted. Render it
 * first in every layout or page that belongs to the app; the landing page never does.
 */
export function AppTheme() {
  useBeforePaint(() => {
    applyTheme();
    const stop = onThemeChange(applyTheme);
    return () => {
      stop();
      clearTheme();
    };
  }, []);

  return <script suppressHydrationWarning dangerouslySetInnerHTML={{ __html: `${THEME_SCRIPT};${PANELS_SCRIPT}` }} />;
}
