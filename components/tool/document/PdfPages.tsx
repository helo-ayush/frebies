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
import { renderPdfPage } from "./merge/pdf-thumbnail";
import { Scissors } from "./PaperDesk";
import { BlankLines } from "./PaperPile";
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

/** Height over width of the space a page gets: an A4 sheet. Other shapes sit centred in it. */
export const CELL = 1.414;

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
    min = 132,
    max = 300,
    rowGap = 14,
    across = 3,
    wide = 28,
    still = false,
  }: { size?: PageSize; ratio?: number; foot: number; min?: number; max?: number; rowGap?: number; /** Columns there is always room for, on a phone. */ across?: number; /** Space between cards on a wide stage. */ wide?: number; /** While a job runs: nothing changes its place because a pill came or went. */ still?: boolean },
): { ref: RefObject<HTMLDivElement>; style: CSSProperties | null; width: number; columns: number; gap: number; /** Space left beside the grid, and under it when it is shorter than the stage. */ side: number; rest: number } {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const held = useRef(still);
  held.current = still;

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const pane = node.closest<HTMLElement>(".studio-main");
    const measure = () => {
      // Beside a rail the stage scrolls on its own; on small screens the whole page does.
      const own = window.matchMedia("(min-width: 1024px)").matches;
      const edge = pane ? getComputedStyle(pane) : null;
      // A panel opened over the bottom edge does not make the pages smaller: they scroll above it.
      const base = edge ? parseFloat(edge.getPropertyValue("--ppr-base")) || 0 : 0;
      const foot = edge ? parseFloat(edge.paddingBottom) - (base > 120 ? base : 0) : 0;
      const room = parseFloat(getComputedStyle(node).paddingTop) || 0;
      const h = own && pane && edge ? pane.clientHeight - parseFloat(edge.paddingTop) - foot - room : window.innerHeight * 0.62;
      setBox((old) => (old.w === node.clientWidth && (held.current || Math.abs(old.h - h) < 2) ? old : { w: node.clientWidth, h }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    if (pane) observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  return useMemo(() => {
    const { w, h } = box;
    if (w === 0 || count === 0) return { ref, style: null, width: 0, columns: 1, gap: 0, side: 0, rest: 0 };
    const gap = w < 560 ? (wide > 36 ? 24 : 14) : wide;
    const least = Math.min(min, (w - gap * (across - 1)) / across);
    let best = 0;
    let chosen = 1;
    let score = 0;
    for (let columns = 1; columns <= Math.min(count, 12); columns += 1) {
      const rows = Math.ceil(count / columns);
      const byWidth = (w - gap * (columns - 1)) / columns;
      const byHeight = ((h + rowGap) / rows - rowGap - foot) / ratio;
      // One card alone on the last row looks left behind; one single row is the calmest of all.
      const fair = rows === 1 ? 1.2 : columns > 2 && count % columns === 1 ? 0.8 : 1;
      const fits = Math.min(byWidth, byHeight, max);
      if (fits * fair <= score) continue;
      score = fits * fair;
      best = fits;
      chosen = columns;
    }
    const target = Math.min(w, Math.max(least, best) * PAGE_SCALE[size]);
    const columns = size === "m" && best >= least ? chosen : Math.max(1, Math.min(count, Math.floor((w + gap + 1) / (target + gap))));
    // A grid that scrolls takes the full width; a few cards keep their size, in the middle.
    const full = best <= least || size === "l";
    const width = full && count > columns ? (w - gap * (columns - 1)) / columns : target;
    const tall = Math.ceil(count / columns) * (width * ratio + foot + rowGap) - rowGap;
    return {
      ref,
      width,
      columns,
      gap,
      side: Math.max(0, w - columns * width - (columns - 1) * gap) / 2,
      rest: Math.max(0, h - tall),
      style: {
        display: "grid",
        columnGap: gap,
        rowGap,
        gridTemplateColumns: `repeat(${columns}, ${Math.floor(width * 100) / 100}px)`,
        justifyContent: "center",
      },
    };
  }, [box, count, size, ratio, foot, min, max, rowGap, across, wide]);
}

// ---------------------------------------------------------------------------
// Pictures of pages
// ---------------------------------------------------------------------------

type Drawn = { url: string; /** Width over height. */ shape: number };

/** Drawn thumbnails, kept while the document is open so coming back to the grid shows them at once. */
const caches = new WeakMap<PDFDocumentProxy, Map<string, Drawn>>();
function cacheOf(pdf: PDFDocumentProxy) {
  const found = caches.get(pdf);
  if (found) return found;
  const made = new Map<string, Drawn>();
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

const WIDTHS = [120, 240, 380, 560];

/** A picture of one page, drawn once `ref` comes near the screen. A size that is there already is shown until then. */
export function usePagePicture<T extends HTMLElement>(pdf: PDFDocumentProxy | null, page: number, width: number): { ref: RefObject<T>; src: string | null; shape: number } {
  const ref = useRef<T>(null);
  const size = WIDTHS.find((one) => one >= width) ?? 560;
  const key = `${page}:${size}`;
  const ready = () => {
    const cache = pdf ? cacheOf(pdf) : null;
    return cache?.get(key) ?? [380, 560, 240, 120].map((one) => cache?.get(`${page}:${one}`)).find(Boolean) ?? null;
  };
  const [drawn, setDrawn] = useState<Drawn | null>(ready);

  useEffect(() => {
    setDrawn(ready());
    const node = ref.current;
    if (!pdf || !node || cacheOf(pdf).has(key)) return;

    let cancelled = false;
    let visible = false;
    let queued = false;
    const draw = () => {
      if (queued) return;
      queued = true;
      queueOf(pdf)(async () => {
        queued = false;
        // Scrolled past before its turn came: skipped, so a long document never keeps the pages in
        // view waiting behind hundreds it flew by. It is drawn when it comes back into view.
        return cancelled || !visible ? null : renderPdfPage(pdf, page, size);
      })
        .then((thumb) => {
          if (!thumb || cancelled) return;
          observer.disconnect();
          const made = { url: thumb.dataUrl, shape: thumb.width / Math.max(1, thumb.height) };
          cacheOf(pdf).set(key, made);
          setDrawn(made);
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
  }, [pdf, page, size, key]); // eslint-disable-line react-hooks/exhaustive-deps

  return { ref, src: drawn?.url ?? null, shape: drawn?.shape ?? 1 / CELL };
}

/** How wide a sheet of this shape is in an A4-shaped place, in percent. */
export const sheetWidth = (shape: number) => `${Math.min(1, shape * CELL) * 100}%`;

// ---------------------------------------------------------------------------
// The grid
// ---------------------------------------------------------------------------

/**
 * One page of the grid. Memoised, with handlers that take the page number, so a change elsewhere in the
 * studio (progress, a setting) does not redraw thousands of them: only the pages whose own props changed.
 */
const PageThumb = memo(function PageThumb({
  pdf,
  page,
  renderWidth,
  selected,
  some,
  away,
  onToggle,
  onOpen,
  tag,
  picture,
  shift = 0,
  rise = 0,
  cut,
  cutAt = 0,
  deal,
}: {
  pdf: PDFDocumentProxy;
  page: number;
  renderWidth: number;
  selected?: boolean;
  /** Some pages are picked and some are not: then the picked ones stand out. */
  some?: boolean;
  /** Not part of the job that is running. */
  away?: boolean;
  onToggle?: (page: number, event: MouseEvent) => void;
  onOpen?: (page: number) => void;
  tag?: string;
  /** The picture made of this page: the sheet turns over and shows it. */
  picture?: string;
  /** Pixels the page moves towards the others of its file, and up or down. */
  shift?: number;
  rise?: number;
  /** The scissors go after this page. */
  cut?: "wait" | "first" | "now" | "done";
  cutAt?: number;
  /** Its turn when the pages are dealt onto the table. */
  deal?: number;
}) {
  const { ref, src, shape } = usePagePicture<HTMLSpanElement>(pdf, page, renderWidth);
  const selectable = Boolean(onToggle);

  const face = (
    <span className="ppr-sheet block h-full w-full">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" draggable={false} />
      ) : (
        <BlankLines />
      )}
      {selected !== undefined && !picture ? (
        <span aria-hidden className="ppr-tick">
          <Check size={15} strokeWidth={2.8} />
        </span>
      ) : null}
    </span>
  );

  const sheet = (
    <span ref={ref} className="ppr-slot" style={{ aspectRatio: `1 / ${CELL}` }}>
      <span
        className="ppr-lean block"
        data-on={selected || undefined}
        data-picked={(selected && some) || undefined}
        data-rest={(some && !selected) || undefined}
        style={{ width: sheetWidth(shape), aspectRatio: String(shape) }}
      >
        <span className="ppr-flip block" data-over={picture ? "" : undefined}>
          {face}
          {picture ? (
            <span className="ppr-print">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={picture} alt="" draggable={false} decoding="async" />
            </span>
          ) : null}
        </span>
      </span>
    </span>
  );

  return (
    <div
      className="ppr-cell group"
      data-away={away || undefined}
      data-deal={deal === undefined ? undefined : ""}
      style={{ "--shift": `${shift}px`, "--rise": `${rise}px`, "--i": deal ?? 0 } as CSSProperties}
    >
      {selectable || onOpen ? (
        <button
          type="button"
          data-light
          onClick={(event) => (selectable ? onToggle?.(page, event) : onOpen?.(page))}
          aria-pressed={selectable ? selected : undefined}
          aria-label={selectable ? `Page ${page}` : `Read page ${page}`}
          className="ppr-hit"
        >
          {sheet}
        </button>
      ) : (
        <span className="block">{sheet}</span>
      )}
      {cut ? (
        <span
          aria-hidden
          className="ppr-cut"
          data-first={cut === "first" || cut === "now" || undefined}
          data-done={cut === "done" || undefined}
          style={{ left: `calc(100% + ${cutAt}px)`, height: `calc(100% - 28px)` }}
        >
          <Scissors busy={cut === "now"} />
        </span>
      ) : null}
      <div className="mt-2 flex h-9 items-center justify-between gap-1 [@media(hover:none)]:h-10">
        <span className="fb-num flex min-w-0 items-baseline gap-1.5 text-[14px]">
          {tag ? <span className="truncate font-semibold">{tag}</span> : null}
          <span className={selected && some ? "font-semibold" : tag ? "text-[color:var(--on-room-2)]" : ""}>{page}</span>
        </span>
        {onOpen && selectable ? (
          <button
            type="button"
            onClick={() => onOpen(page)}
            aria-label={`Read page ${page}`}
            title="Read this page"
            data-slot="viewer-open"
            className="ppr-bare -mr-1.5 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 [@media(hover:none)]:-mr-2.5 [@media(hover:none)]:opacity-100"
          >
            <Maximize2 size={15} strokeWidth={1.9} aria-hidden />
          </button>
        ) : null}
      </div>
    </div>
  );
});

/** Ghost pages while a document opens, in the place the real ones take. */
export function PageGridWait({ label }: { label: string }) {
  const { ref, style } = useFitGrid(6, { foot: 44 });
  return (
    <div ref={ref} role="status" style={style ?? undefined} className="my-auto w-full">
      <span className="sr-only">{label}</span>
      {style
        ? [0, 1, 2, 3, 4, 5].map((cell) => (
            <span key={cell} aria-hidden className="ppr-sheet mb-[44px] block opacity-60" style={{ aspectRatio: `1 / ${CELL}` }}>
              <BlankLines />
            </span>
          ))
        : null}
    </div>
  );
}

/** Documents whose pages were dealt onto the table before: coming back from reading does not deal them again. */
const dealt = new WeakSet<PDFDocumentProxy>();

/**
 * Real pages of an open PDF, lying on the desk and drawn as they scroll into view. Pass `selected` + `onToggle` for a
 * pickable grid (Shift-click picks a run of pages when `onRange` is set), `tagOf` to say which file each page goes to
 * (`cuts`: the pages of one file move together and scissors wait between the files), or `pictureOf` for pages that turn
 * over into the picture made of them.
 */
export function PdfPageGrid({
  pdf,
  pageCount,
  selected,
  onToggle,
  onRange,
  onOpen,
  tagOf,
  cuts = false,
  made,
  pictureOf,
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
  cuts?: boolean;
  /** While a job runs: how many files are finished. */
  made?: number;
  pictureOf?: (page: number) => string | undefined;
  size?: PageSize;
  className?: string;
}) {
  const { ref, style, width, columns, gap } = useFitGrid(pageCount, { size, foot: 44, wide: cuts ? 34 : 28, rowGap: tagOf ? (cuts ? 30 : 36) : 14, still: made !== undefined });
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
  const [fresh] = useState(() => !dealt.has(pdf));
  useEffect(() => void dealt.add(pdf), [pdf]);

  const some = Boolean(selected && selected.size > 0 && selected.size < pageCount);
  const running = made !== undefined;

  /** Where each page moves to, so the pages of one file lie together, and where the scissors go. */
  const plan = useMemo(() => {
    if (!tagOf) return null;
    const tones = Array.from({ length: pageCount }, (_, index) => tagOf(index + 1)?.tone ?? -1);
    if (!cuts) return { tones, shift: null };
    const shift = new Array<number>(pageCount).fill(0);
    for (let from = 0; from < pageCount; ) {
      let to = from;
      while (to + 1 < pageCount && tones[to + 1] === tones[from] && (to + 1) % columns !== 0) to += 1;
      const inner = to - from;
      const pull = inner ? Math.min(gap - 9, 60 / inner) : 0;
      for (let at = from; at <= to; at += 1) shift[at] = Math.round((inner / 2 - (at - from)) * pull * 10) / 10;
      from = to + 1;
    }
    return { tones, shift };
  }, [tagOf, cuts, pageCount, columns, gap]);

  const pages = useMemo(() => Array.from({ length: pageCount }, (_, index) => index + 1), [pageCount]);

  return (
    <div ref={ref} className={`my-auto w-full ${tagOf ? "ppr-room" : ""} ${className}`} style={style ?? undefined}>
      {(style ? pages : []).map((page) => {
        const at = page - 1;
        const tone = plan ? plan.tones[at] : 0;
        const shift = plan?.shift?.[at] ?? 0;
        const last = cuts && plan ? plan.tones[page] !== tone && page < pageCount && page % columns !== 0 : false;
        const first = cuts && plan ? at % columns === 0 || plan.tones[at - 1] !== tone : false;
        const finished = running && tone < made;
        return (
          <PageThumb
            key={page}
            pdf={pdf}
            page={page}
            renderWidth={width}
            selected={selected ? selected.has(page) : undefined}
            some={some}
            away={running && selected ? !selected.has(page) : undefined}
            onToggle={onToggle ? toggle : undefined}
            onOpen={onOpen ? open : undefined}
            tag={plan && (!cuts || first) ? (tagOf?.(page)?.label ?? undefined) : undefined}
            picture={pictureOf?.(page)}
            shift={shift}
            rise={plan && !cuts ? (tone === 0 ? -9 : 9) * (running ? 1.8 : 1) : finished ? -8 : 0}
            cut={last ? (finished ? "done" : running ? (tone === made ? "now" : "wait") : tone === 0 ? "first" : "wait") : undefined}
            cutAt={last ? gap / 2 + ((plan?.shift?.[at + 1] ?? 0) - shift) / 2 : 0}
            deal={fresh && page <= 24 ? at : undefined}
          />
        );
      })}
    </div>
  );
}
