"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { everyFew } from "../model";
import { plainError } from "../too-big";
import { OcrError, closeTeam, readPages, writeSearchable } from "./engine";
import type { OcrMode, PageLine, PageResult, ReaderId } from "./model";

export type OcrSource = { id: string; file: Blob; pdf: PDFDocumentProxy } | null;

export type OcrWork = {
  step: "getting" | "reading" | "writing";
  /** 0 to 1 over the whole job; for "getting", of the download. */
  value: number;
  /** The page being read. */
  page: number;
};

/** What was read so far belongs to one document, one language and one way of reading. */
const NOTHING: ReadonlyMap<number, PageResult> = new Map();

/**
 * Runs OCR over the wanted pages and keeps what was read, so changing the kind of result or adding pages
 * never reads a page twice.
 */
export function useOcr(source: OcrSource, reader: ReaderId, pages: number[], mode: OcrMode, fromPicture: boolean) {
  const key = `${source?.id ?? ""}/${reader}/${fromPicture}`;
  const [read, setRead] = useState<{ key: string; pages: ReadonlyMap<number, PageResult> }>({ key, pages: NOTHING });
  const [live, setLive] = useState<ReadonlyMap<number, PageLine[]>>(new Map());
  const [work, setWork] = useState<OcrWork | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [made, setMade] = useState<{ key: string; blob: Blob } | null>(null);
  const run = useRef<AbortController | null>(null);

  const results = read.key === key ? read.pages : NOTHING;
  const ready = pages.length > 0 && pages.every((page) => results.has(page));
  const madeKey = `${key}/${pages.join(",")}`;
  const output = made?.key === madeKey ? made.blob : null;
  /** Words had to be added somewhere; otherwise the PDF was searchable already. */
  const added = useMemo(
    () => pages.reduce((sum, page) => sum + (results.get(page)?.lines.filter((line) => line.from === "picture").length ?? 0), 0),
    [pages, results],
  );
  const needsFile = mode === "searchable" && ready && added > 0 && !output;

  const stop = useCallback(() => {
    run.current?.abort();
    run.current = null;
    setWork(null);
    setLive(new Map());
  }, []);

  // A new document or language makes the running job stale.
  useEffect(() => {
    setError(null);
    return stop;
  }, [key, stop]);
  useEffect(() => closeTeam, []);

  const start = useCallback(
    async (again = false) => {
      if (!source) return;
      stop();
      const control = new AbortController();
      const { signal } = control;
      run.current = control;
      setError(null);

      const gathered = new Map(results);
      if (again) gathered.forEach((result, page) => result.problem && gathered.delete(page));
      const missing = pages.filter((page) => !gathered.has(page));
      const parts = new Map<number, number>();
      let fetching: number | null = null;
      let done = 0;
      const show = () => {
        if (signal.aborted) return;
        const partly = [...parts.values()].reduce((sum, part) => sum + part, 0);
        const page = missing.find((number) => !gathered.has(number)) ?? missing[missing.length - 1] ?? 1;
        setWork(
          fetching !== null
            ? { step: "getting", value: fetching, page }
            : { step: "reading", value: (done + partly) / Math.max(1, missing.length), page },
        );
      };
      const showSoon = everyFew(show, 90);
      const lines = new Map<number, PageLine[]>();
      const showLines = everyFew(() => !signal.aborted && setLive(new Map(lines)), 140);

      try {
        if (missing.length) {
          show();
          await readPages({
            pdf: source.pdf,
            pages: missing,
            reader,
            fromPicture,
            signal,
            onFetch: (value) => {
              fetching = value;
              if (value === null) show();
              else showSoon();
            },
            onLine: (page, line, part) => {
              if (signal.aborted) return;
              lines.set(page, [...(lines.get(page) ?? []), line]);
              parts.set(page, part * 0.98);
              showSoon();
              showLines();
            },
            onPage: (page, result) => {
              if (signal.aborted) return;
              gathered.set(page, result);
              lines.delete(page);
              parts.delete(page);
              done += 1;
              setRead({ key, pages: new Map(gathered) });
              setLive(new Map(lines));
              show();
            },
          });
        }
        const wanted = new Map(pages.map((page) => [page, gathered.get(page)!] as const).filter(([, result]) => result));
        const anything = [...wanted.values()].some((result) => result.lines.some((line) => line.from === "picture"));
        if (mode === "searchable" && anything) {
          setWork({ step: "writing", value: 0, page: 1 });
          const blob = await writeSearchable(source.file, source.pdf, wanted, signal, (value) => {
            if (!signal.aborted) setWork({ step: "writing", value, page: 1 });
          });
          signal.throwIfAborted();
          setMade({ key: madeKey, blob });
        }
      } catch (failure) {
        if (signal.aborted) return;
        console.error("OCR stopped", failure);
        const known = failure instanceof OcrError || (failure as { name?: string } | null)?.name === "SearchableError";
        setError(known ? (failure as Error).message : plainError(failure, "The text could not be read. Try again."));
        control.abort();
      } finally {
        if (run.current === control) {
          run.current = null;
          setWork(null);
          setLive(new Map());
        }
      }
    },
    [source, results, pages, reader, fromPicture, mode, key, madeKey, stop],
  );

  return { results, live, work, error, ready, output, added, needsFile, start, stop };
}
