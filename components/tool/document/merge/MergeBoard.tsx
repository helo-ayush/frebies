"use client";

import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { AnimatePresence, animate, motion, useMotionValue, useReducedMotion, useSpring, useTransform, useVelocity } from "motion/react";
import { Plus, X } from "lucide-react";
import { formatBytes, rangeLabel } from "../model";
import { CELL, useFitGrid } from "../PdfPages";
import { PaperPile, chance } from "../PaperPile";
import type { MergeSettings } from "./merge-model";
import type { MergeQueueItem } from "./useMergeQueue";

/** Name and pages under a pile. */
const FOOT = 74;
const ROW_GAP = 20;
const SPRING = { type: "spring", stiffness: 330, damping: 27, mass: 0.9 } as const;
/** How far a press may wander and still be a click; how long a finger rests before it picks a pile up. */
const SLACK = 5;
const HOLD_MS = 230;

type Place = { x: number; y: number };

/** The number the first page of a file gets, as it will be printed. */
function printed(settings: MergeSettings, at: number, total: number) {
  const number = settings.numberStart + at;
  if (settings.numberFormat === "page") return `Page ${number}`;
  return settings.numberFormat === "page-of" ? `${number} / ${total}` : `${number}`;
}

const CORNER = { "bottom-center": "inset-x-0 bottom-[5%] mx-auto", "bottom-right": "bottom-[5%] right-[7%]", "top-center": "inset-x-0 top-[5%] mx-auto" } as const;

/**
 * The files of a merge as piles of paper on the desk, in the order they will be put together. Pick a pile up and put it
 * between others; click one to choose its pages. While the merge runs they slide onto one pile, each when its turn comes.
 */
export function MergeBoard({
  items,
  locked,
  taken,
  chosen,
  settings,
  onChoose,
  onMove,
  onRemove,
  onAdd,
}: {
  items: MergeQueueItem[];
  locked: boolean;
  /** While merging: how many files are on the pile already. Null otherwise. */
  taken: number | null;
  /** The file whose pages are being chosen. */
  chosen: string | null;
  settings: MergeSettings;
  onChoose: (id: string | null) => void;
  onMove: (id: string, delta: number) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
}) {
  const { ref, width, columns, gap, side, rest } = useFitGrid(items.length + 1, { foot: FOOT, min: 128, max: 232, rowGap: ROW_GAP, across: 2, wide: 44 });
  const high = width * CELL;
  const step = { x: width + gap, y: high + FOOT + ROW_GAP };
  const top = rest * 0.42;
  const place = (index: number): Place => ({ x: side + (index % columns) * step.x, y: top + Math.floor(index / columns) * step.y });
  const [said, setSaid] = useState("");

  /** The middle of what is in view, where the one pile grows. */
  const [middle, setMiddle] = useState<Place>({ x: 0, y: 0 });
  const running = taken !== null;
  useLayoutEffect(() => {
    const board = ref.current;
    if (!running || !board) return;
    const box = board.getBoundingClientRect();
    const pane = board.closest(".studio-main")?.getBoundingClientRect();
    const own = window.matchMedia("(min-width: 1024px)").matches && pane;
    const line = own ? pane.top + pane.height * 0.46 : window.innerHeight * 0.4;
    setMiddle({ x: box.width / 2 - width / 2, y: line - box.top - high / 2 });
  }, [running, width, high, ref]);

  function slotAt(x: number, y: number) {
    const column = Math.max(0, Math.min(columns - 1, Math.round((x - side) / step.x)));
    const row = Math.max(0, Math.round((y - top) / step.y));
    return Math.max(0, Math.min(items.length - 1, row * columns + column));
  }

  function move(item: MergeQueueItem, from: number, to: number) {
    if (to === from || to < 0 || to >= items.length) return;
    onMove(item.id, to - from);
    setSaid(`${item.name} is now ${to + 1} of ${items.length}`);
  }

  const total = items.reduce((sum, item) => sum + item.pages.length, 0) + (settings.blankPages ? Math.max(0, items.length - 1) : 0);
  let before = 0;
  const add = place(items.length);

  return (
    <div
      ref={ref}
      className="relative w-full flex-1"
      style={{ minHeight: width ? top + Math.ceil((items.length + 1) / columns) * step.y - ROW_GAP : undefined }}
      onClick={(event) => event.target === event.currentTarget && onChoose(null)}
    >
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
      {width ? (
        <ol className="contents" aria-label="Files, in the order they are merged">
          <AnimatePresence>
            {items.map((item, index) => {
              const at = before;
              before += item.pages.length + (settings.blankPages ? 1 : 0);
              const onPile = taken !== null && index < taken;
              return (
                <Pile
                  key={item.id}
                  item={item}
                  index={index}
                  total={items.length}
                  width={width}
                  place={onPile ? { x: middle.x + Math.min(index, 7) * 3, y: middle.y + Math.min(index, 7) * 4 } : place(index)}
                  stage={onPile ? "pile" : running ? "waiting" : "desk"}
                  chosen={chosen === item.id}
                  locked={locked}
                  blankAfter={settings.blankPages && index < items.length - 1}
                  number={settings.pageNumbers && item.status === "ready" ? { text: printed(settings, at, total), spot: settings.numberPosition } : null}
                  slotAt={slotAt}
                  onChoose={() => onChoose(chosen === item.id ? null : item.id)}
                  onMoveTo={(to) => move(item, index, to)}
                  onRemove={() => onRemove(item.id)}
                />
              );
            })}
          </AnimatePresence>
        </ol>
      ) : null}
      {width ? (
        <motion.button
          type="button"
          onClick={onAdd}
          disabled={locked}
          initial={false}
          animate={{ x: add.x, y: add.y, opacity: running ? 0 : 1 }}
          transition={SPRING}
          className="group absolute left-0 top-0 rounded-[10px] text-left outline-offset-4"
          style={{ width }}
        >
          <span className="grid place-items-center rounded-[8px] transition-colors duration-200 [background:color-mix(in_srgb,var(--on-room)_8%,transparent)] group-hover:[background:color-mix(in_srgb,var(--on-room)_14%,transparent)]" style={{ height: high }}>
            <span className="grid h-14 w-14 place-items-center rounded-full transition-transform duration-500 ease-[cubic-bezier(0.3,1.45,0.5,1)] [background:var(--on-room)] [color:var(--room)] group-hover:rotate-90 group-hover:scale-110 motion-reduce:transform-none">
              <Plus size={24} strokeWidth={1.8} aria-hidden />
            </span>
          </span>
          <span className="mt-3.5 block text-[15px] font-medium">Add PDFs</span>
        </motion.button>
      ) : null}
    </div>
  );
}

function Pile({
  item,
  index,
  total,
  width,
  place,
  stage,
  chosen,
  locked,
  blankAfter,
  number,
  slotAt,
  onChoose,
  onMoveTo,
  onRemove,
}: {
  item: MergeQueueItem;
  index: number;
  total: number;
  width: number;
  place: Place;
  stage: "desk" | "waiting" | "pile";
  chosen: boolean;
  locked: boolean;
  /** A blank page goes in after this file. */
  blankAfter: boolean;
  number: { text: string; spot: MergeSettings["numberPosition"] } | null;
  slotAt: (x: number, y: number) => number;
  onChoose: () => void;
  onMoveTo: (index: number) => void;
  onRemove: () => void;
}) {
  const calm = useReducedMotion();
  const high = width * CELL;
  const reading = item.status === "reading";
  const [held, setHeld] = useState(false);
  const card = useRef<HTMLLIElement>(null);
  const key = useRef<HTMLButtonElement>(null);
  const x = useMotionValue(place.x);
  const y = useMotionValue(place.y);
  // A pile that is moved swings a little behind the hand, and rights itself when it stops.
  const swing = useSpring(useTransform(useVelocity(x), [-1500, 1500], [-11, 11]), { stiffness: 240, damping: 16 });
  const now = useRef({ place, index, slotAt, onMoveTo, width, held: false });
  Object.assign(now.current, { place, index, slotAt, onMoveTo, width });

  useEffect(() => {
    if (now.current.held) return;
    if (calm) {
      x.set(place.x);
      y.set(place.y);
      return;
    }
    // One after the other onto the pile, like cards being gathered.
    const go = { ...SPRING, delay: stage === "pile" ? Math.min(now.current.index, 8) * 0.05 : 0 };
    const runs = [animate(x, place.x, go), animate(y, place.y, go)];
    return () => runs.forEach((run) => run.stop());
  }, [place.x, place.y, stage, calm, x, y]);

  // ---- Picking it up ----
  const drop = useRef<(() => void) | null>(null);
  useEffect(() => () => drop.current?.(), []);
  /** The press that ends a drag is not a click. */
  const dragged = useRef(false);

  function press(event: ReactPointerEvent<HTMLButtonElement>) {
    if (locked || event.button !== 0 || !event.isPrimary) return;
    const board = card.current!.parentElement!.closest<HTMLElement>(".relative")!;
    const pane = board.closest<HTMLElement>(".studio-main");
    const touch = event.pointerType !== "mouse";
    const from = { x: event.clientX, y: event.clientY };
    const at = { ...from };
    let grab = { x: 0, y: 0 };
    let frame = 0;
    let timer = 0;
    dragged.current = false;

    const follow = () => {
      // Near an edge the desk scrolls along.
      const own = window.matchMedia("(min-width: 1024px)").matches && pane;
      const view = own ? pane.getBoundingClientRect() : { top: 60, bottom: window.innerHeight - 90 };
      const pull = at.y < view.top + 70 ? at.y - view.top - 70 : at.y > view.bottom - 70 ? at.y - view.bottom + 70 : 0;
      if (pull) (own ? pane : window).scrollBy(0, pull * 0.16);
      const box = board.getBoundingClientRect();
      x.set(at.x - box.left - grab.x);
      y.set(at.y - box.top - grab.y);
      const slot = now.current.slotAt(x.get(), y.get());
      if (slot !== now.current.index) now.current.onMoveTo(slot);
      frame = requestAnimationFrame(follow);
    };
    const pick = () => {
      const box = board.getBoundingClientRect();
      grab = { x: at.x - box.left - x.get(), y: at.y - box.top - y.get() };
      now.current.held = true;
      dragged.current = true;
      setHeld(true);
      frame = requestAnimationFrame(follow);
    };
    const move = (next: PointerEvent) => {
      if (next.pointerId !== event.pointerId) return;
      at.x = next.clientX;
      at.y = next.clientY;
      if (now.current.held || Math.hypot(at.x - from.x, at.y - from.y) < SLACK) return;
      // A finger that moves at once is scrolling the page.
      if (touch) stop();
      else pick();
    };
    /** Once a finger holds a pile, the page under it stays where it is. */
    const still = (next: TouchEvent) => now.current.held && next.preventDefault();
    const stop = () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
      window.removeEventListener("touchmove", still);
      drop.current = null;
      if (!now.current.held) return;
      now.current.held = false;
      setHeld(false);
      animate(x, now.current.place.x, SPRING);
      animate(y, now.current.place.y, SPRING);
    };
    drop.current = stop;
    if (touch) {
      timer = window.setTimeout(pick, HOLD_MS);
      window.addEventListener("touchmove", still, { passive: false });
    }
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
  }

  /** Moved with the keys: the key stays in hand although the list was put in a new order. */
  const refocus = useRef(false);
  useEffect(() => {
    if (!refocus.current) return;
    refocus.current = false;
    key.current?.focus({ preventScroll: true });
    card.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [index]);
  function onKeyDown(event: KeyboardEvent) {
    if (locked) return;
    const by = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : event.key === "ArrowRight" || event.key === "ArrowDown" ? 1 : 0;
    if (by) {
      refocus.current = index + by >= 0 && index + by < total;
      onMoveTo(index + by);
    } else if (event.key === "Delete" || event.key === "Backspace") onRemove();
    else return;
    event.preventDefault();
  }

  useEffect(() => {
    if (!chosen) return;
    const timer = window.setTimeout(() => card.current?.scrollIntoView({ block: "nearest", behavior: calm ? "auto" : "smooth" }), 80);
    return () => window.clearTimeout(timer);
  }, [chosen, calm]);

  // ---- The paper: its own shape, turned the way it will be merged ----
  const shape = item.thumbnail ? item.thumbnail.width / Math.max(1, item.thumbnail.height) : 1 / CELL;
  const w = Math.min(width, high * shape);
  const h = w / shape;
  const sideways = item.rotation % 180 !== 0;
  const fit = sideways ? Math.min(width / h, high / w, 1) : 1;
  /** As it lies there: the size of the turned paper, and how far down it goes to stand on the caption. */
  const vw = (sideways ? h : w) * fit;
  const vh = (sideways ? w : h) * fit;
  const stands = (high - vh) / 2;
  // 270 to 0 goes on round, not all the way back.
  const turn = useRef(item.rotation);
  const by = (((item.rotation - turn.current) % 360) + 360) % 360;
  turn.current += by > 180 ? by - 360 : by;

  const all = item.pages.length === item.pageCount;
  const meta = reading ? "Reading…" : all ? `${item.pageCount} ${item.pageCount === 1 ? "page" : "pages"} · ${formatBytes(item.size)}` : `Pages ${rangeLabel(item.pages)}`;
  const crooked = (chance(index + item.pageCount) - 0.5) * (stage === "pile" ? 7 : 0);

  return (
    <motion.li
      ref={card}
      aria-setsize={total}
      aria-posinset={index + 1}
      className="group absolute left-0 top-0 list-none [scroll-margin:calc(var(--ppr-top)+16px)_0_calc(var(--ppr-base,0px)+26px)]"
      style={{ x, y, width, zIndex: held ? 30 : stage === "pile" ? 20 - Math.min(19, index) : chosen ? 3 : 1 }}
      initial={calm ? false : { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0, scale: 0.8, transition: { duration: 0.18 } }}
    >
      <motion.div className="relative" style={{ height: high, rotate: swing }} initial={calm ? false : { y: -58 }} animate={{ y: held ? -10 : 0, scale: held ? 1.06 : 1 }} transition={SPRING}>
        <AnimatePresence>
          {blankAfter && stage === "desk" ? (
            <motion.span
              key="blank"
              aria-hidden
              className="absolute inset-0 flex items-end justify-center"
              initial={{ x: 0, rotate: 0, opacity: 0 }}
              animate={{ x: width * 0.2, y: 3, rotate: 6, opacity: 1 }}
              exit={{ x: 0, rotate: 0, opacity: 0 }}
              transition={SPRING}
            >
              <span className="ppr-sheet" style={{ width: vw * 0.97, height: vh * 0.97 }} />
            </motion.span>
          ) : null}
        </AnimatePresence>
        <button
          ref={key}
          type="button"
          data-light
          onPointerDown={press}
          onClick={() => {
            if (dragged.current) dragged.current = false;
            else if (!reading && !locked) onChoose();
          }}
          onKeyDown={onKeyDown}
          onContextMenu={(event) => held && event.preventDefault()}
          aria-expanded={chosen}
          aria-label={`${item.name}, ${index + 1} of ${total}. Choose its pages. Arrow keys move it.`}
          className={`ppr-hit absolute inset-0 select-none [-webkit-touch-callout:none] ${locked ? "cursor-default" : held ? "cursor-grabbing" : "cursor-grab"}`}
        >
          <span className="ppr-slot h-full">
            <span className="ppr-lean block" data-picked={chosen || undefined}>
              {/* Only the top sheet is seen to turn: the light keeps falling on the pile from the same side. */}
              <motion.span className="block" style={{ width: vw, height: vh, y: stands }} initial={false} animate={{ rotate: crooked }} transition={calm ? { duration: 0 } : SPRING}>
                <PaperPile
                  src={item.thumbnail?.dataUrl}
                  pages={reading ? 1 : item.pages.length}
                  seed={item.pageCount}
                  lay={(sheet) => (
                    <motion.span
                      className="absolute block"
                      style={{ width: w, height: h, left: (vw - w) / 2, top: (vh - h) / 2 }}
                      initial={false}
                      animate={{ rotate: turn.current, scale: fit }}
                      transition={calm ? { duration: 0 } : SPRING}
                    >
                      {sheet}
                    </motion.span>
                  )}
                />
              </motion.span>
              {number ? (
                <span className={`fb-num absolute z-[2] w-fit rounded-full bg-[#1f1500] px-2 py-[3px] text-[12px] font-medium leading-none text-[#ffe9b8] ${CORNER[number.spot]}`} style={{ translate: `0 ${stands}px` }}>
                  {number.text}
                </span>
              ) : null}
            </span>
          </span>
        </button>
        {locked ? null : (
          <button
            type="button"
            onClick={onRemove}
            aria-label={`Remove ${item.name}`}
            title="Remove"
            data-slot="doc-remove"
            className={`ppr-cream absolute z-[4] grid h-9 w-9 [@media(pointer:coarse)]:h-10 [@media(pointer:coarse)]:w-10 place-items-center rounded-full bg-raised text-ink opacity-0 shadow-[0_1px_2px_rgb(var(--ppr-shade)/0.3),0_8px_14px_-6px_rgb(var(--ppr-shade)/0.6)] transition-[opacity,transform] duration-200 hover:scale-110 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:opacity-100 ${held ? "!opacity-0" : ""}`}
            style={{ right: Math.max(-12, (width - vw) / 2 - 12), top: Math.max(-14, high - vh - 16) }}
          >
            <X size={16} strokeWidth={2} aria-hidden />
          </button>
        )}
      </motion.div>

      <div className={`mt-3 flex items-start gap-2.5 transition-opacity duration-200 ${stage === "desk" ? "" : "opacity-0"}`}>
        <span aria-hidden className="app-count pointer-events-none shrink-0 leading-[1.15]">
          {index + 1}
        </span>
        <span className="min-w-0 flex-1 pt-[3px]">
          <span className="block truncate text-[14.5px] font-medium leading-tight" title={item.name}>
            {item.name}
          </span>
          <span className="fb-num mt-0.5 block truncate text-[13.5px] text-[color:var(--on-room-2)]" title={meta}>
            {meta}
          </span>
        </span>
      </div>
    </motion.li>
  );
}
