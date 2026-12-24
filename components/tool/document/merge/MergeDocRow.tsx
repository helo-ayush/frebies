"use client";

import { useState } from "react";
import { Reorder, motion, useDragControls } from "motion/react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  GripVertical,
  X,
} from "lucide-react";
import { ToolIcon, ToolText, Segmented } from "@/components/tool/kit";
import { PaperThumb } from "../DocumentKit";
import { formatBytes, pagesOf, parseRanges, rangeLabel } from "../model";
import type { MergeQueueItem } from "./useMergeQueue";

const ROTATIONS = [0, 90, 180, 270];

/** A card comes up off the stage while it is dragged. */
const LIFT = {
  rest: { boxShadow: "0px 0px 0px 0px rgba(0, 0, 0, 0)" },
  lifted: { boxShadow: "0px 18px 40px -12px rgba(0, 0, 0, 0.45)" },
};

export function MergeDocRow({
  item,
  index,
  total,
  locked,
  blankAfter,
  onRangeChange,
  onRotationChange,
  onMove,
  onRemove,
}: {
  item: MergeQueueItem;
  index: number;
  total: number;
  locked: boolean;
  /** A blank page goes in after this file. */
  blankAfter: boolean;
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
      initial={false}
      animate="rest"
      whileDrag="lifted"
      variants={{ rest: { zIndex: 0 }, lifted: { zIndex: 5 } }}
      className="relative list-none"
    >
      <motion.div
        variants={LIFT}
        transition={{ duration: 0.16 }}
        className="group rounded-xl border border-line bg-panel transition-colors hover:border-line-strong"
      >
        <div className="flex items-center gap-3 py-3 pl-1.5 pr-2 sm:gap-4 sm:pl-2 sm:pr-3">
          <button
            type="button"
            aria-label={`Drag ${item.name} to reorder`}
            title="Drag to reorder"
            disabled={locked}
            onPointerDown={(event) => {
              if (!locked) controls.start(event);
            }}
            className="-mr-2 flex h-14 w-8 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-faint transition-colors hover:bg-hover hover:text-ink active:cursor-grabbing disabled:pointer-events-none disabled:opacity-40 max-sm:w-10 max-sm:-mx-1.5"
          >
            <GripVertical size={16} aria-hidden />
          </button>

          <span className="relative">
            <PaperThumb
              src={item.thumbnail?.dataUrl}
              pages={item.pages.length}
              busy={reading || item.thumbnailState === "loading"}
            />
            <span className="fb-num absolute -left-1 bottom-0 grid h-[19px] min-w-[19px] place-items-center rounded-full bg-ink px-1 text-[11.5px] font-semibold leading-none text-on-ink shadow-[0_0_0_2px_rgb(var(--c-panel))]">
              {index + 1}
            </span>
          </span>

          <div className="min-w-0 flex-1">
            <p className="truncate text-[14.5px] font-semibold tracking-[-0.012em]" title={item.name}>
              {item.name}
            </p>
            <p className="fb-num mt-1 truncate text-[13px] text-muted" title={summary}>
              {summary}
            </p>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <span className="flex gap-0.5 transition-opacity duration-150 max-sm:hidden [@media(hover:hover)]:opacity-0 group-focus-within:!opacity-100 group-hover:!opacity-100">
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
        <div className="fb-unfold grid gap-x-8 gap-y-5 border-t border-line px-4 pb-5 pt-4 md:grid-cols-[minmax(0,1fr)_232px] lg:max-xl:grid-cols-1 sm:px-5">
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
      </motion.div>

      {blankAfter ? (
        <p className="flex items-center justify-center gap-3 pt-2.5 text-[12.5px] text-faint">
          <span aria-hidden className="h-px w-10 bg-line-strong" />
          Blank page
          <span aria-hidden className="h-px w-10 bg-line-strong" />
        </p>
      ) : null}
    </Reorder.Item>
  );
}
