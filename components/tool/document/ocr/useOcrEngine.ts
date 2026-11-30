"use client";

/**
 * useOcrEngine
 *
 * Downloads the PP-OCRv6 Small ONNX models from HuggingFace on first use,
 * caches them in the browser's Cache API so subsequent runs are instant,
 * then runs the full text-detection + recognition pipeline client-side.
 *
 * Cache lifecycle
 *   • Cache name: "pp-ocrv6-small-v1"
 *   • First visit: downloads det (~4 MB) + rec (~7 MB) + dict (<1 MB)
 *   • Later visits: served from Cache API, no network request needed
 *   • User can clear via DevTools > Application > Cache Storage
 */

import { useCallback, useRef, useState } from "react";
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

/** Fetch a URL, with download-progress tracking and Cache API caching. */
async function fetchWithCache(
  url: string,
  onProgress: (loaded: number, total: number, label: string) => void,
  label: string,
): Promise<ArrayBuffer> {
  const cache = await caches.open(OCR_CACHE_NAME);

  // Check cache first
  const cached = await cache.match(url);
  if (cached) {
    return cached.arrayBuffer();
  }

  // Download with progress
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Failed to fetch ${label}: ${response.statusText}`);

  const contentLength = Number(response.headers.get("content-length") ?? 0);
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, contentLength || loaded, label);
  }

  const buffer = await new Blob(chunks).arrayBuffer();

  // Store in cache (fire-and-forget – we already have the buffer)
  cache
    .put(url, new Response(buffer.slice(0), { headers: { "content-type": "application/octet-stream" } }))
    .catch(() => {/* best-effort */});

  return buffer;
}

/** Convert File / image URL to ImageData using an off-screen canvas. */
async function fileToImageData(file: File): Promise<ImageData> {
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
}

/** Resize ImageData to target dimensions keeping aspect ratio. */
function resizeImageData(src: ImageData, maxLongSide: number): { data: Float32Array; width: number; height: number } {
  const scale = Math.min(1, maxLongSide / Math.max(src.width, src.height));
  const W = Math.round(src.width * scale);
  const H = Math.round(src.height * scale);

  const canvas = new OffscreenCanvas(W, H);
  const ctx = canvas.getContext("2d")!;
  const tmpCanvas = new OffscreenCanvas(src.width, src.height);
  tmpCanvas.getContext("2d")!.putImageData(src, 0, 0);
  ctx.drawImage(tmpCanvas, 0, 0, W, H);

  const imgData = ctx.getImageData(0, 0, W, H);
  const pixels = imgData.data; // RGBA

  // PP-OCR normalisation: (pixel/255 - mean) / std  (BGR order)
  const mean = [0.485, 0.456, 0.406];
  const std  = [0.229, 0.224, 0.225];
  const tensor = new Float32Array(3 * H * W);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      tensor[0 * H * W + y * W + x] = (pixels[i]     / 255 - mean[0]) / std[0]; // R
      tensor[1 * H * W + y * W + x] = (pixels[i + 1] / 255 - mean[1]) / std[1]; // G
      tensor[2 * H * W + y * W + x] = (pixels[i + 2] / 255 - mean[2]) / std[2]; // B
    }
  }
  return { data: tensor, width: W, height: H };
}

// ---------------------------------------------------------------------------
// DBNet post-processing: heatmap → polygons
// ---------------------------------------------------------------------------

function sigmoid(x: number) {
  return 1 / (1 + Math.exp(-x));
}

function heatmapToBoxes(
  heatmap: Float32Array,
  H: number,
  W: number,
  origW: number,
  origH: number,
  threshold = 0.3,
  boxThresh = 0.7,
): [number, number, number, number][] {
  // Threshold the heatmap to a binary mask
  const mask = new Uint8ClampedArray(H * W);
  for (let i = 0; i < H * W; i++) {
    mask[i] = sigmoid(heatmap[i]) > threshold ? 255 : 0;
  }

  // Simple connected-component bounding-box extraction
  const visited = new Uint8Array(H * W);
  const boxes: [number, number, number, number][] = [];

  function floodFill(startY: number, startX: number): [number, number, number, number] | null {
    const stack = [[startY, startX]];
    let minX = startX, maxX = startX, minY = startY, maxY = startY;
    let totalConf = 0, count = 0;

    while (stack.length) {
      const [cy, cx] = stack.pop()!;
      if (cy < 0 || cy >= H || cx < 0 || cx >= W) continue;
      const idx = cy * W + cx;
      if (visited[idx] || !mask[idx]) continue;
      visited[idx] = 1;
      minX = Math.min(minX, cx); maxX = Math.max(maxX, cx);
      minY = Math.min(minY, cy); maxY = Math.max(maxY, cy);
      totalConf += sigmoid(heatmap[idx]);
      count++;
      stack.push([cy - 1, cx], [cy + 1, cx], [cy, cx - 1], [cy, cx + 1]);
    }

    if (count < 10) return null;
    const avgConf = totalConf / count;
    if (avgConf < boxThresh) return null;

    // Slight expansion for better crop coverage
    const pad = 2;
    return [
      Math.max(0, minX - pad) / W,
      Math.max(0, minY - pad) / H,
      Math.min(W, maxX + pad) / W,
      Math.min(H, maxY + pad) / H,
    ];
  }

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      if (mask[idx] && !visited[idx]) {
        const box = floodFill(y, x);
        if (box) boxes.push(box);
      }
    }
  }

  return boxes;
}

// ---------------------------------------------------------------------------
// Recognition post-processing: CTC decode
// ---------------------------------------------------------------------------

function ctcDecode(logits: Float32Array, seqLen: number, numClasses: number, dict: string[]): string {
  let text = "";
  let prev = -1;
  for (let t = 0; t < seqLen; t++) {
    let best = 0, bestVal = -Infinity;
    for (let c = 0; c < numClasses; c++) {
      const v = logits[t * numClasses + c];
      if (v > bestVal) { bestVal = v; best = c; }
    }
    if (best !== 0 && best !== prev) {
      text += dict[best - 1] ?? "";
    }
    prev = best;
  }
  return text;
}

// ---------------------------------------------------------------------------
// Output formatting
// ---------------------------------------------------------------------------

function formatOutput(lines: OcrLine[], mode: OcrSettings["output"]): string {
  if (!lines.length) return "";

  if (mode === "plain") {
    return lines.map((l) => l.text).join("\n");
  }

  if (mode === "markdown") {
    // Sort top → bottom
    const sorted = [...lines].sort((a, b) => a.box[1] - b.box[1]);
    return sorted.map((l) => l.text).join("\n\n");
  }

  // layout: group lines into paragraphs by vertical proximity
  const sorted = [...lines].sort((a, b) => a.box[1] - b.box[1]);
  const groups: OcrLine[][] = [];
  let current: OcrLine[] = [];

  for (let i = 0; i < sorted.length; i++) {
    if (i === 0) {
      current.push(sorted[i]);
      continue;
    }
    const prevBottom = sorted[i - 1].box[3];
    const thisTop    = sorted[i].box[1];
    const gap = thisTop - prevBottom;
    if (gap > 0.03) {
      groups.push(current);
      current = [];
    }
    current.push(sorted[i]);
  }
  if (current.length) groups.push(current);

  return groups.map((g) => g.map((l) => l.text).join(" ")).join("\n\n");
}

// ---------------------------------------------------------------------------
// Main hook
// ---------------------------------------------------------------------------

type InferenceSession = import("onnxruntime-web").InferenceSession;
type Tensor            = import("onnxruntime-web").Tensor;

/** Lazily-imported ort module to avoid SSR errors. */
let ortModule: typeof import("onnxruntime-web") | null = null;
async function getOrt() {
  if (!ortModule) {
    ortModule = await import("onnxruntime-web");
    // Point to the WASM files shipped with the package (Next.js copies them)
    ortModule.env.wasm.wasmPaths = "/ort-wasm/";
  }
  return ortModule;
}

/** Singleton sessions – survive re-renders. */
let detSession: InferenceSession | null = null;
let recSession: InferenceSession | null = null;
let charDict:   string[] | null = null;

export function useOcrEngine() {
  const [status, setStatus] = useState<OcrStatus>({ phase: "idle" });
  const abortRef = useRef<AbortController | null>(null);

  // ------------------------------------------------------------------
  // Load (download + cache + create ONNX sessions)
  // ------------------------------------------------------------------
  const ensureLoaded = useCallback(async (): Promise<boolean> => {
    if (detSession && recSession && charDict) return true;

    const ort = await getOrt();

    // Track combined download progress
    let detLoaded = 0, detTotal = 1;
    let recLoaded = 0, recTotal = 1;
    let dictLoaded = 0;

    function reportProgress() {
      const totalLoaded = detLoaded + recLoaded + dictLoaded;
      const totalSize   = detTotal + recTotal;
      setStatus({
        phase: "downloading",
        progress: Math.min(1, totalLoaded / totalSize),
        label: totalLoaded < detTotal
          ? "Downloading detection model…"
          : "Downloading recognition model…",
      });
    }

    try {
      const [detBuf, recBuf, dictBuf] = await Promise.all([
        fetchWithCache(OCR_MODEL_URLS.det, (l, t) => { detLoaded = l; detTotal = t; reportProgress(); }, "Detection model"),
        fetchWithCache(OCR_MODEL_URLS.rec, (l, t) => { recLoaded = l; recTotal = t; reportProgress(); }, "Recognition model"),
        fetchWithCache(OCR_MODEL_URLS.dict, (l) => { dictLoaded = l; reportProgress(); }, "Character dictionary"),
      ]);

      setStatus({ phase: "loading" });

      charDict = new TextDecoder().decode(dictBuf).split("\n").filter(Boolean);
      detSession = await ort.InferenceSession.create(detBuf, { executionProviders: ["wasm"] });
      recSession = await ort.InferenceSession.create(recBuf, { executionProviders: ["wasm"] });

      return true;
    } catch (err) {
      setStatus({ phase: "error", message: (err as Error).message });
      return false;
    }
  }, []);

  // ------------------------------------------------------------------
  // Run OCR on a File
  // ------------------------------------------------------------------
  const run = useCallback(
    async (file: File, settings: OcrSettings) => {
      abortRef.current?.abort();
      const ab = new AbortController();
      abortRef.current = ab;

      setStatus({ phase: "downloading", progress: 0, label: "Preparing models…" });

      const loaded = await ensureLoaded();
      if (!loaded || ab.signal.aborted) return;

      setStatus({ phase: "running", progress: 0 });

      try {
        const ort = await getOrt();
        const imgData = await fileToImageData(file);

        // ---- Detection ----
        const DET_SIZE = 960;
        const { data: detTensor, width: dW, height: dH } = resizeImageData(imgData, DET_SIZE);
        const detInput = new ort.Tensor("float32", detTensor, [1, 3, dH, dW]) as Tensor;
        const detOutput = await detSession!.run({ x: detInput });
        const heatmap = detOutput[Object.keys(detOutput)[0]].data as Float32Array;

        setStatus({ phase: "running", progress: 0.4 });
        if (ab.signal.aborted) return;

        const rawBoxes = heatmapToBoxes(heatmap, dH, dW, imgData.width, imgData.height);
        if (!rawBoxes.length) {
          setStatus({ phase: "done", text: "", lines: [] });
          return;
        }

        // Sort top→bottom
        rawBoxes.sort((a, b) => a[1] - b[1]);

        // ---- Recognition: crop each box and run rec model ----
        const REC_H = 48;
        const REC_W = 320;
        const lines: OcrLine[] = [];

        for (let i = 0; i < rawBoxes.length; i++) {
          if (ab.signal.aborted) return;

          const [nx0, ny0, nx1, ny1] = rawBoxes[i];
          const px0 = Math.round(nx0 * imgData.width);
          const py0 = Math.round(ny0 * imgData.height);
          const px1 = Math.round(nx1 * imgData.width);
          const py1 = Math.round(ny1 * imgData.height);
          const cropW = Math.max(1, px1 - px0);
          const cropH = Math.max(1, py1 - py0);

          // Crop from original
          const cropCanvas = new OffscreenCanvas(cropW, cropH);
          const cropCtx = cropCanvas.getContext("2d")!;
          const srcCanvas = new OffscreenCanvas(imgData.width, imgData.height);
          srcCanvas.getContext("2d")!.putImageData(imgData, 0, 0);
          cropCtx.drawImage(srcCanvas, px0, py0, cropW, cropH, 0, 0, cropW, cropH);

          // Resize to [REC_H, REC_W]
          const recCanvas = new OffscreenCanvas(REC_W, REC_H);
          recCanvas.getContext("2d")!.drawImage(cropCanvas, 0, 0, REC_W, REC_H);
          const recPixels = recCanvas.getContext("2d")!.getImageData(0, 0, REC_W, REC_H).data;

          const recTensor = new Float32Array(3 * REC_H * REC_W);
          const mean = [0.5, 0.5, 0.5];
          const std  = [0.5, 0.5, 0.5];
          for (let y = 0; y < REC_H; y++) {
            for (let x = 0; x < REC_W; x++) {
              const pi = (y * REC_W + x) * 4;
              recTensor[0 * REC_H * REC_W + y * REC_W + x] = (recPixels[pi]     / 255 - mean[0]) / std[0];
              recTensor[1 * REC_H * REC_W + y * REC_W + x] = (recPixels[pi + 1] / 255 - mean[1]) / std[1];
              recTensor[2 * REC_H * REC_W + y * REC_W + x] = (recPixels[pi + 2] / 255 - mean[2]) / std[2];
            }
          }

          const recInput = new ort.Tensor("float32", recTensor, [1, 3, REC_H, REC_W]) as Tensor;
          const recOutput = await recSession!.run({ x: recInput });
          const logits = recOutput[Object.keys(recOutput)[0]].data as Float32Array;
          const [, seqLen, numClasses] = recOutput[Object.keys(recOutput)[0]].dims as number[];

          const text = ctcDecode(logits, seqLen, numClasses, charDict!);
          if (text.trim()) {
            lines.push({ text: text.trim(), confidence: 0.9, box: rawBoxes[i] });
          }

          setStatus({ phase: "running", progress: 0.4 + (0.6 * (i + 1)) / rawBoxes.length });
        }

        const formattedText = formatOutput(lines, settings.output);
        setStatus({ phase: "done", text: formattedText, lines });
      } catch (err) {
        if (ab.signal.aborted) return;
        setStatus({ phase: "error", message: (err as Error).message });
      }
    },
    [ensureLoaded],
  );

  const reset = useCallback(() => {
    abortRef.current?.abort();
    setStatus({ phase: "idle" });
  }, []);

  /** True if the model files are already in the Cache API. */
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
