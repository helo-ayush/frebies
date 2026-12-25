"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, ImageDown, Pencil, X } from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { PercentRail } from "@/components/tool/compress/BigNumber";
import { RailLabel, RailPick } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import {
  ActionRow,
  DownloadAction,
  PrimaryAction,
  QuickPick,
  ResultButton,
  SecondaryAction,
  Segmented,
  StudioFrame,
  StudioStage,
  ToolTabs,
} from "@/components/tool/kit";
import { Outcome } from "@/components/tool/kit/Outcome";
import { ImageLightbox } from "@/components/tool/viewer/Lightbox";
import { PdfLightbox, PdfReader } from "@/components/tool/viewer/PdfReader";
import { downloadBlob } from "@/lib/image/encode";
import { StageProblem, TextRow, ToggleRow } from "../DocumentKit";
import { DeskNote, DeskPill, DeskScroll, FilePill, JobPill, PaperDesk, PickPill } from "../PaperDesk";
import { chance } from "../PaperPile";
import { PdfDropzone } from "../PdfDropzone";
import { CELL, PAGE_SIZES, PageGridWait, PdfPageGrid, sheetWidth, useFitGrid, usePdfDocument, type PageSize } from "../PdfPages";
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

const BACKGROUNDS: { value: string; label: string }[] = [
  { value: "#ffffff", label: "White" },
  { value: "#f7f1e3", label: "Cream" },
  { value: "transparent", label: "Clear" },
];

const plural = (count: number, one: string) => `${count.toLocaleString("en-IN")} ${one}${count === 1 ? "" : "s"}`;

function safeName(value: string) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim().slice(0, 90) || "pages";
}

/** The last page gets to turn over before the pictures are laid out. */
const TURN_MS = 820;

/** The finished pictures as photo prints on the desk, each with its own download. */
function Prints({ images, onShow }: { images: PageImage[]; onShow: (index: number) => void }) {
  const { ref, style } = useFitGrid(images.length, { foot: 54, min: 132, max: 330, rowGap: 18, across: 2, wide: 38 });
  return (
    <div ref={ref} className="my-auto w-full">
      <ul style={style ?? undefined}>
        {(style ? images : []).map((image, index) => {
          const shape = image.width / Math.max(1, image.height);
          return (
            <li key={image.name} className="min-w-0">
              <button type="button" data-light data-slot="viewer-open" onClick={() => onShow(index)} aria-label={`Open ${image.name}`} className="ppr-hit">
                <span className="ppr-slot" style={{ aspectRatio: `1 / ${CELL}` }}>
                  <span className="ppr-lean block" style={{ width: sheetWidth(shape), aspectRatio: String(shape) }}>
                    <span className="ppr-print" style={{ rotate: `${((chance(image.page) - 0.5) * 3.4).toFixed(2)}deg` }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={image.url} alt={`Page ${image.page}`} loading="lazy" decoding="async" width={image.width} height={image.height} className="fb-checker" />
                    </span>
                  </span>
                </span>
              </button>
              <div className="mt-2.5 flex h-10 items-center gap-1">
                <span className="fb-num min-w-0 flex-1 truncate text-[14px]" title={image.name}>
                  <span className="font-medium">{image.page}</span>
                  <span className="pl-2 text-[color:var(--on-room-2)]">{formatBytes(image.blob.size)}</span>
                </span>
                <button type="button" onClick={() => downloadBlob(image.blob, image.name)} aria-label={`Download ${image.name}`} title="Download this picture" className="ppr-bare -mr-1.5">
                  <Download size={17} strokeWidth={1.9} aria-hidden />
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function PdfToJpgStudio() {
  const {
    activeItem,
    error: queueError,
    setError: setQueueError,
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
  /** Pictures that exist so far: their pages have turned over. Null while no run is on the desk. */
  const [turned, setTurned] = useState<Map<number, string> | null>(null);
  const turnTimer = useRef(0);
  const imagesRef = useRef<PageImage[] | null>(null);
  const runRef = useRef(0);

  function releaseImages() {
    imagesRef.current?.forEach((image) => URL.revokeObjectURL(image.url));
    imagesRef.current = null;
  }

  useEffect(
    () => () => {
      runRef.current += 1;
      window.clearTimeout(turnTimer.current);
      releaseImages();
    },
    [],
  );

  // Every page is exported by default: that is the common case for this tool.
  useEffect(() => {
    runRef.current += 1;
    releaseImages();
    setImages(null);
    setRunError(null);
    setFailed([]);
    setBusy(false);
    window.clearTimeout(turnTimer.current);
    setTurned(null);
    setView("pages");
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
    window.clearTimeout(turnTimer.current);
    setTurned(null);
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
    setQueueError(null);
    setRunError(null);
    setFailed([]);
    setView("pages");
    window.clearTimeout(turnTimer.current);
    const ready = new Map<number, string>();
    setTurned(ready);
    try {
      const result = await renderPagesToImages(
        doc.pdf,
        selectedPages,
        { format, quality, dpi: Number(dpi), background, trimMargins, baseName },
        everyFew(
          (done: number, total: number) => {
            if (runRef.current !== run) return;
            setProgress(done / total);
            setTurned(new Map(ready));
          },
          120,
          (done, total) => done >= total,
        ),
        () => runRef.current !== run,
        (image) => ready.set(image.page, image.url),
      );
      if (runRef.current !== run) {
        result.images.forEach((image) => URL.revokeObjectURL(image.url));
        return;
      }
      setFailed(result.failed);
      if (result.images.length === 0) {
        setTurned(null);
        setRunError(result.failed[0]?.message ?? "No page could be drawn. Try a lower resolution.");
        return;
      }
      imagesRef.current = result.images;
      setImages(result.images);
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      turnTimer.current = window.setTimeout(() => setTurned(null), calm ? 0 : TURN_MS);
    } catch (error) {
      if (runRef.current !== run) return;
      setTurned(null);
      setRunError(isTooBig(error) ? TOO_BIG : "The pages could not be drawn. Try again.");
    } finally {
      if (runRef.current === run) setBusy(false);
    }
  }

  /** Stops after the page being drawn now; nothing of the run is kept. */
  function cancelConvert() {
    runRef.current += 1;
    setBusy(false);
    setTurned(null);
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
  const laid = turned ? null : images;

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
          <PaperDesk
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            dropLabel={dragging ? "Drop to use this one" : null}
            left={<FilePill name={activeItem.name} meta={pageCount ? `${pageCount} ${pageCount === 1 ? "page" : "pages"}` : formatBytes(activeItem.size)} onReplace={() => openPicker(activeItem.id)} onRemove={reset} />}
            right={
              doc.pdf && !laid && !turned ? (
                <>
                  <DeskPill>
                    <ToolTabs label="Stage view" options={VIEWS} value={view} onChange={setView} />
                  </DeskPill>
                  {view === "pages" && pageCount > 1 ? (
                    <DeskPill className="max-sm:hidden">
                      <ToolTabs label="Page size" options={PAGE_SIZES} value={size} onChange={setSize} />
                    </DeskPill>
                  ) : null}
                </>
              ) : null
            }
            foot={
              error && !doc.error ? (
                <DeskNote
                  tone="error"
                  onClose={() => {
                    setQueueError(null);
                    setRunError(null);
                  }}
                >
                  {error}
                </DeskNote>
              ) : laid && failed.length > 0 ? (
                <DeskNote>
                  {failed.length === 1 ? `Page ${failed[0].page} was left out. ` : `${failed.length} pages were left out (${failed
                    .slice(0, 8)
                    .map((item) => item.page)
                    .join(", ")}${failed.length > 8 ? "…" : ""}). `}
                  {failed[0].message}
                </DeskNote>
              ) : turned ? (
                <JobPill share={progress}>
                  {turned.size} of {plural(count, "page")}
                </JobPill>
              ) : view === "pages" && doc.pdf && pageCount > 1 && !laid ? (
                <PickPill picked={count} total={pageCount} empty="Click the pages you want" onAll={() => setPages(pagesOf(pageCount))} onNone={() => setPages([])} />
              ) : null
            }
          >
            {laid ? (
              <DeskScroll>
                <Prints images={laid} onShow={setShown} />
              </DeskScroll>
            ) : doc.error ? (
              <StageProblem
                action={
                  <button type="button" onClick={() => openPicker(activeItem.id)} className="fb-btn">
                    Choose another PDF
                  </button>
                }
              >
                {doc.error}
              </StageProblem>
            ) : view === "read" && doc.pdf ? (
              <PdfReader pdf={doc.pdf} pageCount={pageCount} firstPage={doc.firstPage} title={activeItem.name} className="max-lg:min-h-[72svh]" />
            ) : (
              <DeskScroll>
                {doc.pdf ? (
                  <PdfPageGrid
                    pdf={doc.pdf}
                    pageCount={pageCount}
                    size={size}
                    selected={selected}
                    onToggle={turned ? undefined : togglePage}
                    onRange={turned ? undefined : pickRange}
                    onOpen={turned ? undefined : setReadPage}
                    made={turned ? turned.size : undefined}
                    pictureOf={turned ? (page) => turned.get(page) : undefined}
                  />
                ) : doc.loading ? (
                  <PageGridWait label="Reading pages…" />
                ) : null}
              </DeskScroll>
            )}
          </PaperDesk>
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
        {error && !activeItem ? (
          <DeskNote over tone="error">
            {error}
          </DeskNote>
        ) : null}

        <PdfLightbox
          open={readPage !== null && Boolean(doc.pdf)}
          onClose={() => setReadPage(null)}
          pdf={readPage !== null ? doc.pdf : null}
          pageCount={pageCount}
          firstPage={doc.firstPage}
          page={readPage ?? 1}
          title={activeItem?.name ?? "PDF"}
          meta={pageCount ? `${pageCount} ${pageCount === 1 ? "page" : "pages"}` : undefined}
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
                      : `Download ${images.length} pictures (ZIP)`
                }
                onClick={() => void downloadAll()}
                disabled={zipping}
                hint={
                  <Outcome
                    value={images.length}
                    figure={images.length.toLocaleString("en-IN")}
                    word={`${format} ${images.length === 1 ? "picture" : "pictures"}`}
                    line={`${images[0]?.width} × ${images[0]?.height} px · ${formatBytes(totalBytes)}${images.length > 1 ? " in all" : ""}`}
                  />
                }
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
              busyLabel="Drawing pages…"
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
              <PercentRail
                label="Image quality"
                aside="quality"
                value={quality}
                min={40}
                max={100}
                marks={[40, 60, 80, 90, 100]}
                onChange={(next) => {
                  setQuality(next);
                  touch();
                }}
              />
            </div>
          ) : null}
        </RailSection>

        <RailSection title="Resolution" aside={`${dpi} DPI`}>
          {pixels ? (
            <p className="app-count fb-num pointer-events-none mb-3 whitespace-nowrap">
              {pixels.width} × {pixels.height}
              <span className="pl-1.5 text-[14px] tracking-normal text-muted">px</span>
            </p>
          ) : null}
          <RailPick
            label="Resolution"
            columns={3}
            value={dpi}
            options={RESOLUTIONS.map((option) => ({ value: option.value as string, label: option.label, title: option.detail }))}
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
            hint="Shift-click picks a run of pages"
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
              hint={`${baseName}-${"1".padStart(String(pageCount || 1).length, "0")}.${format.toLowerCase()}`}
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
