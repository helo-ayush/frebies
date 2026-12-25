import { assertCanvasFits, decodeImage, releaseCanvas } from "./decode";
import {
  canvasToBlob,
  context2d,
  createCanvas,
  drawRegion,
  fitWithin,
  type EncodeFormat,
} from "./encode";

export type CompressGoal = "quality" | "target" | "percent";

export type CompressRequest = {
  goal: CompressGoal;
  /** 1–100. Used directly by the quality goal, and as the ceiling otherwise. */
  quality: number;
  /** Absolute byte target for the target goal. */
  targetBytes: number;
  /** 1–95: how much of the original size to remove. */
  percent: number;
  format: EncodeFormat;
  /** Longest-edge limit, or null to keep the source size. */
  maxEdge: number | null;
  customWidth?: number;
  customHeight?: number;
  scalePercent?: number;
  backgroundColor?: string | null;
  /** Return the original file when re-encoding makes it bigger. */
  keepOriginalIfLarger: boolean;
  sharpen?: number;
  grayscale?: boolean;
  /** The picture's size if already known (from its header), so a result too big for this browser is caught before decoding. */
  sourceSize?: { width?: number; height?: number };
};

export type CompressOutcome = {
  blob: Blob;
  width: number;
  height: number;
  /** Quality actually used for the final encode. */
  quality: number;
  bytes: number;
  originalBytes: number;
  keptOriginal: boolean;
  format: EncodeFormat;
};

const QUALITY_FLOOR = 5;
const QUALITY_CEILING = 98;
/** Pictures above this many pixels get a small trial encode before a size search. */
const PROBE_ABOVE_PIXELS = 3_000_000;
/** Size of that trial copy, in pixels. */
const PROBE_PIXELS = 1_000_000;
/** A result this close under the wanted size is good enough: the next step up is one or two points of quality. */
const CLOSE_ENOUGH = 0.96;
/** How fast a file grows with quality at the low end, as a first guess (the slope of ln(bytes)). */
const USUAL_GROWTH = 0.025;

function scaleCanvas(source: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement {
  const canvas = createCanvas(width, height);
  const context = context2d(canvas);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function isLossy(format: EncodeFormat): boolean {
  return format === "jpeg" || format === "webp" || format === "avif";
}

async function encodeAt(canvas: HTMLCanvasElement, format: EncodeFormat, quality: number) {
  return canvasToBlob(canvas, format, quality / 100);
}

/**
 * Encode a canvas at the highest quality that fits `targetBytes`, or just under it.
 * Returns the smallest result when even the floor overshoots.
 *
 * Every try is a full encode, about a second for a phone photo, so each one is aimed: file size grows roughly
 * exponentially with quality, and a line through the last tries on that scale lands close in two or three steps.
 */
async function encodeWithin(
  canvas: HTMLCanvasElement,
  format: EncodeFormat,
  targetBytes: number,
  signal?: AbortSignal,
): Promise<{ blob: Blob; quality: number }> {
  if (!isLossy(format)) {
    const blob = await encodeAt(canvas, format, 100);
    return { blob, quality: 100 };
  }

  // When even the lowest quality is too big, searching higher ones cannot help.
  // Checking that first saves a run of slow encodes on big pictures.
  const floor = await encodeAt(canvas, format, QUALITY_FLOOR);
  signal?.throwIfAborted();
  if (floor.size > targetBytes) return { blob: floor, quality: QUALITY_FLOOR };

  let best = { blob: floor, quality: QUALITY_FLOOR };
  /** The best quality known to fit, and the lowest one known not to. */
  let fits = { quality: QUALITY_FLOOR, bytes: floor.size };
  let over: { quality: number; bytes: number } | null = null;
  let growth = USUAL_GROWTH;

  for (let step = 0; best.blob.size < targetBytes * CLOSE_ENOUGH; step += 1) {
    const from: number = fits.quality + 1;
    const to: number = over ? over.quality - 1 : QUALITY_CEILING;
    if (from > to) break;
    if (over) growth = Math.log(over.bytes / fits.bytes) / (over.quality - fits.quality);
    // Aim a little under the target. A picture that does not follow the usual curve gets plain halving after a while.
    const aimed = fits.quality + Math.log((targetBytes * 0.985) / fits.bytes) / Math.max(growth, 0.001);
    const quality: number = Math.min(to, Math.max(from, Math.round(step < 4 ? aimed : (from + to) / 2)));
    const blob = await encodeAt(canvas, format, quality);
    signal?.throwIfAborted();
    if (blob.size <= targetBytes) {
      if (!over && blob.size > fits.bytes) growth = Math.log(blob.size / fits.bytes) / (quality - fits.quality);
      if (blob.size > best.blob.size) best = { blob, quality };
      fits = { quality, bytes: blob.size };
    } else {
      over = { quality, bytes: blob.size };
    }
  }

  return best;
}

/** The size the picture is drawn at before encoding, from the resize options. */
function outputSize(naturalWidth: number, naturalHeight: number, request: CompressRequest) {
  if (request.customWidth && request.customHeight) {
    return {
      width: Math.max(16, Math.round(request.customWidth)),
      height: Math.max(16, Math.round(request.customHeight)),
    };
  }
  if (request.scalePercent && request.scalePercent < 100) {
    const scale = Math.max(0.05, Math.min(1, request.scalePercent / 100));
    return {
      width: Math.max(16, Math.round(naturalWidth * scale)),
      height: Math.max(16, Math.round(naturalHeight * scale)),
    };
  }
  if (request.maxEdge) return fitWithin(naturalWidth, naturalHeight, request.maxEdge);
  return { width: naturalWidth, height: naturalHeight };
}

/**
 * Compress one file entirely on the device. The browser encoder is the source
 * of truth: for size targets, quality is searched and, when that is not
 * enough, the image is downscaled until it fits.
 */
export async function compressFile(
  file: File,
  request: CompressRequest,
  /** Stops the work between two steps, for a job whose settings have already changed. */
  signal?: AbortSignal,
): Promise<CompressOutcome> {
  signal?.throwIfAborted();
  const known = request.sourceSize;
  if (known?.width && known.height) {
    const planned = outputSize(known.width, known.height, request);
    assertCanvasFits(planned.width, planned.height);
  }

  const decoded = await decodeImage(file);
  const naturalWidth = decoded.width;
  const naturalHeight = decoded.height;
  const { width: targetWidth, height: targetHeight } = outputSize(naturalWidth, naturalHeight, request);

  let canvas: HTMLCanvasElement;
  try {
    canvas = drawRegion(
      decoded.source,
      { x: 0, y: 0, width: naturalWidth, height: naturalHeight },
      { width: targetWidth, height: targetHeight },
      {
        fit: "stretch",
        background: request.backgroundColor || null,
        sharpen: request.sharpen ?? 0,
        grayscale: Boolean(request.grayscale),
      },
    );
  } finally {
    // The decoded picture is on the canvas now; free it before the encodes.
    decoded.release();
  }

  if (signal?.aborted) {
    releaseCanvas(canvas);
    signal.throwIfAborted();
  }

  const targetBytes =
    request.goal === "target"
      ? Math.max(1024, request.targetBytes)
      : request.goal === "percent"
        ? Math.max(
            1024,
            Math.round(file.size * (1 - Math.min(95, Math.max(0, request.percent)) / 100)),
          )
        : 0;

  let quality = Math.min(100, Math.max(1, Math.round(request.quality)));
  let blob: Blob;
  let outWidth = canvas.width;
  let outHeight = canvas.height;

  try {
    if (targetBytes > 0) {
      // Big pictures: a full-size encode is slow, and one squeezed to the lowest quality looks worse than a smaller
      // picture at a good one. Encode a small copy first to guess how far it has to shrink, and start from there.
      const pixels = canvas.width * canvas.height;
      // A size that was typed is kept whenever it fits, so there only huge pictures are guessed at.
      const probeAbove = request.customWidth && request.customHeight ? 16_000_000 : PROBE_ABOVE_PIXELS;
      if (isLossy(request.format) && pixels > probeAbove) {
        const probeScale = Math.sqrt(PROBE_PIXELS / pixels);
        const probe = scaleCanvas(
          canvas,
          Math.max(32, Math.round(canvas.width * probeScale)),
          Math.max(32, Math.round(canvas.height * probeScale)),
        );
        let predicted: number;
        try {
          const probed = await encodeAt(probe, request.format, QUALITY_FLOOR);
          predicted = (probed.size / (probe.width * probe.height)) * pixels;
        } finally {
          releaseCanvas(probe);
        }
        if (predicted > targetBytes * 1.5) {
          const factor = Math.min(0.95, Math.max(0.02, Math.sqrt(targetBytes / predicted) * 0.97));
          const smaller = scaleCanvas(
            canvas,
            Math.max(1, Math.round(canvas.width * factor)),
            Math.max(1, Math.round(canvas.height * factor)),
          );
          releaseCanvas(canvas);
          canvas = smaller;
        }
      }

      const fitted = await encodeWithin(canvas, request.format, targetBytes, signal);
      blob = fitted.blob;
      quality = fitted.quality;

      let attempts = 0;
      while (blob.size > targetBytes && attempts < 5) {
        attempts += 1;
        const factor = Math.min(0.95, Math.max(0.2, Math.sqrt(targetBytes / blob.size) * 0.97));
        // Both sides shrink alike, or a thin banner would be stretched.
        const nextWidth = Math.max(1, Math.round(canvas.width * factor));
        const nextHeight = Math.max(1, Math.round(canvas.height * factor));
        if (nextWidth === canvas.width && nextHeight === canvas.height) break;
        const smaller = scaleCanvas(canvas, nextWidth, nextHeight);
        releaseCanvas(canvas);
        canvas = smaller;
        const next = await encodeWithin(canvas, request.format, targetBytes, signal);
        blob = next.blob;
        quality = next.quality;
      }
    } else {
      blob = await encodeAt(canvas, request.format, quality);
    }
    outWidth = canvas.width;
    outHeight = canvas.height;
  } finally {
    releaseCanvas(canvas);
  }

  if (request.keepOriginalIfLarger && blob.size >= file.size) {
    return {
      blob: file,
      width: naturalWidth,
      height: naturalHeight,
      quality: 100,
      bytes: file.size,
      originalBytes: file.size,
      keptOriginal: true,
      format: request.format,
    };
  }

  return {
    blob,
    width: outWidth,
    height: outHeight,
    quality,
    bytes: blob.size,
    originalBytes: file.size,
    keptOriginal: false,
    format: request.format,
  };
}
