/** Writes the searchable PDF off the page, so a big scan does not freeze it. */

import { makeSearchable, type PageLayer } from "./searchable-pdf";

export type ToWriter = { file: Blob; layers: PageLayer[] };
export type FromWriter =
  | { type: "progress"; value: number }
  | { type: "done"; blob: Blob }
  | { type: "failed"; name: string; message: string };

const scope = self as unknown as {
  postMessage(message: FromWriter): void;
  onmessage: ((event: MessageEvent<ToWriter>) => void) | null;
};

scope.onmessage = async ({ data }) => {
  scope.postMessage({ type: "progress", value: 0.02 });
  try {
    const blob = await makeSearchable(data.file, data.layers, (value) => scope.postMessage({ type: "progress", value }));
    scope.postMessage({ type: "done", blob });
  } catch (error) {
    const { name = "Error", message = "" } = (error ?? {}) as { name?: string; message?: string };
    scope.postMessage({ type: "failed", name, message });
  }
};
