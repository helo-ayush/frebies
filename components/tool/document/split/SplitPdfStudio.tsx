"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Download, Scissors, X } from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  DownloadAction,
  PrimaryAction,
  QuickPick,
  ResultButton,
  SecondaryAction,
  StudioFrame,
  StudioStage,
  ToolTabs,
} from "@/components/tool/kit";
import { Outcome } from "@/components/tool/kit/Outcome";
import { RailPick, RailStepper } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { PdfLightbox, PdfReader } from "@/components/tool/viewer/PdfReader";
import { downloadBlob } from "@/lib/image/encode";
import { StageProblem, StageWait, TextRow, ToggleRow } from "../DocumentKit";
import { PdfJobCancelled, runSplit, type PdfJobRun } from "../jobs/pdf-jobs";
import { MiniSheet, PaperChoice } from "../PaperChoice";
import { DeskNote, DeskPill, DeskScroll, FilePill, JobPill, PaperDesk, PickPill } from "../PaperDesk";
import { PdfDropzone } from "../PdfDropzone";
import { PAGE_SIZES, PageGridWait, PdfPageGrid, usePdfDocument, type PageSize } from "../PdfPages";
import { everyFew, fileStem, formatBytes, pagesOf, parseRanges, rangeLabel } from "../model";
import { TOO_BIG_TO_SPLIT, isTooBig } from "../too-big";
import { usePdfQueue } from "../usePdfQueue";
import { zipBlobs } from "../zip";
import { SplitPiles } from "./SplitPiles";
import type { SplitOutput } from "./split-engine";

type SplitMode = "extract" | "every" | "parity";

/** The three ways to split, drawn: pick some, cut into parts, take turns. */
const MODES: { value: SplitMode; label: string; title: string; art: ReactNode }[] = [
  {
    value: "extract",
    label: "Pick pages",
    title: "Pick pages: keep only the ones you choose",
    art: (
      <svg viewBox="0 0 64 44">
        <MiniSheet x={0} y={14} faint />
        <MiniSheet x={44} y={14} faint />
        <MiniSheet x={21} y={4} w={22} h={30} />
      </svg>
    ),
  },
  {
    value: "every",
    label: "Every few",
    title: "Every few pages: a new file after a set number of pages",
    art: (
      <svg viewBox="0 0 64 44">
        <MiniSheet x={6} y={7} />
        <MiniSheet x={1} y={11} />
        <MiniSheet x={43} y={7} />
        <MiniSheet x={38} y={11} />
        <path d="M32 2v41" stroke="#f2552c" strokeWidth="2.6" strokeDasharray="4.5 4.6" strokeLinecap="round" />
      </svg>
    ),
  },
  {
    value: "parity",
    label: "Odd, even",
    title: "Odd and even pages: one file of each",
    art: (
      <svg viewBox="0 0 64 44">
        <MiniSheet x={0} y={2} w={15} h={21} lines={2} />
        <MiniSheet x={16.3} y={19} w={15} h={21} lines={2} />
        <MiniSheet x={32.6} y={2} w={15} h={21} lines={2} />
        <MiniSheet x={49} y={19} w={15} h={21} lines={2} />
      </svg>
    ),
  },
];

const CHUNK_PRESETS = [1, 2, 5, 10];

const VIEWS = [
  { value: "pages", label: "Pages" },
  { value: "read", label: "Read" },
] as const;

/** The cuts stay in view this long, also when the files are ready sooner. */
const CUT_MS = 720;

function safeName(value: string) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim().slice(0, 90) || "document";
}

export function SplitPdfStudio() {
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

  const [mode, setMode] = useState<SplitMode>("extract");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [ranges, setRanges] = useState("");
  const [separate, setSeparate] = useState(false);
  const [every, setEvery] = useState("1");
  const [filename, setFilename] = useState("");
  const [keepMetadata, setKeepMetadata] = useState(true);

  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState(0);
  const [outputs, setOutputs] = useState<SplitOutput[] | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [view, setView] = useState<"pages" | "read">("pages");
  const [size, setSize] = useState<PageSize>("m");
  const [readPage, setReadPage] = useState<number | null>(null);
  const [openOutput, setOpenOutput] = useState<SplitOutput | null>(null);
  const [zipping, setZipping] = useState(false);
  /** The scissors are at work on the desk. */
  const [cutting, setCutting] = useState(false);
  const cutTimer = useRef(0);
  const jobRef = useRef<PdfJobRun<void> | null>(null);
  /** One file came out: it is shown on the stage instead of a list. */
  const single = outputs?.length === 1 ? outputs[0] : null;
  const laid = cutting ? null : outputs;
  const openDoc = usePdfDocument((openOutput ?? single)?.blob ?? null);

  useEffect(
    () => () => {
      jobRef.current?.cancel();
      window.clearTimeout(cutTimer.current);
    },
    [],
  );

  // A new document starts with nothing picked, so the choice is always deliberate.
  useEffect(() => {
    jobRef.current?.cancel();
    setSelected(new Set());
    setRanges("");
    setOutputs(null);
    setRunError(null);
    setCutting(false);
    setView("pages");
  }, [activeItem?.id]);

  const selectedRef = useRef(selected);
  selectedRef.current = selected;
  const selectedPages = useMemo(() => [...selected].sort((a, b) => a - b), [selected]);
  const everyCount = Math.max(1, Number.parseInt(every, 10) || 1);
  const baseName = safeName(filename.trim() || fileStem(activeItem?.name ?? "document"));

  /** Output files as { name, pages } for the current settings. */
  const groups = useMemo(() => {
    if (pageCount === 0) return [];
    if (mode === "extract") {
      if (selectedPages.length === 0) return [];
      if (separate) {
        return selectedPages.map((page) => ({ name: `${baseName}-page-${page}.pdf`, pages: [page] }));
      }
      return [{ name: `${baseName}-pages-${rangeLabel(selectedPages).replace(/–/g, "-").replace(/[,\s…]+/g, "_")}.pdf`, pages: selectedPages }];
    }
    if (mode === "every") {
      const chunks: { name: string; pages: number[] }[] = [];
      for (let start = 1; start <= pageCount; start += everyCount) {
        const end = Math.min(pageCount, start + everyCount - 1);
        chunks.push({
          name: `${baseName}-part-${chunks.length + 1}.pdf`,
          pages: pagesOf(end - start + 1).map((offset) => start + offset - 1),
        });
      }
      return chunks;
    }
    const all = pagesOf(pageCount);
    return [
      { name: `${baseName}-odd.pdf`, pages: all.filter((page) => page % 2 === 1) },
      { name: `${baseName}-even.pdf`, pages: all.filter((page) => page % 2 === 0) },
    ].filter((group) => group.pages.length > 0);
  }, [mode, pageCount, selectedPages, separate, everyCount, baseName]);

  const groupOfPage = useMemo(() => {
    const map = new Map<number, number>();
    groups.forEach((group, index) => group.pages.forEach((page) => map.set(page, index)));
    return map;
  }, [groups]);

  function touch() {
    // A change while splitting makes that run's files stale: stop it.
    if (jobRef.current) {
      jobRef.current.cancel();
      jobRef.current = null;
      setBusy(false);
      setProgress(0);
    }
    window.clearTimeout(cutTimer.current);
    setCutting(false);
    setOutputs(null);
    setRunError(null);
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

  function applyRanges(value: string) {
    setRanges(value);
    setSelected(new Set(parseRanges(value, pageCount)));
    touch();
  }

  async function handleSplit() {
    if (!activeItem || !doc.pdf || groups.length === 0) return;
    setBusy(true);
    setProgress(0);
    setQueueError(null);
    setRunError(null);
    setView("pages");
    setCutting(true);
    window.clearTimeout(cutTimer.current);
    const began = performance.now();
    // Off the page, in a worker: each part arrives as a finished file as soon as it is written.
    const made: SplitOutput[] = [];
    const show = everyFew((value: number) => setProgress(value), 120, (value) => value >= 1);
    const job = runSplit(activeItem.file, groups, keepMetadata, (output, done, total) => {
      made.push(output);
      show(done / total);
    });
    jobRef.current = job;
    try {
      await job.result;
      if (jobRef.current !== job) return;
      setProgress(1);
      setOutputs(made);
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      cutTimer.current = window.setTimeout(() => setCutting(false), calm ? 0 : Math.max(160, CUT_MS - (performance.now() - began)));
    } catch (error) {
      if (error instanceof PdfJobCancelled) return;
      setCutting(false);
      setRunError(
        error instanceof Error && error.message ? error.message : "Something went wrong while splitting. Try again.",
      );
    } finally {
      if (jobRef.current === job) {
        jobRef.current = null;
        setBusy(false);
      }
    }
  }

  function cancelSplit() {
    jobRef.current?.cancel();
    jobRef.current = null;
    setBusy(false);
    setCutting(false);
    setProgress(0);
  }

  async function downloadAll() {
    if (!outputs) return;
    if (outputs.length === 1) {
      downloadBlob(outputs[0].blob, outputs[0].name);
      return;
    }
    // The ZIP is made of the parts themselves, so it costs no extra memory however many there are.
    setZipping(true);
    try {
      const zip = await zipBlobs(outputs.map((output) => ({ name: output.name, blob: output.blob, crc: output.crc })));
      downloadBlob(zip, `${baseName}-split.zip`);
    } catch (error) {
      setRunError(isTooBig(error) ? TOO_BIG_TO_SPLIT : "The ZIP could not be made. Download the files one by one.");
    } finally {
      setZipping(false);
    }
  }

  function reset() {
    jobRef.current?.cancel();
    jobRef.current = null;
    setBusy(false);
    clear();
    touch();
  }

  function setChunk(value: string) {
    setEvery(value.replace(/[^\d]/g, "").slice(0, 5));
    touch();
  }

  /** Which file a page goes to; the same function while nothing changed, so the pages are not drawn again. */
  const tagOf = useCallback(
    (page: number) => {
      const index = groupOfPage.get(page);
      if (index === undefined) return null;
      return { label: mode === "parity" ? (page % 2 === 1 ? "Odd" : "Even") : `File ${index + 1}`, tone: index };
    },
    [groupOfPage, mode],
  );

  const ready = Boolean(doc.pdf) && groups.length > 0;
  const actionLabel =
    mode === "extract"
      ? selectedPages.length === 0
        ? "Pick pages to extract"
        : separate
          ? `Extract ${selectedPages.length} page${selectedPages.length === 1 ? "" : "s"} as separate files`
          : `Extract ${selectedPages.length} page${selectedPages.length === 1 ? "" : "s"}`
      : `Split into ${groups.length} file${groups.length === 1 ? "" : "s"}`;
  const totalBytes = outputs?.reduce((sum, output) => sum + output.size, 0) ?? 0;
  const error = queueError ?? doc.error ?? runError;

  return (
    <StudioFrame id="split-pdf" className="max-lg:bg-panel" label="Split PDF studio">
      <StudioStage flush>
        {!activeItem ? (
          <PdfDropzone
            title="Drop a PDF to split"
            description="Take out the pages you need, or break the whole document into parts."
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
            dropLabel={dragging ? "Drop to split this one" : null}
            left={
              <FilePill
                name={laid && single ? single.name : activeItem.name}
                meta={laid && single ? undefined : pageCount ? `${pageCount} ${pageCount === 1 ? "page" : "pages"}` : formatBytes(activeItem.size)}
                onReplace={() => openPicker(activeItem.id)}
                onRemove={reset}
              />
            }
            right={
              doc.pdf && !laid && !cutting ? (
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
              ) : cutting ? (
                <JobPill share={progress}>
                  {Math.round(progress * groups.length)} of {groups.length === 1 ? "1 file" : `${groups.length} files`}
                </JobPill>
              ) : mode === "extract" && view === "pages" && doc.pdf && !laid && !cutting ? (
                <PickPill picked={selectedPages.length} total={pageCount} empty="Click the pages you want" onAll={() => setPages(pagesOf(pageCount))} onNone={() => setPages([])} />
              ) : null
            }
          >
            {laid ? (
              single ? (
                <div className="flex min-h-[72svh] flex-1 flex-col lg:min-h-0">
                  {openDoc.pdf ? (
                    <PdfReader pdf={openDoc.pdf} pageCount={openDoc.pageCount} firstPage={openDoc.firstPage} title={single.name} initialFit="page" />
                  ) : openDoc.error ? (
                    <StageProblem>This PDF is made, but it could not be shown here.</StageProblem>
                  ) : (
                    <StageWait>Opening the PDF…</StageWait>
                  )}
                </div>
              ) : (
                <DeskScroll>
                  <SplitPiles pdf={doc.pdf} outputs={laid} baseName={baseName} onRead={setOpenOutput} />
                </DeskScroll>
              )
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
                    selected={mode === "extract" ? selected : undefined}
                    onToggle={mode === "extract" && !cutting ? togglePage : undefined}
                    onRange={mode === "extract" && !cutting ? pickRange : undefined}
                    onOpen={cutting ? undefined : setReadPage}
                    cuts={mode === "every"}
                    made={cutting ? Math.round(progress * groups.length) : undefined}
                    tagOf={mode === "extract" ? undefined : tagOf}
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
        <span aria-hidden className="hidden" data-success={outputs ? `split-${outputs.length}` : undefined} data-error={error ?? undefined} />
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
        <PdfLightbox
          open={openOutput !== null}
          onClose={() => setOpenOutput(null)}
          pdf={openOutput ? openDoc.pdf : null}
          pageCount={openDoc.pageCount}
          firstPage={openDoc.firstPage}
          title={openOutput?.name ?? "PDF"}
          meta={openOutput ? `${openOutput.pages.length} ${openOutput.pages.length === 1 ? "page" : "pages"} · ${formatBytes(openOutput.size)}` : undefined}
          actions={
            openOutput ? (
              <ResultButton
                loud
                onClick={() => downloadBlob(openOutput.blob, openOutput.name)}
                icon={<Download size={16} aria-hidden />}
              >
                Download
              </ResultButton>
            ) : null
          }
        />
      </StudioStage>

      <StudioRail
        label="Split settings"
        action={
          outputs ? (
            <>
              <DownloadAction
                label={
                  zipping
                    ? "Making the ZIP…"
                    : outputs.length === 1
                      ? "Download PDF"
                      : `Download ${outputs.length} PDFs (ZIP)`
                }
                onClick={() => void downloadAll()}
                disabled={zipping}
                hint={
                  single ? (
                    <Outcome
                      value={single.pages.length}
                      figure={single.pages.length.toLocaleString("en-IN")}
                      word={`${single.pages.length === 1 ? "page" : "pages"} of ${pageCount}`}
                      line={formatBytes(totalBytes)}
                    />
                  ) : (
                    <Outcome value={outputs.length} figure={outputs.length.toLocaleString("en-IN")} word={`files from ${pageCount} pages`} line={`${formatBytes(totalBytes)} in all`} />
                  )
                }
              />
              <ActionRow>
                <SecondaryAction onClick={touch} icon={<Scissors size={13} aria-hidden />}>
                  Split again
                </SecondaryAction>
              </ActionRow>
            </>
          ) : (
            <>
              {activeItem && !busy ? (
                <QuickPick
                  label="How to split"
                  value={mode}
                  options={[
                    { value: "extract", label: "Pick pages" },
                    { value: "every", label: "Every few" },
                    { value: "parity", label: "Odd, even" },
                  ]}
                  onChange={(value: SplitMode) => {
                    setMode(value);
                    touch();
                  }}
                />
              ) : null}
              <PrimaryAction
                label={activeItem ? actionLabel : "Split PDF"}
                busyLabel="Splitting…"
                icon={<Scissors size={16} aria-hidden />}
                busy={busy}
                progress={progress}
                disabled={!ready}
                onClick={() => void handleSplit()}
                hint={activeItem ? undefined : "Add a PDF to get started"}
              />
              {busy ? (
                <ActionRow>
                  <SecondaryAction onClick={cancelSplit} icon={<X size={13} aria-hidden />}>
                    Cancel
                  </SecondaryAction>
                </ActionRow>
              ) : null}
            </>
          )
        }
      >
        <RailSection title="How to split">
          <PaperChoice
            label="How to split"
            options={MODES}
            value={mode}
            onChange={(value) => {
              setMode(value);
              touch();
            }}
          />
        </RailSection>

        {mode === "extract" && (
          <RailSection
            title="Pages"
            aside={pageCount ? `${selectedPages.length} of ${pageCount}` : undefined}
          >
            <div className="space-y-5">
              <TextRow
                label="Page ranges"
                value={ranges}
                onChange={applyRanges}
                placeholder="1-3, 5, 8-10"
                hint="Shift-click picks a run of pages"
              />
              <ToggleRow
                label="One file per page"
                checked={separate}
                onChange={(checked) => {
                  setSeparate(checked);
                  touch();
                }}
              />
            </div>
          </RailSection>
        )}

        {mode === "every" && (
          <RailSection
            title="Pages per file"
            aside={pageCount ? `${groups.length} file${groups.length === 1 ? "" : "s"}` : undefined}
          >
            <RailStepper label="Pages per file" min={1} value={every} placeholder="1" onChange={setChunk} onStep={(by) => setChunk(String(Math.max(1, Math.min(Math.max(1, pageCount || 999), everyCount + by))))} />
            <RailPick
              label="Pages per file"
              className="mt-3"
              columns={4}
              value={everyCount}
              options={CHUNK_PRESETS.map((preset) => ({ value: preset, label: preset }))}
              onChange={(preset) => setChunk(String(preset))}
            />
          </RailSection>
        )}

        <RailSection title="More options" defaultOpen={false}>
          <div className="space-y-5">
            <TextRow
              label="File name"
              value={filename}
              onChange={(value) => {
                setFilename(value);
                touch();
              }}
              placeholder={fileStem(activeItem?.name ?? "document")}
              hint={groups[0] ? `Saves as ${groups[0].name}${groups.length > 1 ? " and so on" : ""}` : undefined}
            />
            <ToggleRow
              label="Keep document details"
              checked={keepMetadata}
              onChange={(checked) => {
                setKeepMetadata(checked);
                touch();
              }}
            />
          </div>
        </RailSection>
      </StudioRail>
    </StudioFrame>
  );
}
