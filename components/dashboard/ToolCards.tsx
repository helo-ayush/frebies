import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { AppIconTile } from "@/components/icons/AppIcon";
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
  "/document/edit-pdf": "Change text and pictures",
  "/document/merge-pdf": "Several PDFs into one",
  "/document/split-pdf": "Pull out pages or ranges",
  "/document/pdf-to-jpg": "Pages as JPG, PNG or WebP",
  "/document/ocr": "Scans into text you can copy",
  "/document/ai-editor": "Describe the edit you want",
  "/audio/convert": "MP3, WAV, M4A and OGG",
  "/audio/trim": "Cut to the exact moment",
  "/audio/text-to-speech": "Natural voices for scripts",
  "/audio/speech-to-text": "Recordings into a transcript",
  "/audio/vocal-remover": "Split vocals from music",
  "/video/dubbing": "Your video in a new language",
};

/** A grid of tools: icon, price, name and one line. */
export function ToolCards({ tools }: { tools: Tool[] }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,300px),1fr))] gap-3 max-sm:gap-2.5">
      {tools.map((tool) => {
        const soon = tool.status === "soon";
        return (
          <li key={tool.path} className="min-w-0">
            <Link
              href={tool.path}
              className="group flex h-full gap-3.5 rounded-xl border border-line bg-panel p-4 transition-[border-color,box-shadow,transform] duration-150 hover:border-line-strong hover:shadow-[0_8px_24px_-12px_rgb(0_0_0/0.25)] motion-safe:hover:-translate-y-px sm:min-h-[140px] sm:flex-col sm:gap-0"
            >
              <span className="flex items-start justify-between">
                <AppIconTile path={tool.path} />
                <Price tool={tool} soon={soon} className="max-sm:hidden" />
              </span>
              <span className="mt-auto flex min-w-0 flex-1 items-end gap-2 max-sm:items-center sm:flex-none sm:pt-5">
                <span className="min-w-0 flex-1">
                  <span className="block text-[14.5px] font-semibold leading-5 tracking-[-0.015em]">{tool.name}</span>
                  <span className="mt-0.5 block truncate text-[13px] leading-5 text-muted">{LINE[tool.path] ?? tool.tagline}</span>
                </span>
                <Price tool={tool} soon={soon} className="sm:hidden" />
                <ChevronRight
                  size={17}
                  strokeWidth={2}
                  aria-hidden
                  className="mb-0.5 shrink-0 text-faint transition-transform duration-150 group-hover:translate-x-0.5 group-hover:text-ink max-sm:hidden"
                />
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Price({ tool, soon, className = "" }: { tool: Tool; soon: boolean; className?: string }) {
  return (
    <span className={`shrink-0 whitespace-nowrap text-[12px] font-medium ${className} ${soon ? "text-faint" : tool.tier === "free" ? "text-success" : "text-muted"}`}>
      {soon ? "Soon" : seamLabel(tool)}
    </span>
  );
}
