"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, RotateCw } from "lucide-react";
import { parseRanges, pagesOf, rangeLabel } from "../model";
import { sheetWidth, usePagePicture, usePdfDocument } from "../PdfPages";
import { BlankLines } from "../PaperPile";
import { FIELD } from "../DocumentKit";
import type { MergeQueueItem } from "./useMergeQueue";

const plain = (pages: number[]) => rangeLabel(pages, true).replace(/–/g, "-");

/** The chosen file, open on the edge of the desk: which of its pages go in, which way up, and its place in the order. */
export function MergeTray({
  item,
  index,
  total,
  onRange,
  onRotate,
  onMove,
  onClose,
}: {
  item: MergeQueueItem;
  index: number;
  total: number;
  onRange: (value: string) => void;
  onRotate: (rotation: number) => void;
  onMove: (delta: number) => void;
  onClose: () => void;
}) {
  const kept = useMemo(() => new Set(item.pages), [item.pages]);
  const wrong = parseRanges(item.range, item.pageCount).length === 0;
  const odd = pagesOf(item.pageCount).filter((page) => page % 2 === 1);
  const even = pagesOf(item.pageCount).filter((page) => page % 2 === 0);
  const word = "h-[38px] rounded-full px-3.5 text-[14px] font-medium text-muted transition-colors hover:bg-hover hover:text-ink disabled:pointer-events-none disabled:opacity-40";
  const same = (pages: number[]) => pages.length === kept.size && pages.every((page) => kept.has(page));

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => event.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <section
      aria-label={`Pages of ${item.name}`}
      className="ppr-cream ppr-land w-full max-w-[720px] rounded-[24px] bg-raised p-2.5 shadow-[0_1px_2px_rgb(var(--ppr-shade)/0.25),0_24px_44px_-16px_rgb(var(--ppr-shade)/0.8)]"
    >
      <div className="flex items-center gap-1 pl-3">
        <p className="min-w-0 flex-1 truncate text-[15px] font-medium" title={item.name}>
          {item.name}
          <span className="fb-num pl-2.5 font-normal text-muted">
            {kept.size} of {item.pageCount}
          </span>
        </p>
        <button type="button" onClick={() => onRotate((item.rotation + 90) % 360)} title="Turn the pages" aria-label={`Turn the pages of ${item.name}. Now ${item.rotation} degrees`} className="ppr-key !w-auto !flex items-center gap-1.5 px-3 text-[14px]">
          <RotateCw size={16} strokeWidth={1.9} aria-hidden style={{ rotate: `${item.rotation}deg`, transition: "rotate 0.4s cubic-bezier(0.3, 1.45, 0.5, 1)" }} />
          <span className="fb-num font-medium">{item.rotation}°</span>
        </button>
        <button type="button" onClick={() => onMove(-1)} disabled={index === 0} title="Move earlier" aria-label={`Move ${item.name} earlier`} className="ppr-key">
          <ArrowLeft size={17} strokeWidth={1.9} aria-hidden />
        </button>
        <button type="button" onClick={() => onMove(1)} disabled={index === total - 1} title="Move later" aria-label={`Move ${item.name} later`} className="ppr-key">
          <ArrowRight size={17} strokeWidth={1.9} aria-hidden />
        </button>
        <button type="button" onClick={onClose} className="fb-btn ml-1 shrink-0">
          Done
        </button>
      </div>

      <PageStrip item={item} kept={kept} onKeep={(pages) => onRange(plain(pages))} />

      <div className="flex flex-wrap items-center gap-1">
        <input
          value={item.range}
          onChange={(event) => onRange(event.target.value)}
          placeholder="1-3, 5"
          spellCheck={false}
          aria-label={`Pages of ${item.name} to keep, for example 1-3, 5`}
          aria-invalid={wrong || undefined}
          className={`${FIELD} fb-num !h-[42px] !w-auto min-w-[130px] flex-1 !rounded-full`}
        />
        <span className="flex">
          <button type="button" onClick={() => onRange(plain(pagesOf(item.pageCount)))} disabled={kept.size === item.pageCount && !wrong} className={word}>
            All
          </button>
          <button type="button" onClick={() => onRange(plain(odd))} disabled={item.pageCount < 2 || same(odd)} className={word}>
            Odd
          </button>
          <button type="button" onClick={() => onRange(plain(even))} disabled={item.pageCount < 2 || same(even)} className={word}>
            Even
          </button>
        </span>
      </div>
      {wrong ? (
        <p role="alert" className="px-4 pb-1 pt-2 text-[13.5px] text-danger">
          Write page numbers like 1-3, 6.
        </p>
      ) : null}
    </section>
  );
}

const STEP = 60;

/** All pages of the file in a row, only those in view drawn. Click to leave one out; Shift-click does a run. */
function PageStrip({ item, kept, onKeep }: { item: MergeQueueItem; kept: Set<number>; onKeep: (pages: number[]) => void }) {
  const doc = usePdfDocument(item.file);
  const row = useRef<HTMLDivElement>(null);
  const last = useRef<number | null>(null);
  const [view, setView] = useState({ from: 0, to: 16 });

  const look = () => {
    const node = row.current;
    if (!node) return;
    const from = Math.max(0, Math.floor(node.scrollLeft / STEP) - 4);
    const to = Math.ceil((node.scrollLeft + node.clientWidth) / STEP) + 4;
    setView((old) => (old.from === from && old.to === to ? old : { from, to }));
  };
  useEffect(look, []);

  function toggle(page: number, run: boolean) {
    const next = new Set(kept);
    const on = !kept.has(page);
    const [from, to] = run && last.current ? [Math.min(last.current, page), Math.max(last.current, page)] : [page, page];
    for (let one = from; one <= to; one += 1) {
      if (on) next.add(one);
      else next.delete(one);
    }
    last.current = page;
    // One page has to stay, or there is nothing to merge.
    if (next.size > 0) onKeep([...next].sort((a, b) => a - b));
  }

  return (
    <div
      ref={row}
      onScroll={look}
      onWheel={(event) => {
        if (!event.deltaX && row.current) row.current.scrollLeft += event.deltaY;
      }}
      className="studio-main relative my-1.5 h-[112px] overflow-x-auto overflow-y-hidden"
    >
      <div className="relative h-full" style={{ width: item.pageCount * STEP + 16 }}>
        {pagesOf(item.pageCount)
          .slice(view.from, view.to)
          .map((page) => (
            <button
              key={page}
              type="button"
              aria-pressed={kept.has(page)}
              aria-label={`Page ${page}`}
              onClick={(event) => toggle(page, event.shiftKey)}
              className="ppr-hit absolute top-3 !w-[50px]"
              style={{ left: 12 + (page - 1) * STEP }}
            >
              <StripPage pdf={doc.pdf} page={page} on={kept.has(page)} />
              <span className={`fb-num mt-1.5 block text-center text-[12.5px] leading-none ${kept.has(page) ? "text-ink" : "text-faint"}`}>{page}</span>
            </button>
          ))}
      </div>
    </div>
  );
}

function StripPage({ pdf, page, on }: { pdf: ReturnType<typeof usePdfDocument>["pdf"]; page: number; on: boolean }) {
  const { ref, src, shape } = usePagePicture<HTMLSpanElement>(pdf, page, 120);
  return (
    <span ref={ref} className="flex h-[66px] items-center justify-center">
      <span
        className={`ppr-sheet block !rounded-[3px] !transition-[transform,opacity,box-shadow] !duration-300 ${on ? "" : "translate-y-[7px] scale-[0.86] opacity-40 !shadow-none [outline:1px_dashed_rgb(var(--c-faint))]"}`}
        style={{ width: sheetWidth(shape), aspectRatio: String(shape) }}
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={src} alt="" draggable={false} />
        ) : (
          <BlankLines />
        )}
      </span>
    </span>
  );
}
