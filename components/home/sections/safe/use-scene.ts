"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { passed, useKept } from "../../objects/kept";

/** Builds a scene on a new canvas inside `host` while `watch` is near the window, and frees all of it when it is far away. */
export function useScene<H extends { free(): void }>(watch: RefObject<HTMLElement | null>, host: RefObject<HTMLElement | null>, make: (canvas: HTMLCanvasElement) => Promise<H>, far = 0.8) {
  const near = useKept(watch, far, far + 0.6);
  const [ready, setReady] = useState(false);
  /** No WebGL here: the words and buttons still work, and close up over the empty place. */
  const [bare, setBare] = useState(false);
  const handle = useRef<H | null>(null);
  const latest = useRef(make); latest.current = make;
  useEffect(() => {
    const node = host.current;
    if (!near || !node) return;
    let gone = false;
    const canvas = document.createElement("canvas"); canvas.setAttribute("aria-hidden", "true"); node.appendChild(canvas);
    latest.current(canvas).then((made) => { if (gone) made.free(); else { handle.current = made; setReady(true); } }, () => { canvas.remove(); passed(); if (!gone) setBare(true); });
    return () => { gone = true; handle.current?.free(); handle.current = null; canvas.remove(); setReady(false); };
  }, [near, host]);
  return { handle, ready, bare };
}

export const stillOnly = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
