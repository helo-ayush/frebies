"use client";

/**
 * PDF reading window: every page in one column, drawn only while it is near the
 * screen, with zoom, fit to width or page, page jump and a full-window mode. It can lay a document's text
 * over its pages, so words can be selected, and marks drawn in the page's own points.
 */

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { ChevronLeft, ChevronRight, Maximize, Minus, Plus, X } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import { loadPdfjs, openPdfDocument } from "@/components/tool/document/merge/pdf-thumbnail";
import { createRenderQueue, type RenderQueue } from "./render-queue";
import { ToolIcon } from "@/components/tool/kit";
import { Lightbox } from "./Lightbox";
import "@/components/tool/document/paper.css";

const PT_TO_PX = 96 / 72;
const MIN_SCALE = 0.1;
const MAX_SCALE = 6;
const GAP = 22;

type Fit = "width" | "page";
type PageSize = { w: number; h: number };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function PdfReader({
  pdf,
  pageCount,
  firstPage,
  initialPage = 1,
  title,
  initialFit = "width",
  fullWindow = true,
  className = "",
  textFrom = null,
  marks,
  over,
  spot = null,
  keys = true,
  children,
}: {
  pdf: PDFDocumentProxy;
  pageCount: number;
  /** Size of page 1 in points: the guess for every page until it is measured. */
  firstPage?: { width: number; height: number } | null;
  initialPage?: number;
  title?: string;
  initialFit?: Fit;
  /** Offer the full-window key. Off inside a lightbox, which already fills the window. */
  fullWindow?: boolean;
  className?: string;
  /** The document whose text can be selected over the pages: this one, or a copy of it with text added. */
  textFrom?: PDFDocumentProxy | null;
  /** SVG shapes over a page, in its points with y running down. */
  marks?: (page: number) => ReactNode;
  /** Something lying on a page, e.g. the lamp that reads it. */
  over?: (page: number, size: PageSize) => ReactNode;
  /** The page and zoom keys. Off while a job is running on the pages. */
  keys?: boolean;
  /** Brings a place on a page into view whenever it changes. */
  spot?: { page: number; top: number } | null;
  /** Overlay inside the window, e.g. a drop message. */
  children?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState({ w: 0, h: 0, top: 0, desk: false });
  const [sizes, setSizes] = useState<PageSize[]>([]);
  const [measured, setMeasured] = useState(false);
  const [fit, setFit] = useState<Fit | null>(initialFit);
  const [zoom, setZoom] = useState(1);
  const [page, setPage] = useState(initialPage);
  const [typed, setTyped] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const help = useId();
  const narrow = box.w > 0 && box.w < 560;
  /** No room for both bars: the page arrows go, scrolling and the arrow keys stay. */
  const tight = box.w > 0 && box.w < 400;
  const queue = useMemo(() => createRenderQueue(), [pdf]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- Page sizes --------------------------------------------------------------
  useEffect(() => {
    let cancelled = false;
    const guess = { w: firstPage?.width ?? 612, h: firstPage?.height ?? 792 };
    const list: PageSize[] = Array.from({ length: pageCount }, () => guess);
    setSizes(list);
    setMeasured(false);
    (async () => {
      const next = [...list];
      for (let number = 1; number <= pageCount; number += 1) {
        try {
          const item = await pdf.getPage(number);
          const viewport = item.getViewport({ scale: 1 });
          next[number - 1] = { w: viewport.width, h: viewport.height };
        } catch {
          // Keep the guess: one unreadable page should not stop the rest.
        }
        if (cancelled) return;
        if (number % 24 === 0) setSizes([...next]);
      }
      setSizes([...next]);
      setMeasured(true);
    })();
    return () => {
      cancelled = true;
    };
  }, [pdf, pageCount, firstPage?.width, firstPage?.height]);

  useLayoutEffect(() => {
    const node = scroller.current;
    if (!node) return;
    // On a desk its bars float over the top of the window: pages start below them.
    const measure = () => {
      const top = Number.parseFloat(getComputedStyle(node).getPropertyValue("--ppr-top")) || 0;
      const desk = Boolean(node.closest(".ppr-desk"));
      setBox((old) => (old.w === node.clientWidth && old.h === node.clientHeight && old.top === top && old.desk === desk ? old : { w: node.clientWidth, h: node.clientHeight, top, desk }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    const bar = node.closest(".ppr-desk")?.querySelector(".ppr-top");
    if (bar) observer.observe(bar);
    return () => observer.disconnect();
  }, []);

  // ---- Scale -------------------------------------------------------------------
  const pad = box.w < 420 ? (box.desk ? 16 : 12) : box.w < 560 ? (box.desk ? 26 : 12) : 30;
  const widest = sizes.reduce((max, size) => Math.max(max, size.w), 1);
  const fitWidth = clamp(Math.min(box.w - pad * 2, 940) / widest, MIN_SCALE, MAX_SCALE);
  /** "Page" fits each page by itself, so a scan of huge pages doesn't make the others tiny. */
  const scaleOf = (size: PageSize = { w: 612, h: 792 }) =>
    fit === "width"
      ? fitWidth
      : fit === "page"
        ? clamp(Math.min((box.h - box.top - (box.desk ? 92 : 44)) / size.h, (box.w - pad * 2) / size.w), MIN_SCALE, MAX_SCALE)
        : zoom * PT_TO_PX;
  /** Stays the same while scrolling; `here` is the scale of the page in view. */
  const scale = scaleOf(sizes[0]);
  const here = scaleOf(sizes[page - 1]);
  const percent = Math.round((here / PT_TO_PX) * 100);

  // Keep the same spot in view while the scale changes. The first real scale
  // (the window and the pages have no size before it) must not move anything.
  const lastScale = useRef(0);
  useLayoutEffect(() => {
    const node = scroller.current;
    const from = lastScale.current;
    lastScale.current = box.w > 0 && measured ? scale : 0;
    if (!node || box.w === 0 || from === scale || from <= 0) return;
    const ratio = scale / from;
    node.scrollTop = (node.scrollTop + node.clientHeight / 2) * ratio - node.clientHeight / 2;
    node.scrollLeft = (node.scrollLeft + node.clientWidth / 2) * ratio - node.clientWidth / 2;
  }, [scale, box.w, measured]);

  const zoomTo = useCallback((next: number) => {
    setFit(null);
    setZoom(clamp(next, MIN_SCALE / PT_TO_PX, MAX_SCALE / PT_TO_PX));
  }, []);

  const wheel = useRef({ zoomTo, value: here / PT_TO_PX });
  wheel.current = { zoomTo, value: here / PT_TO_PX };
  useEffect(() => {
    const node = scroller.current;
    if (!node) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const step = Math.exp(-clamp(event.deltaY, -120, 120) * 0.0055);
      wheel.current.zoomTo(wheel.current.value * step);
    };
    node.addEventListener("wheel", onWheel, { passive: false });
    return () => node.removeEventListener("wheel", onWheel);
  }, []);

  // ---- Moving between pages ------------------------------------------------------
  const goTo = useCallback((number: number, smooth = true) => {
    const node = scroller.current;
    const target = node?.querySelector<HTMLElement>(`[data-page="${number}"]`);
    if (!node || !target) return;
    node.scrollTo({ top: target.offsetTop - 16 - box.top, behavior: smooth ? "smooth" : "auto" });
  }, [box.top]);

  useEffect(() => {
    if (measured && initialPage > 1) goTo(initialPage, false);
  }, [measured, initialPage, goTo]);

  const scaleNow = useRef(scale);
  scaleNow.current = spot ? scaleOf(sizes[spot.page - 1]) : scale;
  const topNow = useRef(box.top);
  topNow.current = box.top;
  /** Where a smooth scroll is heading: until it is there, that is what counts as being in view. */
  const heading = useRef({ to: 0, until: 0 });
  useEffect(() => {
    const node = scroller.current;
    const target = spot ? node?.querySelector<HTMLElement>(`[data-page="${spot.page}"]`) : null;
    if (!node || !target || !spot) return;
    const top = target.offsetTop + spot.top * scaleNow.current;
    // Already comfortably in view: stay put.
    const from = performance.now() < heading.current.until ? heading.current.to : node.scrollTop;
    if (top > from + topNow.current + 40 && top < from + node.clientHeight - 130) return;
    const to = Math.max(0, top - node.clientHeight * 0.38);
    heading.current = { to, until: performance.now() + 900 };
    node.scrollTo({ top: to, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" });
  }, [spot]);

  function onScroll() {
    const node = scroller.current;
    if (!node) return;
    const line = node.scrollTop + node.clientHeight * 0.4;
    let at = 1;
    node.querySelectorAll<HTMLElement>("[data-page]").forEach((item) => {
      if (item.offsetTop <= line) at = Number(item.dataset.page);
    });
    setPage(at);
  }

  function step(delta: number) {
    const next = clamp(page + delta, 1, pageCount);
    if (next !== page) goTo(next);
  }

  // ---- Full window ---------------------------------------------------------------
  useEffect(() => {
    if (!full) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setFull(false);
    };
    const overflow = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.documentElement.style.overflow = overflow;
      window.removeEventListener("keydown", onKey, true);
    };
  }, [full]);

  const bar = `ppr-pill absolute bottom-3 z-[3] !gap-0 transition-[opacity,transform] duration-300 lg:bottom-4 ${box.desk ? "ppr-cream" : ""} ${
    keys ? "" : "pointer-events-none translate-y-3 opacity-0"
  }`;

  return (
    <div
      className={`flex min-h-0 min-w-0 flex-1 flex-col ${full ? "ppr-desk !fixed inset-0 z-[80]" : "relative"} ${className}`}
      data-room={full ? "document" : undefined}
      style={full ? ({ "--ppr-top": "0px" } as CSSProperties) : undefined}
      role={full ? "dialog" : undefined}
      aria-modal={full || undefined}
      aria-label={full ? "PDF reader" : undefined}
    >
      {full ? (
        <div className="flex min-h-[62px] shrink-0 items-center gap-3 py-2 pl-5 pr-3">
          <p className="min-w-0 flex-1 truncate text-[16px] font-medium">{title ?? "PDF"}</p>
          <ToolIcon
            label="Close full window"
            onClick={() => setFull(false)}
            slot="viewer-close"
            className="!text-[color:var(--on-room)] hover:!bg-black/10 [@media(hover:none)]:h-10 [@media(hover:none)]:w-10"
          >
            <X size={18} aria-hidden />
          </ToolIcon>
        </div>
      ) : null}

      <div className="relative min-h-0 flex-1">
        <div
          ref={scroller}
          tabIndex={0}
          role="group"
          aria-label={`PDF reader, ${pageCount} ${pageCount === 1 ? "page" : "pages"}`}
          aria-describedby={help}
          data-slot="pdf-reader"
          onScroll={onScroll}
          onKeyDown={(event) => {
            if (event.ctrlKey || event.metaKey || event.altKey) return;
            if (event.key === "ArrowLeft") step(-1);
            else if (event.key === "ArrowRight") step(1);
            else if (event.key === "+" || event.key === "=") zoomTo((here / PT_TO_PX) * 1.2);
            else if (event.key === "-") zoomTo(here / PT_TO_PX / 1.2);
            else if (event.key === "0") setFit("width");
            else return;
            event.preventDefault();
          }}
          className="ppr-window studio-main absolute inset-0 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink"
        >
          <p id={help} className="sr-only">
            Left and right arrows change page, plus and minus zoom, zero fits the width.
          </p>
          <div className="mx-auto flex w-max min-w-full flex-col items-center px-3" style={{ gap: GAP, paddingTop: 16 + box.top, paddingBottom: 76 }}>
            {box.w > 0
              ? sizes.map((size, index) => (
                  <ReaderPage
                    key={index}
                    pdf={pdf}
                    number={index + 1}
                    width={Math.max(40, Math.round(size.w * scaleOf(size)))}
                    height={Math.max(40, Math.round(size.h * scaleOf(size)))}
                    size={size}
                    queue={queue}
                    textFrom={textFrom}
                    marks={marks?.(index + 1)}
                    over={over?.(index + 1, size)}
                  />
                ))
              : null}
          </div>
        </div>

        {/* Pages */}
        <div className={`${bar} left-3`}>
          <button type="button" aria-label="Previous page" disabled={page <= 1} onClick={() => step(-1)} className={`ppr-key ${tight ? "hidden" : ""}`}>
            <ChevronLeft size={16} aria-hidden />
          </button>
          <label className="fb-num flex h-[38px] items-center rounded-full px-2 text-[14px] focus-within:bg-hover [@media(hover:none)]:h-10">
            <span className="sr-only">Page</span>
            <input
              inputMode="numeric"
              value={typed ?? String(page)}
              onFocus={(event) => {
                setTyped(String(page));
                event.currentTarget.select();
              }}
              onChange={(event) => setTyped(event.target.value.replace(/\D/g, ""))}
              onBlur={() => setTyped(null)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key !== "Enter") return;
                const next = Number.parseInt(typed ?? "", 10);
                if (Number.isFinite(next)) goTo(clamp(next, 1, pageCount));
                event.currentTarget.blur();
              }}
              aria-label={`Page number, of ${pageCount}`}
              className="w-7 bg-transparent text-right font-medium outline-none focus-visible:outline-none"
            />
            <span className="pl-1.5 text-muted">/ {pageCount}</span>
          </label>
          <button type="button" aria-label="Next page" disabled={page >= pageCount} onClick={() => step(1)} className={`ppr-key ${tight ? "hidden" : ""}`}>
            <ChevronRight size={16} aria-hidden />
          </button>
        </div>

        {/* Zoom */}
        <div role="group" aria-label="Zoom" className={`${bar} right-3`}>
          <button type="button" aria-label="Zoom out" onClick={() => zoomTo(here / PT_TO_PX / 1.2)} className={`ppr-key ${narrow ? "hidden" : ""}`}>
            <Minus size={16} aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => zoomTo(1)}
            title="Show actual size"
            aria-label={`Zoom ${percent}%. Show actual size`}
            className={`fb-num h-[38px] min-w-[56px] rounded-full px-1.5 text-[14px] font-medium transition-colors hover:bg-hover ${narrow ? "hidden" : ""}`}
          >
            {percent}%
          </button>
          <button type="button" aria-label="Zoom in" onClick={() => zoomTo((here / PT_TO_PX) * 1.2)} className={`ppr-key ${narrow ? "hidden" : ""}`}>
            <Plus size={16} aria-hidden />
          </button>
          {(["width", "page"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={fit === option}
              onClick={() => setFit(option)}
              title={option === "width" ? "Fit the width" : "Fit the whole page"}
              className={`h-[38px] rounded-full px-3.5 text-[14px] font-medium transition-colors [@media(hover:none)]:h-10 ${
                fit === option ? "bg-active text-ink" : "text-muted hover:bg-hover hover:text-ink"
              }`}
            >
              {option === "width" ? "Width" : "Page"}
            </button>
          ))}
          {fullWindow && !full ? (
            <button
              type="button"
              aria-label="Open full window"
              title="Open full window"
              data-slot="viewer-open"
              onClick={() => setFull(true)}
              className="ppr-key"
            >
              <Maximize size={16} strokeWidth={1.9} aria-hidden />
            </button>
          ) : null}
        </div>

        {children}
      </div>
    </div>
  );
}

function ReaderPage({
  pdf,
  number,
  width,
  height,
  size,
  queue,
  textFrom,
  marks,
  over,
}: {
  pdf: PDFDocumentProxy;
  number: number;
  width: number;
  height: number;
  size: PageSize;
  queue: RenderQueue;
  textFrom: PDFDocumentProxy | null;
  marks?: ReactNode;
  over?: ReactNode;
}) {
  const holder = useRef<HTMLDivElement | null>(null);
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    const node = holder.current;
    if (!node) return;
    const observer = new IntersectionObserver((entries) => setNear(entries.some((entry) => entry.isIntersecting)), {
      root: node.closest("[data-slot=pdf-reader]"),
      rootMargin: "900px 0px",
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!near) {
      // Far away: let go of the bitmap so long documents stay light.
      if (canvas.current) {
        canvas.current.width = 0;
        canvas.current.height = 0;
      }
      setDrawn(false);
      return;
    }
    let cancelled = false;
    let task: RenderTask | null = null;
    const timer = window.setTimeout(() => {
      queue(async () => {
        if (cancelled) return;
        const item = await pdf.getPage(number);
        const base = item.getViewport({ scale: 1 });
        const ratio = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
        const viewport = item.getViewport({ scale: Math.min((width * ratio) / base.width, 4200 / base.width) });
        const buffer = document.createElement("canvas");
        buffer.width = Math.max(1, Math.round(viewport.width));
        buffer.height = Math.max(1, Math.round(viewport.height));
        task = item.render({ canvas: buffer, viewport });
        await task.promise;
        if (cancelled || !canvas.current) return;
        canvas.current.width = buffer.width;
        canvas.current.height = buffer.height;
        canvas.current.getContext("2d")?.drawImage(buffer, 0, 0);
        setDrawn(true);
      }).catch(() => undefined);
    }, 60);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
    };
  }, [near, pdf, number, width, queue]);

  return (
    <div
      ref={holder}
      data-page={number}
      className={`ppr-sheet shrink-0 ${number <= 3 ? "ppr-land" : ""}`}
      style={{ width, height, animationDelay: `${(number - 1) * 70}ms` }}
    >
      {!drawn ? (
        <span aria-hidden className="ppr-blank !gap-[2.2%] !p-[11%]">
          {[44, 0, 92, 84, 96, 71, 88].map((line, index) => (
            <span key={index} className="!h-[1.4%]" style={{ width: `${line}%` }} />
          ))}
        </span>
      ) : null}
      <canvas ref={canvas} role="img" aria-label={`Page ${number}`} />
      {marks ? (
        <svg
          aria-hidden
          viewBox={`0 0 ${size.w} ${size.h}`}
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full mix-blend-multiply"
        >
          {marks}
        </svg>
      ) : null}
      {textFrom && near ? <PageWords pdf={textFrom} number={number} scale={width / size.w} /> : null}
      {over}
    </div>
  );
}

/** The page's own words, unseen, each over its place in the picture: they can be selected and copied. */
function PageWords({ pdf, number, scale }: { pdf: PDFDocumentProxy; number: number; scale: number }) {
  const layer = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const node = layer.current;
    if (!node) return;
    let stop: (() => void) | null = null;
    let cancelled = false;
    (async () => {
      const [{ TextLayer }, page] = await Promise.all([loadPdfjs(), pdf.getPage(number)]);
      const content = await page.getTextContent();
      if (cancelled) return;
      const words = new TextLayer({ textContentSource: content, container: node, viewport: page.getViewport({ scale: 1 }) });
      stop = () => words.cancel();
      await words.render();
    })().catch(() => undefined);
    return () => {
      cancelled = true;
      stop?.();
      node.replaceChildren();
    };
  }, [pdf, number]);
  return (
    <div
      ref={layer}
      data-slot="page-words"
      className="pdf-words"
      style={{ "--total-scale-factor": scale, "--scale-round-x": "1px", "--scale-round-y": "1px" } as CSSProperties}
    />
  );
}

/** Opens PDF bytes for as long as they are shown. */
export function usePdfBytes(bytes: Uint8Array | null) {
  const [state, setState] = useState<{
    pdf: PDFDocumentProxy | null;
    pageCount: number;
    firstPage: { width: number; height: number } | null;
    error: string | null;
  }>({ pdf: null, pageCount: 0, firstPage: null, error: null });

  useEffect(() => {
    setState({ pdf: null, pageCount: 0, firstPage: null, error: null });
    if (!bytes) return;
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    openPdfDocument(bytes.slice().buffer as ArrayBuffer)
      .then(async (pdf) => {
        opened = pdf;
        if (cancelled) {
          void pdf.destroy();
          return;
        }
        const first = await pdf.getPage(1);
        const viewport = first.getViewport({ scale: 1 });
        if (cancelled) return;
        setState({
          pdf,
          pageCount: pdf.numPages,
          firstPage: { width: viewport.width, height: viewport.height },
          error: null,
        });
      })
      .catch(() => {
        if (cancelled) return;
        setState({
          pdf: null,
          pageCount: 0,
          firstPage: null,
          error: "This PDF could not be shown here. Download it to open in your PDF reader.",
        });
      });
    return () => {
      cancelled = true;
      if (opened) void opened.destroy();
    };
  }, [bytes]);

  return state;
}

/** Reader for bytes made in this browser, with its own loading and error states. */
export function PdfBytesReader({
  bytes,
  title,
  initialFit,
  fullWindow,
}: {
  bytes: Uint8Array | null;
  title?: string;
  initialFit?: Fit;
  fullWindow?: boolean;
}) {
  const doc = usePdfBytes(bytes);
  if (doc.pdf) {
    return (
      <PdfReader
        pdf={doc.pdf}
        pageCount={doc.pageCount}
        firstPage={doc.firstPage}
        title={title}
        initialFit={initialFit}
        fullWindow={fullWindow}
      />
    );
  }
  return (
    <div className="grid min-h-[260px] flex-1 place-items-center p-6 text-[15px]">
      {doc.error ? (
        <p role="alert" className="max-w-[400px] text-center text-[16px] font-medium leading-relaxed">
          {doc.error}
        </p>
      ) : (
        <p>Opening the PDF…</p>
      )}
    </div>
  );
}

/** One document at full size over the page. */
export function PdfLightbox({
  open,
  onClose,
  pdf,
  pageCount = 0,
  firstPage,
  bytes = null,
  page = 1,
  title,
  meta,
  actions,
}: {
  open: boolean;
  onClose: () => void;
  /** An open document, or `bytes` to open here. */
  pdf?: PDFDocumentProxy | null;
  pageCount?: number;
  firstPage?: { width: number; height: number } | null;
  bytes?: Uint8Array | null;
  page?: number;
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Lightbox open={open} onClose={onClose} title={title} meta={meta} actions={actions}>
      <div data-room="document" className="ppr-desk" style={{ "--ppr-top": "0px" } as CSSProperties}>
        {pdf ? (
          <PdfReader
            key={page}
            pdf={pdf}
            pageCount={pageCount}
            firstPage={firstPage}
            initialPage={page}
            title={title}
            initialFit="page"
            fullWindow={false}
          />
        ) : (
          <PdfBytesReader bytes={bytes} title={title} initialFit="page" fullWindow={false} />
        )}
      </div>
    </Lightbox>
  );
}
