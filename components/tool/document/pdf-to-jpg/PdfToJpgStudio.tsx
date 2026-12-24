"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Check, Download, FileText, ImageDown, Pencil, X } from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { RailSlider } from "@/components/tool/studio/RailSlider";
import { RailCards, RailEnds, RailLabel } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import {
  ActionRow,
  DownloadAction,
  FileRow,
  Note,
  PrimaryAction,
  QuickPick,
  ResultButton,
  SecondaryAction,
  Segmented,
  StageBar,
  StudioFrame,
  StudioStage,
  ToolIcon,
  ToolTabs,
  ToolText,
} from "@/components/tool/kit";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { ImageLightbox } from "@/components/tool/viewer/Lightbox";
import { PdfLightbox, PdfReader } from "@/components/tool/viewer/PdfReader";
import { downloadBlob } from "@/lib/image/encode";
import { StageProblem, StageWait, TextRow, ToggleRow } from "../DocumentKit";
import { PdfDropzone } from "../PdfDropzone";
import { PdfPageGrid, usePdfDocument, type PageSize } from "../PdfPages";
import { everyFew, fileStem, formatBytes, pagesOf, parseRanges, rangeLabel } from "../model";
import { TOO_BIG, isTooBig } from "../too-big";
import { usePdfQueue } from "../usePdfQueue";
import { zipBlobs } from "../zip";
import {
  outputPixels,
  renderPagesToImages,
  type PageFailure,
  type PageImage,
  type PageImageFormat,
} from "./render-engine";

const FORMATS: { value: PageImageFormat; label: string; title: string }[] = [
  { value: "JPG", label: "JPG", title: "Works everywhere" },
  { value: "PNG", label: "PNG", title: "Lossless, sharp text" },
  { value: "WebP", label: "WebP", title: "Smallest files" },
];

const RESOLUTIONS = [
  { value: "72", label: "Screen", detail: "72 DPI" },
  { value: "150", label: "Standard", detail: "150 DPI" },
  { value: "300", label: "Print", detail: "300 DPI" },
] as const;

const VIEWS = [
  { value: "pages", label: "Pages" },
  { value: "read", label: "Read" },
] as const;

/** A stage-bar button without an outline. */
const QUIET = "!border-transparent !bg-transparent !px-2.5 text-muted hover:!bg-hover hover:text-ink max-sm:!h-9";

const SIZES: { value: PageSize; label: string; title: string }[] = [
  { value: "s", label: "S", title: "Small pages" },
  { value: "m", label: "M", title: "Medium pages" },
  { value: "l", label: "L", title: "Large pages" },
];

const BACKGROUNDS: { value: string; label: string }[] = [
  { value: "#ffffff", label: "White" },
  { value: "#f7f1e3", label: "Cream" },
  { value: "transparent", label: "Clear" },
];

function safeName(value: string) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim().slice(0, 90) || "pages";
}

export function PdfToJpgStudio() {
  const {
    activeItem,
    error: queueError,
    dragging,
    inputRef,
    openPicker,
    onPick,
    onDragOver,
    onDragLeave,
    onDrop,
    clear,
  } = usePdfQueue({ maxFiles: 1 });

  const doc = usePdfDocument(activeItem?.file ?? null);
  const pageCount = doc.pageCount;

  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [ranges, setRanges] = useState("");
  const [format, setFormat] = useState<PageImageFormat>("JPG");
  const [quality, setQuality] = useState(90);
  const [dpi, setDpi] = useState("150");
  const [background, setBackground] = useState<string>("#ffffff");
  const [trimMargins, setTrimMargins] = useState(false);
  const [filename, setFilename] = useState("");

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [images, setImages] = useState<PageImage[] | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [view, setView] = useState<"pages" | "read">("pages");
  const [size, setSize] = useState<PageSize>("m");
  const [readPage, setReadPage] = useState<number | null>(null);
  const [shown, setShown] = useState<number | null>(null);
  const [failed, setFailed] = useState<PageFailure[]>([]);
  const [zipping, setZipping] = useState(false);
  const imagesRef = useRef<PageImage[] | null>(null);
  const runRef = useRef(0);

  function releaseImages() {
    imagesRef.current?.forEach((image) => URL.revokeObjectURL(image.url));
    imagesRef.current = null;
  }

  useEffect(() => releaseImages, []);

  // Every page is exported by default: that is the common case for this tool.
  useEffect(() => {
    runRef.current += 1;
    releaseImages();
    setImages(null);
    setRunError(null);
    setFailed([]);
    setBusy(false);
    const pages = pagesOf(pageCount);
    setSelected(new Set(pages));
    setRanges(pages.length > 0 ? `1-${pageCount}` : "");
  }, [activeItem?.id, pageCount]);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const selectedPages = useMemo(() => [...selected].sort((a, b) => a - b), [selected]);
  const lossy = format !== "PNG";
  const baseName = safeName(filename.trim() || fileStem(activeItem?.name ?? "pages"));
  const pixels = doc.firstPage
    ? outputPixels(doc.firstPage.width, doc.firstPage.height, Number(dpi))
    : null;

  function touch() {
    runRef.current += 1;
    releaseImages();
    setImages(null);
    setFailed([]);
    setRunError(null);
    setBusy(false);
  }

  function setPages(pages: number[]) {
    selectedRef.current = new Set(pages);
    setSelected(new Set(pages));
    setRanges(pages.length > 0 ? rangeLabel(pages, true).replace(/–/g, "-") : "");
    touch();
  }

  function togglePage(page: number) {
    // Read through the ref so rapid clicks never work from a stale selection.
    const next = new Set(selectedRef.current);
    if (next.has(page)) next.delete(page);
    else next.add(page);
    setPages([...next].sort((a, b) => a - b));
  }

  function pickRange(from: number, to: number) {
    const next = new Set(selectedRef.current);
    for (let page = from; page <= to; page += 1) next.add(page);
    setPages([...next].sort((a, b) => a - b));
  }

  function chooseFormat(value: PageImageFormat) {
    setFormat(value);
    if (value === "JPG" && background === "transparent") setBackground("#ffffff");
    touch();
  }

  async function handleConvert() {
    if (!doc.pdf || selectedPages.length === 0) return;
    const run = (runRef.current += 1);
    setBusy(true);
    setProgress(0);
    setRunError(null);
    setFailed([]);
    try {
      const result = await renderPagesToImages(
        doc.pdf,
        selectedPages,
        { format, quality, dpi: Number(dpi), background, trimMargins, baseName },
        everyFew(
          (done: number, total: number) => {
            if (runRef.current === run) setProgress(done / total);
          },
          120,
          (done, total) => done >= total,
        ),
        () => runRef.current !== run,
      );
      if (runRef.current !== run) {
        result.images.forEach((image) => URL.revokeObjectURL(image.url));
        return;
      }
      setFailed(result.failed);
      if (result.images.length === 0) {
        setRunError(result.failed[0]?.message ?? "No page could be drawn. Try a lower resolution.");
        return;
      }
      imagesRef.current = result.images;
      setImages(result.images);
    } catch (error) {
      if (runRef.current === run) setRunError(isTooBig(error) ? TOO_BIG : "The pages could not be drawn. Try again.");
    } finally {
      if (runRef.current === run) setBusy(false);
    }
  }

  /** Stops after the page being drawn now; nothing of the run is kept. */
  function cancelConvert() {
    runRef.current += 1;
    setBusy(false);
    setProgress(0);
  }

  async function downloadAll() {
    if (!images || images.length === 0) return;
    if (images.length === 1) {
      downloadBlob(images[0].blob, images[0].name);
      return;
    }
    // The ZIP is made of the pictures themselves, so it costs no extra memory however many there are.
    setZipping(true);
    try {
      const zip = await zipBlobs(images.map((image) => ({ blob: image.blob, name: image.name })));
      downloadBlob(zip, `${baseName}-${format.toLowerCase()}.zip`);
    } catch (error) {
      setRunError(isTooBig(error) ? TOO_BIG : "The ZIP could not be made. Save the pictures one by one.");
    } finally {
      setZipping(false);
    }
  }

  function reset() {
    touch();
    clear();
  }

  const totalBytes = images?.reduce((sum, image) => sum + image.blob.size, 0) ?? 0;
  const error = queueError ?? doc.error ?? runError;
  const count = selectedPages.length;

  return (
    <StudioFrame id="pdf-to-jpg" className="max-lg:bg-panel" label="PDF to image studio">
      <StudioStage flush>
        {!activeItem ? (
          <PdfDropzone
            title="Drop a PDF to turn into images"
            description="Every page becomes a JPG, PNG or WebP image."
            buttonLabel="Choose a PDF"
            limits="No file size limit"
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          />
        ) : (
          <div
            className="relative flex min-h-0 flex-1 flex-col"
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <FileRow
              flush
              className="border-b border-line"
              icon={<FileText size={17} aria-hidden />}
              name={activeItem.name}
              meta={`${formatBytes(activeItem.size)}${pageCount ? ` · ${pageCount} pages` : ""}`}
              onReplace={() => openPicker(activeItem.id)}
              onRemove={reset}
            />

            {images ? (
              <StageBar>
                <span className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-success-soft text-success">
                  <Check size={14} strokeWidth={2.4} aria-hidden />
                </span>
                <span className="text-[13.5px] font-medium">
                  {images.length === 1 ? "1 image ready" : `${images.length} images ready`}
                </span>
              </StageBar>
            ) : doc.error ? null : (
              <StageBar
                end={
                  view === "pages" ? (
                    <>
                      {pageCount > 0 ? (
                        <span className="flex gap-0.5">
                          <ToolText
                            className={QUIET}
                            disabled={count === pageCount}
                            onClick={() => setPages(pagesOf(pageCount))}
                          >
                            Pick all
                          </ToolText>
                          <ToolText className={QUIET} disabled={count === 0} onClick={() => setPages([])}>
                            Clear
                          </ToolText>
                        </span>
                      ) : null}
                      <span className="max-sm:hidden">
                        <ToolTabs label="Page size" options={SIZES} value={size} onChange={setSize} />
                      </span>
                    </>
                  ) : null
                }
              >
                <ToolTabs label="Stage view" options={VIEWS} value={view} onChange={setView} />
                {pageCount > 0 ? (
                  <span className="fb-num pl-1 text-[13px] text-muted">
                    {count} of {pageCount} picked
                  </span>
                ) : null}
              </StageBar>
            )}

            {images ? (
              <div className="studio-main min-h-[280px] flex-1 overflow-y-auto lg:min-h-0">
                <ul className="grid grid-cols-2 gap-x-3 gap-y-5 p-4 sm:grid-cols-3 sm:gap-x-5 sm:p-6 xl:grid-cols-4">
                  {images.map((image, index) => (
                    <li key={image.name} className="min-w-0">
                      <button
                        type="button"
                        onClick={() => setShown(index)}
                        aria-label={`Open ${image.name}`}
                        data-slot="viewer-open"
                        className="relative block aspect-[4/5] w-full rounded-lg bg-active/60 transition-colors hover:bg-active focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={image.url}
                          alt={`Page ${image.page}`}
                          loading="lazy"
                          decoding="async"
                          width={image.width}
                          height={image.height}
                          className="fb-checker absolute inset-0 m-auto h-auto max-h-[calc(100%-24px)] w-auto max-w-[calc(100%-24px)] rounded-[4px] shadow-[0_0_0_1px_rgb(0_0_0/0.1),0_2px_8px_rgb(0_0_0/0.08)] sm:max-h-[calc(100%-32px)] sm:max-w-[calc(100%-32px)]"
                        />
                      </button>
                      <div className="mt-2 flex items-center gap-1">
                        <span className="min-w-0 flex-1 pl-0.5">
                          <span className="block truncate text-[13.5px] font-medium" title={image.name}>
                            Page {image.page}
                          </span>
                          <span className="fb-num block truncate text-[12.5px] text-muted">
                            {formatBytes(image.blob.size)}
                          </span>
                        </span>
                        <ToolIcon
                          label={`Download ${image.name}`}
                          onClick={() => downloadBlob(image.blob, image.name)}
                          className="max-sm:h-10 max-sm:w-10"
                        >
                          <Download size={16} aria-hidden />
                        </ToolIcon>
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : doc.error ? (
              <StageProblem>{doc.error}</StageProblem>
            ) : view === "read" && doc.pdf ? (
              <PdfReader
                pdf={doc.pdf}
                pageCount={pageCount}
                firstPage={doc.firstPage}
                title={activeItem.name}
                className="max-lg:min-h-[60svh]"
              />
            ) : (
              <div className="studio-main flex min-h-[280px] flex-1 flex-col overflow-y-auto p-4 sm:p-6 lg:min-h-0">
                {doc.pdf ? (
                  <PdfPageGrid
                    pdf={doc.pdf}
                    pageCount={pageCount}
                    size={size}
                    selected={selected}
                    onToggle={busy ? undefined : togglePage}
                    onRange={busy ? undefined : pickRange}
                    onOpen={setReadPage}
                  />
                ) : doc.loading ? (
                  <StageWait>Reading pages…</StageWait>
                ) : null}
              </div>
            )}

            {dragging ? <DropOver label="Drop to replace" /> : null}
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          tabIndex={-1}
          aria-label="Choose a PDF"
          className="sr-only"
          onChange={onPick}
        />

        {/* Drives the finished / problem sounds */}
        <span aria-hidden className="hidden" data-success={images ? `images-${images.length}` : undefined} data-error={error ?? undefined} />
        {error && !doc.error ? <Note tone="error" className="m-3 shrink-0">{error}</Note> : null}
        {!error && images && failed.length > 0 ? (
          <Note tone="warn" className="m-3 shrink-0">
            {failed.length === 1 ? `Page ${failed[0].page} was left out. ` : `${failed.length} pages were left out (${failed
              .slice(0, 8)
              .map((item) => item.page)
              .join(", ")}${failed.length > 8 ? "…" : ""}). `}
            {failed[0].message}
          </Note>
        ) : null}

        <PdfLightbox
          open={readPage !== null && Boolean(doc.pdf)}
          onClose={() => setReadPage(null)}
          pdf={readPage !== null ? doc.pdf : null}
          pageCount={pageCount}
          firstPage={doc.firstPage}
          page={readPage ?? 1}
          title={activeItem?.name ?? "PDF"}
          meta={pageCount ? `${pageCount} pages` : undefined}
        />
        <ImageLightbox
          images={(images ?? []).map((image) => ({
            id: image.name,
            name: image.name,
            src: image.url,
            width: image.width,
            height: image.height,
            note: formatBytes(image.blob.size),
          }))}
          index={images ? shown : null}
          onIndex={setShown}
          onClose={() => setShown(null)}
          actions={(image) => {
            const source = images?.find((entry) => entry.name === image.id);
            return source ? (
              <ResultButton
                loud
                onClick={() => downloadBlob(source.blob, source.name)}
                icon={<Download size={16} aria-hidden />}
              >
                Download
              </ResultButton>
            ) : null;
          }}
        />
      </StudioStage>

      <StudioRail
        label="Image settings"
        action={
          images ? (
            <>
              <DownloadAction
                label={
                  zipping
                    ? "Making the ZIP…"
                    : images.length === 1
                      ? `Download ${format}`
                      : `Download ${images.length} images (ZIP)`
                }
                onClick={() => void downloadAll()}
                disabled={zipping}
                hint={`${images[0]?.width} × ${images[0]?.height} px · ${formatBytes(totalBytes)}`}
              />
              <ActionRow>
                <SecondaryAction onClick={touch} icon={<Pencil size={13} aria-hidden />}>
                  Change settings
                </SecondaryAction>
              </ActionRow>
            </>
          ) : (
            <>
            <QuickPick
              label="Image format"
              value={format}
              options={FORMATS.map((entry) => ({ value: entry.value, label: entry.label }))}
              onChange={chooseFormat}
            />
            <PrimaryAction
              label={
                !activeItem
                  ? `Convert to ${format}`
                  : count === 0
                    ? "Pick pages to convert"
                    : `Convert ${count} page${count === 1 ? "" : "s"} to ${format}`
              }
              busyLabel="Rendering…"
              icon={<ImageDown size={16} aria-hidden />}
              busy={busy}
              progress={progress}
              disabled={!doc.pdf || count === 0}
              onClick={() => void handleConvert()}
              hint={activeItem ? undefined : "Add a PDF to get started"}
            />
            {busy ? (
              <ActionRow>
                <SecondaryAction onClick={cancelConvert} icon={<X size={13} aria-hidden />}>
                  Cancel
                </SecondaryAction>
              </ActionRow>
            ) : null}
            </>
          )
        }
      >
        <RailSection title="Image format" aside={FORMATS.find((entry) => entry.value === format)?.title}>
          <Segmented label="Image format" options={FORMATS} value={format} onChange={chooseFormat} />
          {lossy ? (
            <div className="mt-5">
              <RailLabel value={`${quality}%`}>Quality</RailLabel>
              <RailSlider
                label="Image quality"
                value={quality}
                min={40}
                max={100}
                onValueChange={(next) => {
                  setQuality(next);
                  touch();
                }}
                className=""
              />
              <RailEnds left="Smaller file" right="More detail" />
            </div>
          ) : null}
        </RailSection>

        <RailSection title="Resolution" aside={pixels ? `${pixels.width} × ${pixels.height} px` : undefined}>
          <RailCards
            label="Resolution"
            columns={3}
            value={dpi}
            options={RESOLUTIONS.map((option) => ({
              value: option.value as string,
              label: option.label,
              note: option.detail,
            }))}
            onChange={(value) => {
              setDpi(value);
              touch();
            }}
          />
        </RailSection>

        <RailSection title="Pages" aside={pageCount ? `${count} of ${pageCount}` : undefined}>
          <TextRow
            label="Page ranges"
            value={ranges}
            onChange={(value) => {
              setRanges(value);
              setSelected(new Set(parseRanges(value, pageCount)));
              touch();
            }}
            placeholder="1-3, 5, 8-10"
            hint="Or click pages. Shift-click picks a run."
          />
        </RailSection>

        <RailSection title="More options" defaultOpen={false}>
          <div className="space-y-5">
            <TextRow
              label="File name"
              value={filename}
              onChange={(value) => {
                setFilename(value);
                touch();
              }}
              placeholder={fileStem(activeItem?.name ?? "pages")}
              hint={`Each image is numbered: ${baseName}-${"1".padStart(String(pageCount || 1).length, "0")}.${format.toLowerCase()}`}
            />
            <div>
              <RailLabel>Page background</RailLabel>
              <Segmented
                label="Page background"
                options={BACKGROUNDS.filter((option) => option.value !== "transparent" || format !== "JPG")}
                value={background}
                onChange={(value) => {
                  setBackground(value);
                  touch();
                }}
              />
            </div>
            <ToggleRow
              label="Trim empty margins"
              description="Cuts off the blank border around each page."
              checked={trimMargins}
              onChange={(checked) => {
                setTrimMargins(checked);
                touch();
              }}
            />
          </div>
        </RailSection>
      </StudioRail>
    </StudioFrame>
  );
}
