import Link from "next/link";
import { ToolGlyph } from "@/components/icons/NavGlyph";
import { seamLabel } from "@/components/ui/Seam";
import type { Tool } from "@/lib/registry/tools";

/** What each card says. Short enough to fit without being cut. */
const LINE: Record<string, string> = {
  "/image/convert": "JPG, PNG, WebP, HEIC and more",
  "/image/compress": "Hit an exact file size",
  "/image/resize": "Exact pixels, or crop to a shape",
  "/image/to-pdf": "Photos into one clean PDF",
  "/image/upscaler": "2× or 4× larger, still sharp",
  "/image/remove-background": "Lift the subject off the photo",
  "/document/edit-pdf": "Change text, pictures and pages",
  "/document/merge-pdf": "Several PDFs into one",
  "/document/split-pdf": "Pull out pages or ranges",
  "/document/pdf-to-jpg": "Pages as JPG, PNG or WebP",
  "/document/ocr": "Scans into text you can copy",
  "/document/ai-editor": "Describe the edit you want",
  "/audio/convert": "MP3, WAV, M4A and OGG",
  "/audio/trim": "Cut to the exact moment",
  "/audio/text-to-speech": "Natural voices from your script",
  "/audio/speech-to-text": "Recordings into a transcript",
  "/audio/vocal-remover": "Vocals and music, pulled apart",
  "/video/dubbing": "Your video in a new language",
};

/** A grid of tools: icon, name, one line, and what it costs. */
export function ToolCards({ tools }: { tools: Tool[] }) {
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,250px),1fr))] gap-3">
      {tools.map((tool) => (
        <li key={tool.path} className="min-w-0">
          <Link
            href={tool.path}
            className="flex h-full items-start gap-3.5 rounded-xl border border-line bg-panel p-4 transition-colors hover:border-line-strong hover:bg-hover"
          >
            <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-hover text-ink">
              <ToolGlyph path={tool.path} size={20} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[14.5px] font-semibold leading-5">{tool.name}</span>
              <span className="mt-0.5 block text-[13px] leading-[1.4] text-muted">{LINE[tool.path] ?? tool.tagline}</span>
              <span className={`mt-2 block text-[12.5px] ${tool.tier === "free" ? "text-success" : "text-faint"}`}>
                {tool.status === "soon" ? "Coming soon" : seamLabel(tool)}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
