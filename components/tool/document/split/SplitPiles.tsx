"use client";

import type { CSSProperties } from "react";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { Download } from "lucide-react";
import { downloadBlob } from "@/lib/image/encode";
import { FileName } from "../DocumentKit";
import { formatBytes, rangeLabel } from "../model";
import { PaperPile, chance } from "../PaperPile";
import { CELL, sheetWidth, useFitGrid, usePagePicture } from "../PdfPages";
import type { SplitOutput } from "./split-engine";

/** The new files as piles of paper: they part from the middle of the desk, where the document lay. */
export function SplitPiles({ pdf, outputs, baseName, onRead }: { pdf: PDFDocumentProxy | null; outputs: SplitOutput[]; baseName: string; onRead: (output: SplitOutput) => void }) {
  const { ref, style, width, columns, gap } = useFitGrid(outputs.length, { foot: 70, min: 128, max: 236, rowGap: 24, across: 2, wide: 46 });
  return (
    <div ref={ref} className="my-auto w-full">
      <ul style={style ?? undefined}>
        {style
          ? outputs.map((output, index) => (
              <li
                key={output.name}
                className={`min-w-0 ${index < 24 ? "ppr-part" : ""}`}
                style={
                  {
                    "--i": Math.min(index, 12),
                    "--from-x": `${Math.round(((Math.min(columns, outputs.length) - 1) / 2 - (index % columns)) * (width + gap) * 0.86)}px`,
                    "--from-y": `${Math.floor(index / columns) * -60}px`,
                    "--from-turn": `${((chance(index) - 0.5) * 14).toFixed(1)}deg`,
                  } as CSSProperties
                }
              >
                <Part pdf={pdf} output={output} seed={index} width={width} baseName={baseName} onRead={() => onRead(output)} />
              </li>
            ))
          : null}
      </ul>
    </div>
  );
}

function Part({ pdf, output, seed, width, baseName, onRead }: { pdf: PDFDocumentProxy | null; output: SplitOutput; seed: number; width: number; baseName: string; onRead: () => void }) {
  const { ref, src, shape } = usePagePicture<HTMLSpanElement>(pdf, output.pages[0] ?? 1, width);
  return (
    <>
      <button type="button" data-light data-slot="viewer-open" onClick={onRead} aria-label={`Read ${output.name}`} title="Read" className="ppr-hit">
        <span ref={ref} className="ppr-slot" style={{ aspectRatio: `1 / ${CELL}` }}>
          <span className="ppr-lean block" style={{ width: sheetWidth(shape), aspectRatio: String(shape) }}>
            <PaperPile src={src} pages={output.pages.length} seed={seed + 3} />
          </span>
        </span>
      </button>
      <div className="mt-3 flex min-h-[46px] items-start gap-1">
        <span className="min-w-0 flex-1 pt-0.5">
          <FileName name={output.name} tail={Math.max(4, Math.min(16, output.name.length - baseName.length))} className="text-[14.5px] font-medium leading-tight" />
          <span className="fb-num mt-1 block truncate text-[13.5px] text-[color:var(--on-room-2)]">
            {output.pages.length === 1 ? "Page" : "Pages"} {rangeLabel(output.pages)} · {formatBytes(output.size)}
          </span>
        </span>
        <button type="button" onClick={() => downloadBlob(output.blob, output.name)} aria-label={`Download ${output.name}`} title="Download this file" className="ppr-bare -mr-1">
          <Download size={17} strokeWidth={1.9} aria-hidden />
        </button>
      </div>
    </>
  );
}
