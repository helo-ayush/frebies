"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { Check, Grid2x2, Grid3x3, Maximize2, Square, type LucideIcon } from "lucide-react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { createRenderQueue, type RenderQueue } from "@/components/tool/viewer/render-queue";
import { PaperThumb } from "./DocumentKit";
import { renderPdfPage } from "./merge/pdf-thumbnail";
import { openPdfBlob } from "./pdf-open";
import { TOO_BIG, isTooBig } from "./too-big";

export type PdfDocumentState = {
  pdf: PDFDocumentProxy | null;
  pageCount: number;
  /** Size of page 1 in PDF points, used for output size readouts. */
  firstPage: { width: number; height: number } | null;
  loading: boolean;
  error: string | null;
};

const EMPTY: PdfDocumentState = {
  pdf: null,
  pageCount: 0,
  firstPage: null,
  loading: false,
  error: null,
};

/**
 * Opens a PDF (a picked file or one made here) with pdf.js and keeps it until the file changes. pdf.js reads
 * the file from disk in parts, the pages in view first and the rest behind them, so the first pages show at
 * once and a big file is never held twice.
 */
export function usePdfDocument(file: Blob | null): PdfDocumentState {
  const [state, setState] = useState<PdfDocumentState>(EMPTY);

  useEffect(() => {
    if (!file) {
      setState(EMPTY);
      return;
    }

    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    setState({ ...EMPTY, loading: true });

    (async () => {
      try {
        const pdf = await openPdfBlob(file, { prefetch: true });
        opened = pdf;
        if (cancelled) {
          void pdf.destroy();
          return;
        }
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1 });
        page.cleanup();
        if (cancelled) return;
        setState({
          pdf,
          pageCount: pdf.numPages,
          firstPage: { width: viewport.width, height: viewport.height },
          loading: false,
          error: null,
        });
      } catch (error) {
        if (cancelled) return;
        const name = (error as { name?: string } | null)?.name;
        setState({
          ...EMPTY,
          error:
            name === "PasswordException"
              ? "This PDF is password-protected. Remove the password, then add it again."
              : isTooBig(error)
                ? TOO_BIG
                : "This file could not be read as a PDF. It may be damaged.",
        });
      }
    })();

    return () => {
      cancelled = true;
      if (opened) void opened.destroy();
    };
  }, [file]);

  return state;
}

/** Neighbouring output files alternate, so it is easy to see where one ends and the next begins. */
const TAG_TONES = ["bg-active text-ink", "bg-raised text-muted shadow-[inset_0_0_0_1px_rgb(var(--c-line-strong))]"];

/** Height over width of the space a page gets: an A4 sheet. Other shapes sit centred in it. */
const CELL = 1.414;

export type PageSize = "s" | "m" | "l";
const PAGE_SCALE: Record<PageSize, number> = { s: 0.68, m: 1, l: 1.5 };

/** The size keys of a stage bar. */
export const PAGE_SIZES: { value: PageSize; label: ReactNode; title: string }[] = [
  { value: "s", label: <SizeKey Icon={Grid3x3} name="Small pages" />, title: "Small pages" },
  { value: "m", label: <SizeKey Icon={Grid2x2} name="Medium pages" />, title: "Medium pages" },
  { value: "l", label: <SizeKey Icon={Square} name="Large pages" />, title: "Large pages" },
];

function SizeKey({ Icon, name }: { Icon: LucideIcon; name: string }) {
  return (
    <>
      <Icon size={16} strokeWidth={1.9} aria-hidden />
      <span className="sr-only">{name}</span>
    </>
  );
}

/**
 * Columns for a grid of `count` upright cards. A few cards grow until together they fill the stage; from
 * the point where they would get smaller than `min`, they keep that size and the stage scrolls.
 */
export function useFitGrid(
  count: number,
  {
    size = "m",
    ratio = CELL,
    foot,
    min = 138,
    max = 300,
    rowGap = 8,
    across = 3,
  }: { size?: PageSize; ratio?: number; foot: number; min?: number; max?: number; rowGap?: number; /** Columns there is always room for, on a phone. */ across?: number },
): { ref: RefObject<HTMLDivElement>; style: CSSProperties | null; width: number; columns: number; gap: number } {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const pane = node.closest<HTMLElement>(".studio-main");
    const measure = () => {
      // Beside a rail the stage scrolls on its own; on small screens the whole page does.
      const own = window.matchMedia("(min-width: 1024px)").matches;
      const h = own && pane ? pane.clientHeight - 52 : window.innerHeight * 0.62;
      setBox((old) => (old.w === node.clientWidth && Math.abs(old.h - h) < 2 ? old : { w: node.clientWidth, h }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (pane) observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  return useMemo(() => {
    const { w, h } = box;
    if (w === 0 || count === 0) return { ref, style: null, width: 0, columns: 1, gap: 0 };
    const gap = w < 560 ? 12 : 20;
    const least = Math.min(min, (w - gap * (across - 1)) / across);
    let best = 0;
    for (let columns = 1; columns <= Math.min(count, 12); columns += 1) {
      const rows = Math.ceil(count / columns);
      const byWidth = (w - gap * (columns - 1)) / columns;
      const byHeight = ((h + rowGap) / rows - rowGap - foot) / ratio;
      // One card alone on the last row looks left behind.
      const fair = columns > 2 && rows > 1 && count % columns === 1 ? 0.8 : 1;
      best = Math.max(best, Math.min(byWidth, byHeight, max) * fair);
    }
    const target = Math.min(w, Math.max(least, best) * PAGE_SCALE[size]);
    const columns = Math.max(1, Math.min(count, Math.floor((w + gap + 1) / (target + gap))));
    // A grid that scrolls takes the full width; a few cards keep their size, in the middle.
    const full = best <= least || size === "l";
    const width = full && count > columns ? (w - gap * (columns - 1)) / columns : target;
    return {
      ref,
      width,
      columns,
      gap,
      style: {
        display: "grid",
        columnGap: gap,
        rowGap,
        gridTemplateColumns: `repeat(${columns}, ${Math.floor(width * 100) / 100}px)`,
        justifyContent: "center",
      },
    };
  }, [box, count, size, ratio, foot, min, max, rowGap, across]);
}

/**
 * One page of the grid. Memoised, with handlers that take the page number, so a change elsewhere in the
 * studio (progress, a setting) does not redraw thousands of them: only the pages whose own props changed.
 */
const PageThumb = memo(function PageThumb({
  pdf,
  page,
  cache,
  enqueue,
  renderWidth,
  selected,
  ringed,
  dimmed,
  onToggle,
  onOpen,
  tag,
  tagTone = 0,
  run,
  bridge = 0,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  cache: Map<string, string>;
  enqueue: RenderQueue;
  renderWidth: number;
  selected?: boolean;
  /** Outline a picked page. Off while every page is picked: then the ticks say enough. */
  ringed?: boolean;
  dimmed?: boolean;
  onToggle?: (page: number, event: MouseEvent) => void;
  onOpen?: (page: number) => void;
  tag?: string;
  tagTone?: number;
  /** The page's place in a run of pages that go into one file: a line under them joins the run. */
  run?: "start" | "middle" | "end" | "only";
  /** How far the line reaches towards the next page, in pixels. */
  bridge?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const key = `${page}:${renderWidth}`;
  const [src, setSrc] = useState<string | null>(() => cache.get(key) ?? null);

  useEffect(() => {
    const cached = cache.get(key);
    if (cached) {
      setSrc(cached);
      return;
    }
    const node = ref.current;
    if (!node) return;

    let cancelled = false;
    let visible = false;
    let queued = false;
    const draw = () => {
      if (queued) return;
      queued = true;
      enqueue(async () => {
        queued = false;
        // Scrolled past before its turn came: skipped, so a long document never keeps the pages in
        // view waiting behind hundreds it flew by. It is drawn when it comes back into view.
        return cancelled || !visible ? null : renderPdfPage(pdf, page, renderWidth);
      })
        .then((thumb) => {
          if (!thumb || cancelled) return;
          observer.disconnect();
          cache.set(key, thumb.dataUrl);
          setSrc(thumb.dataUrl);
        })
        .catch(() => undefined);
    };
    const observer = new IntersectionObserver(
      (entries) => {
        visible = entries[entries.length - 1]?.isIntersecting ?? false;
        if (visible) draw();
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pdf, page, cache, enqueue, key, renderWidth]);

  const selectable = Boolean(onToggle);
  /** Width over height of the page itself, once its picture is there. */
  const [shape, setShape] = useState(1 / CELL);

  const sheet = (
    <div ref={ref} className="flex items-center justify-center" style={{ aspectRatio: `1 / ${CELL}` }}>
      <div
        className={`relative rounded-md bg-white transition-[box-shadow,opacity] duration-150 ${dimmed ? "opacity-70 group-hover:opacity-95" : ""} ${
          selected && ringed
            ? "shadow-[0_0_0_2px_rgb(var(--c-canvas)),0_0_0_4px_rgb(var(--c-ink))]"
            : `shadow-[0_0_0_1px_rgb(0_0_0/0.12),0_6px_16px_-8px_rgb(0_0_0/0.28)] ${
                selectable ? "group-hover:shadow-[0_0_0_2px_rgb(var(--c-canvas)),0_0_0_3px_rgb(var(--c-faint))]" : ""
              }`
        }`}
        style={{ width: `${Math.min(1, shape * CELL) * 100}%`, aspectRatio: String(shape) }}
      >
        {src ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={(event) => {
              const { naturalWidth, naturalHeight } = event.currentTarget;
              if (naturalWidth && naturalHeight) setShape(naturalWidth / naturalHeight);
            }}
            className="block h-full w-full rounded-md"
          />
        ) : (
          <span aria-hidden className="block h-full w-full animate-pulse rounded-md bg-neutral-200/70 motion-reduce:animate-none" />
        )}

        {/* On white paper in both themes, so its colours do not change with the theme. */}
        {selectable ? (
          <span
            aria-hidden
            className={`absolute right-1.5 top-1.5 grid h-[21px] w-[21px] place-items-center rounded-full transition-colors duration-150 ${
              selected
                ? "bg-neutral-900 text-white shadow-[0_0_0_1.5px_#fff]"
                : "bg-white/90 text-transparent shadow-[inset_0_0_0_1.5px_rgb(0_0_0/0.2)] group-hover:text-neutral-500 group-hover:shadow-[inset_0_0_0_1.5px_rgb(0_0_0/0.45)]"
            }`}
          >
            <Check size={13} strokeWidth={3} />
          </span>
        ) : null}
      </div>
    </div>
  );

  return (
    <div className="group relative min-w-0">
      {selectable ? (
        <button
          type="button"
          onClick={(event) => onToggle?.(page, event)}
          aria-pressed={selected}
          aria-label={`Page ${page}`}
          className="block w-full rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-[6px] focus-visible:ring-offset-canvas"
        >
          {sheet}
        </button>
      ) : (
        sheet
      )}
      {run ? (
        <span
          aria-hidden
          className={`mt-2.5 block h-[3px] bg-faint/60 ${run === "start" || run === "only" ? "rounded-l-full" : ""} ${
            run === "end" || run === "only" ? "rounded-r-full" : ""
          }`}
          style={{ marginRight: -bridge }}
        />
      ) : null}
      <div className={`${run ? "" : "mt-1.5"} flex h-9 items-center justify-between gap-1 [@media(hover:none)]:h-10`}>
        <span className="fb-num flex min-w-0 items-center gap-2 text-[13px]">
          <span className={selected ? "font-semibold text-ink" : "text-muted"}>{page}</span>
          {tag ? (
            <span
              className={
                run
                  ? "truncate text-[13px] font-semibold text-ink"
                  : `truncate rounded-full px-2 py-0.5 text-[12px] font-medium ${TAG_TONES[tagTone % TAG_TONES.length]}`
              }
            >
              {tag}
            </span>
          ) : null}
        </span>
        {onOpen ? (
          <button
            type="button"
            onClick={() => onOpen(page)}
            aria-label={`Read page ${page}`}
            title="Read this page"
            data-slot="viewer-open"
            className="-mr-1.5 grid h-8 w-8 shrink-0 place-items-center rounded-md text-muted opacity-0 transition duration-150 hover:bg-hover hover:text-ink focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:-mr-2.5 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10 [@media(hover:none)]:opacity-100"
          >
            <Maximize2 size={15} strokeWidth={1.9} aria-hidden />
          </button>
        ) : null}
      </div>
    </div>
  );
});

/** Drawn thumbnails, kept while the document is open so coming back to the grid shows them at once. */
const caches = new WeakMap<PDFDocumentProxy, Map<string, string>>();
function cacheOf(pdf: PDFDocumentProxy) {
  const found = caches.get(pdf);
  if (found) return found;
  const made = new Map<string, string>();
  caches.set(pdf, made);
  return made;
}

const queues = new WeakMap<PDFDocumentProxy, RenderQueue>();
function queueOf(pdf: PDFDocumentProxy) {
  const found = queues.get(pdf);
  if (found) return found;
  const made = createRenderQueue();
  queues.set(pdf, made);
  return made;
}

/** One page of an open PDF as a small sheet, for a list of files. Drawn when it comes into view. */
export function PageSheet({ pdf, page, pages }: { pdf: PDFDocumentProxy; page: number; pages: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    const cache = cacheOf(pdf);
    const drawn = [240, 380, 560, 120].map((width) => cache.get(`${page}:${width}`)).find(Boolean);
    setSrc(drawn ?? null);
    const node = ref.current;
    if (drawn || !node) return;
    let cancelled = false;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      queueOf(pdf)(async () => (cancelled ? null : renderPdfPage(pdf, page, 120)))
        .then((thumb) => {
          if (!thumb || cancelled) return;
          cache.set(`${page}:120`, thumb.dataUrl);
          setSrc(thumb.dataUrl);
        })
        .catch(() => undefined);
    });
    observer.observe(node);
    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [pdf, page]);

  return (
    <span ref={ref} className="shrink-0">
      <PaperThumb src={src} pages={pages} />
    </span>
  );
}

/** Ghost pages while a document opens, in the place the real ones take. */
export function PageGridWait({ label }: { label: string }) {
  const { ref, style } = useFitGrid(6, { foot: 42 });
  return (
    <div ref={ref} role="status" style={style ?? undefined} className="w-full">
      <span className="sr-only">{label}</span>
      {style
        ? [0, 1, 2, 3, 4, 5].map((cell) => (
            <span
              key={cell}
              aria-hidden
              className="mb-[34px] block animate-pulse rounded-md border border-line bg-panel motion-reduce:animate-none"
              style={{ aspectRatio: `1 / ${CELL}`, animationDelay: `${cell * 90}ms` }}
            />
          ))
        : null}
    </div>
  );
}

/**
 * Real page thumbnails for an open PDF, rendered lazily as they scroll into
 * view. Pass `selected` + `onToggle` for a pickable grid (Shift-click picks a
 * run of pages when `onRange` is set), or `tagOf` to label each page with the
 * output file it lands in. With `joined`, a line under the pages joins each run
 * that goes into one file, and only the first page of a row carries its name.
 */
export function PdfPageGrid({
  pdf,
  pageCount,
  selected,
  onToggle,
  onRange,
  onOpen,
  tagOf,
  joined = false,
  size = "m",
  className = "",
}: {
  pdf: PDFDocumentProxy;
  pageCount: number;
  selected?: Set<number>;
  onToggle?: (page: number) => void;
  onRange?: (from: number, to: number) => void;
  onOpen?: (page: number) => void;
  tagOf?: (page: number) => { label: string; tone: number } | null;
  joined?: boolean;
  size?: PageSize;
  className?: string;
}) {
  // One cache and one render queue per open document.
  const cache = useMemo(() => cacheOf(pdf), [pdf]);
  const enqueue = useMemo(() => queueOf(pdf), [pdf]);
  const { ref, style, width, columns, gap } = useFitGrid(pageCount, { size, foot: joined ? 50 : 42 });
  const lastRef = useRef<number | null>(null);
  // The latest handlers, behind callbacks that never change, so the memoised pages keep their props.
  const handlers = useRef({ onToggle, onRange, onOpen });
  handlers.current = { onToggle, onRange, onOpen };
  const toggle = useCallback((page: number, event: MouseEvent) => {
    const { onToggle: pick, onRange: pickRun } = handlers.current;
    if (!pick) return;
    const last = lastRef.current;
    lastRef.current = page;
    if (event.shiftKey && pickRun && last && last !== page) {
      pickRun(Math.min(last, page), Math.max(last, page));
    } else {
      pick(page);
    }
  }, []);
  const open = useCallback((page: number) => handlers.current.onOpen?.(page), []);

  const pages = useMemo(
    () => Array.from({ length: pageCount }, (_, index) => index + 1),
    [pageCount],
  );

  const renderWidth = width <= 240 ? 240 : width <= 380 ? 380 : 560;
  const some = Boolean(selected && selected.size > 0 && selected.size < pageCount);

  return (
    <div ref={ref} className={`w-full ${className}`} style={style ?? undefined}>
      {(style ? pages : []).map((page) => {
        const tag = tagOf?.(page) ?? null;
        const at = (page - 1) % columns;
        const first = joined && tag ? tagOf?.(page - 1)?.tone !== tag.tone : false;
        const last = joined && tag ? tagOf?.(page + 1)?.tone !== tag.tone : false;
        return (
          <PageThumb
            key={page}
            pdf={pdf}
            page={page}
            cache={cache}
            enqueue={enqueue}
            renderWidth={renderWidth}
            selected={selected ? selected.has(page) : undefined}
            ringed={some}
            dimmed={tagOf ? tag === null : some && !selected?.has(page)}
            onToggle={onToggle ? toggle : undefined}
            onOpen={onOpen ? open : undefined}
            tag={joined && !first && at !== 0 ? undefined : tag?.label}
            run={joined && tag ? (first ? (last ? "only" : "start") : last ? "end" : "middle") : undefined}
            bridge={joined && tag && !last && at < columns - 1 && page < pageCount ? gap : 0}
            tagTone={tag?.tone}
          />
        );
      })}
    </div>
  );
}
