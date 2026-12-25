import type { Room } from "@/components/clay/rooms";
import { tools, type Tool } from "@/lib/registry/tools";

/** What can be done with a file someone just dropped, in the words they would use. */
export type Job = { tool: Tool; label: string };

const JOBS: Record<string, [path: string, label: string][]> = {
  image: [
    ["/image/compress", "Make it smaller"],
    ["/image/convert", "Change the format"],
    ["/image/resize", "Resize or crop"],
    ["/image/to-pdf", "Put it in a PDF"],
    ["/image/upscaler", "Make it larger"],
    ["/document/ocr", "Copy its text"],
  ],
  pdf: [
    ["/document/edit-pdf", "Edit it"],
    ["/document/split-pdf", "Take pages out"],
    ["/document/merge-pdf", "Merge it with others"],
    ["/document/pdf-to-jpg", "Turn pages into pictures"],
    ["/document/ocr", "Make the text searchable"],
  ],
  office: [["/document/edit-pdf", "Edit it or save it as a PDF"]],
  audio: [
    ["/audio/trim", "Cut it"],
    ["/audio/convert", "Change the format"],
    ["/audio/speech-to-text", "Turn it into text"],
    ["/audio/vocal-remover", "Split voice and music"],
  ],
  video: [["/video/dubbing", "Dub it in another language"]],
};

/** Tools that check the type and the size of a file themselves say so in the registry; the others take anything of their kind. */
const PICKY = new Set(["/image/upscaler", "/document/ocr", "/audio/speech-to-text", "/audio/vocal-remover", "/video/dubbing"]);

const endingOf = (file: File) => file.name.split(".").pop()?.toUpperCase() ?? "";

export function kindOfFile(file: File): keyof typeof JOBS | null {
  const ending = endingOf(file);
  if (file.type === "application/pdf" || ending === "PDF") return "pdf";
  if (["DOCX", "DOC", "ODT", "RTF", "PPTX", "XLSX", "TXT", "HTML"].includes(ending)) return "office";
  if (file.type.startsWith("image/") || ["HEIC", "HEIF", "AVIF", "TIF", "TIFF", "ICO", "BMP", "SVG"].includes(ending)) return "image";
  if (file.type.startsWith("audio/") || ["MP3", "WAV", "M4A", "OGG"].includes(ending)) return "audio";
  if (file.type.startsWith("video/") || ["MP4", "MOV", "WEBM"].includes(ending)) return "video";
  return null;
}

export function jobsFor(file: File): Job[] {
  const kind = kindOfFile(file);
  if (!kind) return [];
  const ending = endingOf(file).replace("JPEG", "JPG");
  return JOBS[kind].flatMap(([path, label]) => {
    const tool = tools.find((one) => one.path === path);
    if (!tool || tool.status === "soon") return [];
    const { formats, maxSizeMB } = tool.limits;
    if (PICKY.has(path) && (!formats.includes(ending) || (maxSizeMB && file.size > maxSizeMB * 1024 * 1024))) return [];
    return [{ tool, label }];
  });
}

export const roomOfFile = (file: File): Room => {
  const kind = kindOfFile(file);
  return kind === null ? "plain" : kind === "pdf" || kind === "office" ? "document" : (kind as Room);
};

export const sizeOfFile = (bytes: number) =>
  bytes < 1e6 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : bytes < 1e9 ? `${(bytes / 1e6).toFixed(bytes < 1e7 ? 1 : 0)} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
