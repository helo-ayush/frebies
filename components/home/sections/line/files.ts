/** Really does the four jobs to the sample picture, in the visitor's browser. Every number in this section is read off these files. */
import { buildPdfFromBlobs } from "@/lib/image/pdf";
import { Press } from "../../bench/press";
import meadow from "./meadow.webp";
import night from "./night.webp";
import sea from "./sea.webp";
import { CUT, PICTURE } from "./track";

export const PICTURES = [meadow.src, night.src, sea.src];
/** From the untouched JPG to the pressed one. Each is a file of its own. */
const QUALITY = [1, 0.97, 0.94, 0.9, 0.84, 0.76, 0.66];

export interface Facts {
  /** Bytes at every step of the pressing; the first is the file as it came. */
  pressed: number[];
  /** What the converter wrote, and what kind it is. */
  converted: number; kind: string;
  cropped: number;
  bound: number; pages: number;
}

const NAME: Record<string, string> = { "image/jpeg": "JPG", "image/png": "PNG", "image/webp": "WebP" };
/** Two decimals of a point are plenty: 1080 pixels at 144 to the inch. */
const POINTS = 540;

export async function work(): Promise<Facts> {
  const [first, ...others] = await Promise.all(PICTURES.map((src) => fetch(src).then((r) => r.blob())));
  const press = new Press();
  try {
    const open = async (blob: Blob) => { const o = await press.open(blob); o.view.close(); return o; };
    const jpg = async (quality: number) => (await press.make({ type: "image/jpeg", quality })).blob;
    await open(first);
    const pressed: Blob[] = [];
    for (const q of QUALITY) pressed.push(await jpg(q));
    // Each machine gets what the last one made.
    await open(pressed[pressed.length - 1]);
    const converted = await press.make({ type: "image/webp", quality: 0.78 });
    await open(converted.blob);
    const cropped = await press.make({ type: converted.type as "image/webp", quality: 0.78, region: CUT });
    const pages = [];
    for (const blob of [cropped.blob, ...others]) {
      const o = await open(blob);
      pages.push({ jpeg: await jpg(0.85), pixelWidth: o.width, pixelHeight: o.height, widthPt: POINTS, heightPt: POINTS });
    }
    return { pressed: pressed.map((b) => b.size), converted: converted.blob.size, kind: NAME[converted.type] ?? "PNG", cropped: cropped.blob.size, bound: buildPdfFromBlobs(pages).size, pages: pages.length };
  } finally { press.close(); }
}

/** How thick each state of the picture is, next to the first: a block's volume is its file. */
export function thickness(f: Facts) {
  const one = f.pressed[0], left = (CUT.w * CUT.h) / (PICTURE.w * PICTURE.h);
  return { pressed: f.pressed.map((b) => b / one), converted: f.converted / one, cropped: f.cropped / one / left };
}
