/**
 * Merges and splits PDFs off the page, so the page stays responsive however big the files are. One job
 * per worker: the page ends the worker when the job is done or cancelled, which frees all its memory.
 */
import { mergePdfs } from "../merge/merge-engine";
import { splitPdf } from "../split/split-engine";
import { TOO_BIG, TOO_BIG_TO_SPLIT, isTooBig } from "../too-big";
import type { PdfJob, PdfJobMessage } from "./pdf-jobs";

const scope = self as unknown as {
  postMessage(message: PdfJobMessage): void;
  onmessage: ((event: MessageEvent<PdfJob>) => void) | null;
};

const KNOWN = new Set(["MergeFileError", "SplitError"]);

function messageOf(error: unknown, job: PdfJob): string {
  const named = error as { name?: string; message?: string } | null;
  if (named?.name && KNOWN.has(named.name) && named.message) return named.message;
  if (isTooBig(error)) return job.kind === "split" ? TOO_BIG_TO_SPLIT : TOO_BIG;
  return job.kind === "merge"
    ? "The PDF could not be merged. Try again."
    : "Something went wrong while splitting. Try again.";
}

async function run(job: PdfJob) {
  scope.postMessage({ type: "started" });
  try {
    if (job.kind === "merge") {
      const outcome = await mergePdfs(job.sources, job.settings, (value, label) =>
        scope.postMessage({ type: "progress", value, label }),
      );
      scope.postMessage({ type: "merged", outcome });
    } else {
      await splitPdf(job.file, job.groups, { keepMetadata: job.keepMetadata }, (output, done, total) =>
        scope.postMessage({ type: "output", output, done, total }),
      );
    }
    scope.postMessage({ type: "finished" });
  } catch (error) {
    scope.postMessage({ type: "failed", message: messageOf(error, job) });
  }
}

scope.onmessage = (event) => {
  void run(event.data);
};
