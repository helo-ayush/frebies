"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeftRight, Combine, Plus, Trash2, X } from "lucide-react";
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
import { PdfJobCancelled, runMerge, type PdfJobRun } from "../jobs/pdf-jobs";
import { StageProblem, StageWait } from "../DocumentKit";
import { DeskNote, DeskPill, DeskScroll, FilePill, JobPill, PaperDesk, WORD_LINK } from "../PaperDesk";
import { PdfDropzone } from "../PdfDropzone";
import { usePdfDocument } from "../PdfPages";
import { everyFew, fileStem, formatBytes } from "../model";
import type { MergeOutcome } from "./merge-engine";
import { MergeBoard } from "./MergeBoard";
import { MergeSettings } from "./MergeSettings";
import { MergeTray } from "./MergeTray";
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

/** The last pile gets this long to slide onto the others before the new document is opened. */
const SLIDE_MS = 640;

function plural(count: number, noun: string) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function Lines({ of }: { of: string[] }) {
  return (
    <>
      {of.map((line, index) => (
        <span key={`${line}-${index}`} className="block">
          {line}
        </span>
      ))}
    </>
  );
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
  const [chosen, setChosen] = useState<string | null>(null);
  /** The piles are on their way onto one pile. */
  const [sliding, setSliding] = useState(false);
  const slideTimer = useRef(0);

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
      window.clearTimeout(slideTimer.current);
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
    setChosen(null);
    setSliding(false);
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
    window.clearTimeout(slideTimer.current);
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
    setChosen(null);
    setSliding(true);
    window.clearTimeout(slideTimer.current);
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
      setPhase("done");
      setProgress({ value: 1, label: "Done" });
      const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      slideTimer.current = window.setTimeout(
        () => {
          setView("merged");
          setSliding(false);
        },
        calm ? 0 : SLIDE_MS + Math.min(queue.items.length, 8) * 50,
      );
    } catch (error) {
      if (runIdRef.current === runId) setSliding(false);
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
    setSliding(false);
    setPhase("idle");
    setProgress({ value: 0, label: "Preparing…" });
  }

  const closeTray = useCallback(() => setChosen(null), []);
  const fileCount = queue.items.length;
  const fresh = result && !stale ? result : null;
  const showMerged = Boolean(fresh) && view === "merged" && !sliding;
  /** Each file is read in turn over this part of the job (merge-engine.ts), and slides over when it is. */
  const taken = !sliding ? null : progress.value < 0.04 ? 0 : Math.min(fileCount, 1 + Math.floor(((progress.value - 0.04) / 0.42) * fileCount + 1e-6));
  const open = queue.items.find((item) => item.id === chosen && item.status === "ready") ?? null;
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
    "This takes a moment for large files"
  ) : undefined;

  return (
    <>
      <StudioFrame id="merge-pdf" className="max-lg:bg-panel" label="Merge PDF studio">
        <StudioStage flush>
          <span
            aria-hidden
            className="hidden"
            data-success={fresh ? `merged-${runIdRef.current}` : undefined}
            data-error={runError ?? (queue.errors.length ? queue.errors.join(" · ") : undefined)}
          />

          {fileCount === 0 ? (
            <>
              <PdfDropzone
                title="Drop PDFs to merge"
                description="Put them in order, choose the pages to keep and save one document."
                buttonLabel="Choose PDFs"
                limits="No limit on file size or number of files"
                onChoose={() => queue.openPicker()}
                dragging={queue.dragging}
                onDragOver={queue.onDragOver}
                onDragLeave={queue.onDragLeave}
                onDrop={queue.onDrop}
              />
              {queue.errors.length ? (
                <DeskNote over tone="error" onClose={queue.dismissErrors}>
                  <Lines of={queue.errors} />
                </DeskNote>
              ) : null}
            </>
          ) : (
            <PaperDesk
              onDragOver={queue.onDragOver}
              onDragLeave={queue.onDragLeave}
              onDrop={queue.onDrop}
              dropLabel={queue.dragging ? "Drop to add to the end" : null}
              left={
                showMerged && fresh ? (
                  <FilePill name={fresh.name} meta={plural(merged.pageCount || projectedPages, "page")} />
                ) : (
                  <div className="vw-pill vw-file ppr-cream">
                    <p>
                      <span>{plural(fileCount, "file")}</span>
                      <span className="max-sm:!hidden">
                        {plural(queue.totalPages, "page")} · {formatBytes(queue.totalSize)}
                      </span>
                    </p>
                    {sliding ? null : (
                      <>
                        <button type="button" onClick={() => queue.openPicker()} title="Add PDFs" aria-label="Add PDFs" className="vw-key">
                          <Plus size={18} strokeWidth={1.8} aria-hidden />
                        </button>
                        <button type="button" onClick={queue.reverse} disabled={fileCount < 2} title="Reverse the order" aria-label="Reverse the order" className="vw-key">
                          <ArrowLeftRight size={16} strokeWidth={1.9} aria-hidden />
                        </button>
                        <button type="button" onClick={clearAll} title="Clear all" aria-label="Clear all" className="vw-key">
                          <Trash2 size={16} strokeWidth={1.9} aria-hidden />
                        </button>
                      </>
                    )}
                  </div>
                )
              }
              right={
                sliding || !fresh ? null : (
                  <DeskPill>
                    <ToolTabs label="Stage view" options={VIEWS} value={view} onChange={setView} />
                  </DeskPill>
                )
              }
              foot={
                sliding ? (
                  <JobPill share={progress.value}>{progress.value >= 1 ? plural(projectedPages, "page") : progress.label.replace(/…$/, "")}</JobPill>
                ) : showMerged ? null : queue.errors.length ? (
                  <DeskNote tone="error" onClose={queue.dismissErrors}>
                    <Lines of={queue.errors} />
                  </DeskNote>
                ) : runError ? (
                  <DeskNote tone="error" onClose={() => setRunError(null)}>
                    {runError}
                  </DeskNote>
                ) : open ? (
                  <MergeTray
                    key={open.id}
                    item={open}
                    index={queue.items.indexOf(open)}
                    total={fileCount}
                    onRange={(value) => queue.setRange(open.id, value)}
                    onRotate={(rotation) => queue.setRotation(open.id, rotation)}
                    onMove={(delta) => queue.move(open.id, delta)}
                    onClose={closeTray}
                  />
                ) : result && !fresh ? (
                  <DeskNote>
                    Something changed since the last merge. Merge again, or{" "}
                    <a href={result.url} download={result.name} className={WORD_LINK}>
                      keep the earlier one
                    </a>
                    .
                  </DeskNote>
                ) : null
              }
            >
              {showMerged && fresh ? (
                <div className="flex min-h-[72svh] flex-1 flex-col lg:min-h-0">
                  {merged.pdf ? (
                    <PdfReader pdf={merged.pdf} pageCount={merged.pageCount} firstPage={merged.firstPage} title={fresh.name} initialFit="page" />
                  ) : merged.error ? (
                    <StageProblem>This PDF is made, but it could not be shown here.</StageProblem>
                  ) : (
                    <StageWait>Opening the PDF…</StageWait>
                  )}
                </div>
              ) : (
                <>
                  <DeskScroll>
                    <MergeBoard
                      items={queue.items}
                      locked={busy || sliding}
                      taken={taken}
                      chosen={chosen}
                      settings={settings}
                      onChoose={(id) => {
                        // The bar at the foot shows one thing: what was just chosen goes before an old note.
                        if (id) {
                          queue.dismissErrors();
                          setRunError(null);
                        }
                        setChosen(id);
                      }}
                      onMove={queue.move}
                      onRemove={queue.remove}
                      onAdd={queue.openPicker}
                    />
                  </DeskScroll>
                </>
              )}
            </PaperDesk>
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
                  hint={<Outcome value={fresh.pageCount} figure={fresh.pageCount.toLocaleString("en-IN")} word={fresh.pageCount === 1 ? "page" : "pages in one file"} line={`${fresh.name} · ${formatBytes(fresh.size)}`} />}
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
                  icon={<Combine size={17} aria-hidden />}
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
            advancedModified={advancedModified}
          />
        </StudioRail>
      </StudioFrame>
    </>
  );
}
