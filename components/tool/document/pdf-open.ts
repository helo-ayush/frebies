"use client";

import type { PDFDocumentProxy } from "pdfjs-dist";
import { loadPdfjs } from "./merge/pdf-thumbnail";

/** How much pdf.js asks for at a time. Its own 64 KB would mean thousands of small reads on a big file. */
const CHUNK = 1024 * 1024;

/**
 * Opens a PDF kept in a File or Blob without reading all of it into memory first: pdf.js asks for the
 * parts it needs (the end of the file, the pages being drawn) and only those are read, so the first pages
 * show at once and the file is never held twice. With `prefetch`, the rest is read in the background,
 * a part at a time, so pages further on draw without waiting; without it (a quick look at page 1, as the
 * merge list does) nothing more is read.
 */
export async function openPdfBlob(
  blob: Blob,
  options: { password?: string; fontExtraProperties?: boolean; prefetch?: boolean } = {},
): Promise<PDFDocumentProxy> {
  const pdfjs = await loadPdfjs();
  let stop: (() => void) | null = null;

  class BlobRange extends pdfjs.PDFDataRangeTransport {
    private closed = false;

    requestDataRange(begin: number, end: number) {
      blob
        .slice(begin, end)
        .arrayBuffer()
        .then(
          (buffer) => {
            if (!this.closed) this.onDataRange(begin, new Uint8Array(buffer));
          },
          () => {
            // The file cannot be read any more (moved or changed on disk): stop rather than wait.
            if (!this.closed) stop?.();
          },
        );
    }

    abort() {
      this.closed = true;
    }
  }

  const task = pdfjs.getDocument({
    range: new BlobRange(blob.size, null),
    rangeChunkSize: CHUNK,
    disableAutoFetch: !options.prefetch,
    disableStream: true,
    isEvalSupported: false,
    password: options.password,
    fontExtraProperties: options.fontExtraProperties,
  });
  stop = () => void task.destroy();
  return task.promise;
}

/** Page count, page 1's size and the document details of an open PDF. */
export async function describePdf(pdf: PDFDocumentProxy) {
  const page = await pdf.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  page.cleanup();
  const meta = await pdf.getMetadata().catch(() => null);
  const info = (meta?.info ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof info[key] === "string" ? (info[key] as string).trim() || undefined : undefined);
  return {
    pageCount: pdf.numPages,
    firstPage: { width: viewport.width, height: viewport.height },
    encrypted: Boolean(info.EncryptFilterName),
    title: text("Title"),
    author: text("Author"),
    subject: text("Subject"),
  };
}
