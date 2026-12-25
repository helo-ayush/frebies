/** One member of the reading team: finds lines and reads them, off the page so it stays responsive. */

import { createPageReader, type Box, type FoundLine, type Frame, type Layout, type PageReader, type Pixels, type Reader } from "./read-page";

export type ToReader =
  | { do: "open"; id: number; finder: ArrayBuffer; quick: Reader }
  | { do: "careful"; id: number; reader: Reader }
  | { do: "picture"; page: number; picture: Pixels }
  | { do: "drop"; page: number }
  | { do: "find"; id: number; page: number }
  | { do: "line"; id: number; page: number; frame: Frame; box: Box; careful: boolean };

export type FromReader =
  | { id: number; ok: true; value: Layout | FoundLine | null }
  | { id: number; ok: false; message: string; name: string };

const scope = self as unknown as {
  postMessage(message: FromReader): void;
  onmessage: ((event: MessageEvent<ToReader>) => void) | null;
};

let reader: PageReader | null = null;
const pictures = new Map<number, Pixels>();

async function answer(message: ToReader): Promise<Layout | FoundLine | null> {
  if (message.do === "open") {
    reader = await createPageReader(message.finder, message.quick);
    return null;
  }
  if (!reader) throw new Error("The reader is not open yet.");
  if (message.do === "careful") {
    await reader.addCareful(message.reader);
    return null;
  }
  if (message.do === "find" || message.do === "line") {
    const picture = pictures.get(message.page);
    if (!picture) throw new Error("The page is gone.");
    return message.do === "find"
      ? reader.find(picture)
      : reader.line(picture, message.frame, message.box, message.careful);
  }
  return null;
}

scope.onmessage = async ({ data: message }) => {
  if (message.do === "picture") {
    pictures.set(message.page, message.picture);
    return;
  }
  if (message.do === "drop") {
    pictures.delete(message.page);
    return;
  }
  try {
    scope.postMessage({ id: message.id, ok: true, value: await answer(message) });
  } catch (error) {
    const { name = "Error", message: text = "" } = (error ?? {}) as { name?: string; message?: string };
    scope.postMessage({ id: message.id, ok: false, name, message: text });
  }
};
