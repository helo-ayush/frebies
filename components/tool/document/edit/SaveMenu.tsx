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

const PICTURES: readonly Format[] = ["png", "jpg", "webp"];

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
          className="fb-run h-full !min-h-0 min-w-0 flex-1 !px-3.5 !text-[13.5px]"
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
  const pictures = others.filter((kind) => PICTURES.includes(kind.value));
  const documents = others.filter((kind) => !PICTURES.includes(kind.value));
  const why = origin?.why ?? "Keeps every page exactly as it looks";
  return (
    <div className="p-1.5">
      <button
        type="button"
        data-slot="primary-action"
        data-tone="done"
        onClick={() => onSave(best.value)}
        className="group flex w-full items-center gap-3 rounded-lg bg-hover p-2.5 pr-3.5 text-left transition-colors hover:bg-active"
      >
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-md bg-raised shadow-[0_0_0_1px_rgb(var(--c-line-strong))]">
          <FileText size={19} strokeWidth={1.9} aria-hidden />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-semibold leading-5">Save as {best.label}</span>
          <span className="block text-[12.5px] leading-[18px] text-muted">{why}</span>
        </span>
        <Download size={17} strokeWidth={1.9} aria-hidden className="shrink-0 text-muted transition-colors group-hover:text-ink" />
      </button>
      <p className="px-2.5 pb-1 pt-3.5 text-[12px] font-medium text-faint">Documents</p>
      <div className="grid grid-cols-2 gap-x-1">
        {documents.map((kind, i) => (
          <button
            key={kind.value}
            type="button"
            title={kind.hint}
            data-slot="primary-action"
            data-tone="done"
            onClick={() => onSave(kind.value)}
            className={`flex min-h-[34px] items-center justify-between gap-2 rounded-md px-2.5 text-left text-[13.5px] transition-colors hover:bg-hover [@media(pointer:coarse)]:min-h-[42px] ${i === 0 && documents.length % 2 === 1 ? "col-span-2" : ""}`}
          >
            <span className="min-w-0 truncate">{kind.label}</span>
            <span className="shrink-0 text-[12px] text-faint">.{kind.ext.toLowerCase()}</span>
          </button>
        ))}
      </div>
      <p className="px-2.5 pb-1.5 pt-3 text-[12px] font-medium text-faint">A picture of each page</p>
      <div className="flex gap-1.5 px-2.5 pb-1.5">
        {pictures.map((kind) => (
          <button
            key={kind.value}
            type="button"
            title={kind.hint}
            data-slot="primary-action"
            data-tone="done"
            onClick={() => onSave(kind.value)}
            className="h-[34px] flex-1 rounded-md border border-line-strong text-[13px] font-medium transition-colors hover:bg-hover [@media(pointer:coarse)]:h-[42px]"
          >
            {kind.label}
          </button>
        ))}
      </div>
      <div className="-mx-1.5 my-1.5 border-t border-line" />
      <button
        type="button"
        onClick={onMore}
        className="flex min-h-[36px] w-full items-center justify-between rounded-md px-2.5 text-[13.5px] transition-colors [@media(pointer:coarse)]:min-h-[42px] hover:bg-hover"
      >
        Pages, file size and password
        <ChevronRight size={16} aria-hidden className="text-muted" />
      </button>
    </div>
  );
}
