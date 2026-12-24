"use client";

import { ChevronRight, Download, FileText, Loader2 } from "lucide-react";
import { useEditor, type EditorStore, type Format } from "./store";
import { Caret, Pop } from "./ui";

/** Every kind of file the editor can make, in the order they are offered. */
export const KINDS: { value: Format; label: string; ext: string; hint: string }[] = [
  { value: "pdf", label: "PDF", ext: "PDF", hint: "Exactly as you see it" },
  { value: "docx", label: "Word", ext: "DOCX", hint: "Opens in Word and Google Docs" },
  { value: "odt", label: "OpenDocument", ext: "ODT", hint: "For LibreOffice and others" },
  { value: "rtf", label: "Rich text", ext: "RTF", hint: "Opens in any word processor" },
  { value: "pptx", label: "PowerPoint", ext: "PPTX", hint: "A slide for each page" },
  { value: "xlsx", label: "Excel", ext: "XLSX", hint: "The tables, as sheets" },
  { value: "html", label: "Web page", ext: "HTML", hint: "Opens in any browser" },
  { value: "md", label: "Markdown", ext: "MD", hint: "Plain text with marks" },
  { value: "txt", label: "Plain text", ext: "TXT", hint: "Only the words" },
  { value: "png", label: "PNG", ext: "PNG", hint: "A picture of each page" },
  { value: "jpg", label: "JPG", ext: "JPG", hint: "Smaller pictures of the pages" },
  { value: "webp", label: "WebP", ext: "WEBP", hint: "The smallest pictures" },
];

/** The one key that gives the file back. It opens the kinds of file, the best one first and biggest. */
export function SaveKey({
  store,
  onSave,
  onMore,
}: {
  store: EditorStore;
  onSave: (format: Format) => void;
  /** Pages, size and password. */
  onMore: () => void;
}) {
  const busy = useEditor(store, (s) => s.view.busy);
  const saving = busy?.label.startsWith("Saving") ? busy : null;
  return (
    <Pop
      label="Save"
      width={336}
      align="right"
      button={(open, toggle, ref) => (
        <button
          ref={ref}
          type="button"
          onClick={toggle}
          disabled={Boolean(busy)}
          aria-expanded={open}
          aria-busy={saving ? true : undefined}
          aria-label={saving ? "Saving" : "Save"}
          data-slot="save-key"
          data-sound={open ? "close" : "open"}
          className="fb-run h-full !min-h-0 min-w-0 flex-1 !px-3.5 !text-[14px]"
        >
          {saving ? (
            <span
              aria-hidden
              className="fb-run-fill"
              style={{ width: `${Math.max(6, (saving.progress ?? 0) * 100)}%` }}
            />
          ) : null}
          <span className="fb-run-icon">
            {saving ? <Loader2 className="animate-spin" aria-hidden /> : <Download aria-hidden />}
          </span>
          <span className="fb-run-label">{saving ? "Saving…" : "Save"}</span>
          {saving ? null : <Caret open={open} size={14} />}
        </button>
      )}
    >
      {(close) => (
        <SaveMenu
          store={store}
          onSave={(format) => {
            close();
            onSave(format);
          }}
          onMore={() => {
            close();
            onMore();
          }}
        />
      )}
    </Pop>
  );
}

function SaveMenu({
  store,
  onSave,
  onMore,
}: {
  store: EditorStore;
  onSave: (format: Format) => void;
  onMore: () => void;
}) {
  const origin = useEditor(store, (s) => s.origin);
  const best = KINDS.find((kind) => kind.value === (origin?.format ?? "pdf")) ?? KINDS[0];
  const others = KINDS.filter((kind) => kind !== best);
  const why = origin?.why ?? "Keeps every page exactly as it looks";
  return (
    <div className="p-1.5">
      <button
        type="button"
        data-slot="primary-action"
        data-tone="done"
        onClick={() => onSave(best.value)}
        className="flex w-full items-center gap-3 rounded-lg bg-hover px-3 py-3 text-left transition-colors hover:bg-active"
      >
        <FileText size={22} strokeWidth={1.6} aria-hidden className="shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="block text-[15px] font-semibold leading-tight">Save as {best.label}</span>
          <span className="mt-1 block text-[13px] leading-snug text-muted">{why}</span>
        </span>
        <Download size={17} aria-hidden className="shrink-0" />
      </button>
      <p className="px-3 pb-1 pt-3 text-[12.5px] text-faint">Or save as</p>
      <div className="grid grid-cols-2 gap-x-1">
        {others.map((kind) => (
          <button
            key={kind.value}
            type="button"
            title={kind.hint}
            data-slot="primary-action"
            data-tone="done"
            onClick={() => onSave(kind.value)}
            className="flex min-h-[36px] items-center justify-between gap-2 rounded-md px-3 text-left text-[14px] transition-colors hover:bg-hover [@media(pointer:coarse)]:min-h-[42px]"
          >
            <span className="min-w-0 truncate">{kind.label}</span>
            {kind.label.toUpperCase() === kind.ext ? null : (
              <span className="shrink-0 text-[12px] text-faint">.{kind.ext.toLowerCase()}</span>
            )}
          </button>
        ))}
      </div>
      <div className="mx-3 my-1.5 border-t border-line" />
      <button
        type="button"
        onClick={onMore}
        className="flex min-h-[40px] w-full items-center justify-between rounded-md px-3 text-[14px] font-medium transition-colors hover:bg-hover"
      >
        Pages, file size and password
        <ChevronRight size={16} aria-hidden className="text-muted" />
      </button>
    </div>
  );
}
