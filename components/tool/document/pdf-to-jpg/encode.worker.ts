/**
 * Turns drawn pages into JPG, PNG or WebP files off the page: while one page is encoded here, the page
 * draws the next one, and it never stalls on a big encode.
 */
import type { EncodeIn, EncodeOut } from "./render-engine";

const scope = self as unknown as {
  postMessage(message: EncodeOut): void;
  onmessage: ((event: MessageEvent<EncodeIn>) => void) | null;
};

scope.onmessage = async (event) => {
  const { id, bitmap, type, quality } = event.data;
  try {
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext("2d");
    if (!context) throw new RangeError("The browser had no room to draw this page.");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const blob = await canvas.convertToBlob({ type, quality });
    canvas.width = 0;
    canvas.height = 0;
    scope.postMessage({ id, blob });
  } catch (error) {
    bitmap.close();
    scope.postMessage({ id, failed: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
  }
};
