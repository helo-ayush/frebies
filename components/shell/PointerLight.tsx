"use client";

import { useEffect } from "react";

const TARGETS = "[data-light], .fb-run, .fb-btn";

/**
 * Tells the thing under the cursor where the cursor is, so its light and its drawing can follow (the
 * .app-light, .app-lean and button rules in app/app-theme.css). One listener for the whole app; it sets
 * --mx / --my (pixels from the corner) and --px / --py (-1 to 1 from the middle). Mouse only, and off for
 * people who ask their device for less motion.
 */
export function PointerLight() {
  useEffect(() => {
    const calm = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last: HTMLElement | null = null;

    const clear = (node: HTMLElement | null) => {
      node?.style.removeProperty("--px");
      node?.style.removeProperty("--py");
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || calm.matches || frame) return;
      const { clientX, clientY, target } = event;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const node = target instanceof Element ? target.closest<HTMLElement>(TARGETS) : null;
        if (node !== last) {
          clear(last);
          last = node;
        }
        if (!node) return;
        const box = node.getBoundingClientRect();
        const x = clientX - box.left;
        const y = clientY - box.top;
        node.style.setProperty("--mx", `${x.toFixed(0)}px`);
        node.style.setProperty("--my", `${y.toFixed(0)}px`);
        node.style.setProperty("--px", ((x / box.width) * 2 - 1).toFixed(3));
        node.style.setProperty("--py", ((y / box.height) * 2 - 1).toFixed(3));
      });
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    return () => {
      window.removeEventListener("pointermove", onMove);
      cancelAnimationFrame(frame);
      clear(last);
    };
  }, []);

  return null;
}
