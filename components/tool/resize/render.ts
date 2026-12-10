import {
  drawRegion,
  transformCanvas,
  type EncodeFormat,
} from "@/lib/image/encode";
import { releaseCanvas } from "@/lib/image/decode";
import {
  backgroundValue,
  computeResizeOutput,
  cropForRatio,
  cropPixels,
  cropRatioValue,
  resolveEncodeFormat,
  type ResizeSettings,
} from "./model";

export type ResizeRender = { canvas: HTMLCanvasElement; format: EncodeFormat };

/** A decoded picture: anything a canvas can draw, with its size. */
export type ResizeSource = { source: CanvasImageSource; width: number; height: number };

/**
 * Build the final resize/crop result on a canvas, entirely on the device.
 * Transforms rotation & flip first, so crop operates directly on the oriented image.
 */
export function renderResize(
  image: ResizeSource,
  file: File,
  settings: ResizeSettings,
): ResizeRender {
  const format = resolveEncodeFormat(settings, file);

  // Apply rotation and flips to the source first. Without any, the picture is
  // drawn as it is: a full-size copy would only double the memory used.
  const turned = Boolean((settings.rotation ?? 0) % 360) || settings.flipX || settings.flipY;
  const transformed = turned
    ? transformCanvas(image.source, image.width, image.height, {
        rotation: settings.rotation,
        flipX: settings.flipX,
        flipY: settings.flipY,
      })
    : null;
  const source: CanvasImageSource = transformed ?? image.source;
  const tWidth = transformed ? transformed.width : image.width;
  const tHeight = transformed ? transformed.height : image.height;

  try {
    if (settings.mode === "crop") {
      const crop =
        settings.crop ??
        cropForRatio(
          tWidth && tHeight ? tWidth / tHeight : 1,
          cropRatioValue(settings.cropRatio),
        );
      const rect = cropPixels(crop, tWidth || 1, tHeight || 1);
      const canvas = drawRegion(
        source,
        rect,
        { width: rect.width, height: rect.height },
        { fit: "stretch", sharpen: settings.sharpen ? 0.45 : 0, grayscale: Boolean(settings.grayscale) },
      );
      return { canvas, format };
    }

    const output = computeResizeOutput(settings, image.width, image.height);
    if (!output.width || !output.height) {
      throw new Error("Set a width and height first, then try again.");
    }

    const fit =
      settings.mode === "percent"
        ? "stretch"
        : settings.fit === "fill"
          ? "cover"
          : settings.fit === "fit"
            ? "contain"
            : "stretch";

    const canvas = drawRegion(
      source,
      { x: 0, y: 0, width: tWidth, height: tHeight },
      { width: output.width, height: output.height },
      {
        fit,
        background:
          fit === "contain" || format === "jpeg"
            ? backgroundValue(settings) || (format === "jpeg" ? "#ffffff" : null)
            : null,
        anchor: { x: 0.5, y: 0.5 },
        sharpen: settings.sharpen ? 0.45 : 0,
        grayscale: Boolean(settings.grayscale),
      },
    );

    return { canvas, format };
  } finally {
    releaseCanvas(transformed);
  }
}
