"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Crop, Download, ImagePlus, MoveDiagonal2, Pencil, Plus, Square } from "lucide-react";
import { StudioDropzone } from "@/components/tool/studio/StudioDropzone";
import { SizeMeter } from "@/components/tool/compress/SizeMeter";
import { stripSource, useImageQueue } from "@/components/tool/studio/useImageQueue";
import {
  ActionRow,
  DownloadAction,
  FileRow,
  Note,
  PrimaryAction,
  SecondaryAction,
  StartOverAction,
  StudioFrame,
  StudioStage,
  ToolIcon,
  ToolText,
} from "@/components/tool/kit";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { FileThumb, Filmstrip } from "@/components/tool/viewer/Filmstrip";
import { ImageViewer, ViewTabs, type ViewMode } from "@/components/tool/viewer/ImageViewer";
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
import { CropCanvas } from "./CropCanvas";
import { ImageResizeSettings } from "./ImageResizeSettings";
import { renderResize } from "./render";
import {
  DEFAULT_RESIZE_SETTINGS,
  backgroundValue,
  computeResizeOutput,
  cropForRatio,
  cropRatioValue,
  cropPixels,
  estimateResizeBytes,
  reshapeCrop,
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
  } = useImageQueue({
    // No limit on file size or count: everything runs on this device.
    formatHint: "JPG, PNG, WebP, AVIF, HEIC or BMP",
    noun: "image",
    thumbnails: true,
  });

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

  const [settings, setSettings] = useState<ResizeSettings>(DEFAULT_RESIZE_SETTINGS);
  const [viewMode, setViewMode] = useState<ViewMode>("after");
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"success" | "error" | "info">("success");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ current: number; total: number; name?: string } | null>(null);
  const [results, setResults] = useState<Record<string, ResizeResult>>({});
  /** Images the last run could not do on this device, with the reason. */
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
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
    return () => {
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

  // Synchronize per-item settings when active item changes or dimensions load
  useEffect(() => {
    if (!activeItem) return;
    const itemId = activeItem.id;
    const itemW = activeItem.width;
    const itemH = activeItem.height;

    const existing = perItemMapRef.current[itemId];
    if (existing) {
      setSettings((current) => ({
        ...current,
        ...existing,
      }));
      return;
    }

    if (itemW && itemH) {
      const defaultCrop = cropForRatio(itemW / itemH, cropRatioValue(settings.cropRatio || "free"));
      const initialItemState: PerItemCustomSettings = {
        crop: defaultCrop,
        cropRatio: settings.cropRatio || "free",
        width: String(itemW),
        height: String(itemH),
        linked: true,
        percent: 100,
        rotation: 0,
        flipX: false,
        flipY: false,
      };

      setPerItemMap((prev) => ({
        ...prev,
        [itemId]: initialItemState,
      }));

      setSettings((current) => ({
        ...current,
        ...initialItemState,
      }));
    }
  }, [activeItem?.id, activeItem?.width, activeItem?.height]);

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

  function patch(next: Partial<ResizeSettings>) {
    setSettings((current) => {
      const merged = { ...current, ...next };
      const currentRotated = (current.rotation === 90 || current.rotation === 270);
      const nextRotated = (merged.rotation === 90 || merged.rotation === 270);

      // Swap width & height if rotation changed between horizontal and vertical
      if (next.rotation !== undefined && nextRotated !== currentRotated) {
        if (current.width && current.height) {
          merged.width = current.height;
          merged.height = current.width;
        }
      }

      const curSourceW = nextRotated ? originalHeight : originalWidth;
      const curSourceH = nextRotated ? originalWidth : originalHeight;
      const aspect = curSourceW && curSourceH ? curSourceW / curSourceH : 0;
      if (aspect) {
        const ratio = cropRatioValue(merged.cropRatio);
        // If rotation or ratio changed, re-shape crop for the new orientation
        if (
          (next.rotation !== undefined && next.rotation !== current.rotation) ||
          (next.cropRatio && next.cropRatio !== current.cropRatio)
        ) {
          merged.crop = ratio
            ? reshapeCrop(current.crop ?? cropForRatio(aspect, ratio), ratio, aspect)
            : current.crop ?? cropForRatio(aspect, null);
        }
        if (merged.mode === "crop" && !merged.crop) {
          merged.crop = cropForRatio(aspect, ratio);
        }
      }

      if (activeItem) {
        setPerItemMap((prev) => ({
          ...prev,
          [activeItem.id]: {
            ...prev[activeItem.id],
            crop: merged.crop,
            cropRatio: merged.cropRatio,
            width: merged.width,
            height: merged.height,
            linked: merged.linked,
            percent: merged.percent,
            rotation: merged.rotation,
            flipX: merged.flipX,
            flipY: merged.flipY,
          },
        }));
      }

      return merged;
    });
    setNotice(null);
    setDone(false);
  }

  function handleReset() {
    setDone(false);
    if (!originalWidth || !originalHeight) {
      setSettings(DEFAULT_RESIZE_SETTINGS);
      return;
    }
    const freshItemState: PerItemCustomSettings = {
      width: String(originalWidth),
      height: String(originalHeight),
      crop: cropForRatio(originalWidth / originalHeight, cropRatioValue(DEFAULT_RESIZE_SETTINGS.cropRatio)),
      cropRatio: DEFAULT_RESIZE_SETTINGS.cropRatio,
      linked: true,
      percent: 100,
      rotation: 0,
      flipX: false,
      flipY: false,
    };
    if (activeItem) {
      setPerItemMap((prev) => ({
        ...prev,
        [activeItem.id]: freshItemState,
      }));
    }
    setSettings((current) => ({
      ...current,
      ...DEFAULT_RESIZE_SETTINGS,
      ...freshItemState,
    }));
    setNotice(null);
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

  // Room for the picture inside the crop stage
  const availableW = Math.max(120, stageSize.width - 56);
  const availableH = Math.max(120, stageSize.height - 56);

  const activeResult = activeItem ? results[activeItem.id] : null;

  // Execute Resize / Crop Action
  async function handleExecute() {
    if (items.length === 0 || busy) return;
    setBusy(true);
    setNotice(null);
    setDone(false);
    stopRef.current = false;
    setStopping(false);

    const isBatch = items.length > 1;
    const isCrop = settings.mode === "crop";
    const processedFiles: { blob: Blob; name: string }[] = [];
    const newResults: Record<string, ResizeResult> = { ...results };
    const failed: { id: string; name: string; message: string }[] = [];
    let stopped = false;

    try {
      const targetItems = items;

      for (let i = 0; i < targetItems.length; i++) {
        if (stopRef.current) {
          stopped = true;
          break;
        }
        const item = targetItems[i];
        setProgress({ current: i + 1, total: targetItems.length, name: item.file.name });

        // Merge tool-wide settings with per-item customization
        const itemSaved = perItemMapRef.current[item.id] || {};
        let itemSettings: ResizeSettings = {
          ...settings,
          ...itemSaved,
          mode: settings.mode,
          format: settings.format,
          quality: settings.quality,
          fit: settings.fit,
          background: settings.background,
          customBackground: settings.customBackground,
          sharpen: settings.sharpen,
          grayscale: settings.grayscale,
          neverUpscale: settings.neverUpscale,
          removeMetadata: settings.removeMetadata,
        };

        // For batch dimensions mode, maintain proportional scaling per image if aspect ratio locked
        if (isBatch && settings.mode === "dimensions" && settings.linked && item.width && item.height) {
          const targetW = Number(settings.width) || item.width;
          const ratio = item.height / item.width;
          itemSettings.width = String(targetW);
          itemSettings.height = String(Math.max(1, Math.round(targetW * ratio)));
        }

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
        downloadBlob(await zipFiles(processedFiles), zipName);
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
      setDone(!stopped && processedFiles.length > 0);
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
            <FileRow
              flush
              className={`border-b border-line ${
                items.length === 1 && (isCrop || !outputReady) ? "max-lg:[&_.fb-filerow-extras]:hidden" : ""
              }`}
              icon={<FileThumb src={stripSource(activeItem)} />}
              name={activeItem.file.name}
              meta={
                originalWidth && originalHeight ? (
                  <span className="fb-num">
                    {originalWidth === outputWidth && originalHeight === outputHeight ? null : (
                      <>
                        <span className="sr-only">Original size </span>
                        {originalWidth} × {originalHeight} →{" "}
                      </>
                    )}
                    <span className="sr-only">Output size </span>
                    {outputWidth} × {outputHeight} px
                  </span>
                ) : (
                  "Reading image…"
                )
              }
              onReplace={() => openPicker(activeItem.id)}
              onRemove={() => handleRemoveItem(activeItem.id)}
            >
              {!isCrop && outputReady && activeResult ? (
                <ViewTabs mode={viewMode} onChange={setViewMode} afterLabel="Resized" />
              ) : null}
              {items.length === 1 ? (
                <ToolText className="max-lg:hidden" onClick={() => openPicker()} icon={<Plus size={16} strokeWidth={1.9} aria-hidden />}>
                  Add more
                </ToolText>
              ) : outputReady && activeResult ? (
                <ToolIcon
                  label={`Save only ${activeResult.name}`}
                  onClick={() => downloadBlob(activeResult.blob, activeResult.name)}
                >
                  <Download size={16} aria-hidden />
                </ToolIcon>
              ) : (
                <ToolText quiet onClick={handleClearAll}>Clear all</ToolText>
              )}
            </FileRow>

            {isCrop ? (
              <div ref={setStageEl} className="app-desk relative min-h-[max(320px,50svh)] min-w-0 flex-1 overflow-hidden lg:min-h-0">
                <div className="absolute inset-0">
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
              </div>
            ) : (
              <ImageViewer
                title={activeItem.file.name}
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
                        note: `${activeResult.width} × ${activeResult.height} · ${formatBytes(activeResult.bytes)}`,
                        alt: `Resized ${activeItem.file.name}`,
                      }
                    : outputWidth && outputHeight
                      ? {
                          src: currentPreview,
                          width: outputWidth,
                          height: outputHeight,
                          label: "New size",
                          note: `${outputWidth} × ${outputHeight}`,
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
                busyLabel={progress && progress.total > 1 ? `${progress.current} of ${progress.total}` : "Resizing"}
                progress={progress && progress.total > 1 ? (progress.current - 0.5) / progress.total : undefined}
                dragging={dragging}
              />
            )}

            {items.length > 1 ? (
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
                    src: transformedMap[item.id] || stripSource(item),
                    done: Boolean(made),
                    badge: made ? `${made.width}×${made.height}` : failure ? "Not done" : undefined,
                    title: failure ? `${item.file.name} · ${failure}` : item.file.name,
                  };
                })}
              />
            ) : (
              <div className="app-desk-edge flex shrink-0 gap-2 px-3 pb-3 lg:hidden [&>*]:flex-1">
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
                {readyResults.length > 1 ? <StartOverAction onClick={handleClearAll} /> : null}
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
            </>
          )
        }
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
