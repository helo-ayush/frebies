"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowLeftRight, FileText, Plus, Square, Trash2, X } from "lucide-react";
import { useHeldFile } from "@/components/tool/paid/useHeldFile";
import { StudioDropzone } from "@/components/tool/studio/StudioDropzone";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { useImageQueue } from "@/components/tool/studio/useImageQueue";
import { ActionRow, DownloadAction, PrimaryAction, SecondaryAction, StudioFrame, StudioStage } from "@/components/tool/kit";
import { Outcome } from "@/components/tool/kit/Outcome";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { PillTabs } from "@/components/tool/viewer/StageHead";
import "@/components/tool/document/paper.css";
import { asFileList } from "@/lib/held-file";
import { canvasToBlob, downloadBlob, formatBytes, transformCanvas } from "@/lib/image/encode";
import { assertCanvasFits, breathe, decodeImage, releaseCanvas } from "@/lib/image/decode";
import { failureSummary, imageErrorMessage, isTooBigError } from "@/lib/image/errors";
import { buildPdfFromBlobs, type PdfBlobPage } from "@/lib/image/pdf";
import { pagePixelSize, pagePoints, renderPdfPage } from "@/lib/image/pdf-page";
import { PageReader } from "./PageReader";
import { PagePile } from "./PagePile";
import { PageTable } from "./PageTable";
import { sheetAspect } from "./PageSheet";
import { PdfControls } from "./PdfControls";
import {
  DEFAULT_PDF_SETTINGS,
  backgroundValue,
  estimatePdfBytes,
  marginMeta,
  pageLabel,
  pageSizeMeta,
  pdfFilename,
  type PdfSettings,
} from "./model";
import "./to-pdf.css";

/** The pages in order, one page large, or the finished PDF. */
type View = "grid" | "single" | "pdf";

export function ImageToPdfStudio() {
  const {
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
  } = useImageQueue({
    // No limit on file size or page count: everything runs on this device.
    formatHint: "JPG, PNG or WebP",
    noun: "image",
    thumbnails: true,
  });

  // Pictures dropped on the dashboard or the home page wait for this tool.
  useHeldFile(items[0]?.file ?? null, (file, _settings, more) => acceptFiles(asFileList(file, more)));

  const [settings, setSettings] = useState<PdfSettings>(DEFAULT_PDF_SETTINGS);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeTone, setNoticeTone] = useState<"success" | "error" | "info">("success");
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [result, setResult] = useState<{ blob: Blob; name: string; bytes: number; pages: string[] } | null>(null);
  const [stopping, setStopping] = useState(false);
  const stopRef = useRef(false);
  /** The page was left: a PDF still being made is not saved any more. */
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      stopRef.current = true;
    };
  }, []);
  /** Raised by every change to the pages or the settings, so a run knows whether its PDF still matches them. */
  const edits = useRef(0);

  const [picked, setView] = useState<View>("grid");
  const view: View = picked === "pdf" && !result ? "grid" : picked;

  /** Quarter turns per page, in degrees. */
  const [turns, setTurns] = useState<Record<string, number>>({});
  /** Pages that already lie on the table. */
  const seen = useRef(new Set<string>());

  // Arrow keys leaf through the pages in the large view.
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (view !== "single" || items.length <= 1) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      // Sliders use the arrow keys themselves
      if (e.target instanceof HTMLElement && e.target.closest('[role="slider"], [role="separator"]')) return;

      if (e.key === "ArrowLeft" && activeIndex > 0) {
        e.preventDefault();
        setActiveId(items[activeIndex - 1].id);
      } else if (e.key === "ArrowRight" && activeIndex < items.length - 1) {
        e.preventDefault();
        setActiveId(items[activeIndex + 1].id);
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [view, items, activeIndex, setActiveId]);

  // A finished PDF no longer matches once pages are added, removed or reordered.
  const orderKey = items.map((item) => item.id).join("|");
  useEffect(() => {
    edits.current += 1;
    setResult(null);
  }, [orderKey]);

  const totalInput = items.reduce((sum, item) => sum + item.file.size, 0);
  const estimate = estimatePdfBytes(totalInput, items.length, settings.quality, settings.optimize);

  function patch(next: Partial<PdfSettings>) {
    edits.current += 1;
    setSettings((current) => {
      const merged = { ...current, ...next };
      if (next.pageSize === "fit") {
        merged.margin = "none";
      } else if (current.pageSize === "fit" && next.pageSize && current.margin === "none") {
        merged.margin = "medium";
      }
      return merged;
    });
    setNotice(null);
    setResult(null);
  }

  function rotatePage(id: string) {
    edits.current += 1;
    setTurns((prev) => ({ ...prev, [id]: ((prev[id] || 0) + 90) % 360 }));
    setResult(null);
  }

  function handleRemovePage(id: string) {
    setTurns(({ [id]: _gone, ...rest }) => rest);
    seen.current.delete(id);
    // In the large view the next page takes its place, or the one before the last.
    const index = items.findIndex((item) => item.id === id);
    const next = items[index + 1] ?? items[index - 1];
    removeItem(id);
    if (next && id === activeItem?.id) setActiveId(next.id);
    setResult(null);
  }

  function startOver() {
    clearAll();
    setTurns({});
    seen.current.clear();
    setNotice(null);
    setResult(null);
    setView("grid");
  }

  async function handleCreate() {
    if (items.length === 0 || busy) return;
    setBusy(true);
    setProgress({ done: 0, total: items.length });
    setNotice(null);
    setResult(null);
    const editsAtStart = edits.current;
    stopRef.current = false;
    setStopping(false);

    try {
      const marginPercent = settings.pageSize === "fit" ? 0 : marginMeta(settings.margin).percent;
      const background = backgroundValue(settings.background);
      const textColor =
        settings.background === "black" ? "rgba(255,255,255,0.6)" : "#8b8578";
      const pages: PdfBlobPage[] = [];
      const kept: string[] = [];
      const failed: { name: string; message: string }[] = [];

      for (let index = 0; index < items.length; index += 1) {
        if (stopRef.current) {
          setNoticeTone("info");
          setNotice("Stopped before the PDF was made. Press Create PDF to start again.");
          return;
        }
        const item = items[index];
        const rotation = turns[item.id] || 0;

        // One page at a time: decode, lay it out, keep only its JPEG, free the rest.
        try {
          // A page this browser cannot hold is reported before the picture is decoded.
          if (item.width && item.height && (settings.pageSize === "fit" || rotation !== 0)) {
            assertCanvasFits(item.width, item.height);
          }
          const image = await decodeImage(item.file);
          let turned: HTMLCanvasElement | null = null;
          let canvas: HTMLCanvasElement | null = null;
          try {
            // Apply per-page lossless rotation if user adjusted this page
            let pageSource: CanvasImageSource = image.source;
            let sourceW = image.width || item.width || 1;
            let sourceH = image.height || item.height || 1;

            if (rotation !== 0) {
              turned = transformCanvas(image.source, sourceW, sourceH, { rotation });
              pageSource = turned;
              if (rotation === 90 || rotation === 270) {
                const temp = sourceW;
                sourceW = sourceH;
                sourceH = temp;
              }
            }

            const points = pagePoints({
              pageSize: settings.pageSize,
              orientation: settings.orientation,
              imageWidth: sourceW,
              imageHeight: sourceH,
            });
            // "Fit image" pages keep the picture's own pixels, at any size.
            // Paper sizes are drawn at print resolution.
            const pixels =
              settings.pageSize === "fit"
                ? { width: sourceW, height: sourceH }
                : pagePixelSize(points.widthPt, points.heightPt);

            canvas = renderPdfPage(pageSource, {
              width: pixels.width,
              height: pixels.height,
              marginPercent,
              fit: settings.fit,
              background,
              pageNumber: settings.pageNumbers ? `${index + 1} / ${items.length}` : undefined,
              pageNumberPosition: settings.pageNumberPosition,
              textColor,
              grayscale: settings.grayscale,
            });
            releaseCanvas(turned);
            turned = null;
            image.release();

            const jpeg = await canvasToBlob(canvas, "jpeg", settings.quality / 100);
            pages.push({
              jpeg,
              pixelWidth: canvas.width,
              pixelHeight: canvas.height,
              widthPt: points.widthPt,
              heightPt: points.heightPt,
            });
            kept.push(item.id);
          } finally {
            releaseCanvas(turned);
            releaseCanvas(canvas);
            image.release();
          }
        } catch (thrown) {
          // This page could not be made on this device; leave it out and carry on.
          console.error("PDF page failed:", thrown);
          failed.push({
            name: item.file.name,
            message: isTooBigError(thrown)
              ? "This image is too big for this browser to handle. Try it on a computer with more memory, or pick a paper size such as A4."
              : imageErrorMessage(thrown),
          });
        }
        setProgress({ done: index + 1, total: items.length });
        await breathe();
      }

      if (gone.current) return;
      if (pages.length === 0) {
        setNoticeTone("error");
        setNotice(failureSummary(failed, "added") || "The PDF could not be built. Try another image or page size.");
        return;
      }

      const name = pdfFilename(settings.filename);
      const pdf = buildPdfFromBlobs(pages, { title: name, creator: "frebies" });
      downloadBlob(pdf, name);
      if (edits.current !== editsAtStart) {
        setNoticeTone("info");
        setNotice("Saved as it was when you pressed Create PDF. Press it again to include your changes.");
        return;
      }
      setResult({ blob: pdf, name, bytes: pdf.size, pages: kept });
      setView("pdf");
      setNoticeTone(failed.length ? "error" : "success");
      setNotice(
        `Exported ${name} · ${pages.length} page${pages.length === 1 ? "" : "s"} · ${formatBytes(
          pdf.size,
        )}.${failed.length ? ` ${failureSummary(failed, "added")}` : ""}`,
      );
    } catch (thrown) {
      setNoticeTone("error");
      setNotice(imageErrorMessage(thrown, "The PDF could not be built. Try another image or page size."));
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

  const says = error ?? (noticeTone === "success" ? null : notice);
  const pages = items.length;
  const table = pages > 0 && activeItem;
  const views: { value: View; label: string }[] = [
    { value: "grid", label: "Pages" },
    { value: "single", label: "Preview" },
    ...(result ? [{ value: "pdf" as const, label: "PDF" }] : []),
  ];
  const bound = result ? items.filter((item) => result.pages.includes(item.id)) : items;

  return (
    <StudioFrame id="to-pdf" label="Image to PDF studio">
      <StudioStage flush>
        {!table ? (
          <StudioDropzone
            title="Drop images to make a PDF"
            description="Each image becomes a page. Put them in order, then pick a paper size."
            buttonLabel="Choose images"
            limits="JPG, PNG or WebP, as many as you like."
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          />
        ) : (
          <div data-room="image" className="tp-table" onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
            {busy || view === "pdf" ? (
              <PagePile
                items={bound}
                turns={turns}
                settings={settings}
                total={busy ? pages : bound.length}
                made={busy ? (progress?.done ?? 0) : null}
                name={result?.name ?? pdfFilename(settings.filename)}
                onOpen={() => {
                  setActiveId(bound[0].id);
                  setView("single");
                }}
              />
            ) : view === "grid" ? (
              <PageTable
                items={items}
                turns={turns}
                settings={settings}
                seen={seen}
                onOpen={(id) => {
                  setActiveId(id);
                  setView("single");
                }}
                onMove={reorderItem}
                onStep={moveItem}
                onTurn={rotatePage}
                onRemove={handleRemovePage}
                onAdd={() => openPicker()}
              />
            ) : (
              <PageReader
                items={items}
                index={activeIndex}
                turns={turns}
                settings={settings}
                onSelect={setActiveId}
                onTurn={rotatePage}
                onRemove={handleRemovePage}
                onAdd={() => openPicker()}
              />
            )}

            {busy ? null : (
              <div className="vw-head is-over">
                <div className="vw-pill vw-file ppr-cream">
                  <p>
                    <span>{pages === 1 ? "1 page" : `${pages} pages`}</span>
                    <span>{formatBytes(items.reduce((sum, item) => sum + item.file.size, 0))}</span>
                  </p>
                  <button type="button" onClick={() => openPicker()} title="Add images" aria-label="Add images" className="vw-key max-sm:!hidden">
                    <Plus size={18} strokeWidth={1.8} aria-hidden />
                  </button>
                  {view === "pdf" ? null : (
                    <button
                      type="button"
                      disabled={pages < 2}
                      onClick={() => {
                        reverseItems();
                        setNotice(null);
                      }}
                      title="Reverse the order"
                      aria-label="Reverse the order"
                      className="vw-key"
                    >
                      <ArrowLeftRight size={16} strokeWidth={1.9} aria-hidden />
                    </button>
                  )}
                  <button type="button" onClick={startOver} title="Clear all" aria-label="Clear all" className="vw-key">
                    <Trash2 size={16} strokeWidth={1.9} aria-hidden />
                  </button>
                </div>
                <PillTabs label="Stage view" options={views} value={view} onChange={setView} className="vw-pill ppr-cream" />
              </div>
            )}

            {dragging ? <DropOver /> : null}
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp"
          multiple
          tabIndex={-1}
          aria-label="Choose images"
          className="sr-only"
          onChange={onPick}
        />

        {/* For anything that listens for a run ending. */}
        <span
          aria-hidden
          className="hidden"
          data-success={noticeTone === "success" ? notice : undefined}
          data-error={error ?? (noticeTone === "error" ? notice : undefined)}
        />

        {says ? (
          <div key={says} className="tp-says" data-empty={items.length ? undefined : ""} role={error || noticeTone === "error" ? "alert" : "status"}>
            <span className="min-w-0">{says}</span>
            <button
              type="button"
              aria-label="Close this message"
              onClick={() => {
                setError(null);
                setNotice(null);
              }}
            >
              <X size={17} strokeWidth={1.9} aria-hidden />
            </button>
          </div>
        ) : null}
      </StudioStage>

      <StudioRail
        label="PDF settings"
        action={
          result ? (
            <>
              <DownloadAction
                label="Download PDF"
                onClick={() => downloadBlob(result.blob, result.name)}
                hint={
                  <Outcome
                    value={result.pages.length}
                    figure={String(result.pages.length)}
                    word={result.pages.length === 1 ? "page" : "pages"}
                    line={`${formatBytes(result.bytes)} in ${result.name}`}
                  />
                }
              />
              <ActionRow>
                <SecondaryAction
                  onClick={() => {
                    setResult(null);
                    setNotice(null);
                    setView("grid");
                  }}
                >
                  Keep editing
                </SecondaryAction>
              </ActionRow>
            </>
          ) : (
            <>
              <PrimaryAction
                label="Create PDF"
                busyLabel={progress ? `Page ${Math.min(progress.done + 1, progress.total)} of ${progress.total}` : "Building the PDF"}
                icon={<FileText size={16} aria-hidden />}
                busy={busy}
                progress={progress ? progress.done / progress.total : undefined}
                disabled={!table}
                onClick={handleCreate}
                hint={
                  table
                    ? `${
                        settings.orientation === "auto" && settings.pageSize !== "fit" && pages > 1
                          ? pageSizeMeta(settings.pageSize).label
                          : pageLabel(settings, sheetAspect(activeItem, turns[activeItem.id] ?? 0, settings))
                      }, about ${formatBytes(estimate)}`
                    : "Add images to get started"
                }
              />
              {busy ? (
                <ActionRow>
                  <SecondaryAction onClick={stopRun} disabled={stopping} icon={<Square size={12} aria-hidden />}>
                    {stopping ? "Stopping…" : "Stop"}
                  </SecondaryAction>
                </ActionRow>
              ) : null}
            </>
          )
        }
      >
        <PdfControls settings={settings} onPatch={patch} pageCount={pages} />
      </StudioRail>
    </StudioFrame>
  );
}
