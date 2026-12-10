import { createCanvas, loadImageFile } from "./encode";
import { ImageTooBigError, UNREADABLE_IMAGE, isTooBigError } from "./errors";

export type DecodedImage = {
  source: CanvasImageSource;
  width: number;
  height: number;
  /** Frees the decoded pixels now rather than whenever memory is next cleaned up. */
  release: () => void;
};

/** Formats the browser cannot turn into a bitmap by itself, or that need their own decoder. */
function needsOwnDecoder(file: File): boolean {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return /\.(svg|heic|heif|tif|tiff|tga)$/.test(name) || /svg|heic|heif|tiff|tga/.test(type);
}

/**
 * Decodes one picture for drawing. JPG, PNG, WebP, AVIF, GIF, BMP and ICO go
 * through createImageBitmap, which decodes away from the page's main thread
 * (so the page stays responsive) and can be closed as soon as the picture is
 * drawn. SVG, HEIC and TIFF, and anything createImageBitmap refuses, use the
 * existing decoders.
 */
export async function decodeImage(file: File): Promise<DecodedImage> {
  let bitmapFailed = false;
  if (!needsOwnDecoder(file) && typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
      return {
        source: bitmap,
        width: bitmap.width,
        height: bitmap.height,
        release: () => bitmap.close(),
      };
    } catch (error) {
      if (isTooBigError(error)) throw new ImageTooBigError();
      // Some browsers show formats here that createImageBitmap turns down.
      bitmapFailed = true;
    }
  }

  const image = await loadImageFile(file);
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (!width || !height) throw new Error(UNREADABLE_IMAGE);
  // A huge picture the browser can name but not decode ran out of memory; drawing
  // it would only give a blank result, so say so instead.
  if (bitmapFailed && width * height > LIVE_PREVIEW_MAX_PIXELS) throw new ImageTooBigError();
  return { source: image, width, height, release: () => undefined };
}

/**
 * Throws ImageTooBigError when this browser cannot make a canvas of this size,
 * before anything is decoded: a picture that cannot be finished is then never
 * loaded into memory at all. Small sizes always fit and are not checked.
 */
export function assertCanvasFits(width: number, height: number) {
  if (!width || !height || width * height < 16_000_000) return;
  releaseCanvas(createCanvas(width, height));
}

/** Gives a canvas's memory back straight away. */
export function releaseCanvas(canvas: HTMLCanvasElement | null | undefined) {
  if (!canvas) return;
  canvas.width = 0;
  canvas.height = 0;
}

/**
 * Pictures above this many pixels are not converted live as settings change:
 * one pass can take a minute and a lot of memory, so it waits for the key.
 */
export const LIVE_PREVIEW_MAX_PIXELS = 50_000_000;

/** A picture's width and height from its header, without decoding it; null if the browser cannot read it. */
export function readImageSize(file: Blob): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image.naturalWidth && image.naturalHeight ? { width: image.naturalWidth, height: image.naturalHeight } : null);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
}

/**
 * A small WebP of a canvas for thumbnail strips, so a strip never has to show
 * (and decode) full-size pictures. Works on CPU canvases throughout, in two
 * steps for big pictures, so even a 100-megapixel result takes milliseconds.
 */
export async function canvasThumbnail(source: HTMLCanvasElement, size = 320): Promise<string | undefined> {
  const scale = Math.min(1, size / Math.max(1, source.width, source.height));
  const width = Math.max(1, Math.round(source.width * scale));
  const height = Math.max(1, Math.round(source.height * scale));
  let from: HTMLCanvasElement = source;
  let step: HTMLCanvasElement | null = null;
  if (scale < 1 / 8) {
    step = document.createElement("canvas");
    step.width = width * 8;
    step.height = height * 8;
    const stepContext = step.getContext("2d", { willReadFrequently: true });
    if (stepContext) {
      stepContext.imageSmoothingQuality = "low";
      stepContext.drawImage(source, 0, 0, step.width, step.height);
      from = step;
    }
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return undefined;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "medium";
  context.drawImage(from, 0, 0, width, height);
  releaseCanvas(step);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
  releaseCanvas(canvas);
  return blob ? URL.createObjectURL(blob) : undefined;
}

/** Lets the page paint and react (progress, the Stop key) between heavy steps. */
export function breathe(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}
