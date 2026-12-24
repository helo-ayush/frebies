"use client";

import type { ReactNode } from "react";
import { AudioLines } from "lucide-react";
import { FileRow } from "@/components/tool/kit";
import type { AudioItem } from "./useAudioFile";
import { formatBytes, formatTime } from "./format";

/** The loaded audio file, as the head of its card: name, the facts about it, replace and remove. */
export function AudioFileMeta({
  item,
  formatLabel,
  onReplace,
  onRemove,
  children,
}: {
  item: AudioItem;
  formatLabel?: string;
  onReplace: () => void;
  onRemove: () => void;
  children?: ReactNode;
}) {
  const details = [
    formatLabel,
    formatBytes(item.size),
    item.duration ? formatTime(item.duration) : "reading…",
    item.sampleRate ? `${(item.sampleRate / 1000).toFixed(1)} kHz` : null,
    item.channels ? (item.channels === 1 ? "mono" : "stereo") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <FileRow
      flush
      className="rounded-t-2xl pt-1.5 sm:px-1"
      icon={<AudioLines size={18} strokeWidth={1.9} aria-hidden />}
      name={item.name}
      meta={details}
      onReplace={onReplace}
      onRemove={onRemove}
    >
      {children}
    </FileRow>
  );
}
