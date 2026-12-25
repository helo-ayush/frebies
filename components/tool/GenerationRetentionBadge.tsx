"use client";

import { formatRemainingHoursVerbose, formatRemainingWindow, getRetentionTone } from "@/lib/storage/retention";

/** Quiet words while there is time; a colour only once the last hours run. */
const TONE_STYLES = {
  healthy: "text-muted",
  warning: "bg-accent-soft px-2.5 text-accent-text",
  critical: "bg-danger-soft px-2.5 text-danger",
  expired: "bg-danger-soft px-2.5 text-danger",
} as const;

/** How long a finished file still lies on the server. */
export function GenerationExpiryBadge({ expiresAt, nowMs }: { expiresAt: number | null | undefined; nowMs: number }) {
  if (!expiresAt) return null;
  return (
    <span
      title={formatRemainingHoursVerbose(expiresAt, nowMs)}
      className={`fb-num inline-flex h-6 items-center whitespace-nowrap rounded-full text-[13px] font-medium ${TONE_STYLES[getRetentionTone(expiresAt, nowMs)]}`}
    >
      {formatRemainingWindow(expiresAt, nowMs)}
    </span>
  );
}

/** One line over a list of finished files: how long they are kept. */
export function GenerationStorageNotice({ ttlHours = 24, noun = "Generated audio" }: { ttlHours?: number; noun?: string }) {
  const stayVerb = noun.trim().toLowerCase().endsWith("s") ? "stay" : "stays";
  return (
    <p className="text-[14px] leading-[1.45] text-muted">
      {noun} {stayVerb} saved for <span className="fb-num font-medium text-ink">{ttlHours} hours</span>. Older items may be cleared earlier when space is needed.
    </p>
  );
}
