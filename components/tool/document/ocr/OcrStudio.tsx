"use client";

import { useCallback, useEffect, useState, useRef } from "react";
import { ArrowRight, Check, Copy, RotateCcw, ScanText, TriangleAlert, X } from "lucide-react";
import { RailSection } from "@/components/tool/studio/RailSection";
import { StudioRail } from "@/components/tool/studio/StudioRail";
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
import { FileBadge, GhostLines, SelectRow, StageProblem, StageWait, TextRow, ToggleRow } from "../DocumentKit";
import { PdfDropzone } from "../PdfDropzone";
import { usePdfDocument } from "../PdfPages";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { ImageViewer } from "@/components/tool/viewer/ImageViewer";
import { PdfReader } from "@/components/tool/viewer/PdfReader";
import { formatBytes } from "../model";
import { usePdfQueue } from "../usePdfQueue";
import { useOcrEngine, formatOcrOutput } from "./useOcrEngine";
import {
  DEFAULT_OCR_SETTINGS,
  OCR_LANGUAGES,
  OCR_MODEL_SIZE_MB,
  OCR_OUTPUT_OPTIONS,
  type OcrSettings,
} from "./model";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function downloadText(text: string, filename: string) {
  const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 500);
}

/** What the reader is doing now, with how far it is: the lines of the page fill in as it goes. */
function Working({ title, detail, progress = 0 }: { title: string; detail?: string; progress?: number }) {
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden p-5 sm:p-6">
      <p className="text-[15px] font-semibold">{title}</p>
      {detail ? <p className="mt-1.5 max-w-[340px] text-[13.5px] leading-relaxed text-muted">{detail}</p> : null}
      <GhostLines count={12} progress={progress} className="mt-6" />
    </div>
  );
}

/** A scanned page on the left, its text on the right. */
function ScanToText() {
  return (
    <span aria-hidden className="flex items-center gap-3 text-faint">
      <span className="grid h-[78px] w-[62px] place-items-center rounded-lg bg-hover text-ink">
        <ScanText size={24} strokeWidth={1.8} />
      </span>
      <ArrowRight size={16} strokeWidth={1.9} />
      <span className="block h-[78px] w-[62px] rounded-lg border border-line-strong bg-raised p-2.5">
        <GhostLines count={4} />
      </span>
    </span>
  );
}

// ---------------------------------------------------------------------------
// Studio
// ---------------------------------------------------------------------------

export function OcrStudio() {
  // ---- file queue ----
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
  } = usePdfQueue({ maxFiles: 1, allowImages: true });

  // ---- settings ----
  const [settings, setSettings] = useState<OcrSettings>(DEFAULT_OCR_SETTINGS);
  function patch(next: Partial<OcrSettings>) {
    setSettings((s) => ({ ...s, ...next }));
  }

  // ---- OCR engine ----
  const { status, run, reset, checkCached } = useOcrEngine();
  const [cached, setCached] = useState<boolean | null>(null);

  useEffect(() => {
    checkCached().then(setCached);
  }, [checkCached]);

  // ---- image sizing (for ImageViewer) ----
  const isImage    = activeItem?.kind === "image";
  const doc        = usePdfDocument(activeItem && !isImage ? activeItem.file : null);
  const pageCount  = doc.pageCount || activeItem?.pages || 0;
  const [imageSize, setImageSize] = useState<{ width: number; height: number } | null>(null);

  useEffect(() => {
    setImageSize(null);
    if (!activeItem || !isImage) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      if (!cancelled) setImageSize({ width: img.naturalWidth || 1, height: img.naturalHeight || 1 });
    };
    img.src = activeItem.url;
    return () => { cancelled = true; };
  }, [activeItem, isImage]);

  // ---- copy & edit state ----
  const [copied, setCopied] = useState(false);
  const [editedText, setEditedText] = useState("");
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();

  const formattedText =
    status.phase === "done" ? formatOcrOutput(status.lines, settings.output) : "";

  useEffect(() => {
    if (status.phase === "done") {
      setCached(true);
      setEditedText(formattedText);
    } else {
      setEditedText("");
    }
  }, [status.phase, formattedText]);

  const isEdited = status.phase === "done" && editedText !== formattedText;

  function handleCopy() {
    if (status.phase !== "done" || !editedText) return;
    navigator.clipboard.writeText(editedText).then(() => {
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    });
  }

  function handleDownload() {
    if (status.phase !== "done" || !editedText) return;
    const ext  = settings.output === "markdown" ? "md" : "txt";
    const base = activeItem?.name.replace(/\.[^.]+$/, "") ?? "ocr-output";
    downloadText(editedText, `${base}.${ext}`);
  }

  function handleRun() {
    if (!activeItem) return;
    if (!isImage && !doc.pdf) return;
    run(activeItem.file, settings, isImage ? null : doc.pdf);
  }

  function handleStartOver() {
    clear();
    reset();
  }

  // ---- derived UI ----
  const sizeLabel = isImage ? "1 image" : `${pageCount} page${pageCount === 1 ? "" : "s"}`;
  const isRunning = status.phase === "downloading" || status.phase === "loading" || status.phase === "running";
  const isDone    = status.phase === "done";
  const isError   = status.phase === "error";

  const runProgress =
    status.phase === "downloading" ? status.progress * 0.5
    : status.phase === "loading"   ? 0.5
    : status.phase === "running"   ? 0.5 + status.progress * 0.5
    : undefined;

  const runLabel = status.phase === "running" ? "Reading the text…" : "Getting ready…";

  const outputLabel = OCR_OUTPUT_OPTIONS.find((o) => o.value === settings.output)?.label ?? "Layout preserved";

  return (
    <StudioFrame id="ocr" className="max-lg:bg-panel" label="OCR studio">
      <StudioStage flush>
        <span aria-hidden className="hidden" data-error={queueError} />

        {/* ---- Dropzone (no file) ---- */}
        {!activeItem ? (
          <PdfDropzone
            title="Drop a scan to read"
            description="A scanned PDF, photo or screenshot becomes text you can copy and edit."
            buttonLabel="Choose a file"
            limits="PDF, JPG, PNG or WebP, any size"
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
            {/* File row */}
            <FileRow
              flush
              className="border-b border-line"
              icon={<FileBadge />}
              name={activeItem.name}
              meta={`${formatBytes(activeItem.size)} · ${sizeLabel}`}
              onReplace={() => openPicker(activeItem.id)}
              onRemove={handleStartOver}
            />

            {/* Two-panel layout: preview | result */}
            <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
              {/* Left: preview */}
              <div className="flex min-h-[46svh] min-w-0 flex-col lg:min-h-0">
                {isImage ? (
                  imageSize ? (
                    <ImageViewer
                      title={activeItem.name}
                      before={{
                        src: activeItem.url,
                        width: imageSize.width,
                        height: imageSize.height,
                        label: "Scan",
                        note: `${imageSize.width} × ${imageSize.height}`,
                        alt: `Scan preview of ${activeItem.name}`,
                      }}
                    />
                  ) : null
                ) : doc.pdf ? (
                  <PdfReader pdf={doc.pdf} pageCount={doc.pageCount} firstPage={doc.firstPage} title={activeItem.name} />
                ) : doc.error ? (
                  <StageProblem>{doc.error}</StageProblem>
                ) : (
                  <StageWait>Opening the PDF…</StageWait>
                )}
              </div>

              {/* Right: text output panel */}
              <div
                className={`app-desk-edge relative flex min-w-0 flex-col p-3 sm:p-4 md:min-h-0 md:pl-0 ${
                  isDone ? "max-md:order-first max-md:h-[56svh]" : "min-h-[300px]"
                }`}
              >
                <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-line bg-panel transition-colors has-[textarea:focus]:border-faint">
                {status.phase === "downloading" && (
                  <Working
                    title="Getting the text reader"
                    detail="Downloads once, then works offline. Your file stays on your device."
                    progress={runProgress}
                  />
                )}

                {status.phase === "loading" && <Working title="Getting ready" progress={runProgress} />}

                {status.phase === "running" && <Working title="Reading the text" progress={runProgress} />}

                {status.phase === "idle" && (
                  <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
                    <ScanToText />
                    <p className="mt-6 text-[15px] font-semibold">Your text will appear here</p>
                    <p className="mt-1 max-w-[280px] text-[13.5px] leading-relaxed text-muted">
                      You can edit it, copy it or save it as a file.
                    </p>
                  </div>
                )}

                {isError && (
                  <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-8 text-center">
                    <div role="alert">
                      <span className="mx-auto grid h-12 w-12 place-items-center rounded-xl bg-danger-soft text-danger">
                        <TriangleAlert size={21} strokeWidth={1.8} aria-hidden />
                      </span>
                      <p className="mt-4 text-[15px] font-semibold">The text could not be read</p>
                      <p className="mt-1 max-w-[300px] text-[13.5px] leading-relaxed text-muted [overflow-wrap:anywhere]">
                        {status.message}
                      </p>
                    </div>
                    <ToolText onClick={handleRun} icon={<RotateCcw size={14} aria-hidden />} className="!h-9">
                      Try again
                    </ToolText>
                  </div>
                )}

                {/* Done: text result */}
                {isDone && (
                  <div className="flex min-h-0 flex-1 flex-col">
                    <div className="flex min-h-[60px] shrink-0 items-center gap-2 border-b border-line py-2 pl-5 pr-3">
                      <div role="status" className="min-w-0 flex-1">
                        <p className="truncate text-[14px] font-semibold">
                          {status.lines.length
                            ? `${status.lines.length} line${status.lines.length === 1 ? "" : "s"} of text`
                            : "No text found"}
                        </p>
                        <p className="truncate text-[13px] text-muted">{isEdited ? `${outputLabel} · Edited` : outputLabel}</p>
                      </div>
                      {isEdited && (
                        <ToolIcon label="Undo my edits" onClick={() => setEditedText(formattedText)} className="max-sm:h-10 max-sm:w-10">
                          <RotateCcw size={15} aria-hidden />
                        </ToolIcon>
                      )}
                      {(editedText || formattedText) && (
                        <ToolText
                          onClick={handleCopy}
                          disabled={!editedText}
                          icon={copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
                          className="!h-9 max-sm:!h-10"
                        >
                          {copied ? "Copied" : "Copy"}
                        </ToolText>
                      )}
                    </div>

                    {status.skipped && status.skipped.length > 0 ? (
                      <Note tone="warn" className="m-3 mb-0 shrink-0">
                        {status.skipped.length === 1
                          ? `Page ${status.skipped[0].page} was skipped. `
                          : `${status.skipped.length} pages were skipped (${status.skipped
                              .slice(0, 8)
                              .map((item) => item.page)
                              .join(", ")}${status.skipped.length > 8 ? "…" : ""}). `}
                        {status.skipped[0].message}
                      </Note>
                    ) : null}

                    {formattedText || editedText ? (
                      <textarea
                        value={editedText}
                        onChange={(e) => setEditedText(e.target.value)}
                        aria-label="Extracted text"
                        spellCheck={false}
                        placeholder="Edit extracted text before copying or saving…"
                        className={`studio-main min-h-0 w-full flex-1 resize-none bg-transparent px-5 py-4 leading-[1.7] text-ink outline-none focus-visible:outline-none ${
                          settings.output === "plain" ? "text-[14.5px]" : "font-mono text-[13px]"
                        }`}
                      />
                    ) : (
                      <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                        <p className="text-[14.5px] font-medium">No readable text in this file</p>
                        <p className="mt-1 max-w-[280px] text-[13.5px] leading-relaxed text-muted">
                          Try a sharper scan, or pick the document language.
                        </p>
                      </div>
                    )}
                  </div>
                )}
                </div>
              </div>
            </div>

            {dragging ? <DropOver label="Drop to replace" /> : null}
          </div>
        )}

        {/* Hidden file input */}
        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,image/jpeg,image/png,image/webp,.pdf,.jpg,.jpeg,.png,.webp"
          tabIndex={-1}
          aria-label="Choose a PDF or image"
          className="sr-only"
          onChange={onPick}
        />

        {queueError ? <Note tone="error" className="m-3 shrink-0">{queueError}</Note> : null}
      </StudioStage>

      {/* ---- Settings Rail ---- */}
      <StudioRail
        label="OCR settings"
        action={
          !isDone ? (
            <>
              <PrimaryAction
                label="Extract text"
                busyLabel={runLabel}
                icon={<ScanText size={18} aria-hidden />}
                busy={isRunning}
                progress={runProgress}
                disabled={!activeItem || isRunning || (!isImage && !doc.pdf)}
                onClick={handleRun}
                hint={
                  isRunning
                    ? undefined
                    : cached === false
                      ? `First run downloads about ${OCR_MODEL_SIZE_MB} MB`
                      : cached === true
                        ? "Works offline on this device"
                        : undefined
                }
              />
              {isRunning ? (
                <ActionRow>
                  <SecondaryAction onClick={reset} icon={<X size={13} aria-hidden />}>
                    Cancel
                  </SecondaryAction>
                </ActionRow>
              ) : null}
            </>
          ) : (
            <>
              <DownloadAction
                label={settings.output === "markdown" ? "Save as Markdown" : "Save as text file"}
                onClick={handleDownload}
                disabled={!editedText}
              />
              <ActionRow>
                <StartOverAction onClick={handleStartOver} />
                <SecondaryAction
                  onClick={handleRun}
                  icon={<ScanText size={14} aria-hidden />}
                >
                  Run again
                </SecondaryAction>
              </ActionRow>
            </>
          )
        }
      >
        <RailSection title="Document">
          <div className="space-y-4">
            <SelectRow
              label="Language"
              options={OCR_LANGUAGES}
              value={settings.language}
              onChange={(v) => patch({ language: v })}
            />
            {!isImage && (
              <TextRow
                label="Pages"
                value={settings.pages}
                onChange={(v) => patch({ pages: v })}
                placeholder="All pages"
                hint="For example 1-3, 5"
              />
            )}
          </div>
        </RailSection>

        <RailSection title="Text">
          <div className="space-y-5">
            <SelectRow
              label="Output format"
              options={OCR_OUTPUT_OPTIONS.map((o) => o.label)}
              value={OCR_OUTPUT_OPTIONS.find((o) => o.value === settings.output)?.label ?? "Layout preserved"}
              onChange={(label) => {
                const opt = OCR_OUTPUT_OPTIONS.find((o) => o.label === label);
                if (opt) patch({ output: opt.value });
              }}
            />
            <ToggleRow
              label="Detect tables"
              description="Keeps columns and rows in place."
              checked={settings.tables}
              onChange={(v) => patch({ tables: v })}
            />
            <ToggleRow
              label="Smart numbers"
              description="Repairs dates, amounts and decimals."
              checked={settings.numbers}
              onChange={(v) => patch({ numbers: v })}
            />
          </div>
        </RailSection>
      </StudioRail>
    </StudioFrame>
  );
}
