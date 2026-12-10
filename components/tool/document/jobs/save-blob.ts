import {
  CharCodes,
  PDFDocument,
  PDFStreamWriter,
  PDFWriter,
  copyStringIntoBuffer,
  type PDFObject,
  type PDFRef,
} from "pdf-lib";
import { crc32 } from "../zip";

/** What pdf-lib's writers work out before they write (their `computeBufferSize`). */
type Layout = {
  size: number;
  header: { copyBytesInto(buffer: Uint8Array, offset: number): number; sizeInBytes(): number };
  indirectObjects: [PDFRef, PDFObject][];
  xref?: { copyBytesInto(buffer: Uint8Array, offset: number): number; sizeInBytes(): number };
  trailerDict?: { copyBytesInto(buffer: Uint8Array, offset: number): number; sizeInBytes(): number };
  trailer: { copyBytesInto(buffer: Uint8Array, offset: number): number; sizeInBytes(): number };
};

type LayoutWriter = {
  computeBufferSize(): Promise<Layout>;
  computeIndirectObjectSize(entry: [PDFRef, PDFObject]): number;
};

/** Pieces of output are this big; each is handed to a Blob once 64 MB have gathered. */
const PIECE = 8 * 1024 * 1024;
const HANDOFF = 64 * 1024 * 1024;

/**
 * pdf-lib's `save()`, written in pieces into a Blob instead of one array the size of the whole file. A big
 * merge or split never needs a second copy of itself in memory, and has no single-array size ceiling.
 * Writes the same bytes `save()` would (same writers, same layout).
 */
export async function saveToBlob(
  doc: PDFDocument,
  options: { useObjectStreams?: boolean; withCrc?: boolean; onWrite?: (done: number, total: number) => void } = {},
): Promise<{ blob: Blob; size: number; crc: number }> {
  const { useObjectStreams = true, withCrc = false, onWrite } = options;
  await doc.flush();
  const writer = (useObjectStreams
    ? PDFStreamWriter.forContext(doc.context, 5000)
    : PDFWriter.forContext(doc.context, 5000)) as unknown as LayoutWriter;
  const layout = await writer.computeBufferSize();

  const handed: Blob[] = [];
  let waiting: Uint8Array[] = [];
  let waitingBytes = 0;
  let piece = new Uint8Array(Math.min(PIECE, layout.size));
  let at = 0;
  let written = 0;
  let crc = 0;

  const close = () => {
    if (at === 0) return;
    const done = piece.subarray(0, at);
    if (withCrc) crc = crc32(done, crc);
    waiting.push(done);
    waitingBytes += at;
    written += at;
    if (waitingBytes >= HANDOFF) {
      handed.push(new Blob(waiting as BlobPart[]));
      waiting = [];
      waitingBytes = 0;
    }
    onWrite?.(written, layout.size);
  };
  /** Room for `size` more bytes in the current piece. */
  const room = (size: number) => {
    if (at + size <= piece.length) return;
    close();
    piece = new Uint8Array(Math.max(PIECE, size));
    at = 0;
  };
  const newline = () => {
    piece[at++] = CharCodes.Newline;
  };

  room(layout.header.sizeInBytes() + 2);
  at += layout.header.copyBytesInto(piece, at);
  newline();
  newline();

  for (const entry of layout.indirectObjects) {
    const [ref, object] = entry;
    room(writer.computeIndirectObjectSize(entry));
    at += copyStringIntoBuffer(String(ref.objectNumber), piece, at);
    piece[at++] = CharCodes.Space;
    at += copyStringIntoBuffer(String(ref.generationNumber), piece, at);
    piece[at++] = CharCodes.Space;
    piece[at++] = CharCodes.o;
    piece[at++] = CharCodes.b;
    piece[at++] = CharCodes.j;
    newline();
    at += object.copyBytesInto(piece, at);
    newline();
    piece[at++] = CharCodes.e;
    piece[at++] = CharCodes.n;
    piece[at++] = CharCodes.d;
    piece[at++] = CharCodes.o;
    piece[at++] = CharCodes.b;
    piece[at++] = CharCodes.j;
    newline();
    newline();
  }

  if (layout.xref) {
    room(layout.xref.sizeInBytes() + 1);
    at += layout.xref.copyBytesInto(piece, at);
    newline();
  }
  if (layout.trailerDict) {
    room(layout.trailerDict.sizeInBytes() + 2);
    at += layout.trailerDict.copyBytesInto(piece, at);
    newline();
    newline();
  }
  room(layout.trailer.sizeInBytes());
  at += layout.trailer.copyBytesInto(piece, at);
  close();

  const blob = new Blob([...handed, ...(waiting as BlobPart[])], { type: "application/pdf" });
  return { blob, size: written, crc };
}
