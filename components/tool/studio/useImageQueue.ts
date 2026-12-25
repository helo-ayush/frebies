"use client";

import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from "react";
import type { StudioImage } from "./types";
import { ONE_FILE_NOTE, useFileIntake } from "./useFileIntake";

export const DEFAULT_IMAGE_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/svg+xml",
  "image/gif",
  "image/bmp",
  "image/x-ms-bmp",
  "image/x-icon",
  "image/vnd.microsoft.icon",
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
  "image/tiff",
];

export const DEFAULT_IMAGE_EXTENSIONS = [
  ".jpg",
  ".jpeg",
  ".png",
  ".webp",
  ".avif",
  ".svg",
  ".gif",
  ".bmp",
  ".ico",
  ".heic",
  ".heif",
  ".tif",
  ".tiff",
];

type ImageQueueOptions = {
  /** Most images in the queue. Leave out for no limit (the free tools). */
  maxFiles?: number;
  /** Largest file in MB. Leave out for no limit (the free tools). */
  maxSizeMB?: number;
  allowedTypes?: string[];
  allowedExtensions?: string[];
  formatHint?: string;
  noun?: string;
  /**
   * Make a small copy of each image for thumbnail strips. A strip of full-size
   * pictures costs a full decode each; big batches then run out of memory.
   */
  thumbnails?: boolean;
};

/**
 * HEIC previews are made one at a time: each one decodes a whole photo, and a
 * batch of them at once can use more memory than a phone has.
 */
let heicPreviews: Promise<unknown> = Promise.resolve();

/** Longest side of a thumbnail, in pixels. */
const THUMB_SIZE = 320;
/**
 * Past this many pixels no thumbnail is made: the decode would cost as much
 * memory as the picture itself, and the viewer already shows it.
 */
const THUMB_MAX_PIXELS = 50_000_000;
/** Thumbnails decode two at a time, off the main thread. */
let thumbSlots = 2;
const thumbWaiting: (() => void)[] = [];

async function inThumbSlot<T>(job: () => Promise<T>): Promise<T> {
  if (thumbSlots === 0) await new Promise<void>((resolve) => thumbWaiting.push(resolve));
  thumbSlots -= 1;
  try {
    return await job();
  } finally {
    thumbSlots += 1;
    thumbWaiting.shift()?.();
  }
}

/**
 * What a thumbnail strip shows for an image: its small copy; nothing while that
 * is being made or when the picture is too big to show small cheaply; otherwise
 * the preview (SVG, HEIC, TIFF).
 */
export function stripSource(item: StudioImage): string | null {
  if (item.thumb) return item.thumb;
  if (item.thumb === undefined) return null;
  if ((item.width ?? 0) * (item.height ?? 0) > THUMB_MAX_PIXELS) return null;
  return item.preview;
}

/** A small WebP of the picture, or null where the browser cannot make one. */
async function makeThumbnail(file: File): Promise<string | null> {
  if (typeof createImageBitmap !== "function") return null;
  // The picture's shape, from its header; then one decode straight to the small size.
  const header = await new Promise<{ w: number; h: number } | null>((resolve) => {
    const url = URL.createObjectURL(file);
    const image = new window.Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ w: image.naturalWidth, h: image.naturalHeight });
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      resolve(null);
    };
    image.src = url;
  });
  if (!header || !header.w || !header.h || header.w * header.h > THUMB_MAX_PIXELS) return null;
  const scale = Math.min(1, THUMB_SIZE / Math.max(header.w, header.h));
  const width = Math.max(1, Math.round(header.w * scale));
  const height = Math.max(1, Math.round(header.h * scale));
  const bitmap = await createImageBitmap(file, {
    imageOrientation: "from-image",
    resizeWidth: width,
    resizeHeight: height,
    resizeQuality: "medium",
  });
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/webp", 0.82));
  canvas.width = 0;
  canvas.height = 0;
  return blob ? URL.createObjectURL(blob) : null;
}

/**
 * Shared image queue for browser tools: multi-file selection, replacement,
 * drag and drop, object-URL cleanup and image dimensions.
 * Supports JPG, PNG, WebP, AVIF, SVG, GIF, BMP, ICO and HEIC/HEIF.
 */
export function useImageQueue({
  maxFiles,
  maxSizeMB,
  allowedTypes = DEFAULT_IMAGE_TYPES,
  allowedExtensions = DEFAULT_IMAGE_EXTENSIONS,
  formatHint = "JPG, PNG, WebP, AVIF, HEIC or SVG",
  noun = "image",
  thumbnails = false,
}: ImageQueueOptions) {
  const [items, setItems] = useState<StudioImage[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const replaceIdRef = useRef<string | null>(null);
  const idRef = useRef(0);
  const itemsRef = useRef<StudioImage[]>([]);
  /** Images taken out of the queue, so their waiting HEIC previews can be skipped. */
  const removedRef = useRef(new Set<string>());
  /** Finished thumbnails, applied together a few times a second rather than one render each. */
  const thumbBatchRef = useRef<Record<string, string | null>>({});
  const thumbTimerRef = useRef<number | null>(null);

  function settleThumb(id: string, thumb: string | null) {
    thumbBatchRef.current[id] = thumb;
    if (thumbTimerRef.current !== null) return;
    thumbTimerRef.current = window.setTimeout(() => {
      thumbTimerRef.current = null;
      const batch = thumbBatchRef.current;
      thumbBatchRef.current = {};
      setItems((current) => {
        // Thumbnails of images removed in the meantime are not needed any more.
        const live = new Set(current.map((entry) => entry.id));
        for (const [id, thumb] of Object.entries(batch)) if (thumb && !live.has(id)) URL.revokeObjectURL(thumb);
        return current.map((entry) => (entry.id in batch ? { ...entry, thumb: batch[entry.id] } : entry));
      });
    }, 300);
  }

  useEffect(() => {
    itemsRef.current = items;
  }, [items]);

  useEffect(
    () => () => {
      itemsRef.current.forEach((item) => {
        URL.revokeObjectURL(item.preview);
        if (item.thumb) URL.revokeObjectURL(item.thumb);
      });
      if (thumbTimerRef.current !== null) window.clearTimeout(thumbTimerRef.current);
      Object.values(thumbBatchRef.current).forEach((thumb) => thumb && URL.revokeObjectURL(thumb));
    },
    [],
  );

  const activeItem = items.find((item) => item.id === activeId) ?? items[0] ?? null;
  const activeIndex = activeItem
    ? items.findIndex((item) => item.id === activeItem.id)
    : -1;

  function openPicker(replaceId?: string) {
    replaceIdRef.current = replaceId ?? null;
    inputRef.current?.click();
  }

  function isAcceptedFile(file: File): boolean {
    if (file.type && allowedTypes.includes(file.type)) return true;
    const lowerName = file.name.toLowerCase();
    return allowedExtensions.some((ext) => lowerName.endsWith(ext));
  }

  function acceptFiles(fileList: FileList | null) {
    const incoming = Array.from(fileList ?? []);
    if (incoming.length === 0) return;

    // One-image tools swap the image instead of refusing the new one.
    const replaceId = replaceIdRef.current ?? (maxFiles === 1 ? (items[0]?.id ?? null) : null);
    replaceIdRef.current = null;

    let baseItems = items;
    if (replaceId) {
      baseItems = items.filter((item) => item.id !== replaceId);
    }

    const remaining = maxFiles === undefined ? Infinity : Math.max(0, maxFiles - baseItems.length);
    const accepted: StudioImage[] = [];
    let skippedType = 0;
    let skippedEmpty = 0;
    let skippedSize = 0;
    let skippedOverflow = 0;

    for (const file of incoming) {
      if (!isAcceptedFile(file)) {
        skippedType += 1;
        continue;
      }
      if (file.size === 0) {
        skippedEmpty += 1;
        continue;
      }
      if (maxSizeMB !== undefined && file.size > maxSizeMB * 1024 * 1024) {
        skippedSize += 1;
        continue;
      }
      if (accepted.length >= remaining) {
        skippedOverflow += 1;
        continue;
      }

      idRef.current += 1;
      const lower = file.name.toLowerCase();
      // Thumbnails are made for the formats the browser decodes by itself; the rest show their preview.
      const ownDecoder = /\.(svg|heic|heif|tiff?)$/.test(lower) || /svg|heic|heif|tiff/.test(file.type);
      accepted.push({
        id: `image-${idRef.current}`,
        file,
        preview: URL.createObjectURL(file),
        ...(thumbnails ? { thumb: ownDecoder ? null : undefined } : {}),
      });
    }

    if (accepted.length === 0) {
      setError(
        skippedType > 0
          ? `Choose ${formatHint} files.`
          : skippedEmpty > 0
            ? "That file is empty."
            : skippedSize > 0
              ? `That file is larger than ${maxSizeMB} MB.`
              : maxFiles === 1
                ? `Only one ${noun} can be open at a time.`
                : `You can add up to ${maxFiles} ${noun}s at a time.`,
      );
      return;
    }

    if (replaceId) {
      const replaced = items.find((item) => item.id === replaceId);
      if (replaced) URL.revokeObjectURL(replaced.preview);
      if (replaced?.thumb) URL.revokeObjectURL(replaced.thumb);
      removedRef.current.add(replaceId);
    }

    setItems([...baseItems, ...accepted]);
    setActiveId(accepted[0].id);

    const messages: string[] = [];
    if (skippedType > 0) {
      messages.push(
        `${skippedType} file${skippedType === 1 ? "" : "s"} skipped. Use ${formatHint}.`,
      );
    }
    if (skippedEmpty > 0) {
      messages.push(`${skippedEmpty} empty file${skippedEmpty === 1 ? "" : "s"} left out.`);
    }
    if (skippedSize > 0) {
      messages.push(
        `${skippedSize} file${skippedSize === 1 ? " was" : "s were"} over ${maxSizeMB} MB.`,
      );
    }
    if (skippedOverflow > 0) {
      messages.push(
        maxFiles === 1
          ? ONE_FILE_NOTE
          : `Only ${maxFiles} ${noun}s fit in one batch.`,
      );
    }
    setError(messages.length > 0 ? messages.join(" ") : null);

    // Resolve image dimensions & generate preview for HEIC files
    accepted.forEach((item) => {
      const lowerName = item.file.name.toLowerCase();
      const isHeic =
        lowerName.endsWith(".heic") ||
        lowerName.endsWith(".heif") ||
        item.file.type.includes("heic") ||
        item.file.type.includes("heif");

      if (isHeic && typeof window !== "undefined") {
        const convert = () =>
          // Skip photos that were removed while they waited their turn.
          !removedRef.current.has(item.id)
            ? import("heic2any").then(({ default: heic2any }) =>
                heic2any({ blob: item.file, toType: "image/jpeg", quality: 0.85 }),
              )
            : Promise.reject(new Error("removed"));
        const job = heicPreviews.then(convert, convert);
        heicPreviews = job.catch(() => undefined);
        job
          .then((converted) => {
            const blob = Array.isArray(converted) ? converted[0] : converted;
            const previewUrl = URL.createObjectURL(blob);
            const img = new window.Image();
            img.onload = () => {
              setItems((current) =>
                current.map((entry) => {
                  if (entry.id === item.id) {
                    URL.revokeObjectURL(entry.preview);
                    return {
                      ...entry,
                      preview: previewUrl,
                      width: img.naturalWidth || 1,
                      height: img.naturalHeight || 1,
                    };
                  }
                  return entry;
                }),
              );
            };
            img.src = previewUrl;
          })
          .catch((err) => {
            if (err instanceof Error && err.message === "removed") return;
            console.warn("HEIC preview decode error:", err);
          });
        return;
      }

      if (thumbnails && item.thumb === undefined && typeof window !== "undefined") {
        void inThumbSlot(async () => {
          if (removedRef.current.has(item.id)) return;
          const thumb = await makeThumbnail(item.file).catch(() => null);
          if (removedRef.current.has(item.id)) {
            if (thumb) URL.revokeObjectURL(thumb);
            return;
          }
          settleThumb(item.id, thumb);
        });
      }

      const image = new window.Image();
      image.onload = () => {
        let width = image.naturalWidth;
        let height = image.naturalHeight;

        // If SVG with 0 natural dimensions, try parsing text
        if ((!width || !height) && (lowerName.endsWith(".svg") || item.file.type.includes("svg"))) {
          width = 1024;
          height = 1024;
        }

        setItems((current) =>
          current.map((entry) =>
            entry.id === item.id
              ? { ...entry, width: width || 1, height: height || 1 }
              : entry,
          ),
        );
      };
      image.src = item.preview;
    });
  }

  useFileIntake((files) => {
    replaceIdRef.current = null;
    acceptFiles(files);
  }, setDragging);

  function onPick(event: ChangeEvent<HTMLInputElement>) {
    acceptFiles(event.target.files);
    event.target.value = "";
  }

  function removeItem(id: string) {
    removedRef.current.add(id);
    const target = items.find((item) => item.id === id);
    if (target) URL.revokeObjectURL(target.preview);
    if (target?.thumb) URL.revokeObjectURL(target.thumb);
    const next = items.filter((item) => item.id !== id);
    setItems(next);
    setActiveId((current) => (current === id ? next[0]?.id ?? null : current));
  }

  function clearAll() {
    items.forEach((item) => {
      URL.revokeObjectURL(item.preview);
      if (item.thumb) URL.revokeObjectURL(item.thumb);
      removedRef.current.add(item.id);
    });
    setItems([]);
    setActiveId(null);
    setError(null);
  }

  function moveItem(id: string, direction: -1 | 1) {
    setItems((current) => {
      const index = current.findIndex((item) => item.id === id);
      const target = index + direction;
      if (index < 0 || target < 0 || target >= current.length) return current;
      const next = [...current];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function reorderItem(id: string, toIndex: number) {
    setItems((current) => {
      const fromIndex = current.findIndex((item) => item.id === id);
      if (fromIndex < 0 || toIndex < 0 || toIndex >= current.length || fromIndex === toIndex) return current;
      const next = [...current];
      const [moved] = next.splice(fromIndex, 1);
      next.splice(toIndex, 0, moved);
      return next;
    });
  }

  function reverseItems() {
    setItems((current) => [...current].reverse());
  }

  function onDragOver(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(true);
  }

  function onDragLeave(event: DragEvent<HTMLDivElement>) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDragging(false);
    }
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    replaceIdRef.current = null;
    acceptFiles(event.dataTransfer.files);
  }

  return {
    items,
    activeItem,
    activeIndex,
    error,
    setError,
    dragging,
    setActiveId,
    inputRef,
    acceptFiles,
    openPicker,
    onPick,
    onDragOver,
    onDragLeave,
    onDrop,
    removeItem,
    clearAll,
    moveItem,
    reorderItem,
    reverseItems,
  };
}
