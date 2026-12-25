"use client";

import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  Copy,
  FilePlus2,
  Loader2,
  Minus,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Trash2,
  Undo2,
} from "lucide-react";
import { FindBar } from "./FindBar";
import { PageView } from "./PageView";
import { toPage } from "./interact";
import { pageBox, shownSize, type Page } from "./model";
import { useEditor, type EditorStore } from "./store";
import { MenuRow, Pop } from "./ui";
import type { RenderQueue } from "@/components/tool/viewer/render-queue";

const PT_TO_PX = 96 / 72;
const MIN = 0.15;
const MAX = 6;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Where dropped files will go. */
export type Place = { kind: "page"; page: Page; x: number; y: number; index: number } | { kind: "gap"; index: number };

/** What is being dragged in, as far as the browser tells before it lands. */
function carried(event: DragEvent): "file" | "image" | "both" | null {
  const { types, items } = event.dataTransfer;
  if (![...types].includes("Files")) return null;
  const kinds = [...items].filter((item) => item.kind === "file").map((item) => item.type);
  if (kinds.length > 0 && kinds.every((type) => type.startsWith("image/"))) return "image";
  if (kinds.length > 0 && kinds.every((type) => !type.startsWith("image/"))) return "file";
  return "both";
}

const ICON = { size: 16, strokeWidth: 1.9, "aria-hidden": true } as const;

/** The pages, one under the other, with room to add more between them. */
export function Stage({
  store,
  queue,
  onAddFiles,
  onDropFiles,
}: {
  store: EditorStore;
  queue: RenderQueue;
  onAddFiles: (at: number) => void;
  onDropFiles: (files: File[], place: Place) => void;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [drop, setDrop] = useState<{ place: Place; kind: "file" | "image" | "both" } | null>(null);
  const pages = useEditor(store, (s) => s.doc.pages);
  const zoom = useEditor(store, (s) => s.view.zoom);
  const fit = useEditor(store, (s) => s.view.fit);
  const goTo = useEditor(store, (s) => s.view.goTo);
  const find = useEditor(store, (s) => s.view.find.open);
  const busy = useEditor(store, (s) => s.view.busy);
  const tool = useEditor(store, (s) => s.view.tool);
  const note = useEditor(store, (s) => s.view.note);
  const rulers = useEditor(store, (s) => s.view.prefs.rulers);
  const painter = useEditor(store, (s) => s.view.painter !== null);
  const canUndo = useEditor(store, (s) => s.canUndo);
  const canRedo = useEditor(store, (s) => s.canRedo);

  // Said once, and gone again.
  useEffect(() => {
    if (!note) return;
    const timer = setTimeout(() => {
      if (store.view.note?.n === note.n) store.setView({ note: null });
    }, 4200);
    return () => clearTimeout(timer);
  }, [note, store]);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    store.scroller = node;
    const measure = () => setBox({ w: node.clientWidth, h: node.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (store.scroller === node) store.scroller = null;
    };
  }, [store]);

  // ------------------------------------------------------------ zoom
  const pad = box.w < 560 ? 10 : 34;
  const widest = pages.reduce((max, page) => Math.max(max, shownSize(page).w), 1);
  const tallest = pages.reduce((max, page) => Math.max(max, shownSize(page).h), 1);
  const wanted =
    box.w === 0
      ? null
      : fit === "width"
        ? clamp(Math.min(box.w - pad * 2, 980) / widest, MIN, MAX)
        : fit === "page"
          ? clamp(Math.min((box.h - 70) / tallest, (box.w - pad * 2) / widest), MIN, MAX)
          : null;

  useLayoutEffect(() => {
    if (wanted !== null && Math.abs(wanted - store.view.zoom) > 0.0005) store.setView({ zoom: wanted });
  }, [wanted, store]);

  // The same spot stays in view while the scale changes: the one under the pointer, or the middle.
  const last = useRef(zoom);
  const focus = useRef<{ x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const node = scroller.current;
    const from = last.current;
    last.current = zoom;
    if (!node || from === zoom || box.w === 0) return;
    // At the very top, the top stays.
    if (!focus.current && node.scrollTop < 2) return;
    const at = focus.current ?? { x: node.clientWidth / 2, y: node.clientHeight / 2 };
    focus.current = null;
    const ratio = zoom / from;
    node.scrollTop = (node.scrollTop + at.y) * ratio - at.y;
    node.scrollLeft = (node.scrollLeft + at.x) * ratio - at.x;
  }, [zoom]); // eslint-disable-line react-hooks/exhaustive-deps

  const zoomTo = useCallback((next: number) => store.setView({ fit: null, zoom: clamp(next, MIN, MAX) }), [store]);

  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const rect = node.getBoundingClientRect();
      focus.current = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      zoomTo(store.view.zoom * Math.exp(-clamp(event.deltaY, -120, 120) * 0.0045));
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, [store, zoomTo]);

  // ------------------------------------------------------------ where we are
  const frame = useRef(0);
  const onScroll = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const node = scroller.current;
      if (!node) return;
      const line = node.getBoundingClientRect().top + node.clientHeight * 0.4;
      const list = store.doc.pages;
      let low = 0;
      let high = list.length - 1;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const rect = store.sheets.get(list[middle].id)?.getBoundingClientRect();
        if (rect && rect.top <= line) low = middle;
        else high = middle - 1;
      }
      const at = list[low]?.id;
      if (at && at !== store.view.page) store.setView({ page: at });
    });
  }, [store]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  useEffect(() => {
    if (!goTo) return;
    let tries = 0;
    let timer = 0;
    const go = () => {
      const node = scroller.current;
      const sheet = store.sheets.get(goTo.page);
      if (!node || !sheet) {
        if (tries++ < 10) timer = window.setTimeout(go, 30);
        return;
      }
      const rect = sheet.getBoundingClientRect();
      const top = rect.top - node.getBoundingClientRect().top + node.scrollTop;
      const { zoom: z } = store.view;
      // Far away is a jump; gliding past a hundred pages helps nobody.
      const glide = (to: number) =>
        node.scrollTo({ top: to, behavior: Math.abs(to - node.scrollTop) > node.clientHeight * 4 ? "auto" : "smooth" });
      if (goTo.box) {
        const page = store.page(goTo.page);
        const y = top + (goTo.box.y - (page && page.rotate === 0 ? pageBox(page).y : 0)) * z;
        const seen = y > node.scrollTop + 60 && y + goTo.box.h * z < node.scrollTop + node.clientHeight - 60;
        if (!seen) glide(y - node.clientHeight * 0.35);
      } else glide(top - 48);
      if (store.view.page !== goTo.page) store.setView({ page: goTo.page });
    };
    go();
    return () => clearTimeout(timer);
  }, [goTo, store]);

  // ------------------------------------------------------------ files dropped here
  const placeAt = (event: DragEvent): Place => {
    const list = store.doc.pages;
    for (let i = 0; i < list.length; i += 1) {
      const rect = store.sheets.get(list[i].id)?.getBoundingClientRect();
      if (!rect) continue;
      if (event.clientY < rect.top) return { kind: "gap", index: i };
      if (event.clientY <= rect.bottom) {
        const index = event.clientY < rect.top + rect.height / 2 ? i : i + 1;
        if (event.clientX >= rect.left && event.clientX <= rect.right)
          return { kind: "page", page: list[i], ...toPage(store, list[i], event.clientX, event.clientY), index };
        return { kind: "gap", index };
      }
    }
    return { kind: "gap", index: list.length };
  };

  const slot = drop && (drop.kind === "file" || drop.place.kind === "gap") ? drop.place.index : null;
  const percent = Math.round((zoom / PT_TO_PX) * 100);
  const narrow = box.w > 0 && box.w < 520;

  return (
    <div className="ped-fade relative min-h-0 min-w-0 flex-1">
      <div
        ref={scroller}
        data-slot="pdf-editor"
        tabIndex={-1}
        onScroll={onScroll}
        onPointerDown={(event) => {
          if (event.target instanceof HTMLElement && !event.target.closest("[data-page], button, input, select, a"))
            store.select([]);
        }}
        onDragOver={(event) => {
          const kind = carried(event);
          if (!kind) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDrop({ place: placeAt(event), kind });
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(null);
        }}
        onDrop={(event) => {
          const files = [...event.dataTransfer.files];
          setDrop(null);
          if (files.length === 0) return;
          event.preventDefault();
          onDropFiles(files, placeAt(event));
        }}
        className={`ped-scroll studio-main ${tool === "select" ? "" : "select-none"} ${painter ? "[&_[data-kind=text]]:!cursor-copy" : ""}`}
      >
        <div
          className={`mx-auto flex w-max min-w-full flex-col items-center px-2.5 pb-28 pt-0.5 ${rulers ? "sm:px-9" : "sm:px-4"}`}
        >
          {box.w > 0
            ? pages.map((page, i) => (
                <PageItem
                  key={page.id}
                  store={store}
                  page={page}
                  index={i}
                  count={pages.length}
                  zoom={zoom}
                  queue={queue}
                  lit={slot === i}
                  aimed={Boolean(
                    drop && drop.kind !== "file" && drop.place.kind === "page" && drop.place.page.id === page.id,
                  )}
                  onAddFiles={onAddFiles}
                />
              ))
            : null}
          {box.w > 0 ? (
            <End store={store} width={Math.min(box.w - 24, 620)} lit={slot === pages.length} onAddFiles={onAddFiles} />
          ) : null}
        </div>
      </div>

      {drop ? (
        <p className="ped-say pointer-events-none absolute left-1/2 top-3 z-[7] -translate-x-1/2 whitespace-nowrap px-5 py-3 font-medium">
          {drop.kind === "file"
            ? slot === pages.length
              ? "Add its pages at the end"
              : `Add its pages before page ${(slot ?? 0) + 1}`
            : drop.place.kind === "page"
              ? "Put the picture here"
              : "Add as a new page"}
        </p>
      ) : null}

      {find ? <FindBar store={store} /> : null}

      {note ? (
        <p
          role="status"
          className="ped-say pointer-events-none absolute bottom-[78px] left-1/2 z-[6] w-max max-w-[min(92%,520px)] -translate-x-1/2 px-5 py-3"
        >
          {note.text}
        </p>
      ) : null}

      {busy && !busy.label.startsWith("Saving") ? (
        <p
          role="status"
          className="ped-say absolute left-1/2 top-3 z-[6] -translate-x-1/2 whitespace-nowrap px-5 py-3"
        >
          <Loader2 size={16} className="animate-spin" aria-hidden />
          {busy.label}
        </p>
      ) : null}

      <PageNav store={store} />

      {/* Zoom */}
      <div
        role="group"
        aria-label="Zoom"
        className={`right-4 max-sm:right-2 ${FLOAT}`}
      >
        <button
          type="button"
          aria-label="Undo"
          title="Undo (Ctrl Z)"
          disabled={!canUndo}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => store.undo()}
          className={NAV_KEY}
        >
          <Undo2 size={16} strokeWidth={1.9} aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Redo"
          title="Redo (Ctrl Y)"
          disabled={!canRedo}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => store.redo()}
          className={NAV_KEY}
        >
          <Redo2 size={16} strokeWidth={1.9} aria-hidden />
        </button>
        <span aria-hidden className="mx-1.5 h-[18px] w-px shrink-0 bg-line-strong/60 max-sm:mx-0.5" />
        <button type="button" aria-label="Zoom out" onClick={() => zoomTo(zoom / 1.2)} className={NAV_KEY}>
          <Minus size={16} strokeWidth={1.9} aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => zoomTo(PT_TO_PX)}
          title="Show actual size"
          aria-label={`Zoom ${percent}%. Show actual size`}
          className={`ped-round fb-num !min-w-[54px] text-[14px] font-medium !text-ink ${narrow ? "!hidden" : ""}`}
        >
          {percent}%
        </button>
        <button type="button" aria-label="Zoom in" onClick={() => zoomTo(zoom * 1.2)} className={NAV_KEY}>
          <Plus size={16} strokeWidth={1.9} aria-hidden />
        </button>
        {(["width", "page"] as const).map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={fit === option}
            onClick={() => store.setView({ fit: option })}
            title={option === "width" ? "Fit the width" : "Fit the whole page"}
            className={`ped-text ${fit === option ? "" : "text-muted hover:text-ink"} ${narrow ? "!px-3" : ""} ${
              narrow && option === "page" ? "!hidden" : ""
            }`}
          >
            {narrow ? "Fit" : option === "width" ? "Fit width" : "Fit page"}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The two small bars that float over the pages. */
const FLOAT = "ped-pill absolute bottom-4 z-[3] gap-0.5 p-[5px] max-sm:bottom-2.5 max-sm:gap-0 max-sm:p-[3px]";
// On a phone both bars have to stand side by side.
// On the narrowest phones the two pills only fit side by side with slightly slimmer keys.
const NAV_KEY = "ped-round !px-0 max-[389px]:!min-w-9";

function PageNav({ store }: { store: EditorStore }) {
  const pages = useEditor(store, (s) => s.doc.pages);
  const current = useEditor(store, (s) => s.view.page);
  const [typed, setTyped] = useState<string | null>(null);
  const at = Math.max(
    0,
    pages.findIndex((page) => page.id === current),
  );
  const go = (index: number) => {
    const page = pages[clamp(index, 0, pages.length - 1)];
    if (page) store.show(page.id);
  };
  return (
    <div className={`left-4 max-sm:left-2 ${FLOAT}`}>
      <button
        type="button"
        aria-label="Previous page"
        disabled={at <= 0}
        onClick={() => go(at - 1)}
        className={NAV_KEY}
      >
        <ChevronLeft size={16} aria-hidden />
      </button>
      <label className="fb-num flex h-9 items-center rounded-full pr-2.5 max-[389px]:pr-1 [@media(pointer:coarse)]:h-10 text-[14px] transition-colors focus-within:bg-hover hover:bg-hover">
        <span className="sr-only">Page</span>
        <input
          inputMode="numeric"
          value={typed ?? String(at + 1)}
          onFocus={(event) => {
            setTyped(String(at + 1));
            event.currentTarget.select();
          }}
          onChange={(event) => setTyped(event.target.value.replace(/\D/g, ""))}
          onBlur={() => setTyped(null)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            const next = Number.parseInt(typed ?? "", 10);
            if (Number.isFinite(next)) go(next - 1);
            event.currentTarget.blur();
          }}
          aria-label={`Page number, of ${pages.length}`}
          className="w-7 bg-transparent text-right font-medium outline-none focus-visible:outline-none"
        />
        <span className="pl-1 text-muted">/ {pages.length}</span>
      </label>
      <button
        type="button"
        aria-label="Next page"
        disabled={at >= pages.length - 1}
        onClick={() => go(at + 1)}
        className={NAV_KEY}
      >
        <ChevronRight size={16} aria-hidden />
      </button>
    </div>
  );
}

/** One page with the key before it and the keys above it. Far from the screen it is only its size. */
const PageItem = memo(function PageItem({
  store,
  page,
  index,
  count,
  zoom,
  queue,
  lit,
  aimed,
  onAddFiles,
}: {
  store: EditorStore;
  page: Page;
  index: number;
  count: number;
  zoom: number;
  queue: RenderQueue;
  lit: boolean;
  aimed: boolean;
  onAddFiles: (at: number) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const held = useEditor(
    store,
    (s) => s.view.selection.length > 0 && s.view.selection.some((id) => page.objects.includes(id)),
  );

  useEffect(() => {
    const node = root.current;
    if (!node) return;
    let timer = 0;
    // A page that only flies past is never built.
    const observer = new IntersectionObserver(
      (entries) => {
        const now = entries[entries.length - 1].isIntersecting;
        clearTimeout(timer);
        timer = window.setTimeout(() => setNear(now), now ? 90 : 400);
      },
      { root: store.scroller, rootMargin: "700px 0px" },
    );
    observer.observe(node);
    return () => {
      clearTimeout(timer);
      observer.disconnect();
    };
  }, [store]);

  const here = near || held;
  // The ruler lies over the page, so the page's name moves up for it.
  const rulers = useEditor(store, (s) => s.view.prefs.rulers);
  return (
    <div ref={root} className="group/page flex flex-col items-center">
      {here || lit ? (
        <Gap store={store} index={index} lit={lit} first={index === 0} onAddFiles={onAddFiles} />
      ) : (
        <div className={index === 0 ? "h-4" : "h-14"} />
      )}
      {here ? (
        <PageHead store={store} page={page} index={index} count={count} width={shownSize(page).w * zoom} />
      ) : (
        <div className="h-10" />
      )}
      <div className={`relative ${rulers ? "mt-4" : ""}`}>
        <PageView store={store} page={page} index={index} count={count} zoom={zoom} queue={queue} near={here} />
        {aimed ? (
          <span
            aria-hidden
            className="pointer-events-none absolute inset-0 z-[5] border-[3px] border-accent bg-accent/[0.06]"
          />
        ) : null}
      </div>
    </div>
  );
});

function AddMenu({
  store,
  index,
  onAddFiles,
  close,
}: {
  store: EditorStore;
  index: number;
  onAddFiles: (at: number) => void;
  close: () => void;
}) {
  return (
    <>
      <MenuRow
        label="Blank page"
        icon={<Plus size={16} aria-hidden />}
        sound="page"
        onClick={() => (store.addBlank(index), close())}
      />
      <MenuRow
        label="Document"
        hint="PDF, Word, pictures…"
        icon={<FilePlus2 size={16} aria-hidden />}
        onClick={() => (onAddFiles(index), close())}
      />
    </>
  );
}

/** Between two pages: one quiet key that adds a page right there. */
function Gap({
  store,
  index,
  lit,
  first,
  onAddFiles,
}: {
  store: EditorStore;
  index: number;
  lit: boolean;
  first: boolean;
  onAddFiles: (at: number) => void;
}) {
  return (
    <div className={`relative flex w-full items-center justify-center ${first ? "h-4" : "h-14"}`}>
      {lit ? <span aria-hidden className={`ped-slot inset-x-0 h-[5px] ${first ? "top-2" : "top-[26px]"}`} /> : null}
      {first ? null : (
        <Pop
          label="Add a page here"
          width={250}
          button={(open, toggle, ref) => (
            <button
              ref={ref}
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className={`ped-bare ${lit ? "opacity-0" : ""}`}
            >
              <Plus size={15} strokeWidth={1.9} aria-hidden />
              Add a page here
            </button>
          )}
        >
          {(close) => <AddMenu store={store} index={index} onAddFiles={onAddFiles} close={close} />}
        </Pop>
      )}
    </div>
  );
}

function PageHead({
  store,
  page,
  index,
  count,
  width,
}: {
  store: EditorStore;
  page: Page;
  index: number;
  count: number;
  width: number;
}) {
  const on = useEditor(store, (s) => s.view.page === page.id);
  return (
    <div className="flex h-10 items-center justify-between" style={{ width: Math.max(width, 290) }}>
      <span className={`fb-num whitespace-nowrap text-[14px] ${on ? "font-medium" : "text-[var(--ped-on-2)]"}`}>
        Page {index + 1}
      </span>
      <div
        role="group"
        aria-label={`Page ${index + 1}`}
        className="flex transition-opacity focus-within:opacity-100 group-hover/page:opacity-100 [@media(hover:hover)]:opacity-0"
      >
        {(
          [
            ["Move up", ArrowUp, () => store.movePages([page.id], index - 1), index === 0],
            ["Move down", ArrowDown, () => store.movePages([page.id], index + 2), index === count - 1],
            ["Turn left", RotateCcw, () => store.rotatePages([page.id], -90), false],
            ["Turn right", RotateCw, () => store.rotatePages([page.id], 90), false],
            ["Duplicate this page", Copy, () => store.duplicatePages([page.id]), false],
            ["Delete this page", Trash2, () => store.deletePages([page.id]), count < 2],
          ] as const
        ).map(([label, Icon, run, off]) => (
          <button
            key={label}
            type="button"
            title={label}
            aria-label={label}
            disabled={off}
            data-slot={label.startsWith("Delete") ? "page-remove" : undefined}
            onMouseDown={(event) => event.preventDefault()}
            onClick={run}
            className={`ped-bare !px-0 ${label.startsWith("Delete") ? "hover:!bg-danger-soft hover:!text-danger" : ""}`}
          >
            <Icon {...ICON} />
          </button>
        ))}
      </div>
    </div>
  );
}

/** After the last page: two loose sheets, one empty and one that opens a file. The same size at every zoom. */
function End({
  store,
  width,
  lit,
  onAddFiles,
}: {
  store: EditorStore;
  width: number;
  lit: boolean;
  onAddFiles: (at: number) => void;
}) {
  const count = useEditor(store, (s) => s.doc.pages.length);
  return (
    <div
      data-slot="add-pages"
      className={`mt-14 flex shrink-0 flex-wrap items-center justify-center gap-x-12 gap-y-8 rounded-[28px] px-6 py-7 transition-colors ${lit ? "bg-accent/15" : ""}`}
      style={{ width }}
    >
      <div className="max-w-[210px] max-sm:text-center">
        <p className="app-h2 !text-[26px]">{lit ? "Let go" : "Add more pages"}</p>
        <p className="mt-2 text-[14px] leading-snug text-[var(--ped-on-2)]">Or drop a document or pictures here.</p>
      </div>
      <div className="flex gap-5">
        <button
          type="button"
          data-sound="page"
          onClick={() => store.addBlank()}
          className="ped-spare"
          style={{ "--ped-lean": "-2deg" } as CSSProperties}
        >
          <Plus size={26} strokeWidth={1.3} aria-hidden />
          <span className="text-[14px] font-medium leading-tight">Blank page</span>
        </button>
        <button
          type="button"
          onClick={() => onAddFiles(count)}
          className="ped-spare"
          style={{ "--ped-lean": "1.6deg" } as CSSProperties}
        >
          <span aria-hidden className="absolute inset-x-[14px] top-[18px] grid gap-[9px]">
            {[62, 100, 88, 96, 70].map((line) => (
              <span key={line} className="h-[3px] rounded-full bg-[#e6ddca]" style={{ width: `${line}%` }} />
            ))}
          </span>
          <span className="text-[14px] font-medium leading-tight">Document</span>
        </button>
      </div>
    </div>
  );
}
