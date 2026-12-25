"use client";

import { useEffect, useLayoutEffect, useRef, useState, type MutableRefObject, type PointerEvent as ReactPointerEvent } from "react";

/** A short overshoot and then rest: the same landing as the keys and tabs of the app. */
export const LANDING = "cubic-bezier(0.3, 1.36, 0.5, 1)";
export const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

type Spot = { x: number; y: number };
type Held = { id: string; to: number };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function scrollerOf(node: HTMLElement): HTMLElement {
  for (let at = node.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight + 1) return at;
  }
  return (document.scrollingElement as HTMLElement) ?? document.documentElement;
}

/**
 * Pages on a table, picked up with a mouse or (after a short press) a finger. The page hangs from the point where it is
 * held: it trails the cursor a little and swings as it is moved, the others glide out of its way, and it settles into
 * the gap when it is let go. Escape puts it back. `seen` remembers which pages already lie there, so only new ones fall in.
 *
 * While a page is held the list keeps its order in the document and only `orderOf` changes, so a finger never loses it.
 */
export function usePageDrag(ids: readonly string[], onMove: (id: string, to: number) => void, seen: MutableRefObject<Set<string>>) {
  const list = useRef<HTMLUListElement | null>(null);
  const nodes = useRef(new Map<string, HTMLLIElement>());
  /** Where every page lay after the last render. */
  const spots = useRef(new Map<string, Spot>());
  const [held, setHeld] = useState<Held | null>(null);
  /** The page in the hand, or still landing: places it for this frame, or lets go of it at once. */
  const flight = useRef<{ id: string; place: () => void; end: () => void } | null>(null);
  /** The last press moved a page, so its click must not open it. */
  const moved = useRef(false);
  const latest = useRef({ ids, onMove });
  latest.current = { ids, onMove };

  const shown = held ? ids.filter((id) => id !== held.id) : [...ids];
  if (held) shown.splice(held.to, 0, held.id);
  const key = shown.join("|");

  useLayoutEffect(() => {
    const next = new Map<string, Spot>();
    const quiet = calm();
    let fresh = 0;
    for (const id of shown) {
      const node = nodes.current.get(id);
      if (!node) continue;
      const spot = { x: node.offsetLeft, y: node.offsetTop };
      next.set(id, spot);
      const isNew = !seen.current.has(id);
      seen.current.add(id);
      if (quiet || flight.current?.id === id) continue;
      const before = spots.current.get(id);
      if (isNew && !before) {
        // Falls onto the table, one after the other. Past a screenful nobody sees it.
        if (fresh < 24) {
          node.animate(
            [
              { opacity: 0, transform: `translateY(-64px) rotate(${fresh % 2 ? 7 : -7}deg) scale(1.12)` },
              { opacity: 1, offset: 0.35 },
              { opacity: 1, transform: "none" },
            ],
            { duration: 560, delay: fresh * 55, easing: LANDING, fill: "backwards" },
          );
        }
        fresh += 1;
      } else if (before && (before.x !== spot.x || before.y !== spot.y)) {
        // A page that is still gliding goes on from where it is now.
        const now = new DOMMatrixReadOnly(getComputedStyle(node).transform);
        for (const one of node.getAnimations()) if (one.id === "glide") one.cancel();
        node.animate([{ transform: `translate(${before.x - spot.x + now.e}px, ${before.y - spot.y + now.f}px)` }, { transform: "none" }], {
          id: "glide",
          duration: 440,
          easing: LANDING,
        });
      }
    }
    spots.current = next;
    flight.current?.place();
    // `key` stands for the pages and their order.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A new width gives new places: remembered without moving anything.
  useEffect(() => {
    const node = list.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      nodes.current.forEach((page, id) => spots.current.set(id, { x: page.offsetLeft, y: page.offsetTop }));
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      flight.current?.end();
    };
  }, []);

  function pick(event: ReactPointerEvent<HTMLLIElement>, id: string) {
    if (event.button !== 0 || (event.target as Element).closest("[data-keys]")) return;
    flight.current?.end();
    moved.current = false;

    const node = nodes.current.get(id);
    const table = list.current;
    if (!node || !table) return;
    const finger = event.pointerType !== "mouse";
    const from = { x: event.clientX, y: event.clientY };
    const pointer = { ...from };
    const pointerId = event.pointerId;
    const home = latest.current.ids.indexOf(id);
    let to = home;
    let cells: { x: number; y: number }[] = [];
    let grip = { x: 0, y: 0 };
    let size = { w: 0, h: 0 };
    let scroller = table as HTMLElement;
    let raf = 0;
    let last = 0;
    let up = false;
    let down = false;
    const at = { x: 0, y: 0, vx: 0, vy: 0, r: 0, vr: 0, s: 1, vs: 0 };

    const place = () => {
      node.style.transform = `translate(${at.x - node.offsetLeft}px, ${at.y - node.offsetTop}px) rotate(${at.r}deg) scale(${at.s})`;
    };
    const end = () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
      off();
      node.style.transform = "";
      node.style.transformOrigin = "";
      node.removeAttribute("data-held");
      node.removeAttribute("data-landing");
      if (flight.current?.end === end) flight.current = null;
      if (up && !down) setHeld(null);
    };

    const lift = () => {
      up = true;
      moved.current = true;
      const box = node.getBoundingClientRect();
      const base = table.getBoundingClientRect();
      size = { w: box.width, h: box.height };
      grip = { x: from.x - box.left, y: from.y - box.top };
      at.x = box.left - base.left;
      at.y = box.top - base.top;
      cells = latest.current.ids.map((one) => {
        const page = nodes.current.get(one);
        return { x: page?.offsetLeft ?? 0, y: page?.offsetTop ?? 0 };
      });
      scroller = scrollerOf(table);
      for (const one of node.getAnimations()) one.cancel();
      node.style.transformOrigin = `${grip.x}px ${grip.y}px`;
      node.setAttribute("data-held", "");
      flight.current = { id, place, end };
      document.documentElement.style.cursor = "grabbing";
      setHeld({ id, to });
      raf = requestAnimationFrame(step);
    };

    const step = (time: number) => {
      const dt = clamp((time - (last || time - 16)) / 1000, 0.004, 0.034);
      last = time;
      const base = table.getBoundingClientRect();
      const goal = down
        ? { x: node.offsetLeft, y: node.offsetTop }
        : { x: pointer.x - grip.x - base.left, y: pointer.y - grip.y - base.top };
      if (calm()) {
        Object.assign(at, { x: goal.x, y: goal.y, vx: 0, vy: 0, r: 0, s: 1 });
      } else {
        const [k, c] = down ? [300, 26] : [560, 36];
        for (let i = 0; i < 2; i += 1) {
          const h = dt / 2;
          at.vx += (k * (goal.x - at.x) - c * at.vx) * h;
          at.vy += (k * (goal.y - at.y) - c * at.vy) * h;
          at.x += at.vx * h;
          at.y += at.vy * h;
          // It swings the way it is pulled, from the point it is held by.
          const swing = down ? 0 : clamp(at.vx * 0.0075, -12, 12);
          at.vr += (170 * (swing - at.r) - 13 * at.vr) * h;
          at.r += at.vr * h;
          at.vs += (320 * ((down ? 1 : 1.07) - at.s) - 24 * at.vs) * h;
          at.s += at.vs * h;
        }
      }
      place();

      if (down) {
        const rest = Math.abs(goal.x - at.x) + Math.abs(goal.y - at.y) < 0.4 && Math.abs(at.vx) + Math.abs(at.vy) < 8 && Math.abs(at.r) < 0.1 && Math.abs(at.s - 1) < 0.002;
        if (rest || calm()) return end();
      } else {
        // Near the edge of what is on screen, the table slides along.
        const whole = scroller === document.scrollingElement || scroller === document.documentElement;
        const view = whole ? { top: 56, bottom: window.innerHeight - 90 } : scroller.getBoundingClientRect();
        const over = clamp((view.top + 64 - pointer.y) / 64, 0, 1) - clamp((pointer.y - view.bottom + 64) / 64, 0, 1);
        if (over) scroller.scrollBy(0, -over * 900 * dt);

        const middle = { x: at.x + size.w / 2, y: at.y + size.h / 2 };
        let best = to;
        let least = Infinity;
        cells.forEach((cell, index) => {
          const far = Math.hypot(cell.x + size.w / 2 - middle.x, cell.y + size.h / 2 - middle.y);
          if (far < least) [least, best] = [far, index];
        });
        if (best !== to) {
          to = best;
          setHeld({ id, to });
        }
      }
      raf = requestAnimationFrame(step);
    };

    const onPointer = (next: PointerEvent) => {
      if (next.pointerId !== pointerId) return;
      pointer.x = next.clientX;
      pointer.y = next.clientY;
      if (up) return;
      const far = Math.hypot(pointer.x - from.x, pointer.y - from.y);
      // A finger that moves at once is scrolling the page.
      if (finger) {
        if (far > 9) end();
      } else if (far > 5) lift();
    };
    const drop = (keep: boolean) => {
      if (!up) return end();
      if (down) return;
      down = true;
      off();
      node.removeAttribute("data-held");
      node.setAttribute("data-landing", "");
      if (keep && to !== home) latest.current.onMove(id, to);
      setHeld(null);
    };
    const onUp = (next: PointerEvent) => { if (next.pointerId === pointerId) drop(true); };
    const onGone = (next: PointerEvent) => { if (next.pointerId === pointerId) drop(false); };
    const onKey = (next: KeyboardEvent) => { if (next.key === "Escape" && up) { next.stopPropagation(); drop(false); } };
    const onTouch = (next: TouchEvent) => { if (up && next.cancelable) next.preventDefault(); };
    const onMenu = (next: Event) => next.preventDefault();
    const off = () => {
      document.documentElement.style.cursor = "";
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onGone);
      window.removeEventListener("keydown", onKey, true);
      node.removeEventListener("touchmove", onTouch);
      if (finger) window.removeEventListener("contextmenu", onMenu);
    };
    window.addEventListener("pointermove", onPointer);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onGone);
    window.addEventListener("keydown", onKey, true);
    node.addEventListener("touchmove", onTouch, { passive: false });
    if (finger) window.addEventListener("contextmenu", onMenu);
    const timer = finger ? window.setTimeout(() => { navigator.vibrate?.(8); lift(); }, 280) : 0;
  }

  return {
    list,
    heldId: held?.id ?? null,
    /** Where a page lies while one is held; undefined keeps the order of the document. */
    orderOf: (id: string) => (held ? shown.indexOf(id) : undefined),
    pageRef: (id: string) => (node: HTMLLIElement | null) => {
      if (node) nodes.current.set(id, node);
      else nodes.current.delete(id);
    },
    nodeOf: (id: string) => nodes.current.get(id) ?? null,
    pick,
    /** True once after a drag, for the click that follows it. */
    wasDrag: () => {
      const was = moved.current;
      moved.current = false;
      return was;
    },
  };
}
