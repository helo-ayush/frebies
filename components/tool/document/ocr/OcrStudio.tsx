"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Check, ChevronDown, ChevronUp, Copy, FileText, RotateCcw, ScanText, Search, X } from "lucide-react";
import { RailSection } from "@/components/tool/studio/RailSection";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  DownloadAction,
  PrimaryAction,
  SecondaryAction,
  StartOverAction,
  StudioFrame,
  StudioStage,
  ToolTabs,
} from "@/components/tool/kit";
import { Outcome } from "@/components/tool/kit/Outcome";
import { PdfReader } from "@/components/tool/viewer/PdfReader";
import { downloadBlob } from "@/lib/image/encode";
import { GhostLines, SelectRow, StageProblem, StageWait, TextRow, ToggleRow } from "../DocumentKit";
import { DeskNote, DeskPill, FilePill, JobPill, PaperDesk, WORD_LINK } from "../PaperDesk";
import { PdfDropzone } from "../PdfDropzone";
import { usePdfDocument } from "../PdfPages";
import { fileStem, formatBytes, pagesOf, parseRanges } from "../model";
import { plainError } from "../too-big";
import { usePdfQueue } from "../usePdfQueue";
import { stillToFetch } from "./engine";
import { findWords } from "./find-words";
import { LANGUAGES, type OcrMode } from "./model";
import { ModePicker } from "./ModePicker";
import { MatchMarks, PageLamp, ReadMarks } from "./PageMarks";
import { pageText } from "./page-text";
import { useOcr, type OcrWork } from "./useOcr";

const many = (count: number, one: string) => `${count.toLocaleString("en-IN")} ${one}${count === 1 ? "" : "s"}`;

/** Photos and screenshots become a one-page PDF first, so everything after works the same for both. */
function useAsPdf(item: { id: string; file: File; kind: "pdf" | "image" } | null) {
  const [made, setMade] = useState<{ id: string; blob: Blob | null; error: string | null } | null>(null);
  useEffect(() => {
    if (!item || item.kind === "pdf") return;
    let cancelled = false;
    import("./searchable-pdf")
      .then(({ pictureToPdf }) => pictureToPdf(item.file))
      .then(
        (blob) => !cancelled && setMade({ id: item.id, blob, error: null }),
        (error: unknown) =>
          !cancelled &&
          setMade({ id: item.id, blob: null, error: plainError(error, "This picture could not be opened. It may be damaged.") }),
      );
    return () => {
      cancelled = true;
    };
  }, [item]);
  if (!item) return { blob: null, error: null };
  if (item.kind === "pdf") return { blob: item.file as Blob, error: null };
  return made?.id === item.id ? made : { blob: null, error: null };
}

export function OcrStudio() {
  const { activeItem, error: queueError, setError: setQueueError, dragging, inputRef, openPicker, onPick, onDragOver, onDragLeave, onDrop, clear } =
    usePdfQueue({ maxFiles: 1, allowImages: true });

  const [mode, setMode] = useState<OcrMode>("searchable");
  const [language, setLanguage] = useState(LANGUAGES[0].label);
  const [range, setRange] = useState("");
  const [flow, setFlow] = useState(true);
  const [fromPicture, setFromPicture] = useState(false);
  const reader = LANGUAGES.find((item) => item.label === language)?.reader ?? "quick";

  const asPdf = useAsPdf(activeItem);
  const doc = usePdfDocument(asPdf.blob);
  const pageCount = doc.pageCount;
  const pages = useMemo(() => {
    const picked = parseRanges(range, pageCount);
    return picked.length ? picked : pagesOf(pageCount);
  }, [range, pageCount]);
  const source = useMemo(
    () => (activeItem && asPdf.blob && doc.pdf ? { id: activeItem.id, file: asPdf.blob, pdf: doc.pdf } : null),
    [activeItem, asPdf.blob, doc.pdf],
  );
  const ocr = useOcr(source, reader, pages, mode, mode === "text" && fromPicture);
  const { results, live, work, ready, output, added, needsFile, start } = ocr;

  useEffect(() => {
    setRange("");
    setFromPicture(false);
  }, [activeItem?.id]);

  // Everything is read already: switching to the PDF (or changing the pages) only has to write it.
  useEffect(() => {
    if (!needsFile || work || ocr.error) return;
    const timer = window.setTimeout(() => void start(), 250);
    return () => window.clearTimeout(timer);
  }, [needsFile]); // eslint-disable-line react-hooks/exhaustive-deps

  /** Set when a button changes how the pages are read: the new reading starts once that is in place. */
  const [again, setAgain] = useState(false);
  useEffect(() => {
    if (!again) return;
    setAgain(false);
    void start();
  }, [again, start]);

  const [toFetch, setToFetch] = useState<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    stillToFetch(reader).then((bytes) => !cancelled && setToFetch(bytes));
    return () => {
      cancelled = true;
    };
  }, [reader, ready]);

  // ---- What came out ----
  const wanted = useMemo(() => new Map(pages.flatMap((page) => (results.has(page) ? [[page, results.get(page)!] as const] : []))), [pages, results]);
  const words = useMemo(
    () => [...wanted.values()].reduce((sum, { lines }) => sum + lines.reduce((count, line) => count + line.words.length, 0), 0),
    [wanted],
  );
  const problems = pages.filter((page) => results.get(page)?.problem);
  const readPagesList = [...wanted.values()].filter((result) => !result.hadText && result.lines.length > 0);
  const hardToRead =
    ready && readPagesList.length > 0 && readPagesList.reduce((sum, result) => sum + result.sure, 0) / readPagesList.length < 0.85;
  const hadText = pages.filter((page) => results.get(page)?.hadText);
  const done = ready && !work && (mode === "text" || Boolean(output) || added === 0);
  const already = done && mode === "searchable" && added === 0 && words > 0;

  const written = usePdfDocument(mode === "searchable" ? output : null);
  const stem = fileStem(activeItem?.name ?? "document");

  /** Just finished: everything that was read lights up once. */
  const [glow, setGlow] = useState(false);
  const worked = useRef(false);
  useEffect(() => {
    if (work) {
      worked.current = true;
      setQueueError(null);
      setGlow(false);
      return;
    }
    if (!done || !worked.current) return;
    worked.current = false;
    setGlow(true);
    const timer = window.setTimeout(() => setGlow(false), 1900);
    return () => window.clearTimeout(timer);
  }, [work, done]);

  // ---- Finding words on the finished pages ----
  const [query, setQuery] = useState("");
  const [step, setStep] = useState(0);
  const matches = useMemo(() => (done && mode === "searchable" ? findWords(wanted, query) : []), [done, mode, wanted, query]);
  const current = matches.length ? matches[((step % matches.length) + matches.length) % matches.length] : null;
  // While reading, the view follows along; afterwards it goes to the found word.
  const firstRead = pages[0] ?? 1;
  const readingPage = work?.step === "reading" ? work.page : 0;
  const pageHeight = doc.firstPage?.height ?? 0;
  const spot = useMemo(() => {
    if (readingPage) return { page: readingPage, top: pageHeight * 0.3 };
    // Back to where it began, over everything that was read.
    if (glow) return { page: firstRead, top: pageHeight * 0.3 };
    return current ? { page: current.page, top: current.line.y - current.line.size } : null;
  }, [current, readingPage, pageHeight, glow, firstRead]);
  useEffect(() => setQuery(""), [activeItem?.id]);

  /** The lamp over the pages that are read now, and the dark over those still to come. */
  const lamp = (page: number, size: { w: number; h: number }) => {
    if (!work || work.step === "writing" || !pages.includes(page)) return null;
    if (results.has(page) && !results.get(page)?.problem) return <PageLamp at={1} done />;
    const lines = live.get(page);
    const lowest = lines?.reduce((low, line) => Math.max(low, line.y), 0) ?? 0;
    return <PageLamp at={lowest / size.h} waiting={!lines && page !== work.page} />;
  };

  const marks = (page: number) => {
    if (work) {
      const lines = live.get(page) ?? (pages.includes(page) ? results.get(page)?.lines : undefined);
      return lines?.length ? <ReadMarks lines={lines} /> : null;
    }
    if (glow && !query) {
      const lines = pages.includes(page) ? results.get(page)?.lines : undefined;
      return lines?.length ? (
        <g className="ppr-wash">
          <ReadMarks lines={lines} />
        </g>
      ) : null;
    }
    if (!matches.length) return null;
    const here = matches.filter((match) => match.page === page);
    return here.length ? <MatchMarks matches={here} current={current} /> : null;
  };

  // ---- Plain text ----
  const text = useMemo(() => {
    if (mode !== "text") return "";
    return pages
      .map((page) => pageText(results.get(page)?.lines ?? live.get(page) ?? [], flow))
      .filter(Boolean)
      .join("\n\n");
  }, [mode, pages, results, live, flow]);
  const [edited, setEdited] = useState<string | null>(null);
  useEffect(() => setEdited(null), [text]);
  const shown = edited ?? text;
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef(0);
  const area = useRef<HTMLTextAreaElement | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(shown);
    } catch {
      // No clipboard permission: select it, so Ctrl C does the rest.
      area.current?.focus();
      area.current?.select();
      return;
    }
    setCopied(true);
    window.clearTimeout(copyTimer.current);
    copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
  }

  function reset() {
    ocr.stop();
    clear();
  }

  const openError = asPdf.error ?? doc.error;
  const busyLabel = work ? stepLabel(work, pages.length) : "";
  const hint =
    !work && activeItem && !ready && toFetch && toFetch > 100_000
      ? `The first time, a ${Math.ceil(toFetch / 1_000_000)} MB reader is downloaded`
      : undefined;

  const at = matches.length ? ((step % matches.length) + matches.length) % matches.length : 0;
  const find =
    done && mode === "searchable" && words > 0 ? (
      <FindBox
        query={query}
        onQuery={(value) => {
          setQuery(value);
          setStep(0);
        }}
        count={matches.length}
        at={at}
        onStep={(by) => setStep((value) => value + by)}
      />
    ) : null;

  /** What there is to say about the result, one thing at a time. */
  const remark = problems.length ? (
    <DeskNote>
      {problems.length === 1 ? `Page ${problems[0]} was left out. ` : `${problems.length} pages were left out. `}
      {results.get(problems[0])?.problem}{" "}
      <button type="button" onClick={() => void start(true)} className={WORD_LINK}>
        Try again
      </button>
    </DeskNote>
  ) : done && mode === "searchable" && words === 0 ? (
    <DeskNote>No text found on {pages.length === 1 ? "this page" : "these pages"}.</DeskNote>
  ) : already && !query ? (
    <DeskNote>This PDF already has its text, so nothing was added.</DeskNote>
  ) : hardToRead && !query ? (
    <DeskNote>Some words were hard to read. If this is not {language.replace(/ \(.*/, "")}, choose its language and read it again.</DeskNote>
  ) : null;

  return (
    <StudioFrame id="ocr" className="max-lg:bg-panel" label="OCR studio">
      <StudioStage flush>
        {!activeItem ? (
          <PdfDropzone
            title="Drop a scan"
            description="Get the same PDF with text you can search and select, or just the text to paste."
            buttonLabel="Choose a file"
            limits="PDF, JPG, PNG or WebP, any size"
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
            dropLabel={dragging ? "Drop to read this one" : null}
            left={
              <FilePill
                name={activeItem.name}
                meta={pageCount ? (activeItem.kind === "image" ? "1 picture" : many(pageCount, "page")) : formatBytes(activeItem.size)}
                onReplace={() => openPicker(activeItem.id)}
                onRemove={reset}
              />
            }
            right={
              openError ? null : (
                <>
                  <DeskPill className="lg:hidden">
                    <ToolTabs
                      label="What you get"
                      options={[
                        { value: "searchable", label: "Searchable PDF" },
                        { value: "text", label: "Plain text" },
                      ]}
                      value={mode}
                      onChange={setMode}
                    />
                  </DeskPill>
                  {find ? <div className="max-lg:hidden">{find}</div> : null}
                </>
              )
            }
            footUp={!work}
            foot={
              work ? (
                <JobPill share={work.value}>{work.step === "reading" && pages.length > 1 ? `${busyLabel} of ${pageCount}` : busyLabel}</JobPill>
              ) : queueError || ocr.error ? (
                <DeskNote tone="error" onClose={queueError ? () => setQueueError(null) : undefined}>
                  {queueError ?? ocr.error}
                </DeskNote>
              ) : remark || find ? (
                <div className="flex min-w-0 max-w-full flex-col items-center gap-2">
                  {remark}
                  {/* On a phone it floats where the thumb is, not in a third row of pills over the page. */}
                  {find ? <div className="lg:hidden">{find}</div> : null}
                </div>
              ) : null
            }
          >
            {openError ? (
              <StageProblem
                action={
                  <button type="button" onClick={() => openPicker(activeItem.id)} className="fb-btn">
                    Choose another file
                  </button>
                }
              >
                {openError}
              </StageProblem>
            ) : (
              <div className={`grid min-h-0 flex-1 ${mode === "text" ? "md:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)]" : ""}`}>
                <div className={`flex min-w-0 flex-col lg:min-h-0 ${mode === "text" ? "min-h-[52svh]" : "min-h-[72svh]"}`}>
                  {doc.pdf ? (
                    <PdfReader
                      pdf={doc.pdf}
                      pageCount={doc.pageCount}
                      firstPage={doc.firstPage}
                      title={activeItem.name}
                      initialFit="page"
                      keys={!work}
                      textFrom={done && mode === "searchable" ? (already ? doc.pdf : written.pdf) : null}
                      marks={marks}
                      over={lamp}
                      spot={spot}
                    />
                  ) : (
                    <StageWait>{activeItem.kind === "image" ? "Opening the picture…" : "Opening the PDF…"}</StageWait>
                  )}
                </div>

                {mode === "text" ? (
                  <div className={`ppr-cream flex min-w-0 flex-col px-3 pb-5 md:min-h-0 md:pl-0 md:pr-6 lg:pb-6 lg:pt-[calc(var(--ppr-top)+16px)] ${shown ? "max-md:order-first max-md:h-[56svh]" : "min-h-[260px]"}`}>
                    <div className="ppr-sheet ppr-land flex min-h-0 flex-1 flex-col overflow-hidden !bg-[#fffdf8]">
                      {shown || edited !== null ? (
                        <>
                          <textarea
                            ref={area}
                            value={shown}
                            readOnly={!done}
                            onChange={(event) => setEdited(event.target.value)}
                            aria-label="Text from the file"
                            spellCheck={false}
                            className="studio-main min-h-0 w-full flex-1 resize-none bg-transparent px-6 pb-4 pt-7 text-[15px] leading-[1.75] text-ink outline-none [tab-size:4] focus-visible:outline-none sm:px-8"
                          />
                          <div className="relative z-[1] flex min-h-[48px] shrink-0 items-center gap-1 pl-6 pr-2 text-[13.5px] text-muted sm:pl-8">
                            <p role="status" className="fb-num min-w-0 flex-1 truncate">
                              {many(shown.split(/\s+/).filter(Boolean).length, "word")}
                              {edited !== null && edited !== text ? " · edited" : ""}
                            </p>
                            {edited !== null && edited !== text ? (
                              <button type="button" onClick={() => setEdited(null)} title="Undo my edits" aria-label="Undo my edits" className="ppr-key">
                                <RotateCcw size={15} aria-hidden />
                              </button>
                            ) : null}
                          </div>
                          {hadText.length && done ? (
                            <p className="relative z-[1] shrink-0 px-6 pb-5 text-[13.5px] leading-snug text-muted sm:px-8">
                              {hadText.length === pages.length
                                ? "This text was already in the PDF."
                                : hadText.length === 1
                                  ? `Page ${hadText[0]} already had its text.`
                                  : `${hadText.length} pages already had their text.`}{" "}
                              Wrong letters?{" "}
                              <button
                                type="button"
                                onClick={() => {
                                  setFromPicture(true);
                                  setAgain(true);
                                }}
                                className={`${WORD_LINK} text-ink`}
                              >
                                Read {hadText.length > 1 && hadText.length < pages.length ? "them" : "it"} from the picture instead
                              </button>
                            </p>
                          ) : null}
                        </>
                      ) : done ? (
                        <p className="grid flex-1 place-items-center p-6 text-center text-[16px] font-medium">No text found on {pages.length === 1 ? "this page" : "these pages"}</p>
                      ) : (
                        <div className="flex flex-1 flex-col px-6 pt-7 sm:px-8">
                          <p className="sr-only">The text will appear here</p>
                          <GhostLines count={12} progress={work ? work.value : undefined} className="!gap-4" />
                        </div>
                      )}
                    </div>
                  </div>
                ) : null}
              </div>
            )}
          </PaperDesk>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp"
          tabIndex={-1}
          aria-label="Choose a PDF or picture"
          className="sr-only"
          onChange={onPick}
        />
        {queueError && !activeItem ? (
          <DeskNote over tone="error">
            {queueError}
          </DeskNote>
        ) : null}
      </StudioStage>

      <StudioRail
        label="OCR settings"
        action={
          done && words > 0 ? (
            mode === "searchable" ? (
              <>
                {already ? (
                  <PrimaryAction
                    label="Copy its text instead"
                    icon={<Copy size={18} aria-hidden />}
                    onClick={() => setMode("text")}
                    hint={<Outcome value={words} figure={words.toLocaleString("en-IN")} word={words === 1 ? "word, already searchable" : "words, already searchable"} />}
                  />
                ) : (
                  <DownloadAction
                    label="Download searchable PDF"
                    onClick={() => output && downloadBlob(output, `${stem}-searchable.pdf`)}
                    hint={
                      output ? (
                        <Outcome value={words} figure={words.toLocaleString("en-IN")} word={words === 1 ? "word to search" : "words to search"} line={formatBytes(output.size)} />
                      ) : undefined
                    }
                  />
                )}
                <ActionRow>
                  <StartOverAction onClick={reset} />
                </ActionRow>
              </>
            ) : (
              <>
                <PrimaryAction
                  tone="success"
                  label={copied ? "Copied" : "Copy the text"}
                  icon={copied ? <Check size={19} aria-hidden /> : <Copy size={18} aria-hidden />}
                  disabled={!shown}
                  onClick={() => void copy()}
                />
                <ActionRow>
                  <SecondaryAction
                    icon={<FileText size={14} aria-hidden />}
                    onClick={() => downloadBlob(new Blob([shown], { type: "text/plain;charset=utf-8" }), `${stem}.txt`)}
                  >
                    Save as .txt
                  </SecondaryAction>
                  <StartOverAction onClick={reset} />
                </ActionRow>
              </>
            )
          ) : (
            <>
              <PrimaryAction
                label={mode === "searchable" ? "Make it searchable" : "Get the text"}
                busyLabel={busyLabel}
                icon={<ScanText size={18} aria-hidden />}
                busy={Boolean(work)}
                progress={work?.value}
                disabled={!source}
                onClick={() => void start(true)}
                hint={hint}
              />
              {work ? (
                <ActionRow>
                  <SecondaryAction onClick={ocr.stop} icon={<X size={13} aria-hidden />}>
                    Cancel
                  </SecondaryAction>
                </ActionRow>
              ) : null}
            </>
          )
        }
      >
        {/* On phones the choice sits above the page once there is one. */}
        <div className={activeItem ? "max-lg:hidden" : ""}>
          <RailSection title="What you get">
            <ModePicker value={mode} onChange={setMode} />
          </RailSection>
        </div>
        <RailSection title="Pages">
          <div className="space-y-4">
            <SelectRow label="Language" options={LANGUAGES.map((item) => item.label)} value={language} onChange={setLanguage} />
            {activeItem?.kind !== "image" ? (
              <TextRow label="Pages to read" value={range} onChange={setRange} placeholder="All pages" hint="For example 1-3, 5" />
            ) : null}
            {mode === "text" ? (
              <ToggleRow
                label="Join wrapped lines"
                checked={flow}
                onChange={setFlow}
              />
            ) : null}
          </div>
        </RailSection>
      </StudioRail>
    </StudioFrame>
  );
}

function stepLabel(work: OcrWork, count: number): string {
  if (work.step === "getting") return "Getting the reader";
  if (work.step === "writing") return "Writing the PDF";
  return count > 1 ? `Reading page ${work.page}` : "Reading the page";
}

/** Finds words on the finished pages: the quickest way to see that the PDF really is searchable. */
function FindBox({
  query,
  onQuery,
  count,
  at,
  onStep,
}: {
  query: string;
  onQuery: (value: string) => void;
  count: number;
  at: number;
  onStep: (by: number) => void;
}) {
  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter") {
      event.preventDefault();
      onStep(event.shiftKey ? -1 : 1);
    } else if (event.key === "Escape" && query) {
      event.stopPropagation();
      onQuery("");
    }
  }
  return (
    <DeskPill className="!gap-0 !pl-4 focus-within:outline focus-within:outline-2 focus-within:outline-[color:var(--on-room)]">
      <Search size={16} strokeWidth={2} aria-hidden className="shrink-0 text-muted" />
      <input
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Find a word"
        aria-label="Find a word on the pages"
        className={`h-[38px] min-w-0 bg-transparent px-2.5 text-[14px] outline-none placeholder:text-faint focus-visible:outline-none ${query.trim() ? "w-[120px]" : "w-[150px]"}`}
      />
      {query.trim() ? (
        <>
          <span role="status" className="fb-num whitespace-nowrap px-1 text-[13.5px] text-muted">
            {count ? `${at + 1} of ${count}` : "None"}
          </span>
          <button type="button" aria-label="Previous match" title="Previous match" disabled={!count} onClick={() => onStep(-1)} className="ppr-key">
            <ChevronUp size={17} aria-hidden />
          </button>
          <button type="button" aria-label="Next match" title="Next match" disabled={!count} onClick={() => onStep(1)} className="ppr-key">
            <ChevronDown size={17} aria-hidden />
          </button>
        </>
      ) : null}
    </DeskPill>
  );
}
