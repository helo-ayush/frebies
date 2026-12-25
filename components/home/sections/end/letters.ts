/** The name drawn as one even line per letter, so a letter can grow or sink without getting thinner. Heights are measured from the ground. */
export const T = 17;
export const LOW = 140, TALL = 214, ROOF = 262;
type P = [number, number][];

const arc = (cx: number, cy: number, rx: number, ry: number, from: number, to: number, n = 22): P =>
  Array.from({ length: n + 1 }, (_, i) => { const a = ((from + ((to - from) * i) / n) * Math.PI) / 180; return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]; });
/** An upright ring: round when it can be, with straight sides when it is stretched. */
const ring = (l: number, r: number, low: number, top: number) => { const rx = (r - l) / 2, ry = Math.min(rx * 1.02, (top - low) / 2); return { cx: (l + r) / 2, rx, ry, hi: top - ry, lo: low + ry }; };

export interface Letter { at: number; wide: number; rest: number; draw(h: number): P[] }
const H = T / 2;
const SHAPES: Omit<Letter, "at">[] = [
  { wide: 92, rest: TALL, draw: (h) => { const x = 34, r = 42, ry = Math.min(r, h * 0.3), bar = Math.min(LOW - H, h * 0.66); return [[[x, 0], ...arc(x + r, h - H - ry, r, ry, 180, 74)], [[0, bar], [x + 48, bar]]]; } },
  { wide: 74, rest: LOW, draw: (h) => { const x = H, r = 50, ry = Math.min(r, h * 0.42); return [[[x, 0], [x, h]], arc(x + r, h - H - ry, r, ry, 180, 74)]; } },
  { wide: 126, rest: LOW, draw: eee },
  { wide: 128, rest: TALL, draw: (h) => { const x = H, top = Math.min(LOW, h * 0.8) - H, o = ring(x, 128 - H, H, top); return [[[x, 0], [x, h]], [...arc(o.cx, o.hi, o.rx, o.ry, 180, 0), ...arc(o.cx, o.lo, o.rx, o.ry, 0, -180), [x, o.hi]]]; } },
  { wide: T, rest: LOW, draw: (h) => [[[H, 0], [H, h]]] },
  { wide: 126, rest: LOW, draw: eee },
  { wide: 104, rest: LOW, draw: (h) => { const rx = (104 - T) / 2, cx = 52, ry = (h - T) / 4; return [[...arc(cx, h - H - ry, rx, ry, 24, 270, 30), ...arc(cx, H + ry, rx, ry, 90, -156, 30)]]; } },
];
function eee(h: number): P[] { const o = ring(H, 126 - H, H, h - H), mid = (o.hi + o.lo) / 2; return [[[H, mid], [126 - H, mid]], [[126 - H, mid - H], ...arc(o.cx, o.hi, o.rx, o.ry, 0, 180), ...arc(o.cx, o.lo, o.rx, o.ry, 180, 318)]]; }

const GAP = [0, 15, 19, 24, 24, 18, 0];
let x = 0;
export const LETTERS: Letter[] = SHAPES.map((s, i) => { const letter = { ...s, at: x }; x += s.wide + GAP[i]; return letter; });
export const WIDE = x;
/** The button on the i. */
export const DOT = { index: 4, r: 15, gap: 14 };

export function pathOf(letter: Letter, h: number) {
  return letter.draw(Math.max(T * 1.6, h)).map((line) => "M" + line.map(([px, py]) => `${(letter.at + px).toFixed(1)} ${(ROOF - py).toFixed(1)}`).join("L")).join("");
}
