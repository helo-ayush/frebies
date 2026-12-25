"use client";

import { useLayoutEffect, useRef, useState, type CSSProperties, type MutableRefObject } from "react";
import { ArrowLeft, ArrowRight, Plus, RotateCw, Trash2 } from "lucide-react";
import type { StudioImage } from "@/components/tool/studio/types";
import { stripSource } from "@/components/tool/studio/useImageQueue";
import type { PdfSettings } from "./model";
import { PageSheet, sheetAspect } from "./PageSheet";
import { LANDING, calm, usePageDrag } from "./usePageDrag";

/** Nobody puts photos down perfectly straight: every page lies a little askew, always the same way. */
function leanOf(id: string): number {
  let seed = 7;
  for (const letter of id) seed = (seed * 31 + letter.charCodeAt(0)) % 997;
  return ((seed % 41) - 20) / 11;
}

/** The room between two places, and the line with the name under a page: see to-pdf.css. */
const GAP = { x: 32, y: 20, name: 52 };

/** The largest places that let `count` pages and the empty one lie on the table without scrolling. */
function placesFor(count: number, width: number, height: number): { size: number; columns: number } {
  const cells = count + 1;
  let best = { size: 0, columns: 1 };
  let largest = 0;
  for (let columns = 1; columns <= cells; columns += 1) {
    const rows = Math.ceil(cells / columns);
    const size = Math.floor(Math.min((width - (columns - 1) * GAP.x) / columns, (height - (rows - 1) * GAP.y) / rows - GAP.name));
    // Hardly smaller but in fewer rows is the calmer table: two pages and the empty place lie side by side.
    if (size > largest * 0.9) best = { size, columns };
    largest = Math.max(largest, size);
  }
  // Smaller than this a page cannot be read; then the table scrolls.
  if (best.size < 150) return { size: 150, columns: Math.max(1, Math.floor((width + GAP.x) / (150 + GAP.x))) };
  return { ...best, size: Math.min(340, best.size) };
}

/** The pages lying on the table, to put in order, turn and take away. */
export function PageTable({
  items,
  turns,
  settings,
  seen,
  onOpen,
  onMove,
  onStep,
  onTurn,
  onRemove,
  onAdd,
}: {
  items: readonly StudioImage[];
  turns: Record<string, number>;
  settings: PdfSettings;
  /** Pages that already lie on the table: they do not fall in again when the view comes back. */
  seen: MutableRefObject<Set<string>>;
  onOpen: (id: string) => void;
  onMove: (id: string, to: number) => void;
  onStep: (id: string, direction: -1 | 1) => void;
  onTurn: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
}) {
  const [said, setSaid] = useState("");
  const leaving = useRef(new Set<string>());
  const say = (id: string, to: number) => setSaid(`${items.find((item) => item.id === id)?.file.name ?? "The page"} is now page ${to + 1} of ${items.length}`);
  const drag = usePageDrag(items.map((item) => item.id), (id, to) => { onMove(id, to); say(id, to); }, seen);
  const count = items.length;

  const table = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState({ width: 775, height: 580 });
  useLayoutEffect(() => {
    const node = table.current;
    if (!node) return;
    // The padding of .tp-pages and the heading above it are not table.
    const measure = () => setRoom({ width: node.clientWidth - 56, height: node.clientHeight - 128 });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const places = placesFor(count, room.width, room.height);

  function turn(id: string) {
    onTurn(id);
    if (calm()) return;
    // The sheet itself turns: it starts where it lay and lands a quarter further on.
    drag.nodeOf(id)?.querySelector(".tp-sheet")?.animate([{ rotate: "-90deg", scale: "0.92" }, { rotate: "0deg", scale: "1" }], { duration: 520, easing: LANDING });
  }

  async function takeAway(id: string) {
    if (leaving.current.has(id)) return;
    leaving.current.add(id);
    const node = drag.nodeOf(id);
    if (node && !calm()) {
      await node
        .animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(26px) rotate(9deg) scale(0.82)" }], { duration: 170, easing: "ease-in", fill: "forwards" })
        .finished.catch(() => undefined);
    }
    leaving.current.delete(id);
    onRemove(id);
  }

  return (
    <div ref={table} className="studio-main tp-scroll">
      <div className="tp-lay">
        <p className="tp-head tp-quiet">{count > 1 ? "Drag them into order" : null}</p>
        <p role="status" className="sr-only">{said}</p>
        <ul ref={drag.list} aria-label="Pages in this PDF" className="tp-pages" style={{ "--tp-size": `${places.size}px`, "--tp-columns": places.columns } as CSSProperties}>
          {items.map((item, index) => {
            const at = drag.orderOf(item.id);
            const page = (at ?? index) + 1;
            const aspect = sheetAspect(item, turns[item.id] ?? 0, settings);
            return (
              <li
                key={item.id}
                ref={drag.pageRef(item.id)}
                data-light
                className="tp-page"
                style={{ order: at, "--lean": `${leanOf(item.id)}deg` } as CSSProperties}
                onPointerDown={(event) => drag.pick(event, item.id)}
              >
                <div
                  role="button"
                  tabIndex={0}
                  data-slot="page-item"
                  aria-label={`Preview page ${page}: ${item.file.name}`}
                  title={item.file.name}
                  className="tp-spot"
                  onClick={() => { if (!drag.wasDrag()) onOpen(item.id); }}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    onOpen(item.id);
                  }}
                >
                  <span className="tp-sheet" style={{ aspectRatio: String(aspect), [aspect >= 1 ? "width" : "height"]: "100%" }}>
                    <PageSheet src={stripSource(item)} turn={turns[item.id] ?? 0} settings={settings} number={`${page} / ${count}`} />
                  </span>
                </div>
                {/* The page's name; on hover or focus its keys take the same place, so nothing moves. */}
                <div className="tp-foot">
                  <p className="tp-name">
                    <span className="fb-num">{page}</span>
                    <span className="min-w-0 truncate">{item.file.name}</span>
                  </p>
                  <div data-keys className="tp-keys">
                    <button type="button" onClick={() => { onStep(item.id, -1); say(item.id, index - 1); }} disabled={index === 0} aria-label={`Move page ${index + 1} earlier`} title="Move earlier">
                      <ArrowLeft size={17} strokeWidth={1.9} aria-hidden />
                    </button>
                    <button type="button" onClick={() => { onStep(item.id, 1); say(item.id, index + 1); }} disabled={index === count - 1} aria-label={`Move page ${index + 1} later`} title="Move later">
                      <ArrowRight size={17} strokeWidth={1.9} aria-hidden />
                    </button>
                    <button type="button" onClick={() => turn(item.id)} aria-label={`Rotate page ${index + 1} 90° clockwise`} title="Turn">
                      <RotateCw size={16} strokeWidth={1.9} aria-hidden />
                    </button>
                    <button type="button" onClick={() => void takeAway(item.id)} data-slot="page-remove" aria-label={`Remove page ${index + 1}`} title="Take it away">
                      <Trash2 size={16} strokeWidth={1.9} aria-hidden />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
          <li className="tp-page" style={{ order: drag.heldId ? count + 1 : undefined }}>
            <button type="button" onClick={onAdd} className="tp-add" aria-label="Add images">
              <Plus size={30} strokeWidth={1.3} aria-hidden />
              <span>Add images</span>
            </button>
          </li>
        </ul>
      </div>
    </div>
  );
}
