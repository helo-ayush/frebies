/**
 * Reads the pages of a PDF on this device: draws a page, hands it to the reading team, and gives back its
 * lines in the page's own points. Pages that already have text are taken as they are. Only a couple of
 * pages are held at a time, so a long document costs no more memory than a short one.
 */

import type { PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import { PAGE_TOO_BIG, isTooBig } from "../too-big";
import { CACHE_NAME, FINDER, OLD_CACHE_NAMES, READERS, type PageLine, type PageResult, type ReaderId, type ReaderSpec } from "./model";
import { existingLines, lineText } from "./page-text";
import type { FoundLine, Frame, Box, Pixels, Reader } from "./read-page";
import type { FromWriter, ToWriter } from "./searchable.worker";
import type { PageLayer } from "./searchable-pdf";
import { openTeam, type Team } from "./team";

/** A failure with words meant for the person using the tool. */
export class OcrError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OcrError";
  }
}

const NO_DOWNLOAD = "The text reader could not be downloaded. Check your connection and try again.";

type Fetching = (loaded: number) => void;

let tidied = false;

/** A model file, from this browser's store or downloaded into it once. Only the exact expected file is used. */
async function modelFile(
  { url, sha256, bytes }: { url: string; sha256: string; bytes: number },
  onLoad: Fetching,
  signal: AbortSignal,
): Promise<ArrayBuffer> {
  if (!tidied) {
    tidied = true;
    for (const name of OLD_CACHE_NAMES) void caches.delete(name).catch(() => false);
  }
  const matches = async (buffer: ArrayBuffer) => {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", buffer));
    return Array.from(digest, (byte) => byte.toString(16).padStart(2, "0")).join("") === sha256;
  };
  // A private window may refuse to store files: then it is simply downloaded each time.
  const store = await caches.open(CACHE_NAME).catch(() => null);
  const kept = await store?.match(url);
  if (kept) {
    const buffer = await kept.arrayBuffer();
    if (await matches(buffer)) {
      onLoad(bytes);
      return buffer;
    }
    await store?.delete(url);
  }
  let buffer: ArrayBuffer;
  try {
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Error(String(response.status));
    const reader = response.body.getReader();
    const parts: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      loaded += value.length;
      onLoad(Math.min(loaded, bytes));
    }
    buffer = await new Blob(parts as BlobPart[]).arrayBuffer();
  } catch (error) {
    signal.throwIfAborted();
    console.warn("OCR model download failed", error);
    throw new OcrError(NO_DOWNLOAD);
  }
  if (!(await matches(buffer))) throw new OcrError(NO_DOWNLOAD);
  void store?.put(url, new Response(buffer.slice(0))).catch(() => undefined);
  return buffer;
}

async function openReader(spec: ReaderSpec, onLoad: Fetching, signal: AbortSignal): Promise<Reader> {
  const [model, letters] = await Promise.all([
    modelFile(spec, onLoad, signal),
    fetch(spec.letters, { signal }).then(
      (response) => (response.ok ? (response.json() as Promise<string[]>) : Promise.reject(new OcrError(NO_DOWNLOAD))),
      () => {
        signal.throwIfAborted();
        throw new OcrError(NO_DOWNLOAD);
      },
    ),
  ]);
  return { model, letters, reach: spec.reach };
}

/** What still has to be downloaded for a language, in bytes. Null when the browser will not say. */
export async function stillToFetch(id: ReaderId): Promise<number | null> {
  try {
    const store = await caches.open(CACHE_NAME);
    const files = [FINDER, READERS[id]];
    const kept = await Promise.all(files.map((file) => store.match(file.url)));
    return files.reduce((sum, file, index) => sum + (kept[index] ? 0 : file.bytes), 0);
  } catch {
    return null;
  }
}

/** The long side a page is drawn at for reading: about 190 dots per inch on A4. */
const DRAW_SIDE = 2200;

async function drawPage(page: PDFPageProxy): Promise<{ picture: Pixels; scale: number }> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(4, DRAW_SIDE / Math.max(base.width, base.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  try {
    const pen = canvas.getContext("2d", { willReadFrequently: true });
    if (!pen) throw new RangeError("The browser had no room to draw this page.");
    await page.render({ canvas, canvasContext: pen, viewport }).promise;
    const { data, width, height } = pen.getImageData(0, 0, canvas.width, canvas.height);
    return { picture: { data, width, height }, scale };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

/** Letters that mean something: fonts with a private alphabet only give codes nobody can search. */
const LETTERS = /[\p{L}\p{N}]/gu;
const count = (text: string) => text.match(LETTERS)?.length ?? 0;

/** From this many letters on, a page counts as one that already has its text. */
const ENOUGH = 200;

function toPoints(line: FoundLine, scale: number): PageLine {
  const k = 1 / scale;
  return {
    words: line.words.map(({ text, from, to }) => ({ text, from: from * k, to: to * k })),
    x: line.x * k,
    y: line.y * k,
    ux: line.ux,
    uy: line.uy,
    size: line.size * k,
    box: [line.box[0] * k, line.box[1] * k, line.box[2] * k, line.box[3] * k],
    from: "picture",
  };
}

export type ReadJob = {
  pdf: PDFDocumentProxy;
  pages: number[];
  reader: ReaderId;
  /** Read every page from its picture, even where the PDF has text. */
  fromPicture: boolean;
  signal: AbortSignal;
  onFetch: (value: number | null) => void;
  onLine: (page: number, line: PageLine, part: number) => void;
  onPage: (page: number, result: PageResult) => void;
};

/** One team is kept between runs, so reading more pages starts at once. */
let kept: { id: ReaderId; team: Promise<Team> } | null = null;
/** The team holds a few hundred megabytes, so it goes home after a minute without work. */
let idle = 0;

export function closeTeam() {
  window.clearTimeout(idle);
  void kept?.team.then((team) => team.close()).catch(() => undefined);
  kept = null;
}

export async function readPages(job: ReadJob): Promise<void> {
  const { pdf, pages, reader, fromPicture, signal, onFetch, onLine, onPage } = job;
  window.clearTimeout(idle);

  const team = () => {
    if (kept?.id !== reader) {
      closeTeam();
      const total = FINDER.bytes + READERS[reader].bytes;
      const loaded = [0, 0];
      const show = (index: number) => (bytes: number) => {
        loaded[index] = bytes;
        onFetch((loaded[0] + loaded[1]) / total);
      };
      const opening = Promise.all([
        modelFile(FINDER, show(0), signal),
        openReader(READERS[reader], show(1), signal),
      ]).then(([finder, quick]) => openTeam(finder, quick));
      kept = { id: reader, team: opening };
      opening.then(
        () => onFetch(null),
        () => {
          if (kept?.team === opening) kept = null;
        },
      );
    }
    return kept!.team;
  };
  const careful =
    reader === "quick"
      ? async () => {
          const sharp = await openReader(READERS.careful, (bytes) => onFetch(bytes / READERS.careful.bytes), signal);
          onFetch(null);
          return sharp;
        }
      : undefined;

  async function readOne(number: number): Promise<PageResult> {
    const page = await pdf.getPage(number);
    try {
      const own = fromPicture
        ? []
        : (await existingLines(page)).filter((line) => {
            const text = lineText(line);
            return count(text) >= text.replace(/\s/g, "").length * 0.4;
          });
      signal.throwIfAborted();
      if (own.reduce((sum, line) => sum + count(lineText(line)), 0) >= ENOUGH) {
        return { lines: own, hadText: true, sure: 1 };
      }
      const members = await team();
      signal.throwIfAborted();
      const { picture, scale } = await drawPage(page);
      signal.throwIfAborted();
      const covered = (frame: Frame, box: Box) => {
        const u = (box[0] + box[2]) / 2;
        const v = (box[1] + box[3]) / 2;
        const x = (frame.ox + u * frame.cos - v * frame.sin) / scale;
        const y = (frame.oy + u * frame.sin + v * frame.cos) / scale;
        return own.some(({ box: [x0, y0, x1, y1] }) => x > x0 - 2 && x < x1 + 2 && y > y0 - 2 && y < y1 + 2);
      };
      const all = await members.read(number, picture, {
        signal,
        careful,
        skip: own.length ? covered : undefined,
        onLine: (line, done, total) => {
          if (line) onLine(number, toPoints(line, scale), done / total);
        },
      });
      // A doubtful letter or two on a whole page is a shape in a photo, not text.
      const letters = all.reduce((sum, line) => sum + line.words.reduce((n, word) => n + word.text.length, 0), 0);
      const found = letters < 3 && all.every((line) => line.sure < 0.9) ? [] : all;
      return {
        lines: [...own, ...found.map((line) => toPoints(line, scale))],
        hadText: found.length === 0 && own.length > 0,
        sure: found.length ? found.reduce((sum, line) => sum + line.sure, 0) / found.length : 1,
      };
    } finally {
      page.cleanup();
    }
  }

  const waiting = [...pages];
  const worker = async () => {
    for (let number = waiting.shift(); number !== undefined; number = waiting.shift()) {
      signal.throwIfAborted();
      try {
        onPage(number, await readOne(number));
      } catch (error) {
        signal.throwIfAborted();
        // Without a reader no page can be read; one bad page only costs that page.
        if (error instanceof OcrError) throw error;
        console.warn(`OCR could not read page ${number}`, error);
        const failed = await kept?.team.then(() => false, () => true);
        if (failed) throw error;
        onPage(number, {
          lines: [],
          hadText: false,
          sure: 1,
          problem: isTooBig(error) ? PAGE_TOO_BIG : "This page could not be read.",
        });
      }
    }
  };
  // Two pages under way: the next one is drawn while the lines of this one are still being read.
  try {
    await Promise.all([worker(), worker()]);
  } finally {
    if (kept) idle = window.setTimeout(closeTeam, 60_000);
  }
}

/** The PDF with the words that were read written over their places. */
export async function writeSearchable(
  file: Blob,
  pdf: PDFDocumentProxy,
  results: ReadonlyMap<number, PageResult>,
  signal: AbortSignal,
  onProgress: (value: number) => void,
): Promise<Blob> {
  const layers: PageLayer[] = [];
  for (const [page, result] of results) {
    const lines = result.lines.filter((line) => line.from === "picture");
    if (lines.length === 0) continue;
    const proxy = await pdf.getPage(page);
    layers.push({ page, lines, transform: proxy.getViewport({ scale: 1 }).transform as number[] });
    signal.throwIfAborted();
  }

  const onThePage = async () => (await import("./searchable-pdf")).makeSearchable(file, layers, onProgress);
  if (typeof Worker === "undefined") return onThePage();

  const worker = new Worker(new URL("./searchable.worker.ts", import.meta.url), { type: "module" });
  try {
    return await new Promise<Blob>((resolve, reject) => {
      let started = false;
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      worker.onmessage = ({ data }: MessageEvent<FromWriter>) => {
        started = true;
        if (data.type === "progress") onProgress(data.value);
        else if (data.type === "done") resolve(data.blob);
        else reject(Object.assign(new Error(data.message), { name: data.name }));
      };
      worker.onerror = (event) => {
        event.preventDefault();
        if (started) reject(new RangeError(event.message || "out of memory"));
        else onThePage().then(resolve, reject);
      };
      worker.postMessage({ file, layers } satisfies ToWriter);
    });
  } finally {
    worker.terminate();
  }
}
