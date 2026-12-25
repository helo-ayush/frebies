/** Where things stand on the stage, in CSS pixels from its top left corner. Shared by the page and the drawing. */
export type JobName = "compress" | "convert" | "crop" | "sound";
export const JOBS: JobName[] = ["compress", "convert", "crop", "sound"];
export interface Rect { x0: number; y0: number; x1: number; y1: number }
export const WHOLE: Rect = { x0: 0, y0: 0, x1: 1, y1: 1 };
export const BARS = 54;

export function plan(width: number, job: JobName) {
  const phone = width < 700;
  if (phone) return { phone, cx: width / 2, maxW: width - 84, maxH: 176, shelf: 416, rail: [46, width - 46] as [number, number], tall: 190 };
  const edge = job === "compress" ? 46 : 72;
  return {
    phone,
    cx: width * 0.645,
    maxW: Math.min(440, width * 0.39),
    maxH: 264,
    shelf: 358,
    rail: (job === "sound" ? [width * 0.4, width - 72] : [edge, width - edge]) as [number, number],
    tall: 262,
  };
}

/** Compress: the knob's place on the rail to an encoder quality. The far right end is the untouched file. */
export const qualityAt = (t: number) => 0.02 + 0.78 * Math.pow(t / 0.97, 1.15);
export const UNTOUCHED = 0.97;
