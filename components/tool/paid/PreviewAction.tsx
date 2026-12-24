"use client";

import { Clock } from "lucide-react";
import { PrimaryAction } from "@/components/tool/kit";

/**
 * Run button of a tool that is not ready yet. It says so and asks
 * for nothing: no account, no upload, no credits.
 */
export function PreviewAction() {
  return (
    <PrimaryAction
      label="Coming soon"
      icon={<Clock size={17} strokeWidth={2} aria-hidden />}
      disabled
      hint="A preview. Nothing is uploaded, no credits are used."
    />
  );
}
