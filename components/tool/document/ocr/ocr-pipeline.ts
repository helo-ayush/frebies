/**
 * The OCR pipeline itself: text detection (DBNet) on the whole page, then recognition line by line (CTC),
 * with no React in it. It runs in a worker (ocr.worker.ts) so the page stays responsive during long
 * documents, or on the page itself where workers cannot run.
 */
import type { OcrLine } from "./model";

type Ort = typeof import("onnxruntime-web/wasm");
type Tensor = import("onnxruntime-web/wasm").Tensor;

export type OcrModels = { det: ArrayBuffer; rec: ArrayBuffer; dict: string[] };

export type OcrRunner = {
  recognize(image: ImageData, onProgress: (p: number) => void, isCancelled: () => boolean): Promise<OcrLine[]>;
};

let ortModule: Ort | null = null;

export async function loadOrt(): Promise<Ort> {
  if (!ortModule) {
    ortModule = await import("onnxruntime-web/wasm");
    // The CPU-only build: it needs just ort-wasm-simd-threaded.{mjs,wasm} (14 MB), not the 28 MB WebGPU files.
    ortModule.env.wasm.wasmPaths = "/ort-wasm/";
    ortModule.env.wasm.numThreads = 1;
  }
  return ortModule;
}

/** Loads both models into sessions; the returned runner reads one page (or picture) at a time. */
export async function createRunner(models: OcrModels): Promise<OcrRunner> {
  const ort = await loadOrt();
  const detSession = await ort.InferenceSession.create(models.det, { executionProviders: ["wasm"] });
  const recSession = await ort.InferenceSession.create(models.rec, { executionProviders: ["wasm"] });
  const charDict = models.dict;

  async function recognize(
    imgData: ImageData,
    onProgress: (p: number) => void,
    isCancelled: () => boolean,
  ): Promise<OcrLine[]> {
    const { data: detTensor, width: dW, height: dH } = imageDataToDetTensor(imgData, 960);

    const detInputName = detSession.inputNames[0];
    const detOutputName = detSession.outputNames[0];
    const detInput = new ort.Tensor("float32", detTensor, [1, 3, dH, dW]) as Tensor;
    const detOutput = await detSession.run({ [detInputName]: detInput });
    const heatmap = detOutput[detOutputName].data as Float32Array;

    onProgress(0.35);
    if (isCancelled()) return [];

    const rawBoxes = sortBoxesReadingOrder(heatmapToBoxes(heatmap, dH, dW));
    if (!rawBoxes.length) return [];

    const REC_H = 48;
    const REC_MEAN = [0.5, 0.5, 0.5];
    const REC_STD = [0.5, 0.5, 0.5];
    const recInputName = recSession.inputNames[0];
    const recOutputName = recSession.outputNames[0];

    const srcCanvas = new OffscreenCanvas(imgData.width, imgData.height);
    srcCanvas.getContext("2d")!.putImageData(imgData, 0, 0);

    const lines: OcrLine[] = [];

    for (let i = 0; i < rawBoxes.length; i++) {
      if (isCancelled()) return [];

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
      const recOutput = await recSession.run({ [recInputName]: recInput });
      const logits = recOutput[recOutputName].data as Float32Array;
      const [, seqLen, numClasses] = recOutput[recOutputName].dims as number[];

      const text = ctcDecode(logits, seqLen, numClasses, charDict);
      if (text.trim()) {
        lines.push({ text: text.trim(), confidence: 0.9, box: rawBoxes[i] });
      }

      onProgress(0.35 + (0.65 * (i + 1)) / rawBoxes.length);
    }

    return lines;
  }

  return { recognize };
}

// ---------------------------------------------------------------------------
// Detection input
// ---------------------------------------------------------------------------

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
