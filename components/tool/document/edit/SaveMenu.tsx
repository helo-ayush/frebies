"use client";

import { useEffect, useRef, useState } from "react";
import { ArrowDown, ChevronRight, Download } from "lucide-react";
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
  const saved = useEditor(store, (s) => s.view.saved);
  // A moment of "Saved" each time a file has been given back.
  const [done, setDone] = useState(false);
  const before = useRef(saved);
  useEffect(() => {
    const more = saved > before.current;
    before.current = saved;
    if (!more) return;
    setDone(true);
    const timer = setTimeout(() => setDone(false), 2400);
    return () => clearTimeout(timer);
  }, [saved]);
  return (
    <Pop
      label="Save"
      width={352}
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
          data-busy={saving ? "" : undefined}
          data-done={done && !saving ? "" : undefined}
          className="ped-save w-full items-center justify-center gap-2 pl-[18px] pr-[14px] text-[15px] font-medium"
        >
          {saving ? (
            <span aria-hidden className="ped-save-fill" style={{ transform: `scaleX(${Math.max(0.05, saving.progress ?? 0)})` }} />
          ) : null}
          {saving ? (
            <span key="saving" className="ped-in whitespace-nowrap pr-1">
              Saving…
            </span>
          ) : done ? (
            <span key="done" className="ped-in flex items-center gap-2 whitespace-nowrap pr-1">
              <svg className="ped-tick" width="17" height="17" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M3.4 9.6 7.4 13.4 14.8 5" />
              </svg>
              Saved
            </span>
          ) : (
            <span key="save" className="flex items-center gap-2 whitespace-nowrap">
              <Download size={17} strokeWidth={2} aria-hidden />
              Save
              <Caret open={open} size={14} />
            </span>
          )}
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
    <div className="p-2.5">
      <button type="button" data-slot="primary-action" data-tone="done" onClick={() => onSave(best.value)} className="ped-best">
        <span className="min-w-0 flex-1">
          <span className="app-h2 block !text-[25px]">Save as {best.label}</span>
          <span className="mt-1.5 block text-[13.5px] leading-snug text-[#5a4210]">{why}</span>
        </span>
        <ArrowDown size={24} strokeWidth={1.5} aria-hidden className="ped-drop shrink-0" />
      </button>
      <p className="px-3 pb-1.5 pt-4 text-[13px] text-faint">Documents</p>
      <div className="grid grid-cols-2">
        {documents.map((kind, i) => (
          <button
            key={kind.value}
            type="button"
            title={kind.hint}
            data-slot="primary-action"
            data-tone="done"
            onClick={() => onSave(kind.value)}
            className={`flex min-h-[36px] items-center justify-between gap-2 rounded-[13px] px-3 text-left text-[14px] transition-colors hover:bg-hover [@media(pointer:coarse)]:min-h-[44px] ${i === 0 && documents.length % 2 === 1 ? "col-span-2" : ""}`}
          >
            <span className="min-w-0 truncate">{kind.label}</span>
            <span className="shrink-0 text-[12.5px] text-faint">.{kind.ext.toLowerCase()}</span>
          </button>
        ))}
      </div>
      <p className="px-3 pb-2 pt-3.5 text-[13px] text-faint">A picture of each page</p>
      <div className="flex gap-1.5 px-2">
        {pictures.map((kind) => (
          <button
            key={kind.value}
            type="button"
            title={kind.hint}
            data-slot="primary-action"
            data-tone="done"
            onClick={() => onSave(kind.value)}
            className="ped-soft !h-[38px] flex-1 !px-2 [@media(pointer:coarse)]:!h-11"
          >
            {kind.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        onClick={onMore}
        className="mt-3 flex min-h-[42px] w-full items-center justify-between rounded-[14px] px-3 text-[14px] transition-colors hover:bg-hover [@media(pointer:coarse)]:min-h-[44px]"
      >
        Pages, file size and password
        <ChevronRight size={17} aria-hidden className="text-muted" />
      </button>
    </div>
  );
}
