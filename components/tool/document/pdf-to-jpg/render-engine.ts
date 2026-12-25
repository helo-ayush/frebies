"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { PAGE_TOO_BIG, isTooBig } from "../too-big";

export type PageImageFormat = "JPG" | "PNG" | "WebP";

export type PageImage = {
  page: number;
  name: string;
  blob: Blob;
  url: string;
  width: number;
  height: number;
};

/** A page that could not be made, and why, in plain words. The other pages are still made. */
export type PageFailure = { page: number; message: string };

export type RenderOptions = {
  format: PageImageFormat;
  /** 1–100, ignored for PNG. */
  quality: number;
  dpi: number;
  /** CSS colour, or "transparent" (PNG / WebP only). */
  background: string;
  trimMargins: boolean;
  baseName: string;
};

const MIME: Record<PageImageFormat, string> = {
  JPG: "image/jpeg",
  PNG: "image/png",
  WebP: "image/webp",
};

const EXTENSION: Record<PageImageFormat, string> = { JPG: "jpg", PNG: "png", WebP: "webp" };

/**
 * Browsers fail silently past roughly this many canvas pixels, so a page that would be bigger is drawn
 * as large as fits instead (a safety limit of the browser, not of the tool: A3 at 300 DPI is 17 million).
 */
const MAX_PIXELS = 32_000_000;

/** Output pixel size for a page of the given point size at a DPI. */
export function outputPixels(widthPt: number, heightPt: number, dpi: number) {
  let scale = dpi / 72;
  const pixels = widthPt * heightPt * scale * scale;
  if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);
  return {
    width: Math.max(1, Math.round(widthPt * scale)),
    height: Math.max(1, Math.round(heightPt * scale)),
    scale,
  };
}

function toBlob(canvas: HTMLCanvasElement, type: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      // No file back from a canvas means the browser had no room to encode it.
      (blob) => (blob ? resolve(blob) : reject(new RangeError("The browser could not encode this page."))),
      type,
      quality,
    );
  });
}

/** Crops uniform borders that match the top-left pixel, keeping a small margin. */
function trimCanvas(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return canvas;
  const { width, height } = canvas;
  const { data } = context.getImageData(0, 0, width, height);
  const [r0, g0, b0, a0] = [data[0], data[1], data[2], data[3]];
  const differs = (offset: number) =>
    Math.abs(data[offset] - r0) > 10 ||
    Math.abs(data[offset + 1] - g0) > 10 ||
    Math.abs(data[offset + 2] - b0) > 10 ||
    Math.abs(data[offset + 3] - a0) > 10;

  let top = height;
  let bottom = -1;
  let left = width;
  let right = -1;
  // Sample every other pixel: plenty for finding a content box, and 4x faster.
  for (let y = 0; y < height; y += 2) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 2) {
      if (!differs(row + x * 4)) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left || bottom < top) return canvas;

  const pad = Math.round(Math.min(width, height) * 0.02);
  const x = Math.max(0, left - pad);
  const y = Math.max(0, top - pad);
  const w = Math.min(width, right + pad + 1) - x;
  const h = Math.min(height, bottom + pad + 1) - y;
  if (w >= width && h >= height) return canvas;

  const cropped = document.createElement("canvas");
  cropped.width = w;
  cropped.height = h;
  cropped.getContext("2d")?.drawImage(canvas, x, y, w, h, 0, 0, w, h);
  return cropped;
}

// ---------------------------------------------------------------------------
// Encoding off the page (encode.worker.ts), with the browser's own toBlob where workers cannot do it
// ---------------------------------------------------------------------------

export type EncodeIn = { id: number; bitmap: ImageBitmap; type: string; quality?: number };
export type EncodeOut = { id: number; blob: Blob } | { id: number; failed: string };

type Encoder = { encode(bitmap: ImageBitmap, type: string, quality?: number): Promise<Blob> };

let encoderReady: Promise<Encoder | null> | null = null;

function startEncoder(): Promise<Encoder | null> {
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap === "undefined") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL("./encode.worker.ts", import.meta.url), { type: "module" });
    } catch {
      resolve(null);
      return;
    }
    let next = 0;
    const pending = new Map<number, { resolve: (blob: Blob) => void; reject: (error: Error) => void }>();
    const encoder: Encoder = {
      encode(bitmap, type, quality) {
        const id = ++next;
        return new Promise<Blob>((done, fail) => {
          pending.set(id, { resolve: done, reject: fail });
          worker.postMessage({ id, bitmap, type, quality } satisfies EncodeIn, [bitmap]);
        });
      },
    };
    worker.onmessage = (event: MessageEvent<EncodeOut>) => {
      const job = pending.get(event.data.id);
      if (!job) return;
      pending.delete(event.data.id);
      if ("blob" in event.data) job.resolve(event.data.blob);
      else job.reject(/RangeError/.test(event.data.failed) ? new RangeError(event.data.failed) : new Error(event.data.failed));
    };
    worker.onerror = (event) => {
      event.preventDefault();
      worker.terminate();
      encoderReady = null;
      for (const job of pending.values()) job.reject(new RangeError(event.message || "The encoder stopped."));
      pending.clear();
      resolve(null);
    };
    // A one-pixel picture first: proves the worker can encode here before any page is handed to it.
    createImageBitmap(new ImageData(1, 1))
      .then((bitmap) => encoder.encode(bitmap, "image/png"))
      .then(
        () => resolve(encoder),
        () => {
          worker.terminate();
          resolve(null);
        },
      );
  });
}

/** How many pages may wait to be encoded while the next ones are drawn. */
const IN_FLIGHT = 2;

/**
 * Renders the chosen pages to image files, one at a time, in the browser. Each page is drawn on the page
 * and encoded in a worker while the next one is drawn; its canvas is freed as soon as its pixels are
 * handed over. Each picture is a Blob (the browser keeps big ones on disk). A page that fails is
 * reported and skipped; the rest are still made.
 */
export async function renderPagesToImages(
  pdf: PDFDocumentProxy,
  pages: number[],
  options: RenderOptions,
  onProgress?: (done: number, total: number) => void,
  isCancelled?: () => boolean,
  /** Each picture as soon as it exists. */
  onImage?: (image: PageImage) => void,
): Promise<{ images: PageImage[]; failed: PageFailure[] }> {
  const results: (PageImage | undefined)[] = [];
  const failed: PageFailure[] = [];
  const transparent = options.background === "transparent" && options.format !== "JPG";
  const background = transparent ? "rgba(0,0,0,0)" : options.background === "transparent" ? "#ffffff" : options.background;
  const digits = String(pdf.numPages).length;
  const type = MIME[options.format];
  const quality = options.format === "PNG" ? undefined : options.quality / 100;
  const encoder = await (encoderReady ??= startEncoder());
  const waiting: Promise<void>[] = [];
  let finished = 0;

  const fail = (pageNumber: number, error: unknown) =>
    failed.push({
      page: pageNumber,
      message: isTooBig(error) ? PAGE_TOO_BIG : "This page could not be drawn. The file may be damaged.",
    });
  const settle = (index: number, pageNumber: number, made: Promise<Blob>, width: number, height: number) =>
    made
      .then(
        (blob) => {
          const image: PageImage = {
            page: pageNumber,
            name: `${options.baseName}-${String(pageNumber).padStart(digits, "0")}.${EXTENSION[options.format]}`,
            blob,
            url: URL.createObjectURL(blob),
            width,
            height,
          };
          results[index] = image;
          onImage?.(image);
        },
        (error) => fail(pageNumber, error),
      )
      .then(() => {
        finished += 1;
        onProgress?.(finished, pages.length);
      });

  for (let index = 0; index < pages.length; index += 1) {
    if (isCancelled?.()) break;
    const pageNumber = pages[index];
    let canvas: HTMLCanvasElement | null = null;
    try {
      const page = await pdf.getPage(pageNumber);
      try {
        const base = page.getViewport({ scale: 1 });
        const { scale } = outputPixels(base.width, base.height, options.dpi);
        const viewport = page.getViewport({ scale });

        canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.round(viewport.width));
        canvas.height = Math.max(1, Math.round(viewport.height));
        // pdf.js makes its own canvas opaque, so a clear background came out black: it gets one with alpha.
        const canvasContext = transparent
          ? (canvas.getContext("2d", { alpha: true, willReadFrequently: true }) ?? undefined)
          : undefined;
        await page.render({ canvas, canvasContext, viewport, background }).promise;

        if (options.trimMargins) {
          const trimmed = trimCanvas(canvas);
          if (trimmed !== canvas) {
            canvas.width = 0;
            canvas.height = 0;
            canvas = trimmed;
          }
        }

        const { width, height } = canvas;
        if (encoder) {
          const bitmap = await createImageBitmap(canvas);
          canvas.width = 0;
          canvas.height = 0;
          waiting.push(settle(index, pageNumber, encoder.encode(bitmap, type, quality), width, height));
          if (waiting.length >= IN_FLIGHT) await waiting.shift();
        } else {
          await settle(index, pageNumber, toBlob(canvas, type, quality), width, height);
        }
      } finally {
        page.cleanup();
      }
    } catch (error) {
      fail(pageNumber, error);
      finished += 1;
      onProgress?.(finished, pages.length);
    } finally {
      // Release the bitmap memory before the next page.
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    }
  }
  await Promise.all(waiting);

  failed.sort((a, b) => a.page - b.page);
  return { images: results.filter((image): image is PageImage => Boolean(image)), failed };
}
