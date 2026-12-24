"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Download, Eye, Scissors, X } from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  DownloadAction,
  FileRow,
  Note,
  OptionCard,
  PrimaryAction,
  QuickPick,
  ResultButton,
  SecondaryAction,
  StageBar,
  StudioFrame,
  StudioStage,
  ToolIcon,
  ToolTabs,
  ToolText,
} from "@/components/tool/kit";
import { RailPick } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { PdfLightbox, PdfReader } from "@/components/tool/viewer/PdfReader";
import { downloadBlob } from "@/lib/image/encode";
import { COLUMN, DoneLine, FileBadge, FileName, StageProblem, StageWait, TextRow, ToggleRow } from "../DocumentKit";
import { PdfJobCancelled, runSplit, type PdfJobRun } from "../jobs/pdf-jobs";
import { PdfDropzone } from "../PdfDropzone";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { PAGE_SIZES, PageGridWait, PageSheet, PdfPageGrid, usePdfDocument, type PageSize } from "../PdfPages";
import { everyFew, fileStem, formatBytes, pagesOf, parseRanges, rangeLabel } from "../model";
import { TOO_BIG_TO_SPLIT, isTooBig } from "../too-big";
import { usePdfQueue } from "../usePdfQueue";
import { zipBlobs } from "../zip";
import type { SplitOutput } from "./split-engine";

type SplitMode = "extract" | "every" | "parity";

const MODES: { id: SplitMode; title: string; detail: string }[] = [
  { id: "extract", title: "Extract pages", detail: "Keep only the pages you pick" },
  { id: "every", title: "Split every N pages", detail: "One file per chunk of N pages" },
  { id: "parity", title: "Odd and even", detail: "One file of each" },
];

const CHUNK_PRESETS = [1, 2, 5, 10];

const VIEWS = [
  { value: "pages", label: "Pages" },
  { value: "read", label: "Read" },
] as const;

/** Five little sheets, filled the way each choice deals out the pages. */
const DEAL: Record<SplitMode, number[]> = {
  extract: [0, 1, 0, 1, 0],
  every: [1, 1, 0.45, 0.45, 0],
  parity: [1, 0.35, 1, 0.35, 1],
};

function ModeIcon({ mode }: { mode: SplitMode }) {
  return (
    <svg aria-hidden width={34} height={18} viewBox="0 0 34 18" fill="none" className="text-ink">
      {DEAL[mode].map((fill, index) => (
        <rect
          key={index}
          x={0.75 + index * 6.8}
          y={(mode === "extract" && fill) || (mode === "parity" && fill < 1) ? 1.75 : 4.75}
          width={5}
          height={11.5}
          rx={1.5}
          fill="currentColor"
          fillOpacity={fill}
          stroke="currentColor"
          strokeOpacity={fill ? 0 : 0.5}
          strokeWidth={1.2}
        />
      ))}
    </svg>
  );
}

function safeName(value: string) {
  return value.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim().slice(0, 90) || "document";
}

export function SplitPdfStudio() {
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
  const jobRef = useRef<PdfJobRun<void> | null>(null);
  /** One file came out: it is shown on the stage instead of a list. */
  const single = outputs?.length === 1 ? outputs[0] : null;
  const openDoc = usePdfDocument((openOutput ?? single)?.blob ?? null);

  useEffect(() => () => jobRef.current?.cancel(), []);

  // A new document starts with nothing picked, so the choice is always deliberate.
  useEffect(() => {
    jobRef.current?.cancel();
    setSelected(new Set());
    setRanges("");
    setOutputs(null);
    setRunError(null);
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
    setRunError(null);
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
      if (jobRef.current === job) setOutputs(made);
    } catch (error) {
      if (error instanceof PdfJobCancelled) return;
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
          <div
            className="relative flex min-h-0 flex-1 flex-col"
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <FileRow
              flush
              className="border-b border-line"
              icon={<FileBadge />}
              name={activeItem.name}
              meta={`${formatBytes(activeItem.size)}${pageCount ? ` · ${pageCount} page${pageCount === 1 ? "" : "s"}` : ""}`}
              onReplace={() => openPicker(activeItem.id)}
              onRemove={reset}
            />

            {outputs ? (
              <>
                <StageBar>
                  <DoneLine
                    title={single ? single.name : `${outputs.length} files ready`}
                    meta={single ? undefined : `from ${pageCount} pages`}
                  />
                </StageBar>
                {single ? (
                  <div className="flex min-h-[60svh] flex-1 flex-col lg:min-h-0">
                    {openDoc.pdf ? (
                      <PdfReader
                        pdf={openDoc.pdf}
                        pageCount={openDoc.pageCount}
                        firstPage={openDoc.firstPage}
                        title={single.name}
                      />
                    ) : openDoc.error ? (
                      <StageProblem>This PDF could not be shown here. Download it to open in your PDF reader.</StageProblem>
                    ) : (
                      <StageWait>Opening the PDF…</StageWait>
                    )}
                  </div>
                ) : (
                  <div className="studio-main app-desk-edge min-h-[280px] flex-1 overflow-y-auto px-3 py-3 sm:px-6 sm:py-6 lg:min-h-0">
                    <ul className={`${COLUMN} flex flex-col gap-2`}>
                      {outputs.map((output) => (
                        <li
                          key={output.name}
                          className="flex items-center gap-4 rounded-xl border border-line bg-panel py-2.5 pl-4 pr-2 transition-colors hover:border-line-strong sm:pr-3"
                        >
                          {doc.pdf ? (
                            <PageSheet pdf={doc.pdf} page={output.pages[0] ?? 1} pages={output.pages.length} />
                          ) : null}
                          <span className="min-w-0 flex-1">
                            <FileName
                              name={output.name}
                              tail={Math.max(4, Math.min(16, output.name.length - baseName.length))}
                              className="text-[14.5px] font-semibold tracking-[-0.012em]"
                            />
                            <span className="fb-num mt-1 block truncate text-[13px] text-muted">
                              {output.pages.length === 1 ? "Page" : "Pages"} {rangeLabel(output.pages)} ·{" "}
                              {formatBytes(output.size)}
                            </span>
                          </span>
                          <span className="flex shrink-0 gap-0.5">
                            <ToolIcon
                              label={`Read ${output.name}`}
                              slot="viewer-open"
                              onClick={() => setOpenOutput(output)}
                              className="max-sm:h-10 max-sm:w-10"
                            >
                              <Eye size={17} strokeWidth={1.9} aria-hidden />
                            </ToolIcon>
                            <ToolIcon
                              label={`Download ${output.name}`}
                              onClick={() => downloadBlob(output.blob, output.name)}
                              className="max-sm:h-10 max-sm:w-10"
                            >
                              <Download size={17} strokeWidth={1.9} aria-hidden />
                            </ToolIcon>
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </>
            ) : doc.error ? (
              <StageProblem>{doc.error}</StageProblem>
            ) : (
              <>
                <StageBar
                  end={
                    view === "pages" ? (
                      <>
                        {mode === "extract" && pageCount > 0 ? (
                          <span className="flex gap-0.5">
                            <ToolText quiet onClick={() => setPages(pagesOf(pageCount))}>
                              Pick all
                            </ToolText>
                            <ToolText
                              quiet
                              disabled={selectedPages.length === 0}
                              onClick={() => setPages([])}
                            >
                              Clear
                            </ToolText>
                          </span>
                        ) : null}
                        <span className="max-sm:hidden">
                          <ToolTabs label="Page size" options={PAGE_SIZES} value={size} onChange={setSize} />
                        </span>
                      </>
                    ) : null
                  }
                >
                  <ToolTabs label="Stage view" options={VIEWS} value={view} onChange={setView} />
                  {pageCount > 0 ? (
                    <span className={`fb-num pl-1 text-[13px] text-muted ${mode === "extract" ? "max-sm:hidden" : ""}`}>
                      {mode === "extract"
                        ? selectedPages.length === 0
                          ? "Click pages to pick them"
                          : `${selectedPages.length} of ${pageCount} picked`
                        : `${pageCount} pages into ${groups.length} file${groups.length === 1 ? "" : "s"}`}
                    </span>
                  ) : null}
                </StageBar>

                {view === "read" && doc.pdf ? (
                  <PdfReader
                    pdf={doc.pdf}
                    pageCount={pageCount}
                    firstPage={doc.firstPage}
                    title={activeItem.name}
                    className="max-lg:min-h-[60svh]"
                  />
                ) : (
                  <div className="studio-main app-desk-edge flex min-h-[280px] flex-1 flex-col overflow-y-auto p-4 sm:p-6 lg:min-h-0">
                    {doc.pdf ? (
                      <PdfPageGrid
                        pdf={doc.pdf}
                        pageCount={pageCount}
                        size={size}
                        selected={mode === "extract" ? selected : undefined}
                        onToggle={mode === "extract" && !busy ? togglePage : undefined}
                        onRange={mode === "extract" && !busy ? pickRange : undefined}
                        onOpen={setReadPage}
                        joined={mode === "every"}
                        tagOf={
                          mode === "extract"
                            ? undefined
                            : (page) => {
                                const index = groupOfPage.get(page);
                                if (index === undefined) return null;
                                return {
                                  label: mode === "parity" ? (page % 2 === 1 ? "Odd" : "Even") : `File ${index + 1}`,
                                  tone: index,
                                };
                              }
                        }
                      />
                    ) : doc.loading ? (
                      <PageGridWait label="Reading pages…" />
                    ) : null}
                  </div>
                )}
              </>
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
        <span aria-hidden className="hidden" data-success={outputs ? `split-${outputs.length}` : undefined} data-error={error ?? undefined} />
        {error && !doc.error ? <Note tone="error" className="m-3 shrink-0">{error}</Note> : null}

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
        <PdfLightbox
          open={openOutput !== null}
          onClose={() => setOpenOutput(null)}
          pdf={openOutput ? openDoc.pdf : null}
          pageCount={openDoc.pageCount}
          firstPage={openDoc.firstPage}
          title={openOutput?.name ?? "PDF"}
          meta={openOutput ? `${openOutput.pages.length} pages · ${formatBytes(openOutput.size)}` : undefined}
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
                  single
                    ? `${single.pages.length} page${single.pages.length === 1 ? "" : "s"} · ${formatBytes(totalBytes)}`
                    : `${formatBytes(totalBytes)} in total`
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
                    { value: "extract", label: "Extract" },
                    { value: "every", label: "Every N pages" },
                    { value: "parity", label: "Odd and even" },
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
          <div className="space-y-2">
            {MODES.map((option) => (
              <OptionCard
                key={option.id}
                active={mode === option.id}
                icon={<ModeIcon mode={option.id} />}
                title={option.title}
                detail={option.detail}
                onClick={() => {
                  setMode(option.id);
                  touch();
                }}
              />
            ))}
          </div>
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
                hint="Or click pages. Shift-click picks a run."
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
            <RailPick
              label="Pages per file"
              columns={4}
              value={everyCount}
              options={CHUNK_PRESETS.map((preset) => ({ value: preset, label: preset }))}
              onChange={(preset) => {
                setEvery(String(preset));
                touch();
              }}
            />
            <div className="mt-4">
              <TextRow
                label="Custom"
                value={every}
                inputMode="numeric"
                onChange={(value) => {
                  setEvery(value.replace(/[^\d]/g, ""));
                  touch();
                }}
                placeholder="2"
              />
            </div>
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
              description="Copies the title, author and dates into each file."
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
