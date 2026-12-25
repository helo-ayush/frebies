"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Crop, ImagePlus, MoveDiagonal2, Pencil, Square } from "lucide-react";
import { StudioDropzone } from "@/components/tool/studio/StudioDropzone";
import { SizeMeter } from "@/components/tool/compress/SizeMeter";
import { Spread } from "@/components/tool/compress/Spread";
import { PILL_ROOM, StageFile } from "@/components/tool/compress/StageFile";
import { stripSource, useImageQueue } from "@/components/tool/studio/useImageQueue";
import {
  ActionRow,
  DownloadAction,
  Note,
  PrimaryAction,
  SecondaryAction,
  StartOverAction,
  StudioFrame,
  StudioStage,
} from "@/components/tool/kit";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { Roll } from "@/components/ui/Roll";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { Filmstrip } from "@/components/tool/viewer/Filmstrip";
import { ImageViewer, type ViewMode } from "@/components/tool/viewer/ImageViewer";
import {
  canvasToBlob,
  downloadBlob,
  outputFilename,
  formatBytes,
  transformImage,
} from "@/lib/image/encode";
import { assertCanvasFits, breathe, decodeImage, releaseCanvas } from "@/lib/image/decode";
import { failureSummary, imageErrorMessage } from "@/lib/image/errors";
import { zipFiles } from "@/lib/image/zip";
import { asFileList } from "@/lib/held-file";
import { CropCanvas } from "./CropCanvas";
import { SizeCorners } from "./ClayCorner";
import { ImageResizeSettings, type SizeLead } from "./ImageResizeSettings";
import { renderResize } from "./render";
import {
  DEFAULT_RESIZE_SETTINGS,
  backgroundValue,
  computeResizeOutput,
  cropForRatio,
  cropRatioValue,
  cropPixels,
  cropToSize,
  estimateResizeBytes,
  keepShare,
  reshapeCrop,
  turnCrop,
  type CropRect,
  type CropRatioId,
  type ResizeSettings,
} from "./model";

type ResizeResult = {
  blob: Blob;
  previewUrl: string;
  name: string;
  bytes: number;
  width: number;
  height: number;
  originalBytes: number;
};

/** What each image keeps for itself; everything else in the settings is shared. */
type PerItemCustomSettings = {
  crop?: CropRect | null;
  cropRatio?: CropRatioId;
  width?: string;
  height?: string;
  linked?: boolean;
  percent?: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
};

const ownOf = (from: ResizeSettings): PerItemCustomSettings => ({
  crop: from.crop,
  cropRatio: from.cropRatio,
  width: from.width,
  height: from.height,
  linked: from.linked,
  percent: from.percent,
  rotation: from.rotation,
  flipX: from.flipX,
  flipY: from.flipY,
});

const isTurned = (rotation?: number) => rotation === 90 || rotation === 270;

/** One change applied to the settings of an image of `imageW` × `imageH`: turns swap its sides, a new ratio reshapes its crop. */
function applyPatch(current: ResizeSettings, next: Partial<ResizeSettings>, imageW: number, imageH: number): ResizeSettings {
  const merged = { ...current, ...next };
  const turned = isTurned(merged.rotation);
  if (next.rotation !== undefined && turned !== isTurned(current.rotation) && current.width && current.height) {
    merged.width = current.height;
    merged.height = current.width;
  }
  const aspect = imageW && imageH ? (turned ? imageH / imageW : imageW / imageH) : 0;
  if (aspect) {
    const ratio = cropRatioValue(merged.cropRatio);
    const degrees = merged.rotation - current.rotation;
    let crop = current.crop;
    if (crop && next.crop === undefined) {
      // The crop stays on the same part of the picture, however that is turned or mirrored.
      const wasTurned = isTurned(current.rotation);
      if (merged.flipX !== current.flipX) crop = wasTurned ? { ...crop, y: 1 - crop.y - crop.height } : { ...crop, x: 1 - crop.x - crop.width };
      if (merged.flipY !== current.flipY) crop = wasTurned ? { ...crop, x: 1 - crop.x - crop.width } : { ...crop, y: 1 - crop.y - crop.height };
      const held = cropRatioValue(current.cropRatio);
      if (degrees) {
        const round = turnCrop(crop, degrees);
        // Turned on its side, the crop has the ratio upside down; it goes back to the one that is picked.
        const lying = degrees % 180 ? 1 / (held ?? 1) : (held ?? 1);
        crop = held ? keepShare(round, { ratio: lying, aspect }, { ratio: held, aspect }) : round;
      }
      if (ratio && merged.cropRatio !== current.cropRatio) {
        crop = held ? keepShare(crop, { ratio: held, aspect }, { ratio, aspect }) : reshapeCrop(crop, ratio, aspect);
      }
      merged.crop = crop;
    }
    if (merged.mode === "crop" && !merged.crop) merged.crop = cropForRatio(aspect, ratio);
  }
  return merged;
}

/** What a change means for one image: a turn adds to its own, and with the shape locked the other side follows its own shape. */
function changeFor(next: Partial<ResizeSettings>, own: ResizeSettings, imageW: number, imageH: number, by: SizeLead): Partial<ResizeSettings> {
  if (by.turn) return { ...next, rotation: (own.rotation + by.turn + 360) % 360 };
  if (by.mirror) {
    // The file is mirrored before it is turned: on its side, left to right is its top to bottom.
    return (by.mirror === "x") !== isTurned(own.rotation) ? { ...next, flipX: !own.flipX } : { ...next, flipY: !own.flipY };
  }
  const lead = by.lead ?? "width";
  const linked = next.linked ?? own.linked;
  const number = Number.parseInt(next[lead] ?? "", 10);
  if (!linked || !(number > 0) || !imageW || !imageH) return next;
  const turned = isTurned(own.rotation);
  const [w, h] = turned ? [imageH, imageW] : [imageW, imageH];
  const follow = String(Math.max(1, Math.round(lead === "width" ? (number * h) / w : (number * w) / h)));
  return lead === "width" ? { ...next, height: follow } : { ...next, width: follow };
}

export function ResizeCropStudio() {
  const {
    items,
    activeItem,
    setActiveId,
    openPicker,
    dragging,
    error,
    inputRef,
    onPick,
    onDragOver,
    onDragLeave,
    onDrop,
    removeItem,
    clearAll,
    acceptFiles,
  } = useImageQueue({
    // No limit on file size or count: everything runs on this device.
    formatHint: "JPG, PNG, WebP, AVIF, HEIC or BMP",
    noun: "image",
    thumbnails: true,
  });

  useHeldFile(activeItem?.file ?? null, (file, _settings, more) => acceptFiles(asFileList(file, more)));

  /** A batch opens as prints on a table, where a change goes to all of them; a click on one opens it alone. */
  const [table, setTable] = useState(true);
  const onTable = items.length > 1 && table;
  /** What was changed for the whole table, for images that are still being read or come later. */
  const common = useRef<{ own: Partial<PerItemCustomSettings>; lead: "width" | "height" }>({ own: {}, lead: "width" });
  const [settings, setSettings] = useState<ResizeSettings>(DEFAULT_RESIZE_SETTINGS);
  const [viewMode, setViewMode] = useState<ViewMode>("compare");
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"success" | "error" | "info">("success");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number; name?: string } | null>(null);
  const [results, setResults] = useState<Record<string, ResizeResult>>({});
  /** Images the last run could not do on this device, with the reason. */
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
  /** The page was left: a run still going ends without saving anything. */
  const gone = useRef(false);
  /** Raised by every change of a setting, so a run knows whether its files are still what the rail says. */
  const edits = useRef(0);
  // True while the last export still matches the settings. Any edit clears it,
  // which swaps the download button back to the run button.
  const [done, setDone] = useState(false);

  // Per-item settings map to preserve crop/rotation/dimensions when switching between queue items
  const [perItemMap, setPerItemMap] = useState<Record<string, PerItemCustomSettings>>({});
  const perItemMapRef = useRef<Record<string, PerItemCustomSettings>>({});
  perItemMapRef.current = perItemMap;

  // Keyed transformed previews per item ID to prevent stale preview bleed-through
  const [transformedMap, setTransformedMap] = useState<Record<string, string>>({});
  const transformedUrlsRef = useRef<Record<string, string>>({});

  // The canvas only exists once an image is loaded, so it is tracked through a
  // callback ref rather than a mount-only effect.
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null);
  const [stageSize, setStageSize] = useState({ width: 640, height: 480 });
  const resultsRef = useRef<Record<string, ResizeResult>>({});
  resultsRef.current = results;

  // Clean up object URLs on unmount
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stopRef.current = true;
      Object.values(resultsRef.current).forEach((res) => {
        if (res.previewUrl && res.previewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(res.previewUrl);
        }
      });
      Object.values(transformedUrlsRef.current).forEach((url) => {
        if (url && url.startsWith("blob:")) {
          URL.revokeObjectURL(url);
        }
      });
    };
  }, []);

  const activeRotation = settings.rotation || 0;
  const activeFlipX = Boolean(settings.flipX);
  const activeFlipY = Boolean(settings.flipY);
  const isRotatedOrFlipped = activeRotation !== 0 || activeFlipX || activeFlipY;

  // Synchronous preview resolution:
  // If active item has no rotation/flip, use activeItem.preview directly.
  // Never show another item's transformed blob!
  const currentPreview = activeItem
    ? isRotatedOrFlipped
      ? transformedMap[activeItem.id] || activeItem.preview
      : activeItem.preview
    : "";

  // Update transformedPreview for current activeItem whenever its rotation or flip changes
  useEffect(() => {
    if (!activeItem) return;
    const itemId = activeItem.id;
    const previewSrc = activeItem.preview;

    if (!isRotatedOrFlipped) {
      if (transformedUrlsRef.current[itemId]) {
        URL.revokeObjectURL(transformedUrlsRef.current[itemId]);
        delete transformedUrlsRef.current[itemId];
        setTransformedMap((prev) => {
          if (!prev[itemId]) return prev;
          const next = { ...prev };
          delete next[itemId];
          return next;
        });
      }
      return;
    }

    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = previewSrc;
    img.onload = () => {
      if (cancelled) return;
      try {
        const canvas = transformImage(img, {
          rotation: activeRotation,
          flipX: activeFlipX,
          flipY: activeFlipY,
        });
        // WebP stops at 16,383 px a side; past that the preview is a PNG.
        const fitsWebp = canvas.width <= 16383 && canvas.height <= 16383;
        canvas.toBlob((blob) => {
          releaseCanvas(canvas);
          if (cancelled || !blob) return;
          const url = URL.createObjectURL(blob);
          if (transformedUrlsRef.current[itemId]) {
            URL.revokeObjectURL(transformedUrlsRef.current[itemId]);
          }
          transformedUrlsRef.current[itemId] = url;
          setTransformedMap((prev) => ({ ...prev, [itemId]: url }));
        }, fitsWebp ? "image/webp" : "image/png", 0.92);
      } catch (e) {
        console.warn("Transform preview error", e);
      }
    };

    return () => {
      cancelled = true;
    };
  }, [activeItem?.id, activeItem?.preview, activeRotation, activeFlipX, activeFlipY]);

  /** Where an image starts: whole, at its own size, with whatever was already set for the table. */
  function startOf(width: number, height: number): PerItemCustomSettings {
    const { own, lead } = common.current;
    const cropRatio = own.cropRatio ?? settings.cropRatio ?? "free";
    const blank: ResizeSettings = {
      ...settings,
      crop: cropForRatio(width / height, cropRatioValue(cropRatio)),
      cropRatio,
      width: String(width),
      height: String(height),
      linked: true,
      percent: 100,
      rotation: 0,
      flipX: false,
      flipY: false,
    };
    const { rotation, ...rest } = own;
    const turned = rotation ? applyPatch(blank, { rotation }, width, height) : blank;
    return ownOf(applyPatch(turned, changeFor(rest, turned, width, height, { lead }), width, height));
  }

  // Every image gets settings of its own as soon as its size is known.
  const sizesKey = items.map((item) => `${item.id}:${item.width ?? 0}`).join("|");
  useEffect(() => {
    const fresh = items.filter((item) => item.width && item.height && !perItemMapRef.current[item.id]);
    if (!fresh.length) return;
    const added = Object.fromEntries(fresh.map((item) => [item.id, startOf(item.width!, item.height!)]));
    setPerItemMap((prev) => ({ ...added, ...prev }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sizesKey]);

  // The controls show the settings of the image that is open.
  const activeOwn = activeItem ? Boolean(perItemMap[activeItem.id]) : false;
  useEffect(() => {
    const own = activeItem ? perItemMapRef.current[activeItem.id] : undefined;
    if (own) setSettings((current) => ({ ...current, ...own }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeItem?.id, activeOwn]);

  // Measure the canvas so the image can use all the room it has
  useLayoutEffect(() => {
    if (!stageEl) return;
    const observer = new ResizeObserver((entries) => {
      for (const entry of entries) {
        if (entry.contentRect.width > 0 && entry.contentRect.height > 0) {
          setStageSize({
            width: entry.contentRect.width,
            height: entry.contentRect.height,
          });
        }
      }
    });
    observer.observe(stageEl);
    return () => observer.disconnect();
  }, [stageEl]);

  // Adding, replacing or removing an image makes the last export incomplete.
  const itemsKey = items.map((item) => item.id).join("|");
  useEffect(() => {
    setDone(false);
  }, [itemsKey]);

  function patch(change: Partial<ResizeSettings>, by: SizeLead = {}) {
    edits.current += 1;
    // On the table the lock that shows counts for every image.
    const next = onTable && by.lead ? { linked: settings.linked, ...change } : change;
    // Typed sizes are already worked out for the image that is showing; turns are not.
    const mine = (current: ResizeSettings) => (by.turn || by.mirror ? changeFor(next, current, originalWidth, originalHeight, by) : next);
    setSettings((current) => applyPatch(current, mine(current), originalWidth, originalHeight));
    if (onTable) {
      const own = Object.fromEntries(Object.entries(mine(settings)).filter(([key]) => key in ownOf(settings)));
      common.current = { own: { ...common.current.own, ...own }, lead: by.lead ?? common.current.lead };
    }
    setPerItemMap((prev) => {
      const changed = { ...prev };
      for (const item of onTable ? items : activeItem ? [activeItem] : []) {
        const width = item.width ?? 0;
        const height = item.height ?? 0;
        // A picture whose size is not known yet (a HEIC still being read) gets its settings once it is.
        if (!prev[item.id] && (onTable || !width || !height)) continue;
        const own: ResizeSettings = { ...settings, ...prev[item.id] };
        const its = item.id === activeItem?.id ? mine(own) : changeFor(next, own, width, height, by);
        changed[item.id] = ownOf(applyPatch(own, its, width, height));
      }
      return changed;
    });
    setNotice(null);
    setDone(false);
  }

  function handleReset() {
    edits.current += 1;
    setDone(false);
    setNotice(null);
    if (onTable) common.current = { own: {}, lead: "width" };
    const fresh = (width: number, height: number): PerItemCustomSettings => ({
      ...ownOf(DEFAULT_RESIZE_SETTINGS),
      width: String(width),
      height: String(height),
      crop: cropForRatio(width / height, cropRatioValue(DEFAULT_RESIZE_SETTINGS.cropRatio)),
      percent: 100,
    });
    const targets = (onTable ? items : activeItem ? [activeItem] : []).filter((item) => item.width && item.height);
    setPerItemMap((prev) => ({ ...prev, ...Object.fromEntries(targets.map((item) => [item.id, fresh(item.width!, item.height!)])) }));
    setSettings({
      ...DEFAULT_RESIZE_SETTINGS,
      ...(originalWidth && originalHeight ? fresh(originalWidth, originalHeight) : {}),
    });
  }

  /** A corner of the whole picture was pulled. */
  function pullSize(width: number, height: number) {
    if (settings.mode === "percent") {
      const percent = Math.round((width / Math.max(1, sourceWidth)) * 100);
      patch({ percent: Math.min(settings.neverUpscale ? 100 : 200, Math.max(10, percent)) });
      return;
    }
    let [w, h] = [width, height];
    if (settings.neverUpscale) {
      const hold = settings.linked ? Math.min(1, sourceWidth / w, sourceHeight / h) : 0;
      w = Math.round(hold ? w * hold : Math.min(w, sourceWidth));
      h = Math.round(hold ? h * hold : Math.min(h, sourceHeight));
    }
    patch({ width: String(Math.max(1, w)), height: String(Math.max(1, h)) });
  }

  function handleCropChange(crop: CropRect) {
    patch({ crop });
  }

  function handleRemoveItem(id: string) {
    if (transformedUrlsRef.current[id]) {
      URL.revokeObjectURL(transformedUrlsRef.current[id]);
      delete transformedUrlsRef.current[id];
    }
    setTransformedMap((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setPerItemMap((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    removeItem(id);
  }

  function handleClearAll() {
    Object.values(transformedUrlsRef.current).forEach((url) => {
      if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
    });
    transformedUrlsRef.current = {};
    setTransformedMap({});
    setPerItemMap({});
    common.current = { own: {}, lead: "width" };
    setTable(true);
    clearAll();
    setFailures({});
    setNotice(null);
  }

  const originalWidth = activeItem?.width ?? 0;
  const originalHeight = activeItem?.height ?? 0;
  const output = computeResizeOutput(settings, originalWidth, originalHeight);
  const { sourceWidth, sourceHeight, width: outputWidth, height: outputHeight } = output;

  const activeCrop =
    settings.crop ??
    cropForRatio(
      sourceWidth && sourceHeight ? sourceWidth / sourceHeight : 1,
      cropRatioValue(settings.cropRatio),
    );

  const cropPixelSize =
    sourceWidth && sourceHeight
      ? cropPixels(activeCrop, sourceWidth, sourceHeight)
      : { width: 0, height: 0 };

  const estimate = activeItem
    ? estimateResizeBytes({
        originalBytes: activeItem.file.size,
        sourcePixels: (sourceWidth || 1) * (sourceHeight || 1),
        outputPixels: (outputWidth || 1) * (outputHeight || 1),
        format: settings.format,
        quality: settings.quality,
      })
    : 0;

  // Room for the picture inside the crop stage: its corners lie outside it.
  const availableW = Math.max(120, stageSize.width - (stageSize.width < 520 ? 52 : 96));
  const availableH = Math.max(120, stageSize.height);

  /** All the settings one image is made with: its own, and the shared ones. */
  function settingsFor(item: (typeof items)[number], own = perItemMap[item.id]): ResizeSettings {
    const start = own ?? (item.width && item.height ? startOf(item.width, item.height) : {});
    return { ...settings, ...start };
  }

  const activeResult = activeItem ? results[activeItem.id] : null;

  // Execute Resize / Crop Action
  async function handleExecute() {
    if (items.length === 0 || busy) return;
    setBusy(true);
    setTable(true);
    setNotice(null);
    setDone(false);
    stopRef.current = false;
    setStopping(false);

    const isCrop = settings.mode === "crop";
    const processedFiles: { blob: Blob; name: string }[] = [];
    const newResults: Record<string, ResizeResult> = { ...results };
    const failed: { id: string; name: string; message: string }[] = [];
    let stopped = false;
    // One run, one set of settings: a change made meanwhile counts for the next run.
    const started = { ...perItemMapRef.current };
    const editsAtStart = edits.current;
    const throwAway = () => Object.values(newResults).forEach((result) => URL.revokeObjectURL(result.previewUrl));

    try {
      const targetItems = items;

      for (let i = 0; i < targetItems.length; i++) {
        if (stopRef.current) {
          stopped = true;
          break;
        }
        const item = targetItems[i];
        setProgress({ current: i + 1, total: targetItems.length, name: item.file.name });

        const itemSettings = settingsFor(item, started[item.id] ?? perItemMapRef.current[item.id]);

        try {
          // A result this browser cannot hold is reported before the picture is decoded.
          if (item.width && item.height) {
            const planned = computeResizeOutput(itemSettings, item.width, item.height);
            assertCanvasFits(planned.width, planned.height);
            if (itemSettings.rotation % 360 || itemSettings.flipX || itemSettings.flipY) {
              assertCanvasFits(item.width, item.height);
            }
          }
          const image = await decodeImage(item.file);
          let rendered: ReturnType<typeof renderResize>;
          try {
            rendered = renderResize(image, item.file, itemSettings);
          } finally {
            image.release();
          }
          const { canvas, format } = rendered;
          const outWidth = canvas.width;
          const outHeight = canvas.height;
          let blob: Blob;
          try {
            blob = await canvasToBlob(canvas, format, settings.quality / 100);
          } finally {
            releaseCanvas(canvas);
          }
          const name = outputFilename(item.file.name, format, `-${outWidth}x${outHeight}`);

          const old = newResults[item.id];
          if (old) URL.revokeObjectURL(old.previewUrl);
          newResults[item.id] = {
            blob,
            previewUrl: URL.createObjectURL(blob),
            name,
            bytes: blob.size,
            width: outWidth,
            height: outHeight,
            originalBytes: item.file.size,
          };
          processedFiles.push({ blob, name });
          // Each print on the table changes as soon as it is done.
          setResults({ ...newResults });
        } catch (thrown) {
          // This one image did not work out; say why and carry on with the rest.
          console.error("Resize failed:", thrown);
          const old = newResults[item.id];
          if (old) URL.revokeObjectURL(old.previewUrl);
          delete newResults[item.id];
          failed.push({ id: item.id, name: item.file.name, message: imageErrorMessage(thrown) });
        }
        await breathe();
      }
      if (gone.current) return throwAway();

      setResults(newResults);
      setFailures(Object.fromEntries(failed.map((entry) => [entry.id, entry.message])));
      const failedNote = failureSummary(failed, isCrop ? "cropped" : "resized");

      if (stopped) {
        setNoticeTone("info");
        setNotice(`Stopped. ${processedFiles.length} of ${targetItems.length} images are done; press the button again to do them all.`);
      } else if (processedFiles.length === 1) {
        const single = processedFiles[0];
        const made = Object.values(newResults).find((result) => result.blob === single.blob);
        downloadBlob(single.blob, single.name);
        setNoticeTone(failed.length ? "error" : "success");
        setNotice(
          failed.length
            ? `Exported ${single.name}. ${failedNote}`
            : `Exported ${single.name} · ${made?.width ?? 0} × ${made?.height ?? 0} px · ${formatBytes(single.blob.size)}.`,
        );
      } else if (processedFiles.length > 1) {
        const zipName = isCrop ? "frebies-cropped.zip" : "frebies-resized.zip";
        const zip = await zipFiles(processedFiles);
        if (gone.current) return throwAway();
        downloadBlob(zip, zipName);
        setNoticeTone(failed.length ? "error" : "success");
        setNotice(
          failed.length
            ? `Exported ${processedFiles.length} images in ${zipName}. ${failedNote}`
            : `Exported all ${processedFiles.length} images bundled into ${zipName}.`,
        );
      } else if (failed.length) {
        setNoticeTone("error");
        setNotice(failedNote);
      }
      setDone(!stopped && processedFiles.length > 0 && edits.current === editsAtStart);
    } catch (thrown) {
      setNoticeTone("error");
      setNotice(imageErrorMessage(thrown, "An error occurred while processing the images. Please try again."));
    } finally {
      setBusy(false);
      setProgress(null);
      setStopping(false);
    }
  }

  function stopRun() {
    stopRef.current = true;
    setStopping(true);
  }


  // Finished output for the images currently in the queue
  const readyResults = items
    .map((item) => results[item.id])
    .filter((result): result is ResizeResult => Boolean(result));
  const failedCount = items.filter((item) => !results[item.id] && failures[item.id]).length;
  const activeFailure = activeItem && !results[activeItem.id] ? failures[activeItem.id] : undefined;
  const outputReady =
    done && !busy && readyResults.length > 0 && readyResults.length + failedCount === items.length;
  const totalOutputBytes = readyResults.reduce((sum, result) => sum + result.bytes, 0);
  const firstResult = readyResults[0];

  /** Save the finished output again: the file itself, or a ZIP for a batch. */
  function downloadOutput() {
    if (readyResults.length === 0) return;
    if (readyResults.length === 1) {
      downloadBlob(readyResults[0].blob, readyResults[0].name);
      return;
    }
    void zipFiles(readyResults.map((result) => ({ blob: result.blob, name: result.name }))).then((zip) =>
      downloadBlob(zip, settings.mode === "crop" ? "frebies-cropped.zip" : "frebies-resized.zip"),
    );
  }

  const isCrop = settings.mode === "crop";
  const verb = isCrop ? "Crop" : "Resize";
  const hasOutputSize = outputWidth > 0 && outputHeight > 0;
  const actionLabel =
    items.length === 0
      ? "Resize or crop"
      : items.length > 1
        ? `${verb} ${items.length} images`
        : hasOutputSize
          ? `${verb} to ${outputWidth} × ${outputHeight}`
          : `${verb} image`;
  const actionHint =
    items.length === 0
      ? "Add an image to get started"
      : items.length > 1
        ? "Downloads as one ZIP when it finishes"
        : estimate > 0
          ? `About ${formatBytes(estimate)}`
          : "Downloads when it finishes";
  const noticeError = noticeTone === "error" ? notice : null;
  const noticeInfo = noticeTone === "info" ? notice : null;

  return (
    <StudioFrame id="resize" className="max-lg:bg-panel" label="Image resize and crop studio">
      <StudioStage flush>
        {items.length === 0 || !activeItem ? (
          <StudioDropzone
            title="Drop an image to resize or crop"
            description="Set exact pixels, scale by percent, or crop to a ratio. Add several images to do them in one go."
            buttonLabel="Choose images"
            limits="JPG, PNG, WebP, AVIF, HEIC, BMP · No file size limit"
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          />
        ) : (
          <div
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            className="flex min-h-0 flex-1 flex-col"
          >
            {onTable ? (
              <Spread
                label="Images in this batch"
                running={busy}
                progress={progress ? Math.max(0, (progress.current - 0.5) / progress.total) : undefined}
                busyLabel={progress ? `${progress.current} of ${progress.total}` : undefined}
                dragging={dragging}
                onAdd={() => openPicker()}
                onRemove={handleRemoveItem}
                onOpen={(id) => {
                  setActiveId(id);
                  setTable(false);
                }}
                pieces={items.map((item, index) => {
                  const own = settingsFor(item);
                  const plan = computeResizeOutput(own, item.width ?? 0, item.height ?? 0);
                  const made = outputReady || (busy && progress && index < progress.current - 1) ? results[item.id] : undefined;
                  const failure = made || busy ? undefined : failures[item.id];
                  return {
                    id: item.id,
                    name: item.file.name,
                    src: stripSource(item),
                    width: made?.width ?? plan.width,
                    height: made?.height ?? plan.height,
                    crop: isCrop ? own.crop : undefined,
                    turn: { rotation: own.rotation, flipX: own.flipX, flipY: own.flipY, aspect: plan.sourceWidth / Math.max(1, plan.sourceHeight) },
                    fit: settings.mode === "dimensions" && own.fit !== "fill" ? (own.fit === "stretch" ? "fill" : "contain") : "cover",
                    backdrop: settings.mode === "dimensions" && own.fit === "fit" ? backgroundValue(settings) || undefined : undefined,
                    state: made ? "done" : failure ? "failed" : busy && progress?.current === index + 1 ? "busy" : undefined,
                    figure: failure ? "Not done" : plan.width ? `${made?.width ?? plan.width} × ${made?.height ?? plan.height}` : "Reading",
                    line: made ? formatBytes(made.bytes) : item.file.name,
                    title: failure ? `${item.file.name} · ${failure}` : item.file.name,
                  };
                })}
              >
                <div className="ti-over">
                  <div className="ti-file">
                    <div className="vw-pill ti-name">
                      <p className="!px-4">
                        <span>{items.length} images</span>
                        <span>{formatBytes(items.reduce((sum, item) => sum + item.file.size, 0))}</span>
                      </p>
                    </div>
                  </div>
                </div>
              </Spread>
            ) : (
              <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
                {isCrop ? (
                  <div className="relative min-h-[max(400px,58svh)] min-w-0 flex-1 overflow-hidden lg:min-h-0">
                    <div ref={setStageEl} className="absolute inset-x-0 bottom-[84px] top-[86px] max-lg:bottom-[72px] max-lg:top-[78px]">
                      <CropCanvas
                        key={activeItem.id}
                        src={currentPreview}
                        naturalWidth={sourceWidth}
                        naturalHeight={sourceHeight}
                        crop={activeCrop}
                        ratioId={settings.cropRatio}
                        stageWidth={availableW}
                        stageHeight={availableH}
                        onChange={handleCropChange}
                      />
                    </div>
                    {dragging ? <DropOver /> : null}
                    {busy ? (
                      <span className="sr-only" role="status">
                        Cropping
                      </span>
                    ) : null}
                  </div>
                ) : (
                  <ImageViewer
                    title={activeItem.file.name}
                    topRoom={PILL_ROOM}
                    lean
                    fitTo={outputReady ? undefined : { width: sourceWidth || 1, height: sourceHeight || 1 }}
                    attach={
                      outputReady || busy || !outputWidth
                        ? undefined
                        : (box) => (
                            <SizeCorners
                              box={box}
                              width={outputWidth}
                              height={outputHeight}
                              linked={settings.mode === "percent" || settings.linked}
                              onSize={pullSize}
                            />
                          )
                    }
                    before={{
                      src: currentPreview,
                      width: sourceWidth || 1,
                      height: sourceHeight || 1,
                      label: "Original",
                      note: `${sourceWidth} × ${sourceHeight}`,
                      alt: `Original ${activeItem.file.name}`,
                    }}
                    after={
                      outputReady && activeResult
                        ? {
                            src: activeResult.previewUrl,
                            width: activeResult.width,
                            height: activeResult.height,
                            label: "Resized",
                            note: `${activeResult.width} × ${activeResult.height}`,
                            alt: `Resized ${activeItem.file.name}`,
                          }
                        : outputWidth && outputHeight
                          ? {
                              src: currentPreview,
                              width: outputWidth,
                              height: outputHeight,
                              // The big figure says it; the picture's corners stay free.
                              label: "",
                              alt: `Preview of ${activeItem.file.name}`,
                              objectFit:
                                settings.mode !== "dimensions" || settings.fit === "stretch"
                                  ? "fill"
                                  : settings.fit === "fill"
                                    ? "cover"
                                    : "contain",
                              backdrop:
                                settings.mode === "dimensions" && settings.fit === "fit"
                                  ? backgroundValue(settings) || undefined
                                  : undefined,
                            }
                          : null
                    }
                    mode={outputReady ? viewMode : "after"}
                    onModeChange={outputReady ? setViewMode : undefined}
                    busy={busy}
                    busyLabel="Resizing"
                    dragging={dragging}
                  />
                )}
                {dragging ? null : (
                  <StageFile
                    src={stripSource(activeItem)}
                    name={activeItem.file.name}
                    meta={originalWidth && originalHeight ? `${originalWidth} × ${originalHeight}` : "Reading image…"}
                    count={items.length}
                    onAll={() => setTable(true)}
                    onReplace={() => openPicker(activeItem.id)}
                    onRemove={() => handleRemoveItem(activeItem.id)}
                    onAdd={items.length === 1 ? () => openPicker() : undefined}
                    onSave={
                      items.length > 1 && outputReady && activeResult
                        ? () => downloadBlob(activeResult.blob, activeResult.name)
                        : undefined
                    }
                    saveLabel={activeResult ? `Save only ${activeResult.name}` : undefined}
                    tabs={!isCrop && outputReady && activeResult ? { mode: viewMode, onChange: setViewMode, afterLabel: "Resized" } : null}
                  >
                    {hasOutputSize && !(outputReady && !isCrop) ? (
                      <div className="ti-size">
                        <p>
                          <Roll value={outputWidth} text={String(outputWidth)} />
                          <i>×</i>
                          <Roll value={outputHeight} text={String(outputHeight)} />
                        </p>
                      </div>
                    ) : null}
                  </StageFile>
                )}
              </div>
            )}

            {!onTable && items.length > 1 ? (
              <Filmstrip
                label="Images in this batch"
                addLabel="Add more images"
                activeId={activeItem.id}
                onSelect={setActiveId}
                onRemove={handleRemoveItem}
                onAdd={() => openPicker()}
                items={items.map((item) => {
                  const made = results[item.id];
                  const failure = made ? undefined : failures[item.id];
                  return {
                    id: item.id,
                    name: made
                      ? `${item.file.name}, exported at ${made.width} by ${made.height} pixels`
                      : item.file.name,
                    src: stripSource(item),
                    turn: perItemMap[item.id],
                    done: Boolean(made),
                    badge: made ? `${made.width}×${made.height}` : failure ? "Not done" : undefined,
                    title: failure ? `${item.file.name} · ${failure}` : item.file.name,
                  };
                })}
              />
            ) : null}

            {busy ? null : (
              <div className="flex shrink-0 gap-2 px-3 pb-3 pt-1 lg:hidden [&>*]:flex-1">
                <SecondaryAction onClick={() => openPicker()} icon={<ImagePlus size={16} strokeWidth={1.9} aria-hidden />}>
                  Add images
                </SecondaryAction>
                <StartOverAction onClick={handleClearAll} />
              </div>
            )}
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,image/avif,image/heic,image/bmp,.jpg,.jpeg,.png,.webp,.avif,.heic,.bmp"
          multiple
          tabIndex={-1}
          aria-label="Choose images"
          className="sr-only"
          onChange={onPick}
        />

        {/* Drives the success / error sound cues */}
        <span
          aria-hidden
          className="hidden"
          data-success={noticeTone === "success" ? notice : undefined}
          data-error={error ?? (noticeTone === "error" ? notice : undefined)}
        />

        {error ? <Note tone="error" className="m-3 shrink-0 max-lg:-order-1">{error}</Note> : null}
        {activeFailure && !noticeError ? (
          <Note tone="error" className="m-3 shrink-0 max-lg:-order-1">
            {activeItem?.file.name} could not be done. {activeFailure}
          </Note>
        ) : null}
        {noticeError ? <Note tone="error" className="m-3 shrink-0 max-lg:-order-1">{noticeError}</Note> : null}
        {noticeInfo ? <Note className="m-3 shrink-0 max-lg:-order-1">{noticeInfo}</Note> : null}
      </StudioStage>

      <ImageResizeSettings
        action={
          outputReady && firstResult ? (
            <>
              <DownloadAction
                label={
                  readyResults.length === 1
                    ? "Download image"
                    : `Download ${readyResults.length} images (ZIP)`
                }
                onClick={downloadOutput}
                hint={
                  <SizeMeter
                    before={readyResults.reduce((sum, result) => sum + result.originalBytes, 0)}
                    after={totalOutputBytes}
                    note={failedCount ? `${failedCount} could not be done` : undefined}
                  />
                }
              />
              <ActionRow>
                <SecondaryAction onClick={() => setDone(false)} icon={<Pencil size={15} strokeWidth={1.9} aria-hidden />}>
                  Keep editing
                </SecondaryAction>
                {/* On phones this key sits under the picture already. */}
                <span className="max-lg:hidden [&>button]:w-full">
                  <StartOverAction onClick={handleClearAll} />
                </span>
              </ActionRow>
            </>
          ) : (
            <>
            <PrimaryAction
              label={actionLabel}
              busyLabel={
                progress && progress.total > 1
                  ? `Image ${progress.current} of ${progress.total}`
                  : isCrop
                    ? "Cropping…"
                    : "Resizing…"
              }
              icon={isCrop ? <Crop size={16} aria-hidden /> : <MoveDiagonal2 size={16} aria-hidden />}
              busy={busy}
              progress={
                progress && progress.total > 1 ? (progress.current - 1) / progress.total : undefined
              }
              disabled={items.length === 0}
              onClick={handleExecute}
              hint={actionHint}
            />
            {busy && items.length > 1 ? (
              <ActionRow>
                <SecondaryAction onClick={stopRun} disabled={stopping} icon={<Square size={12} aria-hidden />}>
                  {stopping ? "Stopping…" : "Stop"}
                </SecondaryAction>
              </ActionRow>
            ) : null}
            {!busy && items.length > 1 ? (
              <div className="max-lg:hidden">
                <ActionRow>
                  <StartOverAction onClick={handleClearAll} />
                </ActionRow>
              </div>
            ) : null}
            </>
          )
        }
        everyone={onTable ? items.length : 0}
        single={items.length > 1 && !table}
        onCropSize={(size) => {
          if (sourceWidth && sourceHeight) {
            patch({ crop: cropToSize(activeCrop, size, sourceWidth, sourceHeight, cropRatioValue(settings.cropRatio)) });
          }
        }}
        settings={settings}
        onPatch={patch}
        onReset={handleReset}
        sourceWidth={sourceWidth}
        sourceHeight={sourceHeight}
        outputWidth={outputWidth}
        outputHeight={outputHeight}
        upscaling={output.upscaling}
        capped={output.capped}
        cropWidth={cropPixelSize.width}
        cropHeight={cropPixelSize.height}
      />
    </StudioFrame>
  );
}
