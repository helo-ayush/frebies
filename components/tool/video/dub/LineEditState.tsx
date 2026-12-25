"use client";

import { Loader2 } from "lucide-react";
import { Note } from "@/components/tool/kit";
import type { DubJobSnapshot } from "@/lib/video/dub-types";

/** Shows that changed lines are being voiced, or why the last change failed. */
export function LineEditState({ job }: { job: DubJobSnapshot }) {
  if (job.editing) {
    return (
      <p role="status" className="my-2 flex items-center gap-2.5 text-[14.5px] text-ink">
        <Loader2 size={16} className="animate-spin" aria-hidden />
        {job.stageLabel}
      </p>
    );
  }
  if (job.lastEditError) {
    return (
      <Note tone="error" className="my-2">
        {job.lastEditError}
      </Note>
    );
  }
  return null;
}
