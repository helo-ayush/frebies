/** A line of handwriting as one rope of clay, drawn stroke by stroke. Letters are single lines, one unit from baseline to the top of an "a". */
import * as THREE from "three";

type Stroke = [number, number][];
const LETTERS: Record<string, { wide: number; strokes: Stroke[] }> = {
  a: { wide: 1.14, strokes: [[[0.79, 0.74], [0.52, 1], [0.2, 0.86], [0.06, 0.45], [0.22, 0.05], [0.54, 0.06], [0.78, 0.42]], [[0.81, 0.98], [0.79, 0.5], [0.84, 0.14], [1.0, 0.01], [1.17, 0.13]]] },
  c: { wide: 0.86, strokes: [[[0.76, 0.8], [0.5, 1], [0.18, 0.84], [0.06, 0.45], [0.2, 0.08], [0.5, 0], [0.86, 0.17]]] },
  e: { wide: 0.9, strokes: [[[0.09, 0.5], [0.42, 0.52], [0.73, 0.68], [0.58, 0.97], [0.27, 0.92], [0.07, 0.5], [0.2, 0.09], [0.52, 0], [0.9, 0.18]]] },
  l: { wide: 0.78, strokes: [[[0, 0.26], [0.34, 0.68], [0.62, 1.3], [0.68, 1.84], [0.47, 2.12], [0.26, 1.86], [0.21, 1.2], [0.23, 0.46], [0.38, 0.05], [0.62, 0.03], [0.82, 0.22]]] },
  m: { wide: 1.52, strokes: [[[0.08, 1], [0.12, 0.6], [0.12, 0.01]], [[0.13, 0.52], [0.3, 0.91], [0.52, 0.96], [0.66, 0.62], [0.66, 0.01]], [[0.67, 0.52], [0.84, 0.91], [1.06, 0.96], [1.2, 0.6], [1.22, 0.16], [1.38, 0.01], [1.54, 0.14]]] },
  r: { wide: 0.72, strokes: [[[0.1, 1], [0.14, 0.6], [0.14, 0.01]], [[0.15, 0.52], [0.31, 0.88], [0.66, 0.95]]] },
  t: { wide: 0.76, strokes: [[[0.33, 1.72], [0.31, 1], [0.33, 0.28], [0.5, 0.01], [0.76, 0.14]], [[0.02, 1.13], [0.66, 1.17]]] },
};

export interface Writing {
  geometry: THREE.BufferGeometry;
  /** Where the pen is when the line is `u` written: across, up the page, and how far it is off the paper. */
  pen(u: number, out: THREE.Vector3): THREE.Vector3;
  /** Start and end of every word, along the line and across the page. */
  words: { from: number; to: number; left: number; right: number; /** The line the letters stand on. */ foot: number }[];
  wide: number; high: number;
}

const HOP = 0.55;

/** `rows` lists the words of every line. Lines are centred, and the whole block is centred on 0,0. */
export function write(rows: string[][], thick: number, line = 2.7): Writing {
  interface Run { p: THREE.Vector2[]; len: number; at: number }
  const runs: Run[] = [], marks: { a: number; b: number; left: number; right: number; foot: number }[] = [];
  const measure = (word: string) => [...word].reduce((w, c) => w + LETTERS[c].wide, 0);
  const GAP = 0.62, widths = rows.map((r) => r.reduce((w, word, i) => w + measure(word) + (i ? GAP : 0), 0));
  const wide = Math.max(...widths), high = (rows.length - 1) * line + 2;
  rows.forEach((words, row) => {
    let x = -widths[row] / 2; const y = high / 2 - 2 - row * line;
    for (const word of words) {
      const mark = { a: runs.length, b: 0, left: x, right: 0, foot: y };
      for (const c of word) {
        const { strokes, wide: w } = LETTERS[c];
        for (const s of strokes) {
          const p = new THREE.CatmullRomCurve3(s.map(([a, b]) => new THREE.Vector3(a + x, b + y, 0)), false, "centripetal").getSpacedPoints(s.length > 3 ? 64 : 26).map((v) => new THREE.Vector2(v.x, v.y));
          // Clay has no sharp turns: rub every bend smooth, and leave the two ends where they are.
          for (let k = 0; k < 14; k++) for (let i = 1; i < p.length - 1; i++) p[i].set((p[i - 1].x + p[i].x * 2 + p[i + 1].x) / 4, (p[i - 1].y + p[i].y * 2 + p[i + 1].y) / 4);
          runs.push({ p, len: p.reduce((l, v, i) => (i ? l + v.distanceTo(p[i - 1]) : 0), 0), at: 0 });
        }
        x += w;
      }
      mark.b = runs.length - 1; mark.right = x; marks.push(mark); x += GAP;
    }
  });
  // Lifting the pen takes a moment too, so the reveal and the ball stay together.
  let total = 0; runs.forEach((r, i) => { if (i) total += HOP; r.at = total; total += r.len; });

  const pos: number[] = [], core: number[] = [], when: number[] = [], idx: number[] = [], RING = 14, CAP = 5;
  for (const r of runs) {
    const base = pos.length / 3, n = r.p.length; let gone = 0, rings = 0;
    const ring = (at: THREE.Vector2, t: THREE.Vector2, full: number, time: number) => {
      for (let k = 0; k < RING; k++) {
        const a = (k / RING) * Math.PI * 2, side = Math.cos(a) * full, up = Math.sin(a) * full * 0.9;
        // The page lies on the floor: up the page is away from the viewer.
        pos.push(at.x - t.y * side, thick * 0.86 + up, -(at.y + t.x * side)); core.push(at.x, thick * 0.5, -at.y); when.push((r.at + time) / total);
      }
      if (rings++) for (let k = 0; k < RING; k++) { const a = base + (rings - 2) * RING + k, b = base + (rings - 2) * RING + ((k + 1) % RING), c = a + RING, d = b + RING; idx.push(a, b, c, b, d, c); }
    };
    const along = (i: number) => r.p[Math.min(n - 1, i + 1)].clone().sub(r.p[Math.max(0, i - 1)]).normalize();
    const round = (i: number, way: number) => { const t = along(i); for (let k = 0; k < CAP; k++) { const a = ((way < 0 ? k : CAP - 1 - k) / CAP) * (Math.PI / 2); ring(r.p[i].clone().addScaledVector(t, way * thick * Math.cos(a)), t, thick * Math.sin(a), gone); } };
    round(0, -1);
    for (let i = 0; i < n; i++) { if (i) gone += r.p[i].distanceTo(r.p[i - 1]); ring(r.p[i], along(i), thick, gone); }
    round(n - 1, 1);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); geometry.setAttribute("aCore", new THREE.Float32BufferAttribute(core, 3)); geometry.setAttribute("aWhen", new THREE.Float32BufferAttribute(when, 1));
  geometry.setIndex(idx); geometry.computeVertexNormals();

  const pen = (u: number, out: THREE.Vector3) => {
    const d = Math.min(1, Math.max(0, u)) * total; let i = 0; while (i < runs.length - 1 && runs[i + 1].at <= d) i++;
    const r = runs[i], on = d - r.at;
    if (on <= r.len || i === runs.length - 1) {
      let left = Math.min(on, r.len), k = 1; while (k < r.p.length - 1) { const l = r.p[k].distanceTo(r.p[k - 1]); if (left <= l) break; left -= l; k++; }
      const a = r.p[k - 1], b = r.p[k], f = Math.min(1, left / Math.max(1e-5, a.distanceTo(b)));
      return out.set(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, 0);
    }
    const a = r.p[r.p.length - 1], b = runs[i + 1].p[0], f = (on - r.len) / HOP;
    return out.set(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, 4 * f * (1 - f) * Math.min(1.1, 0.25 + a.distanceTo(b) * 0.35));
  };
  return { geometry, pen, wide, high, words: marks.map((m) => ({ from: runs[m.a].at / total, to: (runs[m.b].at + runs[m.b].len) / total, left: m.left, right: m.right, foot: m.foot })) };
}
