"use client";

import type { ReactNode } from "react";
import { FileChip } from "@/components/tool/viewer/StageHead";
import "@/components/tool/document/paper.css";
import type { AudioItem } from "./useAudioFile";
import { formatBytes, formatTime } from "./format";
import "./sound.css";

/** The loaded sound in a cream pill over the room, with the facts about it, replace and remove. */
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
  /** Stands on the right, e.g. a `RoomSwitch`. */
  children?: ReactNode;
}) {
  const details = [
    formatLabel,
    formatBytes(item.size),
    item.duration ? formatTime(item.duration) : null,
    item.sampleRate ? `${(item.sampleRate / 1000).toFixed(1)} kHz` : null,
    item.channels ? (item.channels === 1 ? "mono" : "stereo") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="vw-head">
      <FileChip name={item.name} meta={details} onReplace={onReplace} onRemove={onRemove} className="ppr-cream" />
      {children}
    </div>
  );
}
