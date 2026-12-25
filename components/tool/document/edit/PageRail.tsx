"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type DragEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Copy, Download, FilePlus2, GripVertical, Plus, RotateCw, Trash2, X } from "lucide-react";
import { ObjectArt, placeCss } from "./Art";
import { DecorLayer } from "./Backdrop";
import { renderClear } from "./engine/render";
import { pickUp, settle, type Hand } from "./hand";
import { shownCss, track } from "./interact";
import { mixes, pageBox, shownSize, type EditObject, type Page } from "./model";
import { useEditor, type EditorStore } from "./store";
import { BarButton, MenuRow, Pop } from "./ui";
import type { RenderQueue } from "@/components/tool/viewer/render-queue";

const WIDTH = 112;
const HEIGHT = 158;

const ThumbObject = memo(function ThumbObject({ store, id }: { store: EditorStore; id: string }) {
  const object = useEditor(store, (s) => s.doc.objects[id] as EditObject | undefined);
  if (!object || object.type === "link") return null;
  return (
    <div style={placeCss(object)}>
      <ObjectArt object={object} store={store} />
    </div>
  );
});

function ThumbArt({
  store,
  page,
  index,
  count,
  queue,
}: {
  store: EditorStore;
  page: Page;
  index: number;
  count: number;
  queue: RenderQueue;
}) {
  const holder = useRef<HTMLSpanElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const key = useEditor(store, (s) => s.backdropKey(page));
  const size = shownSize(page);
  const scale = Math.min(WIDTH / size.w, HEIGHT / size.h);
  const { paper } = page;

  useEffect(() => {
    const node = holder.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => setNear(entries.some((entry) => entry.isIntersecting)), {
      rootMargin: "300px 0px",
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!near) return;
    let off = false;
    let stop: (() => void) | null = null;
    const timer = setTimeout(() => {
      void queue(async () => {
        if (off) return;
        const item = await store.backdrop(page).catch(() => null);
        if (off || !item || !canvas.current) return;
        const viewport = item.page.getViewport({ scale: scale * Math.min(2, window.devicePixelRatio || 1) });
        const bench = document.createElement("canvas");
        bench.width = Math.max(1, Math.round(viewport.width));
        bench.height = Math.max(1, Math.round(viewport.height));
        const task = paper ? renderClear(item.page, bench, viewport) : item.page.render({ canvas: bench, viewport });
        stop = () => task.cancel();
        try {
          await task.promise;
        } catch {
          return;
        }
        if (off || !canvas.current) return;
        canvas.current.width = bench.width;
        canvas.current.height = bench.height;
        canvas.current.getContext("2d")?.drawImage(bench, 0, 0);
      });
    }, 160);
    return () => {
      off = true;
      clearTimeout(timer);
      stop?.();
    };
  }, [near, store, page, key, scale, queue, paper]);

  const box = pageBox(page);
  return (
    <span
      ref={holder}
      data-paper
      className="ped-thumb fb-ed-paper overflow-hidden"
      style={{ width: size.w * scale, height: size.h * scale, background: paper ?? "#ffffff" }}
    >
      <span
        className="absolute left-0 top-0 block"
        style={{
          width: page.w,
          height: page.h,
          transformOrigin: "0 0",
          transform: shownCss(page, scale),
          clipPath: page.box
            ? `inset(${box.y}px ${page.w - box.x - box.w}px ${page.h - box.y - box.h}px ${box.x}px)`
            : undefined,
        }}
      >
        <canvas
          ref={canvas}
          aria-hidden
          className="absolute left-0 top-0 block"
          style={{ width: page.w, height: page.h }}
        />
        {near ? (
          <>
            {page.objects
              .filter((id) => !mixes(store.doc.objects[id]))
              .map((id) => (
                <ThumbObject key={id} store={store} id={id} />
              ))}
            <span className="absolute inset-0 block" style={{ mixBlendMode: "multiply" }}>
              {page.objects
                .filter((id) => mixes(store.doc.objects[id]))
                .map((id) => (
                  <ThumbObject key={id} store={store} id={id} />
                ))}
            </span>
            <DecorLayer store={store} page={page} index={index} count={count} />
          </>
        ) : null}
      </span>
    </span>
  );
}

const Tiny = ({
  label,
  onClick,
  children,
  danger,
  disabled,
  slot,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  danger?: boolean;
  disabled?: boolean;
  slot?: string;
}) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    disabled={disabled}
    data-slot={slot}
    onClick={(event) => {
      event.stopPropagation();
      onClick();
    }}
    onPointerDown={(event) => event.stopPropagation()}
    className={`ped-round !h-[30px] !min-w-[30px] !px-0 [@media(pointer:coarse)]:!h-9 [@media(pointer:coarse)]:!min-w-9 ${danger ? "hover:!bg-danger-soft hover:!text-danger" : ""}`}
  >
    {children}
  </button>
);

/** Between two thumbnails: a page or a document can go right there. */
function Between({
  store,
  at,
  onAddFiles,
  children,
  className = "",
}: {
  store: EditorStore;
  at: number;
  onAddFiles: (at: number) => void;
  children?: React.ReactNode;
  className?: string;
}) {
  const key =
    "flex h-7 flex-1 items-center justify-center gap-1 rounded-full text-[12.5px] font-medium leading-none text-ink transition-colors hover:bg-hover";
  return (
    <div data-between={at} className={`group/gap relative flex items-center ${className}`} style={{ width: WIDTH }}>
      {children}
      <div className="ped-pill ped-between">
        <button
          type="button"
          data-sound="page"
          title="Add a blank page here"
          onClick={() => store.addBlank(at)}
          className={key}
        >
          <Plus size={12} aria-hidden />
          Page
        </button>
        <button
          type="button"
          title="Add a document here: PDF, Word, pictures and more"
          onClick={() => onAddFiles(at)}
          className={key}
        >
          <FilePlus2 size={12} aria-hidden />
          File
        </button>
      </div>
      {/* Fingers do not hover. */}
      <span className="ml-auto hidden [@media(hover:none)]:block">
        <Pop
          label="Add here"
          width={190}
          button={(open, toggle, ref) => (
            <button
              ref={ref}
              type="button"
              aria-label="Add here"
              aria-expanded={open}
              onClick={toggle}
              className="ped-bare relative z-[3] !px-0"
            >
              <Plus size={16} aria-hidden />
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuRow
                label="Blank page"
                icon={<Plus size={16} aria-hidden />}
                sound="page"
                onClick={() => (store.addBlank(at), close())}
              />
              <MenuRow
                label="Document"
                icon={<FilePlus2 size={16} aria-hidden />}
                onClick={() => (onAddFiles(at), close())}
              />
            </>
          )}
        </Pop>
      </span>
    </div>
  );
}

const Thumb = memo(function Thumb({
  store,
  page,
  index: i,
  count,
  queue,
  near,
  held,
  onGrab,
  onPick,
  onAddFiles,
}: {
  store: EditorStore;
  page: Page;
  index: number;
  count: number;
  queue: RenderQueue;
  /** Pages are about to go in right above or right below this one, which moves out of the way. */
  near: "above" | "below" | null;
  held: boolean;
  onGrab: (event: ReactPointerEvent, id: string) => void;
  onPick: (id: string, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => void;
  onAddFiles: (at: number) => void;
}) {
  const active = useEditor(store, (s) => s.view.page === page.id);
  const marked = useEditor(store, (s) => s.view.marked.includes(page.id));
  const many = useEditor(store, (s) => s.view.marked.length > 1);
  return (
    <li
      data-thumb={page.id}
      data-here={active || undefined}
      data-marked={(many && marked) || undefined}
      data-held={held || undefined}
      data-near={near ?? undefined}
      className="ped-cell group"
      style={{ "--ped-lean": `${i % 2 ? 1.1 : -1.3}deg` } as CSSProperties}
    >
      {near === "below" ? <span aria-hidden className="ped-slot inset-x-1 -top-[17px] h-1" /> : null}
      {near === "above" && i === count - 1 ? <span aria-hidden className="ped-slot inset-x-1 bottom-[9px] h-1" /> : null}
      <div className="relative" style={{ width: WIDTH }}>
        <button
          type="button"
          aria-label={`Page ${i + 1}`}
          aria-current={active ? "page" : undefined}
          aria-pressed={many ? marked : undefined}
          onPointerDown={(event) => {
            if (event.pointerType !== "touch") onGrab(event, page.id);
          }}
          onClick={(event: ReactMouseEvent) => {
            // A mouse press was handled above; this is touch and the keyboard.
            if (event.detail === 0 || (event.nativeEvent as PointerEvent).pointerType === "touch")
              onPick(page.id, event);
          }}
          onKeyDown={(event) => {
            if (event.altKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
              event.preventDefault();
              store.movePages([page.id], event.key === "ArrowUp" ? i - 1 : i + 2);
            } else if (event.key === "Delete") {
              event.stopPropagation();
              store.deletePages(many && marked ? store.view.marked : [page.id]);
            } else if (event.key === " " && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              onPick(page.id, event);
            }
          }}
          className="relative block cursor-grab rounded-[4px] outline-offset-[9px] active:cursor-grabbing"
        >
          <ThumbArt store={store} page={page} index={i} count={count} queue={queue} />
        </button>
        <div
          className={`ped-pill ped-beside ${
            many
              ? "!hidden"
              : `opacity-0 focus-within:opacity-100 group-hover:opacity-100 ${active ? "[@media(hover:none)]:opacity-100" : "[@media(hover:none)]:!hidden"}`
          }`}
        >
          <Tiny label={`Turn page ${i + 1}`} onClick={() => store.rotatePages([page.id], 90)}>
            <RotateCw size={15} strokeWidth={1.9} aria-hidden />
          </Tiny>
          <Tiny label={`Duplicate page ${i + 1}`} onClick={() => store.duplicatePages([page.id])}>
            <Copy size={15} strokeWidth={1.9} aria-hidden />
          </Tiny>
          <Tiny
            label={`Delete page ${i + 1}`}
            danger
            disabled={count < 2}
            slot="page-remove"
            onClick={() => store.deletePages([page.id])}
          >
            <Trash2 size={15} strokeWidth={1.9} aria-hidden />
          </Tiny>
        </div>
      </div>
      <Between store={store} at={i + 1} onAddFiles={onAddFiles} className="h-[52px]">
        <span className="ped-number flex w-full justify-center [@media(hover:none)]:w-auto">{i + 1}</span>
        <span
          aria-hidden
          onPointerDown={(event) => onGrab(event, page.id)}
          className="ped-bare relative z-[3] cursor-grab touch-none !px-0 [@media(hover:hover)]:!hidden"
        >
          <GripVertical size={15} />
        </span>
      </Between>
    </li>
  );
});

/** Every page, small: pick one or several, drag them to reorder, or drop files between. */
export function PageRail({
  store,
  queue,
  onAddFiles,
  onDropFiles,
  onExtract,
  onClose,
  className = "",
}: {
  store: EditorStore;
  queue: RenderQueue;
  onAddFiles: (at: number) => void;
  onDropFiles: (files: File[], at: number) => void;
  /** Saves some pages as a PDF of their own. */
  onExtract: (ids: string[]) => void;
  onClose: () => void;
  className?: string;
}) {
  const pages = useEditor(store, (s) => s.doc.pages);
  const current = useEditor(store, (s) => s.view.page);
  const marked = useEditor(store, (s) => s.view.marked);
  const list = useRef<HTMLDivElement>(null);
  const [drop, setDrop] = useState<number | null>(null);
  const [dragged, setDragged] = useState<string[]>([]);

  // Pages glide to a new place, and new ones are dealt onto the table.
  const places = useRef(new Map<string, number>());
  const hand = useRef<Hand | null>(null);
  const inHand = useRef<string[]>([]);
  useLayoutEffect(() => {
    settle([...(list.current?.querySelectorAll<HTMLElement>("[data-thumb]") ?? [])], places.current, inHand.current);
  }, [pages]);
  useEffect(() => () => hand.current?.away(), []);

  // Follow the page being worked on.
  useEffect(() => {
    if (!current || dragged.length > 0) return;
    const node = list.current?.querySelector<HTMLElement>(`[data-thumb="${current}"]`);
    const box = list.current;
    if (!node || !box) return;
    const top = node.offsetTop - box.scrollTop;
    if (top < 20 || top + node.offsetHeight > box.clientHeight - 20)
      box.scrollTo({ top: node.offsetTop - box.clientHeight / 2 + node.offsetHeight / 2, behavior: "smooth" });
  }, [current, dragged]);

  const closing = useRef(onClose);
  closing.current = onClose;
  const anchor = useRef<string | null>(null);
  const pick = useCallback(
    (id: string, event: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
      const all = store.doc.pages;
      const { marked: now, page } = store.view;
      if (event.ctrlKey || event.metaKey) {
        const base = now.length > 0 ? now : page ? [page] : [];
        const next = base.includes(id) ? base.filter((one) => one !== id) : [...base, id];
        anchor.current = id;
        store.setView({ marked: next.length > 1 ? next : [], page: next.includes(id) ? id : (next[0] ?? id) });
        return;
      }
      if (event.shiftKey) {
        const from = all.findIndex((item) => item.id === (anchor.current ?? page));
        const to = all.findIndex((item) => item.id === id);
        if (from >= 0 && to >= 0) {
          const [a, b] = from < to ? [from, to] : [to, from];
          store.setView({ marked: b > a ? all.slice(a, b + 1).map((item) => item.id) : [] });
          return;
        }
      }
      anchor.current = id;
      if (now.length > 0) store.setView({ marked: [] });
      store.show(id);
      // Over the page on small screens: out of the way once a page is picked.
      if (window.matchMedia("(max-width: 1023px)").matches) closing.current();
    },
    [store],
  );

  const slotAt = useCallback((clientY: number) => {
    const nodes = [...(list.current?.querySelectorAll<HTMLElement>("[data-thumb]") ?? [])];
    const before = nodes.findIndex((node) => {
      const rect = node.getBoundingClientRect();
      return clientY < rect.top + rect.height / 2;
    });
    return before < 0 ? nodes.length : before;
  }, []);

  const startDrag = useCallback(
    (event: ReactPointerEvent, id: string) => {
      if (event.button !== 0) return;
      const from = event.clientY;
      const keys = { ctrlKey: event.ctrlKey, metaKey: event.metaKey, shiftKey: event.shiftKey };
      let moving = false;
      let slot: number | null = null;
      let ids: string[] = [id];
      track(
        event,
        (next) => {
          if (!moving && Math.abs(next.clientY - from) < 6) return;
          if (!moving) {
            moving = true;
            const { marked: now } = store.view;
            ids = now.includes(id)
              ? store.doc.pages.filter((page) => now.includes(page.id)).map((page) => page.id)
              : [id];
            setDragged(ids);
            inHand.current = ids;
            const paper = list.current?.querySelector<HTMLElement>(`[data-thumb="${id}"] [data-paper]`);
            hand.current = paper ? pickUp(paper, ids.length, event.clientX, from) : null;
          }
          hand.current?.to(next.clientX, next.clientY);
          const box = list.current?.getBoundingClientRect();
          if (box && list.current) {
            if (next.clientY < box.top + 46) list.current.scrollTop -= 14;
            if (next.clientY > box.bottom - 46) list.current.scrollTop += 14;
          }
          slot = slotAt(next.clientY);
          setDrop(slot);
        },
        (_, cancelled) => {
          setDrop(null);
          if (!moving) {
            if (!cancelled) pick(id, keys);
            return;
          }
          if (slot !== null && !cancelled) store.movePages(ids, slot);
          const held = hand.current;
          hand.current = null;
          // The paper is laid down on its new place first, then the place shows it.
          requestAnimationFrame(() => {
            const paper = list.current?.querySelector<HTMLElement>(`[data-thumb="${id}"] [data-paper]`);
            void Promise.resolve(held?.drop(paper?.getBoundingClientRect() ?? null)).then(() => {
              inHand.current = [];
              setDragged([]);
            });
          });
        },
      );
    },
    [pick, slotAt, store],
  );

  const carries = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");
  const many = marked.length > 1;
  const inOrder = () => store.doc.pages.filter((page) => marked.includes(page.id)).map((page) => page.id);

  return (
    <aside
      aria-label="Pages"
      className={`ped-rail ped-fade ${className}`}
      onDragOver={(event) => {
        if (!carries(event)) return;
        event.preventDefault();
        setDrop(slotAt(event.clientY));
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node)) setDrop(null);
      }}
      onDrop={(event) => {
        const files = [...event.dataTransfer.files];
        const at = slotAt(event.clientY);
        setDrop(null);
        if (files.length === 0) return;
        event.preventDefault();
        onDropFiles(files, at);
      }}
    >
      <div className="flex h-14 shrink-0 items-center justify-between pl-5 pr-2 lg:hidden">
        <span className="app-h2 !text-[23px]">Pages</span>
        <button
          type="button"
          aria-label="Close pages"
          data-slot="viewer-close"
          onClick={onClose}
          className="ped-bare"
        >
          <X size={18} strokeWidth={1.9} aria-hidden />
        </button>
      </div>
      <div ref={list} className="ped-pages">
        <Between store={store} at={0} onAddFiles={onAddFiles} className="h-[34px]" />
        <ol className="flex flex-col">
          {pages.map((page, i) => (
            <Thumb
              key={page.id}
              store={store}
              page={page}
              index={i}
              count={pages.length}
              queue={queue}
              near={drop === i ? "below" : drop === i + 1 ? "above" : null}
              held={dragged.includes(page.id)}
              onGrab={startDrag}
              onPick={pick}
              onAddFiles={onAddFiles}
            />
          ))}
        </ol>
      </div>
      {many ? (
        <div className="ped-pill ped-in mx-2 mt-1 shrink-0 !block !rounded-[24px] p-1.5">
          <p className="flex items-center justify-between pl-3 text-[14px]">
            <span className="fb-num font-medium">{marked.length} pages</span>
            <button
              type="button"
              onClick={() => store.setView({ marked: [] })}
              className="ped-text !h-8 text-muted hover:text-ink"
            >
              Clear
            </button>
          </p>
          <div className="mt-0.5 flex justify-between">
            {(
              [
                ["Turn these pages", RotateCw, () => store.rotatePages(marked, 90)],
                ["Duplicate these pages", Copy, () => store.duplicatePages(inOrder())],
                ["Save these pages as a PDF", Download, () => onExtract(inOrder())],
                ["Delete these pages", Trash2, () => store.deletePages(marked)],
              ] as const
            ).map(([label, Icon, run]) => (
              <BarButton
                key={label}
                label={label}
                onClick={run}
                className={`[@media(pointer:coarse)]:!min-w-9 ${label.startsWith("Delete") ? "hover:!bg-danger-soft hover:!text-danger" : ""}`}
              >
                <Icon size={16} strokeWidth={1.9} aria-hidden />
              </BarButton>
            ))}
          </div>
        </div>
      ) : null}
      <div className="flex shrink-0 justify-center px-2 pb-3.5 pt-1">
        <Pop
          label="Add pages"
          width={220}
          button={(open, toggle, ref) => (
            <button
              ref={ref}
              type="button"
              aria-expanded={open}
              onClick={toggle}
              className="ped-bare !h-[38px] !px-4 !text-[14px] !text-[var(--ped-on)]"
            >
              <Plus size={16} aria-hidden />
              Add pages
            </button>
          )}
        >
          {(close) => (
            <>
              <MenuRow
                label="Blank page"
                icon={<Plus size={16} aria-hidden />}
                sound="page"
                onClick={() => (store.addBlank(), close())}
              />
              <MenuRow
                label="Document"
                hint="PDF, Word…"
                icon={<FilePlus2 size={16} aria-hidden />}
                onClick={() => (onAddFiles(pages.length), close())}
              />
            </>
          )}
        </Pop>
      </div>
    </aside>
  );
}
