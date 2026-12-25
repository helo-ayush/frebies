"use client";

import type { ReactNode } from "react";
import { ArrowLeftRight, Download, LayoutGrid, Plus, X } from "lucide-react";
import { FileThumb } from "@/components/tool/viewer/Filmstrip";
import { ViewTabs, type ViewMode } from "@/components/tool/viewer/ImageViewer";
import "@/components/tool/viewer/viewer.css";
import "./tools.css";

/** How far down the pills reach: the viewer keeps this free above the picture. */
export const PILL_ROOM = 62;

/** The loaded file as a pill floating over its picture: what it is, change it, take it away; and how to look at it. */
export function StageFile({
  src,
  name,
  meta,
  count = 1,
  onAll,
  onAdd,
  onReplace,
  onRemove,
  onSave,
  saveLabel,
  tabs,
  children,
}: {
  src?: string | null;
  name: string;
  meta?: ReactNode;
  /** How many files lie on the table; more than one shows the way back to all of them. */
  count?: number;
  onAll?: () => void;
  /** Put more files beside this one. */
  onAdd?: () => void;
  onReplace: () => void;
  onRemove: () => void;
  /** Take only this one away, in a batch. */
  onSave?: () => void;
  saveLabel?: string;
  tabs?: { mode: ViewMode; onChange: (mode: ViewMode) => void; afterLabel: string } | null;
  /** More things over the stage, such as a big figure. */
  children?: ReactNode;
}) {
  return (
    <div className="ti-over" data-tabs={tabs ? "" : undefined}>
      <div className="ti-file">
        {count > 1 && onAll ? (
          <button type="button" onClick={onAll} aria-label={`Show all ${count} images`} className="vw-pill ti-all">
            <LayoutGrid size={17} strokeWidth={1.8} aria-hidden />
            All {count}
          </button>
        ) : null}
        <div className="vw-pill ti-name">
          <span className="grid h-9 w-9 shrink-0 place-items-center text-muted">
            <FileThumb src={src} />
          </span>
          <p title={name}>
            <span>{name}</span>
            {meta ? <span>{meta}</span> : null}
          </p>
          {onSave ? (
            <button type="button" onClick={onSave} aria-label={saveLabel} title={saveLabel} className="vw-key">
              <Download size={16} strokeWidth={1.9} aria-hidden />
            </button>
          ) : null}
          {onAdd ? (
            <button type="button" onClick={onAdd} aria-label="Add more images" title="Add more images" className="vw-key max-lg:!hidden">
              <Plus size={18} strokeWidth={1.8} aria-hidden />
            </button>
          ) : null}
          <button type="button" onClick={onReplace} aria-label="Replace this file" title="Replace this file" className="vw-key">
            <ArrowLeftRight size={16} strokeWidth={1.9} aria-hidden />
          </button>
          <button type="button" onClick={onRemove} aria-label={`Remove ${name}`} title="Remove" data-slot="file-remove" className="vw-key">
            <X size={17} strokeWidth={1.9} aria-hidden />
          </button>
        </div>
      </div>
      {tabs ? <ViewTabs mode={tabs.mode} onChange={tabs.onChange} afterLabel={tabs.afterLabel} className="vw-pill ti-tabs" /> : null}
      {children}
    </div>
  );
}
