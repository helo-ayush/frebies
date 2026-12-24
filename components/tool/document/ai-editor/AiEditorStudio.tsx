"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { AppIcon } from "@/components/icons/AppIcon";
import { RailSection } from "@/components/tool/studio/RailSection";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { FileRow, Note, StudioFrame, StudioStage, ToolText } from "@/components/tool/kit";
import { FileBadge, SelectRow, StageProblem, StageWait, ToggleRow } from "../DocumentKit";
import { PdfDropzone } from "../PdfDropzone";
import { usePdfDocument } from "../PdfPages";
import { PreviewAction } from "@/components/tool/paid/PreviewAction";
import { DropOver } from "@/components/tool/viewer/DropOver";
import { PdfReader } from "@/components/tool/viewer/PdfReader";
import { formatBytes } from "../model";
import { usePdfQueue } from "../usePdfQueue";

const EDIT_TYPES = [
  "Rewrite selected text",
  "Find and replace",
  "Summarize document",
  "Translate document",
];

const TONES = ["Keep original", "Professional", "Friendly", "Concise"];
const LANGUAGES = ["Keep original", "English", "Hindi"];

const SUGGESTIONS = ["Make it concise", "Fix the date", "Rewrite a clause"];

export function AiEditorStudio({ maxSizeMB = 25 }: { maxSizeMB?: number }) {
  const {
    activeItem,
    error,
    dragging,
    inputRef,
    openPicker,
    onPick,
    onDragOver,
    onDragLeave,
    onDrop,
    clear,
  } = usePdfQueue({ maxFiles: 1, maxSizeMB });

  const [editType, setEditType] = useState(EDIT_TYPES[0]);
  const [tone, setTone] = useState(TONES[0]);
  const [language, setLanguage] = useState(LANGUAGES[0]);
  const [prompt, setPrompt] = useState("");
  const [preserveLayout, setPreserveLayout] = useState(true);
  const [reviewFirst, setReviewFirst] = useState(true);

  const doc = usePdfDocument(activeItem?.file ?? null);
  const pageCount = doc.pageCount || activeItem?.pages || 0;
  const pagesLabel = `${pageCount} page${pageCount === 1 ? "" : "s"}`;

  return (
    <StudioFrame id="ai-editor" className="max-lg:bg-panel" label="AI PDF editor studio">
      <StudioStage flush>
        <span aria-hidden className="hidden" data-error={error} />

        {!activeItem ? (
          <PdfDropzone
            title="AI PDF Editor is coming soon"
            description="You will describe a change in plain words and check it before you save. For now you can open a PDF and look around."
            buttonLabel="Open a PDF"
            limits={`PDF · up to ${maxSizeMB} MB`}
            note="Nothing is uploaded."
            onChoose={() => openPicker()}
            dragging={dragging}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <Link
              href="/document/edit-pdf"
              className="inline-flex h-10 items-center rounded-md px-3 text-[14px] font-medium text-muted transition-colors hover:bg-hover hover:text-ink"
            >
              <span>
                Need to edit now? Use <span className="text-ink underline underline-offset-4">Edit PDF</span>
              </span>
            </Link>
          </PdfDropzone>
        ) : (
          <div
            className="relative flex min-h-0 flex-1 flex-col"
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
          >
            <FileRow
              flush
              className="border-b border-line"
              icon={<FileBadge />}
              name={activeItem.name}
              meta={`${formatBytes(activeItem.size)} · ${pagesLabel}`}
              onReplace={() => openPicker(activeItem.id)}
              onRemove={clear}
            />

            <div className="grid min-h-0 flex-1 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
              <div className="flex min-h-[44svh] min-w-0 flex-col max-md:order-2 lg:min-h-0">
                {doc.pdf ? (
                  <PdfReader pdf={doc.pdf} pageCount={doc.pageCount} firstPage={doc.firstPage} title={activeItem.name} />
                ) : doc.error ? (
                  <StageProblem>{doc.error}</StageProblem>
                ) : (
                  <StageWait>Opening the PDF…</StageWait>
                )}
              </div>

              <div className="app-desk-edge studio-main min-w-0 p-3 sm:p-4 md:overflow-y-auto md:pl-0">
                <div className="rounded-xl border border-line bg-panel transition-colors has-[textarea:focus]:border-faint">
                  <label htmlFor="pdf-prompt" className="block px-4 pt-4 text-[15px] font-semibold sm:px-5">
                    What should change?
                  </label>
                  <textarea
                    id="pdf-prompt"
                    rows={5}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder="For example: update the payment terms to 14 days and mention the late fee."
                    className="block w-full resize-none bg-transparent px-4 pb-3 pt-2 text-[14.5px] leading-relaxed outline-none placeholder:text-faint focus-visible:outline-none sm:px-5"
                  />
                  <div className="flex flex-wrap items-center gap-1.5 border-t border-line p-3 sm:px-4">
                    {SUGGESTIONS.map((suggestion) => (
                      <ToolText key={suggestion} onClick={() => setPrompt(suggestion)} className="!rounded-full !px-2.5 lg:!h-8">
                        {suggestion}
                      </ToolText>
                    ))}
                  </div>
                </div>

                <Link
                  href="/document/edit-pdf"
                  data-light
                  className="app-light group mt-3 flex items-center gap-3.5 rounded-xl border border-line bg-panel p-3.5 transition-colors hover:border-line-strong sm:px-4"
                >
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-hover text-ink">
                    <AppIcon path="/document/edit-pdf" size={19} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[14px] font-semibold">Need the change today?</span>
                    <span className="mt-0.5 block text-[13px] leading-snug text-muted">
                      Edit PDF works now and is free.
                    </span>
                  </span>
                  <ChevronRight size={16} aria-hidden className="shrink-0 text-faint transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink motion-reduce:transform-none" />
                </Link>
              </div>
            </div>

            {dragging ? <DropOver label="Drop to replace" /> : null}
          </div>
        )}

        <input
          ref={inputRef}
          type="file"
          accept="application/pdf,.pdf"
          tabIndex={-1}
          aria-label="Choose a PDF"
          className="sr-only"
          onChange={onPick}
        />

        {error ? <Note tone="error" className="m-3 shrink-0">{error}</Note> : null}
      </StudioStage>

      <StudioRail
        label="Edit settings"
        action={
          <PreviewAction />
        }
      >
        <RailSection title="Edit">
          <div className="space-y-4">
            <SelectRow label="Edit type" options={EDIT_TYPES} value={editType} onChange={setEditType} />
            <SelectRow label="Tone" options={TONES} value={tone} onChange={setTone} />
            <SelectRow label="Output language" options={LANGUAGES} value={language} onChange={setLanguage} />
          </div>
        </RailSection>

        <RailSection title="Review">
          <div className="space-y-5">
            <ToggleRow
              label="Preserve layout"
              description="Keeps fonts and spacing in place."
              checked={preserveLayout}
              onChange={setPreserveLayout}
            />
            <ToggleRow
              label="Review changes first"
              description="You approve a before and after."
              checked={reviewFirst}
              onChange={setReviewFirst}
            />
          </div>
        </RailSection>
      </StudioRail>
    </StudioFrame>
  );
}
