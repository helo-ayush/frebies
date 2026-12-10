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
const PROBE_ABOVE_PIXELS = 16_000_000;
/** Size of that trial copy, in pixels. */
const PROBE_PIXELS = 1_000_000;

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
 * Encode a canvas at the highest quality that fits `targetBytes`.
 * Returns the smallest result when even the floor overshoots.
 */
async function encodeWithin(
  canvas: HTMLCanvasElement,
  format: EncodeFormat,
  targetBytes: number,
): Promise<{ blob: Blob; quality: number }> {
  if (!isLossy(format)) {
    const blob = await encodeAt(canvas, format, 100);
    return { blob, quality: 100 };
  }

  // When even the lowest quality is too big, searching higher ones cannot help.
  // Checking that first saves a run of slow encodes on big pictures.
  const floor = await encodeAt(canvas, format, QUALITY_FLOOR);
  if (floor.size > targetBytes) return { blob: floor, quality: QUALITY_FLOOR };

  let low = QUALITY_FLOOR + 1;
  let high = QUALITY_CEILING;
  let best = { blob: floor, quality: QUALITY_FLOOR };

  while (low <= high) {
    const quality = Math.round((low + high) / 2);
    const blob = await encodeAt(canvas, format, quality);
    if (blob.size <= targetBytes) {
      if (blob.size > best.blob.size) best = { blob, quality };
      low = quality + 1;
    } else {
      high = quality - 1;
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
): Promise<CompressOutcome> {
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
      // Very big pictures: one full-size encode can take most of a minute. Encode a
      // small copy first to guess how far it has to shrink, and start from there.
      const pixels = canvas.width * canvas.height;
      if (isLossy(request.format) && pixels > PROBE_ABOVE_PIXELS) {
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
            Math.max(32, Math.round(canvas.width * factor)),
            Math.max(32, Math.round(canvas.height * factor)),
          );
          releaseCanvas(canvas);
          canvas = smaller;
        }
      }

      const fitted = await encodeWithin(canvas, request.format, targetBytes);
      blob = fitted.blob;
      quality = fitted.quality;

      let attempts = 0;
      while (blob.size > targetBytes && attempts < 5) {
        attempts += 1;
        const factor = Math.min(0.95, Math.max(0.2, Math.sqrt(targetBytes / blob.size) * 0.97));
        const nextWidth = Math.max(32, Math.round(canvas.width * factor));
        const nextHeight = Math.max(32, Math.round(canvas.height * factor));
        if (nextWidth === canvas.width && nextHeight === canvas.height) break;
        const smaller = scaleCanvas(canvas, nextWidth, nextHeight);
        releaseCanvas(canvas);
        canvas = smaller;
        const next = await encodeWithin(canvas, request.format, targetBytes);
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
