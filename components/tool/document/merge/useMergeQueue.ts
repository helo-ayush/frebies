"use client";

import { useCallback, useEffect, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { useFileIntake } from "@/components/tool/studio/useFileIntake";
import { parseRanges } from "../model";
import { describePdf, openPdfBlob } from "../pdf-open";
import { TOO_BIG, isTooBig } from "../too-big";
import type { MergeSource } from "./merge-engine";
import type { PdfInfo } from "./merge-model";
import { renderPdfPage, type PdfThumbnail } from "./pdf-thumbnail";

export type MergeQueueItem = {
  id: string;
  file: File;
  name: string;
  size: number;
  pageCount: number;
  /** Selected pages, 1-based. */
  pages: number[];
  /** Raw text in the page-range field. */
  range: string;
  rotation: number;
  status: "reading" | "ready";
  info: PdfInfo;
  thumbnail: PdfThumbnail | null;
  thumbnailState: "idle" | "loading" | "ready";
};

function createId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `pdf-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function isPdfFile(file: File) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}

async function looksLikePdf(file: Blob) {
  const head = new Uint8Array(await file.slice(0, 1024).arrayBuffer());
  return new TextDecoder("latin1").decode(head).includes("%PDF-");
}

const LOCKED = "This PDF is password-protected. Remove its password, then add the file again.";

function fullRange(pageCount: number) {
  return pageCount === 1 ? "1" : `1-${pageCount}`;
}

/**
 * There is no cap on how many PDFs, pages or bytes go into one merge: files are only looked at here
 * (page count, details, a thumbnail, read straight from disk by pdf.js) and read in full one at a time
 * while merging, in a worker.
 */
export function useMergeQueue() {
  const [items, setItems] = useState<MergeQueueItem[]>([]);
  const [errors, setErrors] = useState<string[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const itemsRef = useRef(items);
  const thumbTokens = useRef(new Map<string, number>());
  const mounted = useRef(true);

  itemsRef.current = items;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const patchItem = useCallback((id: string, patch: Partial<MergeQueueItem>) => {
    setItems((current) =>
      current.map((item) => (item.id === id ? { ...item, ...patch } : item)),
    );
  }, []);

  /** The page each file's picture shows. */
  const pictured = useRef(new Map<string, number>());

  /** Draws the first page that goes into the merge, from `open` when the file is open already, else opened again just for this. */
  const loadThumbnail = useCallback(
    async (id: string, file: File, page: number, open?: PDFDocumentProxy) => {
      pictured.current.set(id, page);
      const token = (thumbTokens.current.get(id) ?? 0) + 1;
      thumbTokens.current.set(id, token);
      patchItem(id, { thumbnailState: "loading" });

      let pdf: PDFDocumentProxy | null = open ?? null;
      try {
        pdf ??= await openPdfBlob(file);
        const thumbnail = await renderPdfPage(pdf, page, 300);
        if (!mounted.current || thumbTokens.current.get(id) !== token) return;
        patchItem(id, { thumbnail, thumbnailState: "ready" });
      } catch {
        if (!mounted.current || thumbTokens.current.get(id) !== token) return;
        patchItem(id, { thumbnailState: "idle" });
      } finally {
        if (!open) void pdf?.destroy();
      }
    },
    [patchItem],
  );

  const addFiles = useCallback(
    async (incoming: FileList | File[]) => {
      const files = Array.from(incoming);
      if (files.length === 0) return;

      const existing = itemsRef.current;
      const issues: string[] = [];
      const accepted: File[] = [];
      const seen = new Set(existing.map((item) => `${item.name}:${item.size}`));

      for (const file of files) {
        if (!isPdfFile(file)) {
          issues.push(`“${file.name}” is not a PDF.`);
          continue;
        }
        const key = `${file.name}:${file.size}`;
        if (seen.has(key)) {
          issues.push(`“${file.name}” is already in the merge list.`);
          continue;
        }
        seen.add(key);
        accepted.push(file);
      }

      if (accepted.length === 0) {
        if (issues.length > 0 && mounted.current) setErrors(issues);
        return;
      }
      if (mounted.current) setErrors(issues);

      const placeholders: MergeQueueItem[] = accepted.map((file) => ({
        id: createId(),
        file,
        name: file.name,
        size: file.size,
        pageCount: 0,
        pages: [],
        range: "",
        rotation: 0,
        status: "reading",
        info: { pageCount: 0 },
        thumbnail: null,
        thumbnailState: "idle",
      }));

      setItems((current) => [...current, ...placeholders]);

      const readIssues: string[] = [];
      const drop = (id: string) => setItems((current) => current.filter((item) => item.id !== id));
      // One file at a time: each is opened by pdf.js, which reads only the parts it needs from disk.
      for (const placeholder of placeholders) {
        if (!mounted.current) return;
        let pdf: PDFDocumentProxy | null = null;
        try {
          if (!(await looksLikePdf(placeholder.file))) {
            readIssues.push(`“${placeholder.name}” does not contain a valid PDF.`);
            drop(placeholder.id);
            continue;
          }
          pdf = await openPdfBlob(placeholder.file);
          const about = await describePdf(pdf);
          if (!mounted.current) return;
          if (about.encrypted) {
            readIssues.push(`“${placeholder.name}”: ${LOCKED}`);
            drop(placeholder.id);
            continue;
          }
          if (about.pageCount < 1) {
            readIssues.push(`“${placeholder.name}”: This PDF has no pages to merge.`);
            drop(placeholder.id);
            continue;
          }
          const info: PdfInfo = {
            pageCount: about.pageCount,
            title: about.title,
            author: about.author,
            subject: about.subject,
          };
          patchItem(placeholder.id, {
            pageCount: info.pageCount,
            pages: Array.from({ length: info.pageCount }, (_, index) => index + 1),
            range: fullRange(info.pageCount),
            status: "ready",
            info,
          });
          await loadThumbnail(placeholder.id, placeholder.file, 1, pdf);
        } catch (error) {
          const name = (error as { name?: string } | null)?.name;
          readIssues.push(
            name === "PasswordException"
              ? `“${placeholder.name}”: ${LOCKED}`
              : isTooBig(error)
                ? `“${placeholder.name}”: ${TOO_BIG}`
                : `“${placeholder.name}” could not be opened. It may be damaged.`,
          );
          drop(placeholder.id);
        } finally {
          void pdf?.destroy();
        }
      }

      if (readIssues.length > 0 && mounted.current) setErrors(readIssues);
    },
    [loadThumbnail, patchItem],
  );

  // Files dropped on the home page or the dashboard, on their way here.
  useHeldFile(items[0]?.file ?? null, (file, _settings, more) => void addFiles([file, ...more]));
  useFileIntake((files) => void addFiles(files), setDragging);

  const setRange = useCallback(
    (id: string, value: string) => {
      const item = itemsRef.current.find((entry) => entry.id === id);
      if (!item) return;
      const pages = parseRanges(value, item.pageCount);
      patchItem(id, { range: value, pages: pages.length > 0 ? pages : item.pages });
      if (pages.length > 0 && pages[0] !== pictured.current.get(id)) void loadThumbnail(id, item.file, pages[0]);
    },
    [loadThumbnail, patchItem],
  );

  /** The page's picture stays as it is: the paper itself is turned on the desk. */
  const setRotation = useCallback((id: string, rotation: number) => patchItem(id, { rotation }), [patchItem]);

  const reorder = useCallback((next: MergeQueueItem[]) => {
    setItems(next);
  }, []);

  const move = useCallback((id: string, delta: number) => {
    setItems((current) => {
      const index = current.findIndex((item) => item.id === id);
      const target = index + delta;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return next;
    });
  }, []);

  const reverse = useCallback(() => {
    setItems((current) => [...current].reverse());
  }, []);

  const remove = useCallback((id: string) => {
    thumbTokens.current.delete(id);
    setItems((current) => current.filter((item) => item.id !== id));
  }, []);

  const clear = useCallback(() => {
    thumbTokens.current.clear();
    setItems([]);
    setErrors([]);
  }, []);

  const openPicker = useCallback(() => {
    inputRef.current?.click();
  }, []);

  const onPick = useCallback(
    (event: ChangeEvent<HTMLInputElement>) => {
      const files = event.target.files ? Array.from(event.target.files) : [];
      event.target.value = "";
      if (files.length > 0) void addFiles(files);
    },
    [addFiles],
  );

  const onDragOver = useCallback((event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    setDragging((current) => (current ? current : true));
  }, []);

  const onDragLeave = useCallback((event: DragEvent<HTMLDivElement>) => {
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setDragging(false);
  }, []);

  const onDrop = useCallback(
    (event: DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      setDragging(false);
      const files = event.dataTransfer?.files;
      if (files && files.length > 0) void addFiles(files);
    },
    [addFiles],
  );

  const dismissErrors = useCallback(() => setErrors([]), []);

  const readyItems = items.filter((item) => item.status === "ready");
  const totalPages = readyItems.reduce((sum, item) => sum + item.pages.length, 0);
  const totalSourcePages = readyItems.reduce((sum, item) => sum + item.pageCount, 0);
  const totalSize = items.reduce((sum, item) => sum + item.size, 0);
  const reading = items.some((item) => item.status === "reading");

  const sources: MergeSource[] = readyItems.map((item) => ({
    id: item.id,
    name: item.name,
    file: item.file,
    pages: item.pages,
    rotation: item.rotation,
    info: item.info,
  }));

  return {
    items,
    sources,
    errors,
    dragging,
    reading,
    inputRef,
    totalPages,
    totalSourcePages,
    totalSize,
    addFiles,
    openPicker,
    onPick,
    onDragOver,
    onDragLeave,
    onDrop,
    reorder,
    move,
    reverse,
    remove,
    clear,
    setRange,
    setRotation,
    dismissErrors,
  };
}
