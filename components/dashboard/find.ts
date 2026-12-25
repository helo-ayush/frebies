import type { Tool } from "@/lib/registry/tools";
import { searchTools } from "@/lib/search/tools";

/** What people call a job, and the word the tools use for it. */
const SAME: Record<string, string> = {
  smaller: "compress", small: "compress", lighter: "compress", shrink: "compress", reduce: "compress",
  bigger: "upscale", larger: "upscale", enlarge: "upscale", sharper: "upscale", blurry: "upscale",
  photo: "image", photos: "image", picture: "image", pictures: "image", pic: "image", img: "image",
  join: "merge", combine: "merge", separate: "split", cut: "trim", shorten: "trim", shorter: "trim",
  change: "convert", turn: "convert", song: "audio", music: "audio", sound: "audio", karaoke: "vocal", singing: "vocal",
  subtitles: "transcribe", captions: "transcribe", write: "edit", sign: "edit pdf", scanned: "ocr", translate: "dubbing", read: "text to speech",
};

/** Tools for a few words. When they fit no tool together, everyday words are swapped for the tools' own, then each word counts alone. */
export function findTools(text: string, limit: number): Tool[] {
  const straight = searchTools(text, limit);
  if (straight.length) return straight;
  const words = text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const swapped = words.map((word) => SAME[word] ?? word);
  const together = searchTools(swapped.join(" "), limit);
  if (together.length) return together;
  // The word that fits the fewest tools says the most.
  const each = swapped.map((word) => searchTools(word, limit)).filter((found) => found.length).sort((a, b) => a.length - b.length);
  return [...new Set(each.flat())].slice(0, limit);
}
