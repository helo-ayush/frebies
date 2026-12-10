/**
 * The free document tools have no size limits of their own: they work on whatever this device can hold.
 * When a file is more than the browser can take (memory, the largest picture it can draw, WebAssembly's
 * memory), the problem is said plainly, for that file only.
 */

export const TOO_BIG =
  "This file is too big for this browser to handle. Try it on a computer with more memory, or split it first.";

/** The same in Split PDF itself, where splitting first is no way out. */
export const TOO_BIG_TO_SPLIT = "This file is too big for this browser to handle. Try it on a computer with more memory.";

/** For a page that would not fit into a picture the browser can draw. */
export const PAGE_TOO_BIG = "This page is too big for this browser to draw. Try a lower resolution.";

const MEMORY =
  /allocation failed|out of memory|cannot allocate|invalid (typed )?array length|array buffer|maximum (memory|call stack)|memory access out of bounds|too large|exceeds|ran out of/i;

/** True when an error says the browser ran out of room rather than that the file is damaged. */
export function isTooBig(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "string") return MEMORY.test(error);
  const { name, message } = error as { name?: string; message?: string };
  if (name === "RangeError") return true;
  if (name === "QuotaExceededError") return true;
  if (typeof WebAssembly !== "undefined" && error instanceof WebAssembly.RuntimeError) return true;
  return MEMORY.test(message ?? "");
}

/** The plain words for a failure: the memory message when it was memory, otherwise the fallback. */
export function plainError(error: unknown, fallback: string): string {
  return isTooBig(error) ? TOO_BIG : fallback;
}
