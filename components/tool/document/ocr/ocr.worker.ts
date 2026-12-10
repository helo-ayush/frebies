/**
 * Reads text off pages in a worker, so a long document never freezes the page. The page sends the models
 * once, then one page picture at a time; a cancelled page stops between lines.
 */
import { isTooBig } from "../too-big";
import { createRunner, type OcrRunner } from "./ocr-pipeline";
import type { OcrWorkerIn, OcrWorkerOut } from "./useOcrEngine";

const scope = self as unknown as {
  postMessage(message: OcrWorkerOut): void;
  onmessage: ((event: MessageEvent<OcrWorkerIn>) => void) | null;
};

let runner: Promise<OcrRunner> | null = null;
const cancelled = new Set<number>();

function textOf(error: unknown) {
  return error instanceof Error ? error.message : String(error ?? "");
}

async function recognize(id: number, width: number, height: number, data: ArrayBuffer) {
  try {
    if (!runner) throw new Error("The OCR engine is not ready.");
    const run = await runner;
    const image = new ImageData(new Uint8ClampedArray(data), width, height);
    const lines = await run.recognize(
      image,
      (value) => scope.postMessage({ type: "progress", id, value }),
      () => cancelled.has(id),
    );
    scope.postMessage({ type: "lines", id, lines });
  } catch (error) {
    scope.postMessage({ type: "failed", id, message: textOf(error), tooBig: isTooBig(error) });
  } finally {
    cancelled.delete(id);
  }
}

scope.onmessage = (event) => {
  const message = event.data;
  if (message.type === "init") {
    runner = createRunner(message.models);
    runner.then(
      () => scope.postMessage({ type: "ready" }),
      (error) => scope.postMessage({ type: "failed", id: 0, message: textOf(error), tooBig: isTooBig(error) }),
    );
  } else if (message.type === "run") {
    void recognize(message.id, message.width, message.height, message.data);
  } else if (message.type === "cancel") {
    cancelled.add(message.id);
  }
};
