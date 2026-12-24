"use client";

import { useState } from "react";
import Link from "next/link";
import { Clock, FileText } from "lucide-react";
import { RailSection } from "@/components/tool/studio/RailSection";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { FileRow, Note, StudioFrame, StudioStage, ToolText } from "@/components/tool/kit";
import { SelectRow, StageProblem, StageWait, ToggleRow } from "../DocumentKit";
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
              icon={<FileText size={17} aria-hidden />}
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

              <div className="studio-main min-w-0 border-line bg-panel p-4 max-md:border-b sm:p-5 md:overflow-y-auto md:border-l">
                <div className="rounded-xl bg-hover p-4">
                  <p className="text-[14px] font-semibold">Coming soon</p>
                  <p className="mt-1 text-[13.5px] leading-relaxed text-muted">
                    This is a preview, so changes cannot be made yet. To edit this PDF today, use{" "}
                    <Link href="/document/edit-pdf" className="font-medium text-ink underline underline-offset-2">
                      Edit PDF
                    </Link>
                    .
                  </p>
                </div>

                <label htmlFor="pdf-prompt" className="mt-6 block text-[15px] font-semibold">
                  What should change?
                </label>
                <textarea
                  id="pdf-prompt"
                  rows={5}
                  value={prompt}
                  onChange={(event) => setPrompt(event.target.value)}
                  placeholder="For example: update the payment terms to 14 days and mention the late fee."
                  className="fb-input mt-2.5 block resize-none leading-relaxed"
                />
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {SUGGESTIONS.map((suggestion) => (
                    <ToolText key={suggestion} onClick={() => setPrompt(suggestion)} className="!h-9 !rounded-full !px-3.5">
                      {suggestion}
                    </ToolText>
                  ))}
                </div>
                <p className="mt-6 text-[13.5px] leading-relaxed text-muted">
                  Each change will be shown next to the original text, and saved as a separate PDF.
                </p>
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
              description="Keeps fonts, spacing and page structure where possible."
              checked={preserveLayout}
              onChange={setPreserveLayout}
            />
            <ToggleRow
              label="Review changes first"
              description="Shows a before and after to approve."
              checked={reviewFirst}
              onChange={setReviewFirst}
            />
          </div>
        </RailSection>
      </StudioRail>
    </StudioFrame>
  );
}
