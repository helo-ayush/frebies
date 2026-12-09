"use client";

/**
 * useOcrEngine
 *
 * Downloads the OCR ONNX weights straight from Hugging Face (which allows browser downloads) on first use, caches them in the browser's Cache API so
 * subsequent runs are instant and work offline, then runs the full
 * text-detection + recognition pipeline client-side via onnxruntime-web.
 */

import { useCallback, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import {
  OCR_CACHE_NAME,
  OCR_MODEL_URLS,
  type OcrLine,
  type OcrSettings,
  type OcrStatus,
} from "./model";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function fetchWithCache(
  url: string,
  onProgress: (loaded: number, total: number) => void,
  label: string,
): Promise<ArrayBuffer> {
  const cache = await caches.open(OCR_CACHE_NAME);

  const cached = await cache.match(url);
  if (cached) {
    return cached.arrayBuffer();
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

/** Convert an image File to ImageData using an off-screen canvas. */
async function fileToImageData(file: File): Promise<ImageData> {
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Render a PDF page to ImageData at 2x scale for crisp OCR. */
async function pdfPageToImageData(pdf: PDFDocumentProxy, pageNum: number): Promise<ImageData> {
  const page = await pdf.getPage(pageNum);
  const viewport = page.getViewport({ scale: 2 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.floor(viewport.width));
  canvas.height = Math.max(1, Math.floor(viewport.height));
  const ctx = canvas.getContext("2d")!;
  await page.render({ canvasContext: ctx, viewport, canvas }).promise;
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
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

/**
 * Resize ImageData so its long side <= maxLongSide and both dimensions are
 * multiples of 32 (required by DBNet). Returns a normalised BGR float tensor.
 */
function imageDataToDetTensor(
  src: ImageData,
  maxLongSide = 960,
): { data: Float32Array; width: number; height: number } {
  const scale = Math.min(1, maxLongSide / Math.max(src.width, src.height));
  const rawW = Math.max(32, Math.round(src.width * scale));
  const rawH = Math.max(32, Math.round(src.height * scale));
  const W = Math.max(32, Math.round(rawW / 32) * 32);
  const H = Math.max(32, Math.round(rawH / 32) * 32);

  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext("2d")!;
  const tmp = new OffscreenCanvas(src.width, src.height);
  tmp.getContext("2d")!.putImageData(src, 0, 0);
  ctx.drawImage(tmp, 0, 0, W, H);

  const pixels = ctx.getImageData(0, 0, W, H).data;
  const mean = [0.485, 0.456, 0.406];
  const std = [0.229, 0.224, 0.225];
  const tensor = new Float32Array(3 * H * W);

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const pi = (y * W + x) * 4;
      // BGR order for PaddleOCR
      tensor[0 * H * W + y * W + x] = (pixels[pi + 2] / 255 - mean[0]) / std[0];
      tensor[1 * H * W + y * W + x] = (pixels[pi + 1] / 255 - mean[1]) / std[1];
      tensor[2 * H * W + y * W + x] = (pixels[pi] / 255 - mean[2]) / std[2];
    }
  }

  return { data: tensor, width: W, height: H };
}

// ---------------------------------------------------------------------------
// DBNet post-processing: heatmap → bounding boxes
// ---------------------------------------------------------------------------

function sigmoid(x: number): number {
  return 1 / (1 + Math.exp(-x));
}

function heatmapToBoxes(
  heatmap: Float32Array,
  H: number,
  W: number,
  threshold = 0.3,
  boxThresh = 0.5,
): [number, number, number, number][] {
  // Detect if heatmap is already in [0, 1] (post-sigmoid) or raw logits
  let minV = Infinity;
  let maxV = -Infinity;
  for (let i = 0; i < heatmap.length; i++) {
    if (heatmap[i] < minV) minV = heatmap[i];
    if (heatmap[i] > maxV) maxV = heatmap[i];
  }
  const alreadyProb = minV >= -0.01 && maxV <= 1.01;

  const prob = new Float32Array(H * W);
  const mask = new Uint8Array(H * W);
  const visited = new Uint8Array(H * W);

  for (let i = 0; i < H * W; i++) {
    const p = alreadyProb ? heatmap[i] : sigmoid(heatmap[i]);
    prob[i] = p;
    mask[i] = p > threshold ? 1 : 0;
  }

  const boxes: [number, number, number, number][] = [];

  function floodFill(sy: number, sx: number): [number, number, number, number] | null {
    const stack: [number, number][] = [[sy, sx]];
    let minX = sx,
      maxX = sx,
      minY = sy,
      maxY = sy;
    let totalConf = 0,
      count = 0;

    while (stack.length) {
      const [cy, cx] = stack.pop()!;
      if (cy < 0 || cy >= H || cx < 0 || cx >= W) continue;
      const idx = cy * W + cx;
      if (visited[idx] || !mask[idx]) continue;
      visited[idx] = 1;
      minX = Math.min(minX, cx);
      maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy);
      maxY = Math.max(maxY, cy);
      totalConf += prob[idx];
      count++;
      stack.push([cy - 1, cx], [cy + 1, cx], [cy, cx - 1], [cy, cx + 1]);
    }

    if (count < 6) return null;
    if (totalConf / count < boxThresh) return null;

    // Slight unclip padding around detected text region
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const padX = Math.max(2, Math.round(bh * 0.25));
    const padY = Math.max(2, Math.round(bh * 0.2));

    if (bw < 3 || bh < 3) return null;

    return [
      Math.max(0, minX - padX) / W,
      Math.max(0, minY - padY) / H,
      Math.min(W, maxX + padX) / W,
      Math.min(H, maxY + padY) / H,
    ];
  }

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (mask[y * W + x] && !visited[y * W + x]) {
        const box = floodFill(y, x);
        if (box) boxes.push(box);
      }
    }
  }

  return boxes;
}

/** Sort boxes in reading order (top-to-bottom, left-to-right on same line). */
function sortBoxesReadingOrder(boxes: [number, number, number, number][]): [number, number, number, number][] {
  const sorted = [...boxes].sort((a, b) => a[1] - b[1]);
  // Group items whose vertical centers are within half a box height
  for (let i = 0; i < sorted.length - 1; i++) {
    for (let j = i; j >= 0; j--) {
      const a = sorted[j];
      const b = sorted[j + 1];
      const avgH = ((a[3] - a[1]) + (b[3] - b[1])) / 2;
      if (Math.abs(a[1] - b[1]) < avgH * 0.5 && b[0] < a[0]) {
        sorted[j] = b;
        sorted[j + 1] = a;
      } else {
        break;
      }
    }
  }
  return sorted;
}

// ---------------------------------------------------------------------------
// CTC decode for recognition output
// ---------------------------------------------------------------------------

function ctcDecode(logits: Float32Array, seqLen: number, numClasses: number, dict: string[]): string {
  let text = "";
  let prev = -1;
  for (let t = 0; t < seqLen; t++) {
    let best = 0;
    let bestVal = -Infinity;
    for (let c = 0; c < numClasses; c++) {
      const v = logits[t * numClasses + c];
      if (v > bestVal) {
        bestVal = v;
        best = c;
      }
    }
    if (best !== 0 && best !== prev) {
      if (best - 1 < dict.length) {
        text += dict[best - 1];
      } else {
        text += " ";
      }
    }
    prev = best;
  }
  return text;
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
// ONNX Runtime lazy load
// ---------------------------------------------------------------------------

type InferenceSession = import("onnxruntime-web/wasm").InferenceSession;
type Tensor = import("onnxruntime-web/wasm").Tensor;

let ortModule: typeof import("onnxruntime-web/wasm") | null = null;

async function getOrt() {
  if (!ortModule) {
    ortModule = await import("onnxruntime-web/wasm");
    // The CPU-only build: it needs just ort-wasm-simd-threaded.{mjs,wasm} (14 MB), not the 28 MB WebGPU files.
    ortModule.env.wasm.wasmPaths = "/ort-wasm/";
    ortModule.env.wasm.numThreads = 1;
  }
  return ortModule;
}

let detSession: InferenceSession | null = null;
let recSession: InferenceSession | null = null;
let charDict: string[] | null = null;

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useOcrEngine() {
  const [status, setStatus] = useState<OcrStatus>({ phase: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  const ensureLoaded = useCallback(async (): Promise<boolean> => {
    if (detSession && recSession && charDict) return true;

    const ort = await getOrt();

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
          (l, t) => {
            detLoaded = l;
            detTotal = t || 1;
            reportProgress();
          },
          "Text detector",
        ),
        fetchWithCache(
          OCR_MODEL_URLS.rec,
          (l, t) => {
            recLoaded = l;
            recTotal = t || 1;
            reportProgress();
          },
          "Text reader",
        ),
        fetchWithCache(
          OCR_MODEL_URLS.dict,
          (l) => {
            dictLoaded = l;
            reportProgress();
          },
          "Character dictionary",
        ),
      ]);

      setStatus({ phase: "loading" });

      charDict = new TextDecoder()
        .decode(dictBuf)
        .split(/\r?\n/)
        .filter((line) => line.length > 0);
      detSession = await ort.InferenceSession.create(detBuf, {
        executionProviders: ["wasm"],
      });
      recSession = await ort.InferenceSession.create(recBuf, {
        executionProviders: ["wasm"],
      });

      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to initialize OCR engine.";
      setStatus({ phase: "error", message: msg });
      detSession = null;
      recSession = null;
      charDict = null;
      return false;
    }
  }, []);

  const runOnImageData = useCallback(
    async (
      imgData: ImageData,
      ab: AbortController,
      onProgress: (p: number) => void,
    ): Promise<OcrLine[]> => {
      const ort = await getOrt();
      const { data: detTensor, width: dW, height: dH } = imageDataToDetTensor(imgData, 960);

      const detInputName = detSession!.inputNames[0];
      const detOutputName = detSession!.outputNames[0];
      const detInput = new ort.Tensor("float32", detTensor, [1, 3, dH, dW]) as Tensor;
      const detOutput = await detSession!.run({ [detInputName]: detInput });
      const heatmap = detOutput[detOutputName].data as Float32Array;

      onProgress(0.35);
      if (ab.signal.aborted) return [];

      const rawBoxes = sortBoxesReadingOrder(heatmapToBoxes(heatmap, dH, dW));
      if (!rawBoxes.length) return [];

      const REC_H = 48;
      const REC_MEAN = [0.5, 0.5, 0.5];
      const REC_STD = [0.5, 0.5, 0.5];
      const recInputName = recSession!.inputNames[0];
      const recOutputName = recSession!.outputNames[0];

      const srcCanvas = new OffscreenCanvas(imgData.width, imgData.height);
      srcCanvas.getContext("2d")!.putImageData(imgData, 0, 0);

      const lines: OcrLine[] = [];

      for (let i = 0; i < rawBoxes.length; i++) {
        if (ab.signal.aborted) return [];

        const [nx0, ny0, nx1, ny1] = rawBoxes[i];
        const px0 = Math.round(nx0 * imgData.width);
        const py0 = Math.round(ny0 * imgData.height);
        const cropW = Math.max(1, Math.round((nx1 - nx0) * imgData.width));
        const cropH = Math.max(1, Math.round((ny1 - ny0) * imgData.height));

        // Preserve aspect ratio at height 48 (clamped to [32, 640] and multiple of 4)
        const targetW = Math.min(640, Math.max(32, Math.round((cropW / cropH) * REC_H)));

        const cropCanvas = new OffscreenCanvas(cropW, cropH);
        cropCanvas.getContext("2d")!.drawImage(srcCanvas, px0, py0, cropW, cropH, 0, 0, cropW, cropH);

        const recCanvas = new OffscreenCanvas(targetW, REC_H);
        recCanvas.getContext("2d")!.drawImage(cropCanvas, 0, 0, targetW, REC_H);
        const recPixels = recCanvas.getContext("2d")!.getImageData(0, 0, targetW, REC_H).data;

        const recTensor = new Float32Array(3 * REC_H * targetW);
        for (let y = 0; y < REC_H; y++) {
          for (let x = 0; x < targetW; x++) {
            const pi = (y * targetW + x) * 4;
            // BGR order for PaddleOCR
            recTensor[0 * REC_H * targetW + y * targetW + x] = (recPixels[pi + 2] / 255 - REC_MEAN[0]) / REC_STD[0];
            recTensor[1 * REC_H * targetW + y * targetW + x] = (recPixels[pi + 1] / 255 - REC_MEAN[1]) / REC_STD[1];
            recTensor[2 * REC_H * targetW + y * targetW + x] = (recPixels[pi] / 255 - REC_MEAN[2]) / REC_STD[2];
          }
        }

        const recInput = new ort.Tensor("float32", recTensor, [1, 3, REC_H, targetW]) as Tensor;
        const recOutput = await recSession!.run({ [recInputName]: recInput });
        const logits = recOutput[recOutputName].data as Float32Array;
        const [, seqLen, numClasses] = recOutput[recOutputName].dims as number[];

        const text = ctcDecode(logits, seqLen, numClasses, charDict!);
        if (text.trim()) {
          lines.push({ text: text.trim(), confidence: 0.9, box: rawBoxes[i] });
        }

        onProgress(0.35 + (0.65 * (i + 1)) / rawBoxes.length);
      }

      return lines;
    },
    [],
  );

  const run = useCallback(
    async (file: File, settings: OcrSettings, pdfDoc?: PDFDocumentProxy | null) => {
      abortRef.current?.abort();
      const ab = new AbortController();
      abortRef.current = ab;

      setStatus({ phase: "downloading", progress: 0, label: "Preparing OCR engine…" });

      const loaded = await ensureLoaded();
      if (!loaded || ab.signal.aborted) return;

      setStatus({ phase: "running", progress: 0 });

      try {
        const allLines: OcrLine[] = [];

        if (pdfDoc) {
          const pageNums = parsePageRange(settings.pages, pdfDoc.numPages);
          for (let idx = 0; idx < pageNums.length; idx++) {
            if (ab.signal.aborted) return;
            const imgData = await pdfPageToImageData(pdfDoc, pageNums[idx]);
            const pageLines = await runOnImageData(imgData, ab, (p) => {
              setStatus({
                phase: "running",
                progress: (idx + p) / pageNums.length,
              });
            });
            allLines.push(...pageLines);
          }
        } else {
          const imgData = await fileToImageData(file);
          const imageLines = await runOnImageData(imgData, ab, (p) => {
            setStatus({ phase: "running", progress: p });
          });
          allLines.push(...imageLines);
        }

        if (ab.signal.aborted) return;

        const formattedText = formatOcrOutput(allLines, settings.output);
        setStatus({ phase: "done", text: formattedText, lines: allLines });
      } catch (err) {
        if (ab.signal.aborted) return;
        const msg = err instanceof Error ? err.message : "OCR processing failed.";
        setStatus({ phase: "error", message: msg });
      }
    },
    [ensureLoaded, runOnImageData],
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
