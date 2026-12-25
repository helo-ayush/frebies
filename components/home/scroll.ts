"use client";

import { useEffect, useRef, useState, type RefObject } from "react";

/**
 * True while the element is within `far` window-heights of the window. 3D sections build their scene when it turns
 * true and free all of it when it turns false, so a long page never holds more than two or three drawing contexts.
 */
export function useNear(ref: RefObject<Element | null>, far = 0.9) {
  const [near, setNear] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const io = new IntersectionObserver((entries) => setNear(entries[entries.length - 1].isIntersecting), { rootMargin: `${Math.round(far * 100)}% 0px` });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [ref, far]);
  return near;
}

/** How far a pinned section (.ld-pin) has been scrolled through: 0 when it sticks, 1 when it lets go. */
export function travelled(pin: Element) {
  const box = pin.getBoundingClientRect();
  return Math.min(1, Math.max(0, -box.top / Math.max(1, box.height - window.innerHeight)));
}

/** Calls back with travelled(ref) whenever the page moves, once a frame at most, and only while the section is near. */
export function useTravel(ref: RefObject<Element | null>, onMove: (progress: number) => void) {
  const latest = useRef(onMove);
  latest.current = onMove;
  useEffect(() => {
    const pin = ref.current;
    if (!pin) return;
    let raf = 0, near = false, last = -1;
    const read = () => { raf = 0; const p = travelled(pin); if (p !== last) { last = p; latest.current(p); } };
    const ask = () => { if (near && !raf) raf = requestAnimationFrame(read); };
    const io = new IntersectionObserver((entries) => { near = entries[entries.length - 1].isIntersecting; ask(); }, { rootMargin: "20% 0px" });
    io.observe(pin);
    window.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    return () => { io.disconnect(); cancelAnimationFrame(raf); window.removeEventListener("scroll", ask); window.removeEventListener("resize", ask); };
  }, [ref]);
}

/**
 * A finger that comes down on a slider has already moved it, even when it only meant to scroll the page: that is how
 * browsers do it. As soon as the touch turns out to be a scroll, the slider goes back to where it was.
 */
export function useCalmSliders() {
  useEffect(() => {
    let held: { slider: HTMLInputElement; value: string } | null = null;
    const down = (e: PointerEvent) => { const el = e.target; held = e.pointerType !== "mouse" && el instanceof HTMLInputElement && el.type === "range" ? { slider: el, value: el.value } : null; };
    const up = () => { held = null; };
    const scrolls = () => {
      const was = held; held = null;
      if (!was || was.slider.value === was.value) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(was.slider, was.value);
      was.slider.dispatchEvent(new Event("input", { bubbles: true }));
    };
    document.addEventListener("pointerdown", down, true); document.addEventListener("pointerup", up, true); document.addEventListener("pointercancel", scrolls, true);
    return () => { document.removeEventListener("pointerdown", down, true); document.removeEventListener("pointerup", up, true); document.removeEventListener("pointercancel", scrolls, true); };
  }, []);
}
