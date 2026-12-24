"use client";

import { useState } from "react";
import { Reorder, useDragControls } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  FileText,
  GripVertical,
  Loader2,
  X,
} from "lucide-react";
import { ToolIcon, ToolText, Segmented } from "@/components/tool/kit";
import { formatBytes, pagesOf, parseRanges, rangeLabel } from "../model";
import type { MergeQueueItem } from "./useMergeQueue";

const ROTATIONS = [0, 90, 180, 270];

export function MergeDocRow({
  item,
  index,
  total,
  locked,
  onRangeChange,
  onRotationChange,
  onMove,
  onRemove,
}: {
  item: MergeQueueItem;
  index: number;
  total: number;
  locked: boolean;
  onRangeChange: (id: string, value: string) => void;
  onRotationChange: (id: string, rotation: number) => void;
  onMove: (id: string, delta: number) => void;
  onRemove: (id: string) => void;
}) {
  const controls = useDragControls();
  const [expanded, setExpanded] = useState(false);
  const reading = item.status === "reading";

  const parsed = reading ? [] : parseRanges(item.range, item.pageCount);
  const rangeInvalid = !reading && parsed.length === 0;
  const allSelected = !reading && item.pages.length === item.pageCount;
  const odds = rangeLabel(pagesOf(item.pageCount).filter((page) => page % 2 === 1), true);
  const evens = rangeLabel(pagesOf(item.pageCount).filter((page) => page % 2 === 0), true);

  const summary = reading
    ? "Reading pages…"
    : [
        allSelected
          ? `${item.pageCount} page${item.pageCount === 1 ? "" : "s"}`
          : `${item.pages.length === 1 ? "Page" : "Pages"} ${rangeLabel(item.pages)} of ${item.pageCount}`,
        formatBytes(item.size),
        item.rotation !== 0 ? `rotated ${item.rotation}°` : null,
      ]
        .filter(Boolean)
        .join(" · ");

  return (
    <Reorder.Item
      value={item}
      dragListener={false}
      dragControls={controls}
      whileDrag={{ zIndex: 5, boxShadow: "0 12px 32px rgba(0, 0, 0, 0.22)" }}
      className="relative list-none border-b border-line bg-panel"
    >
      <div className="flex items-center gap-3 py-2.5 pl-1.5 pr-2 sm:gap-4 sm:pl-2 sm:pr-3">
        <button
          type="button"
          aria-label={`Drag ${item.name} to reorder`}
          title="Drag to reorder"
          disabled={locked}
          onPointerDown={(event) => {
            if (!locked) controls.start(event);
          }}
          className="-mr-2 flex h-14 w-9 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-faint transition-colors hover:bg-hover hover:text-ink active:cursor-grabbing disabled:pointer-events-none disabled:opacity-40 sm:-mr-2.5"
        >
          <GripVertical size={16} aria-hidden />
        </button>

        <span className="fb-num w-4 shrink-0 text-center text-[13px] text-faint max-sm:hidden">{index + 1}</span>

        <span className="relative grid h-[58px] w-[44px] shrink-0 place-items-center">
          {item.thumbnail ? (
            <img
              src={item.thumbnail.dataUrl}
              alt=""
              draggable={false}
              className="block max-h-[58px] max-w-[44px] rounded-[4px] bg-white shadow-[0_0_0_1px_rgb(0_0_0/0.14)]"
            />
          ) : (
            <span className="grid h-full w-full place-items-center rounded-[4px] bg-hover text-faint">
              {reading || item.thumbnailState === "loading" ? null : <FileText size={18} aria-hidden />}
            </span>
          )}
          {reading || item.thumbnailState === "loading" ? (
            <span className="absolute inset-0 grid place-items-center">
              <Loader2 size={16} className={`animate-spin ${item.thumbnail ? "text-neutral-600" : "text-muted"}`} aria-hidden />
            </span>
          ) : null}
        </span>

        <div className="min-w-0 flex-1">
          <p className="truncate text-[14.5px] font-medium" title={item.name}>
            {item.name}
          </p>
          <p className="fb-num mt-0.5 truncate text-[13px] text-muted" title={summary}>
            {summary}
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <span className="flex gap-0.5 max-sm:hidden">
            <ToolIcon
              label={`Move ${item.name} earlier`}
              onClick={() => onMove(item.id, -1)}
              disabled={locked || reading || index === 0}
            >
              <ArrowUp size={16} aria-hidden />
            </ToolIcon>
            <ToolIcon
              label={`Move ${item.name} later`}
              onClick={() => onMove(item.id, 1)}
              disabled={locked || reading || index === total - 1}
            >
              <ArrowDown size={16} aria-hidden />
            </ToolIcon>
          </span>
          <button
            type="button"
            onClick={() => setExpanded((open) => !open)}
            disabled={reading || locked}
            aria-expanded={expanded}
            data-slot="row-trigger"
            aria-label={expanded ? `Hide options for ${item.name}` : `Show options for ${item.name}`}
            title="Pages and rotation"
            className={`inline-flex h-9 items-center justify-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors disabled:pointer-events-none disabled:opacity-35 max-sm:h-10 max-sm:w-10 max-sm:px-0 ${
              expanded ? "bg-active text-ink" : "text-muted hover:bg-hover hover:text-ink"
            }`}
          >
            <span className="max-sm:sr-only lg:max-xl:sr-only">Pages</span>
            <ChevronDown size={16} className={`transition-transform ${expanded ? "rotate-180" : ""}`} aria-hidden />
          </button>
          <ToolIcon
            label={`Remove ${item.name}`}
            slot="doc-remove"
            onClick={() => onRemove(item.id)}
            disabled={locked}
            className="max-sm:h-10 max-sm:w-10"
          >
            <X size={16} aria-hidden />
          </ToolIcon>
        </div>
      </div>

      {expanded && !reading && (
        <div className="grid gap-x-8 gap-y-5 px-4 pb-5 pt-1.5 md:max-lg:grid-cols-[minmax(0,1fr)_240px] xl:grid-cols-[minmax(0,1fr)_240px] sm:pl-[142px] sm:pr-5">
          <div className="flex gap-2 sm:hidden">
            <ToolText
              className="!h-10 flex-1 justify-center"
              icon={<ArrowUp size={15} aria-hidden />}
              onClick={() => onMove(item.id, -1)}
              disabled={locked || index === 0}
            >
              Move up
            </ToolText>
            <ToolText
              className="!h-10 flex-1 justify-center"
              icon={<ArrowDown size={15} aria-hidden />}
              onClick={() => onMove(item.id, 1)}
              disabled={locked || index === total - 1}
            >
              Move down
            </ToolText>
          </div>

          <div>
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor={`range-${item.id}`} className="text-[13.5px] font-medium">
                Pages to keep
              </label>
              <span className="fb-num text-[13px] text-faint">
                {item.pages.length} of {item.pageCount}
              </span>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              <input
                id={`range-${item.id}`}
                value={item.range}
                onChange={(event) => onRangeChange(item.id, event.target.value)}
                disabled={locked}
                placeholder="1-3, 5"
                spellCheck={false}
                inputMode="text"
                aria-invalid={rangeInvalid || undefined}
                aria-describedby={`range-hint-${item.id}`}
                className={`fb-input fb-num !h-9 !w-auto min-w-[120px] flex-1 ${rangeInvalid ? "!border-danger" : ""}`}
              />
              <span className="flex gap-1.5">
                <ToolText
                  className="!h-9"
                  disabled={locked}
                  onClick={() => onRangeChange(item.id, item.pageCount === 1 ? "1" : `1-${item.pageCount}`)}
                >
                  All
                </ToolText>
                <ToolText
                  className="!h-9"
                  disabled={locked || item.pageCount < 2}
                  onClick={() => onRangeChange(item.id, odds)}
                >
                  Odd
                </ToolText>
                <ToolText
                  className="!h-9"
                  disabled={locked || !evens || item.pageCount < 2}
                  onClick={() => onRangeChange(item.id, evens)}
                >
                  Even
                </ToolText>
              </span>
            </div>
            <p
              id={`range-hint-${item.id}`}
              className={`mt-2 text-[13px] ${rangeInvalid ? "text-danger" : "text-faint"}`}
            >
              {rangeInvalid ? "Enter page numbers like 1-3, 6." : "Use dashes and commas, like 1-3, 5."}
            </p>
          </div>

          <div>
            <span className="text-[13.5px] font-medium">Rotate pages</span>
            <Segmented
              label={`Rotate pages of ${item.name}`}
              className="mt-2"
              disabled={locked}
              options={ROTATIONS.map((angle) => ({ value: String(angle), label: `${angle}°` }))}
              value={String(item.rotation)}
              onChange={(angle) => onRotationChange(item.id, Number(angle))}
            />
          </div>
        </div>
      )}
    </Reorder.Item>
  );
}
