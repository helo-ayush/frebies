"use client";

import type { MergeOutcome, MergeSource } from "../merge/merge-engine";
import type { MergeSettings } from "../merge/merge-model";
import type { SplitOutput } from "../split/split-engine";
import { TOO_BIG, TOO_BIG_TO_SPLIT, isTooBig } from "../too-big";

export type PdfJob =
  | { kind: "merge"; sources: MergeSource[]; settings: MergeSettings }
  | { kind: "split"; file: Blob; groups: { name: string; pages: number[] }[]; keepMetadata: boolean };

export type PdfJobMessage =
  | { type: "started" }
  | { type: "progress"; value: number; label: string }
  | { type: "output"; output: SplitOutput; done: number; total: number }
  | { type: "merged"; outcome: MergeOutcome }
  | { type: "finished" }
  | { type: "failed"; message: string };

/** A failure with words meant for the person using the tool. */
export class PdfJobError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfJobError";
  }
}

export class PdfJobCancelled extends Error {
  constructor() {
    super("Cancelled");
    this.name = "PdfJobCancelled";
  }
}

export type PdfJobRun<T> = { result: Promise<T>; cancel: () => void };

type Handlers = {
  onProgress?: (value: number, label: string) => void;
  onOutput?: (output: SplitOutput, done: number, total: number) => void;
};

function startWorker(): Worker | null {
  if (typeof Worker === "undefined") return null;
  try {
    return new Worker(new URL("./pdf-jobs.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return null;
  }
}

function run(job: PdfJob, handlers: Handlers): PdfJobRun<MergeOutcome | null> {
  const tooBig = job.kind === "split" ? TOO_BIG_TO_SPLIT : TOO_BIG;
  let worker: Worker | null = null;
  let cancelled = false;
  let finish: ((value: MergeOutcome | null) => void) | null = null;
  let fail: ((error: unknown) => void) | null = null;

  const result = new Promise<MergeOutcome | null>((resolve, reject) => {
    finish = resolve;
    fail = reject;
  });

  /** Where workers cannot run, the same job runs on the page itself. */
  const onPage = async () => {
    worker?.terminate();
    worker = null;
    try {
      if (job.kind === "merge") {
        const { mergePdfs } = await import("../merge/merge-engine");
        finish?.(await mergePdfs(job.sources, job.settings, handlers.onProgress, () => cancelled));
      } else {
        const { splitPdf } = await import("../split/split-engine");
        await splitPdf(job.file, job.groups, { keepMetadata: job.keepMetadata }, (output, done, total) => handlers.onOutput?.(output, done, total), () => cancelled);
        finish?.(null);
      }
    } catch (error) {
      const named = error as { name?: string; message?: string };
      if (cancelled) fail?.(new PdfJobCancelled());
      else if (named?.name === "MergeFileError" || named?.name === "SplitError") fail?.(new PdfJobError(named.message ?? ""));
      else fail?.(new PdfJobError(isTooBig(error) ? tooBig : job.kind === "merge" ? "The PDF could not be merged. Try again." : "Something went wrong while splitting. Try again."));
    }
  };

  worker = startWorker();
  if (!worker) {
    void onPage();
  } else {
    let started = false;
    let merged: MergeOutcome | null = null;
    const own = worker;
    own.onmessage = (event: MessageEvent<PdfJobMessage>) => {
      const message = event.data;
      switch (message.type) {
        case "started":
          started = true;
          break;
        case "progress":
          handlers.onProgress?.(message.value, message.label);
          break;
        case "output":
          handlers.onOutput?.(message.output, message.done, message.total);
          break;
        case "merged":
          merged = message.outcome;
          break;
        case "finished":
          own.terminate();
          finish?.(merged);
          break;
        case "failed":
          own.terminate();
          fail?.(new PdfJobError(message.message));
          break;
      }
    };
    own.onerror = (event) => {
      event.preventDefault();
      if (cancelled) return;
      // A worker that never started (no module workers here) hands the job to the page.
      if (!started) {
        void onPage();
        return;
      }
      own.terminate();
      fail?.(new PdfJobError(isTooBig(event.message) || !event.message ? tooBig : "Something went wrong. Try again."));
    };
    try {
      own.postMessage(job);
    } catch {
      void onPage();
    }
  }

  return {
    result,
    cancel() {
      if (cancelled) return;
      cancelled = true;
      worker?.terminate();
      fail?.(new PdfJobCancelled());
    },
  };
}

/** Merges the sources in a worker. `cancel()` stops it at once. */
export function runMerge(
  sources: MergeSource[],
  settings: MergeSettings,
  onProgress: (value: number, label: string) => void,
): PdfJobRun<MergeOutcome> {
  const job = run({ kind: "merge", sources, settings }, { onProgress });
  return {
    result: job.result.then((outcome) => {
      if (!outcome) throw new PdfJobError("The PDF could not be merged. Try again.");
      return outcome;
    }),
    cancel: job.cancel,
  };
}

/** Splits the file in a worker; each finished part arrives through `onOutput` as soon as it is written. */
export function runSplit(
  file: Blob,
  groups: { name: string; pages: number[] }[],
  keepMetadata: boolean,
  onOutput: (output: SplitOutput, done: number, total: number) => void,
): PdfJobRun<void> {
  const job = run({ kind: "split", file, groups, keepMetadata }, { onOutput });
  return { result: job.result.then(() => undefined), cancel: job.cancel };
}
