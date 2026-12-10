/**
 * Plain words for an image the browser could not handle.
 *
 * The free image tools take files of any size, so the only real limit is the
 * device: its memory and the browser's own canvas limit (about 268 million
 * pixels, 65,535 px on a side, in Chrome). When a file goes past that, the tool
 * says so for that one file and carries on with the rest.
 */

export const TOO_BIG_IMAGE =
  "This image is too big for this browser to handle. Try it on a computer with more memory, or pick a smaller output size.";

export const UNREADABLE_IMAGE = "This image could not be read. Try a JPG, PNG or WebP file.";

/** Thrown when a canvas or buffer for an image cannot be made on this device. */
export class ImageTooBigError extends Error {
  constructor(message = TOO_BIG_IMAGE) {
    super(message);
    this.name = "ImageTooBigError";
  }
}

/** Out-of-memory and size failures from canvases, typed arrays and strings. */
export function isTooBigError(error: unknown): boolean {
  if (error instanceof ImageTooBigError) return true;
  if (error instanceof RangeError) {
    // "Array buffer allocation failed", "Invalid typed array length",
    // "Invalid string length", "Invalid array length", "Maximum call stack…"
    return true;
  }
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "QuotaExceededError" || /memory|too large|exceed/i.test(error.message);
  }
  return false;
}

/** What to tell people when some images in a batch could not be done. */
export function failureSummary(failed: { name: string; message: string }[], verb: string): string {
  if (failed.length === 0) return "";
  if (failed.length === 1) return `${failed[0].name} could not be ${verb}. ${failed[0].message}`;
  const shown = failed.slice(0, 3).map((entry) => entry.name).join(", ");
  const more = failed.length > 3 ? ` and ${failed.length - 3} more` : "";
  const same = failed.every((entry) => entry.message === failed[0].message);
  return `${failed.length} images could not be ${verb}: ${shown}${more}. ${same ? failed[0].message : "Pick one to see why."}`;
}

/** One short sentence about what went wrong with one image. */
export function imageErrorMessage(error: unknown, fallback = UNREADABLE_IMAGE): string {
  if (isTooBigError(error)) {
    return error instanceof ImageTooBigError ? error.message : TOO_BIG_IMAGE;
  }
  if (error instanceof Error && error.message && !(error instanceof DOMException)) return error.message;
  return fallback;
}
