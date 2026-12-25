/** A picture as one slab of tiles, 24 by 16. Its thickness is the weight of the file. */
import { Color } from "three";
import type { Form } from "./forms";

export const COLS = 24, ROWS = 16, TILES = COLS * ROWS;
export const THICK = 6.4;

export function makeSlab(): Form {
  const n = TILES, f3 = () => new Float32Array((n + 1) * 3); const ivory = new Color("#fff1de");
  const form: Form = { name: "slab", p: f3(), r: f3(), s: f3(), k: new Float32Array((n + 1) * 2), o: new Float32Array((n + 1) * 4), t: new Float32Array((n + 1) * 2), tone: f3(), near: f3(), far: f3(), links: new Int16Array(n * 6).fill(-1), delay: new Float32Array(n), pic: new Uint8Array(n).fill(1), part: new Int16Array(n), a: new Float32Array(n), b: new Float32Array(n), bond: new Float32Array(n), solid: new Int16Array(n), frame: [], spot: new Float32Array(0), w: COLS, h: ROWS, yaw: 0.52, give: 1 };
  for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) {
    const t = j * COLS + i, k = t * 3; form.p.set([i - COLS / 2 + 0.5, j + 0.5, 0], k); form.s.set([1, 1, THICK], k); const shade = 0.98 + ((t * 7919) % 97) / 97 * 0.03; form.tone.set([ivory.r * shade, ivory.g * shade, ivory.b * shade], k);
    form.near.set([i < COLS - 1 ? 1 : 0, j < ROWS - 1 ? 1 : 0, 0], k); form.far.set([i > 0 ? 1 : 0, j > 0 ? 1 : 0, 0], k); let q = 0; for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (i + x >= 0 && i + x < COLS && j + y >= 0 && j + y < ROWS) form.links[t * 6 + q++] = t + y * COLS + x;
  }
  /* pressing runs through the slab from the left, column by column */
  const deep = new Float32Array(COLS).fill(THICK);
  form.live = (out, w) => {
    const goal = w.param.thick ?? THICK, sx = w.param.sx ?? 1, sy = w.param.sy ?? 1; for (let c = 0; c < COLS; c++) deep[c] += ((c ? deep[c - 1] : goal) - deep[c]) * (c ? 0.34 : 0.3); if (w.param.jump) { deep.fill(goal); }
    form.w = COLS * sx; form.h = ROWS * sy;
    for (let j = 0; j < ROWS; j++) for (let i = 0; i < COLS; i++) { const k = (j * COLS + i) * 3; out.p[k] = form.p[k] * sx; out.p[k + 1] = form.p[k + 1] * sy; out.s[k] = sx; out.s[k + 1] = sy; out.s[k + 2] = deep[i]; }
  };
  return form;
}

export function slabUv(): Float32Array { const uv = new Float32Array(TILES * 4); for (let t = 0; t < TILES; t++) uv.set([(t % COLS) / COLS, Math.floor(t / COLS) / ROWS, 1 / COLS, 1 / ROWS], t * 4); return uv; }
