import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { ToolArt } from "@/components/dashboard/ToolArt";
import { seamLabel } from "@/components/ui/Seam";
import type { Tool } from "@/lib/registry/tools";

/** What each card says. Short enough to fit without being cut. */
const LINE: Record<string, string> = {
  "/image/convert": "JPG, PNG, WebP and HEIC",
  "/image/compress": "Hit an exact file size",
  "/image/resize": "Exact pixels or a shape",
  "/image/to-pdf": "Photos into one clean PDF",
  "/image/upscaler": "2× or 4× larger, still sharp",
  "/image/remove-background": "Cut out the subject",
  "/document/edit-pdf": "Change text, pictures and pages",
  "/document/merge-pdf": "Several PDFs into one",
  "/document/split-pdf": "Pull out pages or ranges",
  "/document/pdf-to-jpg": "Pages as JPG, PNG or WebP",
  "/document/ocr": "Make scans searchable, or copy their text",
  "/document/ai-editor": "Describe the edit you want",
  "/audio/convert": "MP3, WAV, M4A and OGG",
  "/audio/trim": "Cut to the exact moment",
  "/audio/text-to-speech": "Natural voices for your script",
  "/audio/speech-to-text": "Recordings into a transcript",
  "/audio/vocal-remover": "Split vocals from music",
  "/video/dubbing": "Your video in a new language",
};

const CARD = "app-light group flex h-full overflow-hidden rounded-2xl border border-line bg-panel";

function Price({ tool, className = "" }: { tool: Tool; className?: string }) {
  const soon = tool.status === "soon";
  return <span className={`shrink-0 whitespace-nowrap text-[12.5px] font-medium text-muted ${className}`}>{soon ? "Soon" : seamLabel(tool)}</span>;
}

const priced = (tool: Tool) => tool.status !== "soon" && tool.tier !== "free";

/** A grid of tools: a scene of the job, the name, the price and one line. */
export function ToolCards({ tools }: { tools: Tool[] }) {
  // Three to a row; when two are left over they share the last row, so it has no hole.
  const wideFrom = tools.length > 2 && tools.length % 3 === 2 ? tools.length - 2 : tools.length;
  return (
    <ul className="grid gap-4 max-sm:gap-2.5 sm:grid-cols-2 xl:grid-cols-6">
      {tools.map((tool, index) => (
        <li key={tool.path} className={`min-w-0 ${index >= wideFrom ? "xl:col-span-3" : "xl:col-span-2"}`}>
          <Link href={tool.path} data-light className={`${CARD} max-sm:items-center sm:flex-col`}>
            <ToolArt path={tool.path} className="shrink-0 max-sm:h-[82px] max-sm:w-[132px] sm:h-[156px]" />
            <span className="min-w-0 flex-1 px-4 py-3 sm:flex-none sm:pb-4 sm:pt-3.5">
              <span className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-[15px] font-semibold tracking-[-0.018em]">{tool.name}</span>
                {/* On phones only the short "Free" and "Soon" fit beside the name; a price goes on its own line. */}
                <Price tool={tool} className={priced(tool) ? "max-sm:hidden" : ""} />
              </span>
              <span className="mt-0.5 block truncate text-[13px] text-muted">{LINE[tool.path] ?? tool.tagline}</span>
              {priced(tool) ? <Price tool={tool} className="mt-0.5 block sm:hidden" /> : null}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The two biggest tools, half a page each. */
export function FeaturedTools({ tools, words }: { tools: Tool[]; words: Record<string, string> }) {
  return (
    <ul className="grid gap-4 max-sm:gap-2.5 md:grid-cols-2">
      {tools.map((tool) => (
        <li key={tool.path} className="min-w-0">
          <Link href={tool.path} data-light className={`${CARD} flex-col`}>
            <ToolArt path={tool.path} className="h-[clamp(168px,19vw,236px)]" />
            <span className="flex items-end gap-4 px-5 pb-5 pt-4">
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2.5">
                  <span className="text-[18px] font-semibold tracking-[-0.025em]">{tool.name}</span>
                  <Price tool={tool} />
                </span>
                <span className="mt-1 block text-[14px] leading-[1.45] text-muted">{words[tool.path] ?? tool.tagline}</span>
              </span>
              <ArrowRight
                size={20}
                strokeWidth={1.9}
                aria-hidden
                className="mb-0.5 shrink-0 text-faint transition-[transform,color] duration-300 group-hover:translate-x-1 group-hover:text-ink"
              />
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
