"use client";

import { useState } from "react";
import Link from "next/link";
import { RailSection } from "@/components/tool/studio/RailSection";
import { StudioRail } from "@/components/tool/studio/StudioRail";
import { StudioFrame, StudioStage } from "@/components/tool/kit";
import { SelectRow, StageProblem, StageWait, ToggleRow } from "../DocumentKit";
import { DeskNote, FilePill, PaperDesk, WORD_LINK } from "../PaperDesk";
import { PdfDropzone } from "../PdfDropzone";
import { usePdfDocument } from "../PdfPages";
import { PreviewAction } from "@/components/tool/paid/PreviewAction";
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
const TRY =
  "min-h-10 rounded-full bg-hover px-4 text-[14px] font-medium transition-[background-color,transform] duration-200 hover:bg-active active:scale-[0.96] aria-pressed:bg-[#fbdf9b] motion-reduce:transition-none";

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
              className="inline-flex h-10 items-center text-[15px]"
            >
              <span>
                Need to edit now? Use <span className={WORD_LINK}>Edit PDF</span>
              </span>
            </Link>
          </PdfDropzone>
        ) : (
          <PaperDesk
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            dropLabel={dragging ? "Drop to replace" : null}
            left={
              <FilePill
                name={activeItem.name}
                meta={doc.error ? formatBytes(activeItem.size) : `${formatBytes(activeItem.size)} · ${pagesLabel}`}
                onReplace={() => openPicker(activeItem.id)}
                onRemove={clear}
              />
            }
            foot={error ? <DeskNote tone="error">{error}</DeskNote> : null}
            footUp
          >
            <div className="grid flex-1 max-md:content-start md:min-h-0 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
              <div className="flex min-h-[56svh] min-w-0 flex-col max-md:order-2 max-md:pt-2 lg:min-h-0">
                {doc.pdf ? (
                  <PdfReader pdf={doc.pdf} pageCount={doc.pageCount} firstPage={doc.firstPage} title={activeItem.name} initialFit="page" />
                ) : doc.error ? (
                  <StageProblem
                    action={
                      <button type="button" onClick={() => openPicker(activeItem.id)} className="fb-btn">
                        Choose another file
                      </button>
                    }
                  >
                    {doc.error}
                  </StageProblem>
                ) : (
                  <StageWait>Opening the PDF…</StageWait>
                )}
              </div>

              <div className="ppr-cream flex min-w-0 flex-col px-3 pb-6 md:min-h-0 md:overflow-y-auto md:pl-0 md:pr-6 lg:pt-[calc(var(--ppr-top)+16px)]">
                {/* The change, written on a sheet of its own. */}
                <div className="ppr-sheet ppr-land flex min-h-[300px] shrink-0 md:min-h-[min(380px,100%)] flex-col !bg-[#fffdf8]">
                  <label htmlFor="pdf-prompt" className="app-h2 relative z-[1] block px-7 pt-7 !text-[clamp(22px,1.9vw,27px)] max-sm:px-6">
                    What should change?
                  </label>
                  <textarea
                    id="pdf-prompt"
                    rows={5}
                    value={prompt}
                    onChange={(event) => setPrompt(event.target.value)}
                    placeholder="For example: update the payment terms to 14 days and mention the late fee."
                    className="relative z-[1] block w-full flex-1 resize-none bg-transparent px-7 pb-3 pt-4 text-[16px] leading-[1.7] outline-none placeholder:text-faint focus-visible:outline-none max-sm:px-6"
                  />
                  <div className="relative z-[1] flex flex-wrap gap-2 px-5 pb-5 max-sm:px-4">
                    {SUGGESTIONS.map((suggestion) => (
                      <button key={suggestion} type="button" aria-pressed={prompt === suggestion} onClick={() => setPrompt(suggestion)} className={TRY}>
                        {suggestion}
                      </button>
                    ))}
                  </div>
                </div>

                <p className="px-2 pt-6 text-[15px] leading-normal">
                  Need the change today?{" "}
                  <Link href="/document/edit-pdf" className={WORD_LINK}>
                    Edit PDF works now and is free
                  </Link>
                </p>
              </div>
            </div>
          </PaperDesk>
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

        {error && !activeItem ? (
          <DeskNote tone="error" over>
            {error}
          </DeskNote>
        ) : null}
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
