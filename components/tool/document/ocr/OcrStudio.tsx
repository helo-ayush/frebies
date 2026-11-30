"use client";

import { useCallback, useEffect, useState, useRef } from "react";
import {
  Check,
  Clipboard,
  Download,
  FileText,
  HardDrive,
  Loader2,
  RotateCcw,
  ScanText,
  Wifi,
  WifiOff,
  X,
} from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  Field,
  FileRow,
  Note,
  PrimaryAction,
  ResultButton,
  ResultCard,
  SecondaryAction,
  StartOverAction,
  StudioFrame,
  StudioStage,
} from "@/components/tool/kit";
import { DropChip } from "@/components/tool/kit/Dropzone";
import { SelectRow, TextRow, ToggleRow } from "../DocumentKit";
import { PdfDropzone } from "../PdfDropzone";
import { usePdfDocument } from "../PdfPages";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { ImageViewer } from "@/components/tool/viewer/ImageViewer";
import { PdfReader } from "@/components/tool/viewer/PdfReader";
import { formatBytes } from "../model";
import { usePdfQueue } from "../usePdfQueue";
import { useOcrEngine } from "./useOcrEngine";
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

/** Model-cached badge — shows whether models are already on-device. */
function CachedBadge({ cached }: { cached: boolean | null }) {
  if (cached === null) return null;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-semibold uppercase ${
        cached
          ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
          : "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400"
      }`}
    >
      {cached ? <HardDrive size={11} aria-hidden /> : <Wifi size={11} aria-hidden />}
      {cached ? "Cached on device" : `~${OCR_MODEL_SIZE_MB} MB download`}
    </span>
  );
}

/** Progress bar used during model download. */
function DownloadBar({ progress, label }: { progress: number; label: string }) {
  return (
    <div className="space-y-2 px-6 py-10 text-center">
      <div className="mx-auto max-w-[280px] space-y-3">
        <span className="grid h-12 w-12 mx-auto place-items-center bg-ink text-white">
          <HardDrive size={22} strokeWidth={1.6} aria-hidden />
        </span>
        <p className="text-[15px] font-semibold">Saving model to your browser</p>
        <p className="text-[13px] text-muted leading-relaxed">
          PP-OCRv6 Small downloads once and runs entirely on your device — no server, no uploads.
        </p>
        <div className="mt-4 h-1.5 w-full overflow-hidden bg-line-strong">
          <div
            className="h-full bg-accent transition-[width] duration-200"
            style={{ width: `${Math.round(progress * 100)}%` }}
          />
        </div>
        <p className="text-[12px] text-faint">{label}</p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Studio
// ---------------------------------------------------------------------------

export function OcrStudio({ maxSizeMB = 25 }: { maxSizeMB?: number }) {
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
  } = usePdfQueue({ maxFiles: 1, maxSizeMB, allowImages: true });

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

  // ---- copy state ----
  const [copied, setCopied] = useState(false);
  const copyTimer = useRef<ReturnType<typeof setTimeout>>();

  function handleCopy() {
    if (status.phase !== "done" || !status.text) return;
    navigator.clipboard.writeText(status.text).then(() => {
      setCopied(true);
      clearTimeout(copyTimer.current);
      copyTimer.current = setTimeout(() => setCopied(false), 2000);
    });
  }

  function handleDownload() {
    if (status.phase !== "done" || !status.text) return;
    const ext  = settings.output === "markdown" ? "md" : "txt";
    const base = activeItem?.name.replace(/\.[^.]+$/, "") ?? "ocr-output";
    downloadText(status.text, `${base}.${ext}`);
  }

  function handleRun() {
    if (!activeItem) return;
    run(activeItem.file, settings);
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

  const runLabel =
    status.phase === "downloading" ? (status.label ?? "Downloading model…")
    : status.phase === "loading"   ? "Loading model…"
    : status.phase === "running"   ? "Recognising text…"
    : "Extract text";

  const outputLabel = OCR_OUTPUT_OPTIONS.find((o) => o.value === settings.output)?.label ?? "Layout preserved";

  return (
    <StudioFrame id="ocr" label="OCR studio">
      <StudioStage flush>
        <span aria-hidden className="hidden" data-error={queueError} />

        {/* ---- Dropzone (no file) ---- */}
        {!activeItem ? (
          <PdfDropzone
            title="Drop a scan to read"
            description="A scanned PDF, photo or screenshot becomes text you can copy and edit — entirely in your browser using PP-OCRv6 Small."
            buttonLabel="Choose a file"
            limits={`PDF, JPG, PNG or WebP · up to ${maxSizeMB} MB`}
            note="Nothing is uploaded. The model runs on your device."
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            chips={
              <>
                <DropChip>Runs offline</DropChip>
                <DropChip>Multiple languages</DropChip>
                <DropChip>PP-OCRv6 Small</DropChip>
              </>
            }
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
              icon={<FileText size={17} aria-hidden />}
              name={activeItem.name}
              meta={`${formatBytes(activeItem.size)} · ${sizeLabel}`}
              onReplace={() => openPicker(activeItem.id)}
              onRemove={handleStartOver}
            />

            {/* Two-panel layout: preview | result */}
            <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
              {/* Left: preview */}
              <div className="flex min-h-[46svh] min-w-0 flex-col md:min-h-0">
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
                  <Note tone="error" className="m-3">{doc.error}</Note>
                ) : (
                  <p className="grid flex-1 place-items-center text-[14.5px] text-muted">
                    <span className="flex items-center gap-2.5">
                      <Loader2 size={17} className="animate-spin" aria-hidden />
                      Opening the PDF…
                    </span>
                  </p>
                )}
              </div>

              {/* Right: text output panel */}
              <div className="fb-corners relative flex min-h-[220px] flex-col border-line bg-panel max-md:border-t md:border-l">
                {/* Model download progress */}
                {status.phase === "downloading" && (
                  <DownloadBar progress={status.progress} label={status.label} />
                )}

                {/* Loading spinner */}
                {status.phase === "loading" && (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                    <Loader2 size={28} className="animate-spin text-muted" aria-hidden />
                    <p className="text-[14px] text-muted">Preparing OCR engine…</p>
                  </div>
                )}

                {/* Running */}
                {status.phase === "running" && (
                  <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
                    <ScanText size={28} className="text-accent animate-pulse" aria-hidden />
                    <p className="text-[14px] font-medium">Recognising text…</p>
                    <div className="w-full max-w-[200px] h-1 bg-line-strong overflow-hidden">
                      <div
                        className="h-full bg-accent transition-[width] duration-200"
                        style={{ width: `${Math.round(status.progress * 100)}%` }}
                      />
                    </div>
                    <p className="text-[12px] text-faint">{Math.round(status.progress * 100)}% complete</p>
                  </div>
                )}

                {/* Idle / ready to run */}
                {(status.phase === "idle") && (
                  <div className="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
                    <span className="grid h-12 w-12 shrink-0 place-items-center bg-ink text-white">
                      <ScanText size={22} strokeWidth={1.6} aria-hidden />
                    </span>
                    <p className="fb-wide mt-5 max-w-[300px] text-[19px]">The text lands here</p>
                    <p className="mt-3 max-w-[300px] text-[14.5px] leading-relaxed text-muted">
                      {outputLabel} ·{" "}
                      {settings.language === "Auto detect" ? "language detected automatically" : settings.language}
                    </p>
                    <div className="mt-5">
                      <CachedBadge cached={cached} />
                    </div>
                  </div>
                )}

                {/* Error */}
                {isError && (
                  <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 py-8 text-center">
                    <span className="grid h-12 w-12 shrink-0 place-items-center bg-danger-soft text-danger">
                      <X size={22} aria-hidden />
                    </span>
                    <div>
                      <p className="text-[15px] font-semibold">OCR failed</p>
                      <p className="mt-2 max-w-[260px] text-[13px] leading-relaxed text-muted">
                        {status.message}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={handleRun}
                      className="mt-1 inline-flex h-9 items-center gap-2 border border-line-strong px-4 text-[12.5px] font-medium uppercase hover:border-ink hover:bg-ink hover:text-white transition-colors"
                    >
                      Try again
                    </button>
                  </div>
                )}

                {/* Done: text result */}
                {isDone && (
                  <div className="flex min-h-0 flex-1 flex-col">
                    {/* Result header */}
                    <ResultCard
                      title={
                        status.lines.length
                          ? `${status.lines.length} text region${status.lines.length === 1 ? "" : "s"} found`
                          : "No text detected"
                      }
                      meta={`${outputLabel} · PP-OCRv6 Small`}
                    >
                      {status.text && (
                        <>
                          <ResultButton
                            onClick={handleCopy}
                            icon={copied ? <Check size={15} aria-hidden /> : <Clipboard size={15} aria-hidden />}
                            loud={false}
                            label={copied ? "Copied!" : "Copy text"}
                          >
                            {copied ? "Copied" : "Copy"}
                          </ResultButton>
                          <ResultButton
                            onClick={handleDownload}
                            icon={<Download size={15} aria-hidden />}
                            loud
                            label="Download text file"
                          >
                            Save
                          </ResultButton>
                        </>
                      )}
                    </ResultCard>

                    {/* Scrollable text output */}
                    {status.text ? (
                      <div className="relative min-h-0 flex-1 overflow-auto">
                        <pre className="whitespace-pre-wrap break-words p-5 text-[13.5px] leading-relaxed font-mono text-ink selection:bg-accent/20">
                          {status.text}
                        </pre>
                      </div>
                    ) : (
                      <div className="flex flex-1 items-center justify-center p-6 text-center">
                        <div>
                          <WifiOff size={28} className="mx-auto mb-3 text-muted" aria-hidden />
                          <p className="text-[14px] text-muted">No readable text was found in this file.</p>
                          <p className="mt-1 text-[12.5px] text-faint">
                            Try a higher resolution scan or a different language.
                          </p>
                        </div>
                      </div>
                    )}
                  </div>
                )}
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
                disabled={!activeItem || isRunning}
                onClick={handleRun}
                hint={
                  cached === false && !isRunning && !isDone ? (
                    <span className="flex items-center gap-1.5">
                      <Wifi size={12} aria-hidden />
                      First run downloads ~{OCR_MODEL_SIZE_MB} MB
                    </span>
                  ) : cached === true && !isRunning ? (
                    <span className="flex items-center gap-1.5">
                      <HardDrive size={12} aria-hidden />
                      Model cached · runs offline
                    </span>
                  ) : undefined
                }
              />
              {activeItem && (
                <ActionRow>
                  <StartOverAction onClick={handleStartOver} />
                </ActionRow>
              )}
            </>
          ) : (
            <>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={handleCopy}
                  disabled={!status.text}
                  className="flex-1 inline-flex h-11 items-center justify-center gap-2 border border-line-strong bg-panel px-3 text-[12.5px] font-medium uppercase transition-colors hover:border-ink hover:bg-ink hover:text-white disabled:opacity-40 disabled:pointer-events-none"
                >
                  {copied ? <Check size={14} aria-hidden /> : <Clipboard size={14} aria-hidden />}
                  {copied ? "Copied!" : "Copy"}
                </button>
                <button
                  type="button"
                  onClick={handleDownload}
                  disabled={!status.text}
                  className="flex-1 inline-flex h-11 items-center justify-center gap-2 border border-ink bg-ink text-white px-3 text-[12.5px] font-medium uppercase transition-colors hover:bg-transparent hover:text-ink disabled:opacity-40 disabled:pointer-events-none"
                >
                  <Download size={14} aria-hidden />
                  Save
                </button>
              </div>
              <ActionRow>
                <StartOverAction onClick={handleStartOver} />
                <SecondaryAction
                  onClick={handleRun}
                  icon={<ScanText size={14} aria-hidden />}
                >
                  Re-run
                </SecondaryAction>
              </ActionRow>
            </>
          )
        }
      >
        <div className="space-y-7">
          {/* Recognition settings */}
          <Field label="Recognition">
            <div className="space-y-4">
              <SelectRow
                label="Document language"
                options={OCR_LANGUAGES}
                value={settings.language}
                onChange={(v) => patch({ language: v })}
              />
              <SelectRow
                label="Output format"
                options={OCR_OUTPUT_OPTIONS.map((o) => o.label)}
                value={OCR_OUTPUT_OPTIONS.find((o) => o.value === settings.output)?.label ?? "Layout preserved"}
                onChange={(label) => {
                  const opt = OCR_OUTPUT_OPTIONS.find((o) => o.label === label);
                  if (opt) patch({ output: opt.value });
                }}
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
          </Field>

          {/* Detail settings */}
          <Field label="Detail">
            <div className="space-y-4">
              <ToggleRow
                label="Detect tables"
                description="Keep columns and rows instead of one stream of text."
                checked={settings.tables}
                onChange={(v) => patch({ tables: v })}
              />
              <ToggleRow
                label="Smart numbers"
                description="Restore dates, amounts and decimal separators."
                checked={settings.numbers}
                onChange={(v) => patch({ numbers: v })}
              />
            </div>
          </Field>

          {/* Model info */}
          <Field label="Model">
            <div className="space-y-3 text-[13px] text-muted leading-relaxed">
              <div className="flex items-start justify-between gap-2">
                <span>Engine</span>
                <span className="text-ink font-medium text-right">PP-OCRv6 Small</span>
              </div>
              <div className="flex items-start justify-between gap-2">
                <span>Runtime</span>
                <span className="text-ink font-medium">ONNX (browser)</span>
              </div>
              <div className="flex items-start justify-between gap-2">
                <span>Storage</span>
                <span className="text-ink font-medium">Cache API</span>
              </div>
              <div className="flex items-start justify-between gap-2">
                <span>Status</span>
                <span>
                  <CachedBadge cached={cached} />
                </span>
              </div>
            </div>
          </Field>
        </div>
      </StudioRail>
    </StudioFrame>
  );
}
