"use client";

import { useEffect, useRef, type KeyboardEvent } from "react";
import { ChevronLeft, ChevronRight, Plus, RotateCw, Trash2 } from "lucide-react";
import type { StudioImage } from "@/components/tool/studio/types";
import { stripSource } from "@/components/tool/studio/useImageQueue";
import type { PdfSettings } from "./model";
import { PageSheet, sheetAspect } from "./PageSheet";
import { LANDING, calm } from "./usePageDrag";

/** One page at full size, the others lying in a row under it. */
export function PageReader({
  items,
  index,
  turns,
  settings,
  onSelect,
  onTurn,
  onRemove,
  onAdd,
}: {
  items: readonly StudioImage[];
  index: number;
  turns: Record<string, number>;
  settings: PdfSettings;
  onSelect: (id: string) => void;
  onTurn: (id: string) => void;
  onRemove: (id: string) => void;
  onAdd: () => void;
}) {
  const item = items[index];
  const turn = turns[item.id] ?? 0;
  const aspect = sheetAspect(item, turn, settings);
  const sheet = useRef<HTMLSpanElement>(null);
  const row = useRef<HTMLUListElement>(null);

  // The next page is laid down from its own side.
  const before = useRef({ id: item.id, index });
  useEffect(() => {
    const last = before.current;
    before.current = { id: item.id, index };
    const list = row.current;
    const node = list?.querySelector<HTMLElement>('[data-on="true"]');
    if (list && node) list.scrollTo({ left: node.offsetLeft - list.clientWidth / 2 + node.offsetWidth / 2, behavior: calm() ? "auto" : "smooth" });
    if (last.id === item.id || calm()) return;
    const side = index >= last.index ? 1 : -1;
    sheet.current?.animate(
      [{ opacity: 0, transform: `translateX(${side * 90}px) rotate(${side * 5}deg)` }, { opacity: 1, offset: 0.4 }, { opacity: 1, transform: "none" }],
      { duration: 420, easing: LANDING },
    );
  }, [item.id, index]);

  // The margin shows for a moment after it was changed, not when the page opens.
  const margin = useRef(settings.margin);
  const guide = margin.current !== settings.margin;
  useEffect(() => {
    if (!guide) return;
    const timer = window.setTimeout(() => (margin.current = settings.margin), 1500);
    return () => window.clearTimeout(timer);
  }, [guide, settings.margin]);

  function rotate() {
    onTurn(item.id);
    if (!calm()) sheet.current?.animate([{ rotate: "-90deg", scale: "0.86" }, { rotate: "0deg", scale: "1" }], { duration: 560, easing: LANDING });
  }

  function onKeyDown(event: KeyboardEvent<HTMLUListElement>) {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    const next = items[index + (event.key === "ArrowRight" ? 1 : -1)];
    if (!next) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(next.id);
    row.current?.querySelector<HTMLButtonElement>(`[data-page="${CSS.escape(next.id)}"]`)?.focus({ preventScroll: true });
  }

  return (
    <div className="tp-reader">
      <div className="tp-large">
        <span ref={sheet} className="tp-sheet" style={{ aspectRatio: String(aspect), width: `min(100cqw, ${(100 * aspect).toFixed(3)}cqh)` }}>
          <PageSheet
            src={item.preview}
            alt={`Page ${index + 1}: ${item.file.name}`}
            turn={turn}
            settings={settings}
            number={`${index + 1} / ${items.length}`}
            guide={guide}
          />
        </span>
      </div>

      <div className="tp-tray">
        <div className="tp-pill">
          <button type="button" aria-label="Previous page" title="Previous page" disabled={index === 0} onClick={() => onSelect(items[index - 1].id)}>
            <ChevronLeft size={19} strokeWidth={1.8} aria-hidden />
          </button>
          <span className="tp-count fb-num">
            <span className="sr-only">Page </span>
            {index + 1} <span className="text-muted">of {items.length}</span>
          </span>
          <button type="button" aria-label="Next page" title="Next page" disabled={index === items.length - 1} onClick={() => onSelect(items[index + 1].id)}>
            <ChevronRight size={19} strokeWidth={1.8} aria-hidden />
          </button>
          <button type="button" aria-label={`Rotate page ${index + 1} 90° clockwise`} title="Turn" onClick={rotate}>
            <RotateCw size={17} strokeWidth={1.8} aria-hidden />
          </button>
          <button type="button" data-slot="page-remove" aria-label={`Remove page ${index + 1}`} title="Take it away" onClick={() => onRemove(item.id)}>
            <Trash2 size={17} strokeWidth={1.8} aria-hidden />
          </button>
        </div>

        <ul ref={row} aria-label="Pages in this PDF" className="tp-row" onKeyDown={onKeyDown}>
          {items.map((page, at) => {
            const shape = sheetAspect(page, turns[page.id] ?? 0, settings);
            return (
              <li key={page.id} data-on={at === index}>
                <button
                  type="button"
                  data-page={page.id}
                  data-slot="queue-item"
                  aria-current={at === index ? "true" : undefined}
                  aria-label={`Show page ${at + 1}: ${page.file.name}`}
                  title={page.file.name}
                  onClick={() => onSelect(page.id)}
                >
                  <span className="tp-sheet" style={{ aspectRatio: String(shape), [shape >= 1 ? "width" : "height"]: "100%" }}>
                    <PageSheet src={stripSource(page)} turn={turns[page.id] ?? 0} settings={{ ...settings, pageNumbers: false }} number="" />
                  </span>
                </button>
              </li>
            );
          })}
          <li>
            <button type="button" onClick={onAdd} aria-label="Add images" title="Add images" className="tp-more">
              <Plus size={20} strokeWidth={1.6} aria-hidden />
            </button>
          </li>
        </ul>
      </div>
    </div>
  );
}
