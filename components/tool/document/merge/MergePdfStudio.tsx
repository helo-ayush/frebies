"use client";

import { useEffect, useRef, useState } from "react";
import { Reorder, motion } from "motion/react";
import { ArrowDownUp, FilePlus2, Layers3, Loader2, X } from "lucide-react";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import {
  ActionRow,
  DownloadAction,
  Note,
  PrimaryAction,
  SecondaryAction,
  StageBar,
  StartOverAction,
  StudioFrame,
  StudioStage,
  ToolTabs,
  ToolText,
} from "@/components/tool/kit";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { PdfReader } from "@/components/tool/viewer/PdfReader";
import { DropChip } from "@/components/tool/kit/Dropzone";
import { PdfJobCancelled, runMerge, type PdfJobRun } from "../jobs/pdf-jobs";
import { PdfDropzone } from "../PdfDropzone";
import { usePdfDocument } from "../PdfPages";
import { everyFew, fileStem, formatBytes } from "../model";
import type { MergeOutcome } from "./merge-engine";
import { MergeDocRow } from "./MergeDocRow";
import { MergeSettings } from "./MergeSettings";
import {
  DEFAULT_MERGE_SETTINGS,
  mergeSignature,
  outputFileName,
  type MergeSettings as MergeSettingsValue,
} from "./merge-model";
import { useMergeQueue } from "./useMergeQueue";

type Phase = "idle" | "running" | "done" | "error";

type MergeResult = {
  url: string;
  name: string;
  size: number;
  pageCount: number;
  /** The merged file, kept by the browser (on disk when it is large), not as an array in the page. */
  blob: Blob;
};

const VIEWS = [
  { value: "files", label: "Files" },
  { value: "merged", label: "Merged PDF" },
] as const;

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function MergePdfStudio() {
  const queue = useMergeQueue();
  const [settings, setSettings] = useState<MergeSettingsValue>(DEFAULT_MERGE_SETTINGS);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState({ value: 0, label: "Preparing…" });
  const [runError, setRunError] = useState<string | null>(null);
  const [result, setResult] = useState<MergeResult | null>(null);
  const [ranSignature, setRanSignature] = useState<string | null>(null);
  const [view, setView] = useState<"files" | "merged">("files");

  const resultRef = useRef<MergeResult | null>(null);
  const runIdRef = useRef(0);
  const jobRef = useRef<PdfJobRun<MergeOutcome> | null>(null);

  resultRef.current = result;

  const busy = phase === "running";
  const readyCount = queue.sources.length;
  const suggestion = `${fileStem(queue.items[0]?.name ?? "documents")}-merged`;
  const outputName = outputFileName(settings.filename, suggestion);
  const blankPages = settings.blankPages ? Math.max(0, readyCount - 1) : 0;
  const projectedPages = queue.totalPages + blankPages;
  const signature = mergeSignature(settings, queue.sources);
  const stale = Boolean(result && ranSignature !== signature);
  const canRun = readyCount > 0 && !queue.reading && !busy;
  const advancedModified =
    Boolean(settings.title || settings.author || settings.subject) ||
    !settings.keepMetadata ||
    !settings.optimize;

  useEffect(
    () => () => {
      jobRef.current?.cancel();
      if (resultRef.current) URL.revokeObjectURL(resultRef.current.url);
    },
    [],
  );

  useEffect(() => {
    if (queue.items.length > 0) return;
    if (resultRef.current) {
      URL.revokeObjectURL(resultRef.current.url);
      resultRef.current = null;
    }
    setResult(null);
    setRanSignature(null);
    setPhase("idle");
    setRunError(null);
  }, [queue.items.length]);

  function revokeResult() {
    if (resultRef.current) {
      URL.revokeObjectURL(resultRef.current.url);
      resultRef.current = null;
    }
    setResult(null);
  }

  function patchSettings(patch: Partial<MergeSettingsValue>) {
    setSettings((current) => ({ ...current, ...patch }));
    setRunError(null);
  }

  function resetSettings() {
    setSettings(DEFAULT_MERGE_SETTINGS);
    setRunError(null);
  }

  function clearAll() {
    jobRef.current?.cancel();
    queue.clear();
    revokeResult();
    setView("files");
    setRanSignature(null);
    setRunError(null);
    setPhase("idle");
    setProgress({ value: 0, label: "Preparing…" });
  }

  async function startMerge() {
    if (!canRun) return;
    setPhase("running");
    setRunError(null);
    setProgress({ value: 0, label: "Preparing…" });
    const runId = ++runIdRef.current;
    const startedSignature = signature;

    // The work happens in a worker, so the page stays responsive and Cancel stops it at once.
    const job = runMerge(
      queue.sources,
      settings,
      everyFew(
        (value: number, label: string) => {
          if (runIdRef.current === runId) setProgress({ value, label });
        },
        120,
        (value) => value >= 1,
      ),
    );
    jobRef.current = job;

    try {
      const outcome = await job.result;
      if (runIdRef.current !== runId) return;

      const blob = outcome.blob.type ? outcome.blob : new Blob([outcome.blob], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      revokeResult();
      const next: MergeResult = {
        url,
        name: outputName,
        size: blob.size,
        pageCount: outcome.pageCount,
        blob,
      };
      resultRef.current = next;
      setResult(next);
      setRanSignature(startedSignature);
      setView("merged");
      setPhase("done");
      setProgress({ value: 1, label: "Done" });
    } catch (error) {
      if (error instanceof PdfJobCancelled || runIdRef.current !== runId) {
        if (runIdRef.current === runId) {
          setPhase("idle");
          setProgress({ value: 0, label: "Preparing…" });
        }
        return;
      }
      setRunError(
        error instanceof Error && error.message ? error.message : "The PDF could not be merged. Try again.",
      );
      setPhase("error");
    } finally {
      if (jobRef.current === job) jobRef.current = null;
    }
  }

  function cancelRun() {
    jobRef.current?.cancel();
    setPhase("idle");
    setProgress({ value: 0, label: "Preparing…" });
  }

  const fileCount = queue.items.length;
  const fresh = result && !stale ? result : null;
  const showMerged = Boolean(fresh) && view === "merged";
  const merged = usePdfDocument(showMerged && fresh ? fresh.blob : null);
  const mergeLabel = queue.reading
    ? "Reading PDFs…"
    : readyCount === 0
      ? "Merge PDFs"
      : readyCount === 1
        ? `Export PDF · ${plural(projectedPages, "page")}`
        : `Merge ${readyCount} PDFs · ${plural(projectedPages, "page")}`;
  const mergeHint = busy ? (
    <span className="max-w-full truncate">{progress.label}</span>
  ) : fileCount === 0 ? (
    "Add PDFs to get started"
  ) : queue.reading ? (
    "Reading documents…"
  ) : (
    <span className="max-w-full truncate">Saves as {outputName}</span>
  );

  return (
    <>
      <StudioFrame id="merge-pdf" label="Merge PDF studio">
        <StudioStage flush>
          <span
            aria-hidden
            className="hidden"
            data-success={fresh ? `merged-${runIdRef.current}` : undefined}
            data-error={runError ?? (queue.errors.length ? queue.errors.join(" · ") : undefined)}
          />

          {fileCount === 0 ? (
            <PdfDropzone
              title="Drop PDFs to merge"
              description="Add two or more PDFs, drag them into order and export one document."
              buttonLabel="Choose PDFs"
              limits="PDF · no limit on file size or number of files"
              onChoose={() => queue.openPicker()}
              dragging={queue.dragging}
              onDragOver={queue.onDragOver}
              onDragLeave={queue.onDragLeave}
              onDrop={queue.onDrop}
              chips={
                <>
                  <DropChip>Drag to reorder</DropChip>
                  <DropChip>Pick pages per file</DropChip>
                  <DropChip>Bookmarks and page numbers</DropChip>
                </>
              }
            />
          ) : (
            <div
              className="relative flex min-h-0 flex-1 flex-col"
              onDragOver={queue.onDragOver}
              onDragLeave={queue.onDragLeave}
              onDrop={queue.onDrop}
            >
              <StageBar
                end={
                  showMerged ? null : (
                    <>
                      <ToolText
                        onClick={() => queue.openPicker()}
                        disabled={busy}
                        icon={<FilePlus2 size={14} aria-hidden />}
                      >
                        Add PDFs
                      </ToolText>
                      <ToolText
                        onClick={() => queue.reverse()}
                        disabled={busy || fileCount < 2}
                        icon={<ArrowDownUp size={14} aria-hidden />}
                      >
                        Reverse
                      </ToolText>
                      {fresh ? null : (
                        <ToolText onClick={clearAll} disabled={busy}>
                          Clear
                        </ToolText>
                      )}
                    </>
                  )
                }
              >
                {fresh ? <ToolTabs label="Stage view" options={VIEWS} value={view} onChange={setView} /> : null}
                <span className="fb-num pl-1 text-[13.5px] text-muted">
                  {plural(fileCount, "file")} · {plural(queue.totalPages, "page")} · {formatBytes(queue.totalSize)}
                </span>
              </StageBar>

              {result && !fresh ? (
                <Note tone="warn" className="shrink-0 border-x-0 border-t-0">
                  The order or settings changed after the last merge. Merge again to update the file, or{" "}
                  <a href={result.url} download={result.name} className="font-semibold underline underline-offset-2">
                    download the earlier version
                  </a>
                  .
                </Note>
              ) : null}

              {showMerged && fresh ? (
                <div className="flex min-h-[60svh] flex-1 flex-col lg:min-h-0">
                  {merged.pdf ? (
                    <PdfReader
                      pdf={merged.pdf}
                      pageCount={merged.pageCount}
                      firstPage={merged.firstPage}
                      title={fresh.name}
                    />
                  ) : (
                    <div className="fb-stage grid min-h-[260px] flex-1 place-items-center p-6 text-[14.5px] text-muted">
                      {merged.error ? (
                        <p role="alert" className="max-w-[420px] text-center text-danger">
                          This PDF could not be shown here. Download it to open in your PDF reader.
                        </p>
                      ) : (
                        <p className="flex items-center gap-2.5">
                          <Loader2 size={17} className="animate-spin" aria-hidden />
                          Opening the PDF…
                        </p>
                      )}
                    </div>
                  )}
                </div>
              ) : (
                <motion.div
                  layoutScroll
                  className="studio-main min-h-0 flex-1 lg:overflow-y-auto lg:overflow-x-hidden"
                >
                  <Reorder.Group axis="y" values={queue.items} onReorder={queue.reorder}>
                    {queue.items.map((item, index) => (
                      <MergeDocRow
                        key={item.id}
                        item={item}
                        index={index}
                        total={fileCount}
                        locked={busy}
                        onRangeChange={queue.setRange}
                        onRotationChange={queue.setRotation}
                        onMove={queue.move}
                        onRemove={queue.remove}
                      />
                    ))}
                  </Reorder.Group>
                </motion.div>
              )}

              {queue.dragging ? <DropOver label="Drop to add to the end" /> : null}
            </div>
          )}

          <input
            ref={queue.inputRef}
            type="file"
            accept="application/pdf,.pdf"
            multiple
            tabIndex={-1}
            aria-label="Choose PDFs"
            className="sr-only"
            onChange={queue.onPick}
          />

          {queue.errors.length > 0 && (
            <Note tone="error" className="m-3 shrink-0">
              {queue.errors.map((message, index) => (
                <span key={`${message}-${index}`} className="block">
                  {message}
                </span>
              ))}
              <button
                type="button"
                onClick={queue.dismissErrors}
                className="mt-1 font-medium underline underline-offset-2"
              >
                Dismiss
              </button>
            </Note>
          )}

          {runError && <Note tone="error" className="m-3 shrink-0">{runError}</Note>}
        </StudioStage>

        <StudioRail
          label="Merge settings"
          action={
            fresh ? (
              <>
                <DownloadAction
                  label="Download merged PDF"
                  href={fresh.url}
                  filename={fresh.name}
                  hint={`${plural(fresh.pageCount, "page")} · ${formatBytes(fresh.size)} · no watermark`}
                />
                <ActionRow>
                  <StartOverAction onClick={clearAll} />
                </ActionRow>
              </>
            ) : (
              <>
                <PrimaryAction
                  label={mergeLabel}
                  busyLabel="Merging…"
                  icon={<Layers3 size={16} aria-hidden />}
                  busy={busy}
                  progress={progress.value}
                  disabled={!canRun}
                  onClick={() => void startMerge()}
                  hint={mergeHint}
                />
                {busy ? (
                  <ActionRow>
                    <SecondaryAction onClick={cancelRun} icon={<X size={13} aria-hidden />}>
                      Cancel
                    </SecondaryAction>
                  </ActionRow>
                ) : null}
              </>
            )
          }
        >
          <MergeSettings
            settings={settings}
            onChange={patchSettings}
            onReset={resetSettings}
            suggestion={suggestion}
            totalPages={projectedPages}
            advancedModified={advancedModified}
          />
        </StudioRail>
      </StudioFrame>
    </>
  );
}
