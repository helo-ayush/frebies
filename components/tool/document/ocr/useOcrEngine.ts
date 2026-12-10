"use client";

/**
 * useOcrEngine
 *
 * Downloads the OCR ONNX weights straight from Hugging Face (which allows browser downloads) on first use, caches them in the browser's Cache API so
 * subsequent runs are instant and work offline, then runs the full
 * text-detection + recognition pipeline client-side via onnxruntime-web, in a worker (ocr.worker.ts) so
 * the page stays responsive however many pages there are. Pages are drawn and read one at a time, so a
 * long document costs no more memory than one page; a page that cannot be read is skipped and named.
 */

import { useCallback, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { everyFew } from "../model";
import { PAGE_TOO_BIG, TOO_BIG, isTooBig } from "../too-big";
import {
  OCR_CACHE_NAME,
  OCR_MODEL_SHA256,
  OCR_MODEL_URLS,
  OCR_OLD_CACHE_NAMES,
  type OcrLine,
  type OcrSettings,
  type OcrStatus,
} from "./model";
import type { OcrModels } from "./ocr-pipeline";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function sha256Hex(buffer: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

let oldCachesRemoved = false;

/** Downloads (or reads from the cache) a file that must hash to `sha256`. */
async function fetchWithCache(
  url: string,
  sha256: string,
  onProgress: (loaded: number, total: number) => void,
  label: string,
): Promise<ArrayBuffer> {
  if (!oldCachesRemoved) {
    oldCachesRemoved = true;
    for (const name of OCR_OLD_CACHE_NAMES) void caches.delete(name).catch(() => false);
  }
  const cache = await caches.open(OCR_CACHE_NAME);

  const cached = await cache.match(url);
  if (cached) {
    const buffer = await cached.arrayBuffer();
    if ((await sha256Hex(buffer)) === sha256) return buffer;
    await cache.delete(url).catch(() => false);
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${label}: server responded ${response.status} – ${response.statusText}`);
  }

  const contentLength = Number(response.headers.get("content-length") ?? 0);
  const reader = response.body?.getReader();
  if (!reader) throw new Error(`${label}: response body is empty`);

  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, contentLength || loaded);
  }

  const buffer = await new Blob(chunks).arrayBuffer();
  if ((await sha256Hex(buffer)) !== sha256) {
    throw new Error(`${label}: the download did not match the expected file. Try again.`);
  }

  cache
    .put(
      url,
      new Response(buffer.slice(0), {
        headers: { "content-type": "application/octet-stream" },
      }),
    )
    .catch(() => {
      /* ignore quota errors */
    });

  return buffer;
}

/**
 * Pictures are read at up to this many pixels (about 5,000 x 5,000): far more than recognition needs, and
 * within what every browser can draw. Bigger photos and pages are scaled down to it, not refused.
 */
const MAX_PIXELS = 25_000_000;

/** Convert an image File to ImageData using an off-screen canvas, scaled down when it is enormous. */
async function fileToImageData(file: File): Promise<ImageData> {
  let bitmap = await createImageBitmap(file);
  const fit = Math.min(1, Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)));
  if (fit < 1) {
    const { width, height } = bitmap;
    bitmap.close();
    bitmap = await createImageBitmap(file, {
      resizeWidth: Math.max(1, Math.floor(width * fit)),
      resizeHeight: Math.max(1, Math.floor(height * fit)),
      resizeQuality: "high",
    });
  }
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Render a PDF page to ImageData at 2x scale for crisp OCR (less for huge pages, see MAX_PIXELS). */
async function pdfPageToImageData(pdf: PDFDocumentProxy, pageNum: number): Promise<ImageData> {
  const page = await pdf.getPage(pageNum);
  const canvas = document.createElement("canvas");
  try {
    const base = page.getViewport({ scale: 1 });
    const scale = Math.min(2, Math.sqrt(MAX_PIXELS / Math.max(1, base.width * base.height)));
    const viewport = page.getViewport({ scale });
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new RangeError("The browser had no room to draw this page.");
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  } finally {
    page.cleanup();
    // Release the bitmap at once; the pixels live on in the ImageData.
    canvas.width = 0;
    canvas.height = 0;
  }
}

/** Parse page range string like "1-3, 5" into 1-based page numbers. */
function parsePageRange(input: string, totalPages: number): number[] {
  const trimmed = input.trim();
  if (!trimmed || /^all(\s+pages)?$/i.test(trimmed)) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = new Set<number>();
  for (const part of trimmed.split(",")) {
    const seg = part.trim();
    const match = /^(\d+)\s*-\s*(\d+)$/.exec(seg);
    if (match) {
      const start = Math.max(1, Number(match[1]));
      const end = Math.min(totalPages, Number(match[2]));
      for (let p = start; p <= end; p++) pages.add(p);
    } else if (/^\d+$/.test(seg)) {
      const p = Number(seg);
      if (p >= 1 && p <= totalPages) pages.add(p);
    }
  }
  return pages.size > 0
    ? Array.from(pages).sort((a, b) => a - b)
    : Array.from({ length: totalPages }, (_, i) => i + 1);
}

// ---------------------------------------------------------------------------
// Output formatting
// ---------------------------------------------------------------------------

export function formatOcrOutput(lines: OcrLine[], mode: OcrSettings["output"]): string {
  if (!lines.length) return "";

  const sorted = [...lines];

  if (mode === "plain") return sorted.map((l) => l.text).join("\n");

  if (mode === "markdown") return sorted.map((l) => l.text).join("\n\n");

  // layout: group boxes on the same visual line with spaces/tabs, separate rows by newline
  const rows: OcrLine[][] = [];
  let currentRow: OcrLine[] = [];

  for (let i = 0; i < sorted.length; i++) {
    if (i === 0) {
      currentRow.push(sorted[i]);
      continue;
    }
    const prev = sorted[i - 1];
    const curr = sorted[i];
    const prevH = prev.box[3] - prev.box[1];
    const sameLine = Math.abs(curr.box[1] - prev.box[1]) < Math.max(0.01, prevH * 0.5);
    if (sameLine) {
      currentRow.push(curr);
    } else {
      rows.push(currentRow);
      currentRow = [curr];
    }
  }
  if (currentRow.length) rows.push(currentRow);

  return rows.map((row) => row.map((l) => l.text).join("  ")).join("\n");
}

// ---------------------------------------------------------------------------
// The engine: a worker holding both models, or the page itself where workers cannot run
// ---------------------------------------------------------------------------

export type OcrWorkerIn =
  | { type: "init"; models: OcrModels }
  | { type: "run"; id: number; width: number; height: number; data: ArrayBuffer }
  | { type: "cancel"; id: number };

export type OcrWorkerOut =
  | { type: "ready" }
  | { type: "progress"; id: number; value: number }
  | { type: "lines"; id: number; lines: OcrLine[] }
  | { type: "failed"; id: number; message: string; tooBig: boolean };

type Engine = {
  recognize(image: ImageData, onProgress: (p: number) => void, signal: AbortSignal): Promise<OcrLine[]>;
};

let engine: Promise<Engine> | null = null;

class EngineError extends Error {
  constructor(message: string, readonly tooBig: boolean) {
    super(message);
    this.name = "EngineError";
  }
}

async function pageEngine(models: OcrModels): Promise<Engine> {
  const { createRunner } = await import("./ocr-pipeline");
  const runner = await createRunner(models);
  return {
    recognize: (image, onProgress, signal) => runner.recognize(image, onProgress, () => signal.aborted),
  };
}

function workerEngine(models: OcrModels): Promise<Engine> {
  let worker: Worker;
  try {
    worker = new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return pageEngine(models);
  }

  // Kept only until the worker has its own copy, for running on the page if it cannot start.
  let spare: OcrModels | null = models;
  worker.postMessage({ type: "init", models } satisfies OcrWorkerIn);
  return new Promise<Engine>((resolve, reject) => {
    let ready = false;
    let next = 0;
    const pending = new Map<
      number,
      { resolve: (lines: OcrLine[]) => void; reject: (error: Error) => void; onProgress: (p: number) => void }
    >();
    const giveUp = () => {
      worker.terminate();
      if (spare) pageEngine(spare).then(resolve, reject);
      else reject(new Error("The OCR engine could not start."));
      spare = null;
    };

    worker.onmessage = (event: MessageEvent<OcrWorkerOut>) => {
      const message = event.data;
      if (message.type === "ready") {
        ready = true;
        spare = null;
        resolve({
          recognize(image, onProgress, signal) {
            const id = ++next;
            return new Promise<OcrLine[]>((done, fail) => {
              pending.set(id, { resolve: done, reject: fail, onProgress });
              signal.addEventListener("abort", () => worker.postMessage({ type: "cancel", id } satisfies OcrWorkerIn), {
                once: true,
              });
              const { buffer } = image.data;
              worker.postMessage({ type: "run", id, width: image.width, height: image.height, data: buffer as ArrayBuffer } satisfies OcrWorkerIn, [
                buffer as ArrayBuffer,
              ]);
            });
          },
        });
        return;
      }
      if (message.type === "failed" && message.id === 0) {
        // The models would not load in a worker: the page runs them instead.
        if (!ready) giveUp();
        return;
      }
      const job = pending.get(message.id);
      if (!job) return;
      if (message.type === "progress") job.onProgress(message.value);
      else {
        pending.delete(message.id);
        if (message.type === "lines") job.resolve(message.lines);
        else job.reject(new EngineError(message.message, message.tooBig));
      }
    };

    worker.onerror = (event) => {
      event.preventDefault();
      if (!ready) {
        giveUp();
        return;
      }
      // The worker stopped mid-page (most likely out of memory): the next run starts a fresh one.
      engine = null;
      worker.terminate();
      for (const job of pending.values()) job.reject(new EngineError(event.message || TOO_BIG, true));
      pending.clear();
    };
  });
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useOcrEngine() {
  const [status, setStatus] = useState<OcrStatus>({ phase: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  const ensureLoaded = useCallback(async (): Promise<Engine | null> => {
    if (engine) {
      try {
        return await engine;
      } catch {
        engine = null;
      }
    }

    let detLoaded = 0,
      detTotal = 1;
    let recLoaded = 0,
      recTotal = 1;
    let dictLoaded = 0;

    function reportProgress() {
      const totalLoaded = detLoaded + recLoaded + dictLoaded;
      const totalSize = detTotal + recTotal;
      setStatus({
        phase: "downloading",
        progress: Math.min(1, totalLoaded / totalSize),
        label:
          totalLoaded < detTotal
            ? "Downloading text detector…"
            : totalLoaded < detTotal + recTotal
              ? "Downloading text reader…"
              : "Finishing setup…",
      });
    }

    try {
      const [detBuf, recBuf, dictBuf] = await Promise.all([
        fetchWithCache(
          OCR_MODEL_URLS.det,
          OCR_MODEL_SHA256.det,
          (l, t) => {
            detLoaded = l;
            detTotal = t || 1;
            reportProgress();
          },
          "Text detector",
        ),
        fetchWithCache(
          OCR_MODEL_URLS.rec,
          OCR_MODEL_SHA256.rec,
          (l, t) => {
            recLoaded = l;
            recTotal = t || 1;
            reportProgress();
          },
          "Text reader",
        ),
        fetchWithCache(
          OCR_MODEL_URLS.dict,
          OCR_MODEL_SHA256.dict,
          (l) => {
            dictLoaded = l;
            reportProgress();
          },
          "Character dictionary",
        ),
      ]);

      setStatus({ phase: "loading" });

      const dict = new TextDecoder()
        .decode(dictBuf)
        .split(/\r?\n/)
        .filter((line) => line.length > 0);
      engine = workerEngine({ det: detBuf, rec: recBuf, dict });
      return await engine;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to initialize OCR engine.";
      setStatus({ phase: "error", message: msg });
      engine = null;
      return null;
    }
  }, []);

  const run = useCallback(
    async (file: File, settings: OcrSettings, pdfDoc?: PDFDocumentProxy | null) => {
      abortRef.current?.abort();
      const ab = new AbortController();
      abortRef.current = ab;

      setStatus({ phase: "downloading", progress: 0, label: "Preparing OCR engine…" });

      const ocr = await ensureLoaded();
      if (!ocr || ab.signal.aborted) return;

      setStatus({ phase: "running", progress: 0 });

      try {
        const allLines: OcrLine[] = [];
        const skipped: { page: number; message: string }[] = [];

        if (pdfDoc) {
          const pageNums = parsePageRange(settings.pages, pdfDoc.numPages);
          const show = everyFew((progress: number) => {
            if (!ab.signal.aborted) setStatus({ phase: "running", progress });
          });
          for (let idx = 0; idx < pageNums.length; idx++) {
            if (ab.signal.aborted) return;
            try {
              const imgData = await pdfPageToImageData(pdfDoc, pageNums[idx]);
              if (ab.signal.aborted) return;
              const pageLines = await ocr.recognize(imgData, (p) => show((idx + p) / pageNums.length), ab.signal);
              allLines.push(...pageLines);
            } catch (error) {
              if (ab.signal.aborted) return;
              // One page that cannot be read does not stop the others.
              const tooBig = error instanceof EngineError ? error.tooBig : isTooBig(error);
              skipped.push({
                page: pageNums[idx],
                message: tooBig ? PAGE_TOO_BIG : "This page could not be read.",
              });
            }
          }
          if (skipped.length === pageNums.length) {
            setStatus({ phase: "error", message: skipped[0]?.message ?? "No page could be read." });
            return;
          }
        } else {
          let imgData: ImageData;
          try {
            imgData = await fileToImageData(file);
          } catch (error) {
            setStatus({ phase: "error", message: isTooBig(error) ? TOO_BIG : "This picture could not be opened." });
            return;
          }
          const imageLines = await ocr.recognize(
            imgData,
            (p) => {
              if (!ab.signal.aborted) setStatus({ phase: "running", progress: p });
            },
            ab.signal,
          );
          allLines.push(...imageLines);
        }

        if (ab.signal.aborted) return;

        const formattedText = formatOcrOutput(allLines, settings.output);
        setStatus({ phase: "done", text: formattedText, lines: allLines, skipped });
      } catch (err) {
        if (ab.signal.aborted) return;
        const tooBig = err instanceof EngineError ? err.tooBig : isTooBig(err);
        const msg = tooBig ? TOO_BIG : err instanceof Error ? err.message : "OCR processing failed.";
        setStatus({ phase: "error", message: msg });
      }
    },
    [ensureLoaded],
  );

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setStatus({ phase: "idle" });
  }, []);

  const checkCached = useCallback(async (): Promise<boolean> => {
    try {
      const cache = await caches.open(OCR_CACHE_NAME);
      const [det, rec] = await Promise.all([
        cache.match(OCR_MODEL_URLS.det),
        cache.match(OCR_MODEL_URLS.rec),
      ]);
      return !!(det && rec);
    } catch {
      return false;
    }
  }, []);

  return { status, run, reset, checkCached };
}
