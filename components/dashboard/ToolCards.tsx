import Link from "next/link";
import { Clay } from "@/components/clay/Clay";
import { roomOf } from "@/components/clay/rooms";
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
  "/document/edit-pdf": "Click any text and type",
  "/document/merge-pdf": "Several PDFs into one",
  "/document/split-pdf": "Pull out pages or ranges",
  "/document/pdf-to-jpg": "Pages as JPG, PNG or WebP",
  "/document/ocr": "Make a scan searchable",
  "/document/ai-editor": "Describe the edit you want",
  "/audio/convert": "MP3, WAV, M4A and OGG",
  "/audio/trim": "Cut to the exact moment",
  "/audio/text-to-speech": "Natural voices for your script",
  "/audio/speech-to-text": "Recordings into a transcript",
  "/audio/vocal-remover": "Split vocals from music",
  "/video/dubbing": "Your video in a new language",
};

export const lineOf = (tool: Tool) => LINE[tool.path] || tool.tagline;

/** One line more for the big card of a shelf. */
export const LEAD_LINE: Record<string, string> = {
  "/image/compress": "Name a size, like 100 KB, and it gets there. The picture stays sharp.",
  "/document/edit-pdf": "Click any text and type. Sign, draw, fill in forms and move pages.",
  "/video/dubbing": "Hear a video in another language, in the speaker's own voice.",
};

/**
 * A tool as a small stage: its clay object does the job when the card is hovered, and the card fills with the colour of
 * its room from where the cursor came in (app/app-theme.css .tool-card). `lead` cards are big and stand in colour from the start.
 */
export function ToolCard({ tool, lead = false, className = "" }: { tool: Tool; lead?: boolean; className?: string }) {
  const price = tool.status === "soon" ? "Soon" : seamLabel(tool);
  return (
    <Link href={tool.path} data-light data-clay-area data-room={roomOf(tool.path)} data-lead={lead || undefined} className={`tool-card ${className}`}>
      <span className="tool-flood" aria-hidden />
      <span className="tool-stage">
        <Clay name={tool.path} eager fit={{ grow: lead ? 1.04 : 1.1 }} />
      </span>
      <span className="tool-words">
        <span className="tool-name">{tool.name}</span>
        <span className="tool-price">{price}</span>
        <span className="tool-line">{(lead && LEAD_LINE[tool.path]) || lineOf(tool)}</span>
      </span>
    </Link>
  );
}

/** A shelf of tools. With `lead`, that one takes four places; `flip` puts it on the right. */
export function ToolCards({ tools, lead, flip = false }: { tools: Tool[]; lead?: string; flip?: boolean }) {
  const big = lead ? tools.find((tool) => tool.path === lead) : undefined;
  const rest = big ? tools.filter((tool) => tool !== big) : tools;
  return (
    <ul className="tool-shelf" data-flip={flip || undefined} data-few={!big && tools.length < 3 ? "" : undefined}>
      {big ? (
        <li className="is-lead">
          <ToolCard tool={big} lead />
        </li>
      ) : null}
      {rest.map((tool) => (
        <li key={tool.path}>
          <ToolCard tool={tool} />
        </li>
      ))}
    </ul>
  );
}
