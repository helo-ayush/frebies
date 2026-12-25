/** The shapes the file can take. Every shape uses the same 490 tiles, and the same 42 coral ones. */
import { Color } from "three";

export const N = 490;

export interface World { t: number; /** seconds since this shape was chosen */ since: number; hand: { x: number; y: number; in: number; vx: number; vy: number }; press: number; open: number; /** seconds since the last knock */ poke: number; param: Record<string, number> }
/** p place, r turn (axis times angle), s size, k [taper, darkness], o [curve across, curve up, widening, extra roundness], t [slope across, slope up] */
export interface Pose { p: Float32Array; r: Float32Array; s: Float32Array; k: Float32Array; o: Float32Array; t: Float32Array }
export interface Form extends Pose {
  name: string; tone: Float32Array; near: Float32Array; far: Float32Array; links: Int16Array; delay: Float32Array; pic: Uint8Array;
  part: Int16Array; a: Float32Array; b: Float32Array; bond: Float32Array;
  /** tiles that share a number here are one hard piece: they move together and never come apart under the hand (0 = loose) */ solid: Int16Array;
  /** the part of the front a picture covers: left, bottom, width, height; and the box of every tile on it */ frame: number[]; spot: Float32Array;
  w: number; h: number; yaw: number; /** how far tiles give way to the hand */ give: number; live?(out: Pose, w: World): void;
}
type Six = [number, number, number, number, number, number];
interface Cell {
  x: number; y: number; z: number; sx?: number; sy?: number; sz?: number; rx?: number; ry?: number; rz?: number; tone?: number; part?: number; a?: number; b?: number; hid?: boolean; pic?: boolean; taper?: number; bow?: [number, number]; tilt?: [number, number]; round?: number; /** how firmly it stays one piece with its neighbours while it moves; 1 also makes it quick */ bond?: number; solid?: number; /** its box on the picture, if not where it stands */ spot?: [number, number, number, number];
  /** where to match it from, if not from x */ mx?: number; my?: number; /** which sides touch a neighbour: right, top, front, left, bottom, back */ nb?: Six;
}

const TONES = ["#fff1de", "#f04a22", "#ffd3a1", "#f7dcbb"].map((h) => { const c = new Color(h); return [c.r, c.g, c.b]; });
const IVORY = 0, CORAL = 1, SAND = 2, FLAP = 3;
const wobble = (i: number) => { const x = Math.sin(i * 78.233 + 1.7) * 9631.71; return x - Math.floor(x); };
const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const ease = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };

/** Turn B first, then A. Both are axis times angle. */
function join(ax: number, ay: number, az: number, bx: number, by: number, bz: number, out: Float32Array, k: number) {
  const la = Math.hypot(ax, ay, az), lb = Math.hypot(bx, by, bz); const sa = la > 1e-6 ? Math.sin(la / 2) / la : 0.5, sb = lb > 1e-6 ? Math.sin(lb / 2) / lb : 0.5; const aw = Math.cos(la / 2), bw = Math.cos(lb / 2);
  const x1 = ax * sa, y1 = ay * sa, z1 = az * sa, x2 = bx * sb, y2 = by * sb, z2 = bz * sb; let w = aw * bw - x1 * x2 - y1 * y2 - z1 * z2; let x = aw * x2 + bw * x1 + y1 * z2 - z1 * y2, y = aw * y2 + bw * y1 + z1 * x2 - x1 * z2, z = aw * z2 + bw * z1 + x1 * y2 - y1 * x2;
  if (w < 0) { w = -w; x = -x; y = -y; z = -z; } const n = Math.hypot(x, y, z); const f = n > 1e-6 ? (2 * Math.atan2(n, w)) / n : 2; out[k] = x * f; out[k + 1] = y * f; out[k + 2] = z * f;
}

/** The coral button, one smooth dome cut in 21 wedges (six in the middle, fifteen round them) or 8. */
let pieces = 0;
function button(cx: number, cy: number, z: number, R: number, count: 21 | 8, thick: number, back = false): Cell[] {
  const solid = (pieces++ % 30) + 1; const rings = count === 21 ? [[6, 0, 0.47, 0.3], [15, 0.47, 1, 0]] : [[8, 0, 1, 0.2]]; const out: Cell[] = []; const swell = 0.17 * R, face = back ? -1 : 1;
  for (const [n, r0, r1, off] of rings) for (let i = 0; i < n; i++) {
    let a = ((i + off) / n) * Math.PI * 2 + 0.05; while (a > Math.PI) a -= Math.PI * 2; const rc = ((r0 + r1) / 2) * R, len = (r1 - r0) * R; const x = cx + Math.cos(a) * rc, y = cy + Math.sin(a) * rc;
    const flip = Math.abs(a) > Math.PI / 2; const turn = flip ? a - Math.PI * Math.sign(a) : a; const rim = r1 === 1 ? 0 : 1; const side: Six = back ? [rim, 1, 1, 1, 1, 0] : [rim, 1, 0, 1, 1, 1]; const nb: Six = flip ? [1, 1, side[2], rim, 1, side[5]] : side;
    const dome = swell * (1 - Math.pow(rc / R, 2)), tilt = Math.atan((2 * swell * rc) / (R * R)) * face; const r = new Float32Array(3); join(-Math.sin(a) * tilt, Math.cos(a) * tilt, 0, 0, 0, turn, r, 0);
    out.push({ x, y, z: z + dome * face, sx: len + (rim ? 0.1 : 0.04), sy: (2 * Math.PI * rc) / n + 0.02, sz: thick, rx: r[0], ry: r[1], rz: r[2], taper: (flip ? -1 : 1) / rc, tone: CORAL, nb, a: -1, b: rc, bow: [((2 * swell) / (R * R)) * face, 0], round: 0.1, bond: 1, solid });
  }
  return out;
}

/**
 * The edge where a corner folds over: long tiles laid along the diagonal, from z0 to z1.
 * The part that belongs to the sheet runs the whole way; the part that belongs to the flap stops short, so its tips stay inside the flap.
 */
function crease(right: number, top: number, K: number, z0: number, z1: number, q: number, n: number, flap: boolean, tone: number): Cell[] {
  const wide = 0.86 * q, from = flap ? 0.86 * q : 0, long = K * q * Math.SQRT2 - from * 2, len = long / n;
  return Array.from({ length: n }, (_, i) => { const s = from + (i + 0.5) * len, d = Math.SQRT1_2; return { x: right - K * q + (s - wide / 2) * d, y: top - (s + wide / 2) * d, z: (z0 + z1) / 2, sx: len, sy: wide, sz: z1 - z0, rz: -Math.PI / 4, tone, pic: !flap && tone !== FLAP, nb: [flap && i === n - 1 ? 0 : 1, 0, flap ? 0 : 1, flap && i === 0 ? 0 : 1, 1, flap ? 1 : 0] as Six, a: 9, round: -0.2 }; });
}
/** A square tile whose corner would stick out past the fold is cut back; the crease covers what it leaves. */
const CUT = 0.18;
function trim(c: Cell, on: boolean, q = 1): Cell { return on ? { ...c, x: c.x - (CUT / 2) * q, y: c.y - (CUT / 2) * q, sx: (c.sx ?? 1) - CUT * q, sy: (c.sy ?? 1) - CUT * q } : c; }
/** The turned-over corner itself: square tiles with clean edges, level with the crease. */
function flapOf(right: number, top: number, K: number, z0: number, z1: number, q: number, tone: number): Cell[] {
  const out: Cell[] = []; for (let ft = 0; ft < K; ft++) for (let fr = 0; fr < K; fr++) if (fr + ft >= K) out.push(trim({ x: right - (fr + 0.5) * q, y: top - (ft + 0.5) * q, z: (z0 + z1) / 2, sx: q, sy: q, sz: z1 - z0, tone, pic: false, nb: [1, 1, 0, fr < K - 1 ? 1 : 0, ft < K - 1 ? 1 : 0, 0], a: 9 }, fr + ft === K, q)); return out;
}

function build(name: string, cells: Cell[], home: Form | null, meta: { w: number; h: number; frame: number[]; yaw?: number; give?: number; delay(c: Cell): number; live?: (f: Form, out: Pose, w: World) => void }): Form {
  /* exactly 490: spare ones come out of the middle, where nobody sees them */
  let list = cells; if (list.length > N) { let drop = list.length - N; list = list.filter((c) => !(c.hid && drop > 0 && drop--)); list = list.slice(0, N); }
  if (process.env.NODE_ENV !== "production" && list.length !== N) console.warn(name, "has", list.length, "tiles");
  while (list.length < N) { const c = cells[(list.length * 37) % cells.length]; list = [...list, { ...c, sx: 0.3, sy: 0.3, sz: 0.3 }]; }
  const f3 = () => new Float32Array((N + 1) * 3);
  const form: Form = { name, p: f3(), r: f3(), s: f3(), k: new Float32Array((N + 1) * 2), o: new Float32Array((N + 1) * 4), t: new Float32Array((N + 1) * 2), tone: f3(), near: f3(), far: f3(), links: new Int16Array(N * 6).fill(-1), delay: new Float32Array(N), pic: new Uint8Array(N), part: new Int16Array(N), a: new Float32Array(N), b: new Float32Array(N), bond: new Float32Array(N), solid: new Int16Array(N), frame: meta.frame, spot: new Float32Array(N * 4), w: meta.w, h: meta.h, yaw: meta.yaw ?? 0, give: meta.give ?? 1 };
  /* who goes where: coral stays coral, and everyone else goes to the place most like the one they leave */
  const order = new Int16Array(N);
  if (!home) for (let i = 0; i < N; i++) order[i] = i;
  else {
    const mine: number[] = [], rest: number[] = []; for (let i = 0; i < N; i++) (home.part[i] === CORAL ? mine : rest).push(i);
    const slots = list.map((_, i) => i); const goals = [...slots.filter((i) => list[i].tone === CORAL), ...slots.filter((i) => list[i].tone !== CORAL)]; const tiles = [...mine, ...rest]; for (let k = 0; k < N; k++) order[tiles[k]] = goals[k];
    const from = tiles.map((i) => [(home.p[i * 3] / home.w) * 1.15, home.p[i * 3 + 1] / home.h, home.p[i * 3 + 2] * 0.05]); const goal = list.map((c) => [((c.mx ?? c.x) / meta.w) * 1.15, (c.my ?? c.y) / meta.h, c.z * 0.05]);
    const cost = (k: number, g: number) => { const a = from[k], b = goal[g]; const x = a[0] - b[0], y = a[1] - b[1], z = a[2] - b[2]; return x * x + y * y + z * z; };
    const group = (lo: number, hi: number) => { for (let pass = 0; pass < 6; pass++) for (let i = lo; i < hi; i++) for (let j = i + 1; j < hi; j++) { const gi = order[tiles[i]], gj = order[tiles[j]]; if (cost(i, gj) + cost(j, gi) < cost(i, gi) + cost(j, gj) - 1e-6) { order[tiles[i]] = gj; order[tiles[j]] = gi; } } };
    group(0, mine.length); group(mine.length, N);
  }
  for (let i = 0; i < N; i++) {
    const c = list[order[i]]; const k = i * 3; const shade = 0.975 + wobble(i) * 0.04; const t = TONES[c.tone ?? 0];
    form.p.set([c.x, c.y, c.z], k); form.r.set([c.rx ?? 0, c.ry ?? 0, c.rz ?? 0], k); form.s.set([c.sx ?? 1, c.sy ?? 1, c.sz ?? 1], k); form.k[i * 2] = c.taper ?? 0; form.o.set([c.bow?.[0] ?? 0, c.bow?.[1] ?? 0, 0, c.round ?? 0], i * 4); form.t.set(c.tilt ?? [0, 0], i * 2);
    form.tone.set([t[0] * shade, t[1] * shade, t[2] * shade], k); form.delay[i] = meta.delay(c) + wobble(i * 3) * 0.05; form.pic[i] = c.pic === false || c.tone === CORAL ? 0 : 1;
    form.part[i] = home ? (c.part ?? 0) : c.tone === CORAL ? CORAL : 0; form.a[i] = c.a ?? 0; form.b[i] = c.b ?? 0; form.bond[i] = c.bond ?? 0; form.solid[i] = c.solid ?? 0; form.spot.set(c.spot ?? [c.x, c.y, c.sx ?? 1, c.sy ?? 1], i * 4);
  }
  /* neighbours: touching sides close up into a fine seam, and a push travels through them */
  for (let i = 0; i < N; i++) {
    let n = 0; const A = list[order[i]]; if (A.nb) { form.near.set(A.nb.slice(0, 3), i * 3); form.far.set(A.nb.slice(3), i * 3); }
    for (let j = 0; j < N; j++) {
      if (i === j) continue; const B = list[order[j]]; if ((A.part ?? 0) !== (B.part ?? 0)) continue;
      const dx = B.x - A.x, dy = B.y - A.y, dz = B.z - A.z; if (Math.abs(dx) > 1.7 || Math.abs(dy) > 1.7 || Math.abs(dz) > 1.7) continue;
      if (A.nb || B.nb) { if (n < 6 && dx * dx + dy * dy + dz * dz < 2) form.links[i * 6 + n++] = j; if (A.nb || B.tone === CORAL) continue; if (B.nb) { if (Math.abs(dx) > 0.2) (dx > 0 ? form.near : form.far)[i * 3] = 1; if (Math.abs(dy) > 0.2) (dy > 0 ? form.near : form.far)[i * 3 + 1] = 1; } continue; }
      const ox = Math.abs(dx) - ((A.sx ?? 1) + (B.sx ?? 1)) / 2, oy = Math.abs(dy) - ((A.sy ?? 1) + (B.sy ?? 1)) / 2, oz = Math.abs(dz) - ((A.sz ?? 1) + (B.sz ?? 1)) / 2;
      let axis = -1; if (ox < 0.15 && ox > -0.2 && oy < -0.4 && oz < -0.2) axis = 0; else if (oy < 0.15 && oy > -0.2 && ox < -0.4 && oz < -0.2) axis = 1; else if (oz < 0.15 && oz > -0.45 && ox < -0.4 && oy < -0.4) axis = 2;
      if (axis < 0) continue; const side = [dx, dy, dz][axis] > 0 ? form.near : form.far; side[i * 3 + axis] = 1; if (n < 6) form.links[i * 6 + n++] = j;
    }
  }
  if (meta.live) form.live = (out, w) => meta.live!(form, out, w);
  return form;
}

/* ---------- The file: 15 by 17, two deep, one corner folded over, a coral button through the middle ---------- */

const inDot = (dx: number, dy: number) => Math.abs(dx) <= 2 && Math.abs(dy) <= 2 && Math.abs(dx) + Math.abs(dy) < 4;
const FW = 15, FH = 17, FK = 5;

/** How far the soft body swells, and its slope and curve, at one place. */
const SWELL = 0.92, HALF_W = 7.75, HALF_H = 8.75;
function pillow(x: number, y: number) {
  const u = x / HALF_W, v = (y - FH / 2) / HALF_H; const f = 1 - u ** 4, g = 1 - v ** 4;
  return { z: 0.86 + SWELL * f * g, sx: (-4 * SWELL * u ** 3 * g) / HALF_W, sy: (-4 * SWELL * v ** 3 * f) / HALF_H, cx: (12 * SWELL * u * u * g) / HALF_W ** 2, cy: (12 * SWELL * v * v * f) / HALF_H ** 2 };
}

function fileCells(): Cell[] {
  const out: Cell[] = []; const has = (fr: number, ft: number) => fr >= 0 && ft >= 0 && fr < FW && ft < FH && fr + ft >= FK - 1 && !(fr + ft === FK - 1 && (fr === 0 || ft === 0)) ? 1 : 0;
  for (const layer of [1, -1]) for (let j = 0; j < FH; j++) for (let i = 0; i < FW; i++) {
    const fr = FW - 1 - i, ft = FH - 1 - j; if (fr + ft < FK) continue; const x = i - 7, y = j + 0.5; if (inDot(x, j - 8)) continue;
    const under = fr < FK && ft < FK; if (under && layer > 0) continue; /* one tile right through, under the flap */
    const s = pillow(x, y); const near = [has(fr - 1, ft), has(fr, ft - 1)], far = [has(fr + 1, ft), has(fr, ft + 1)];
    out.push(trim({ x, y, z: under ? -0.12 : (layer * s.z) / 2, sz: under ? s.z * 2 - 0.24 : s.z, bow: under ? undefined : [s.cx * layer, s.cy * layer], tilt: under ? undefined : [s.sx * layer, s.sy * layer], a: Math.hypot(x, y - 8.5), nb: [near[0], near[1], layer < 0 && !under ? 1 : 0, far[0], far[1], layer > 0 ? 1 : 0] }, fr + ft === FK && fr > 0 && ft > 0));
  }
  out.push(...button(0, 8.5, 1.95, 2.95, 21, 1.2), ...button(0, 8.5, -1.95, 2.95, 21, 1.2, true));
  const back = -1.05, mid = 0.94, front = 2.2;
  out.push(...crease(FW / 2, FH, FK, back, mid, 1, FK, false, IVORY), ...crease(FW / 2, FH, FK, mid, front, 1, FK, true, FLAP), ...flapOf(FW / 2, FH, FK, 1.62, front, 1, FLAP));
  return out;
}

export function makeFile(): Form {
  return build("file", fileCells(), null, {
    frame: [-7.5, 0, 15, 17],
    w: 15, h: 17, yaw: -0.36, delay: (c) => Math.hypot(c.x, c.y - 8.5) * 0.026,
    live: (f, out, w) => {
      /* opening up: tiles slide outward round a hole, the way sand does, and the coral ones become its lip */
      const open = w.open; if (open < 0.005) return; const cy = 8.5, R = 4 * open;
      for (let i = 0; i < N; i++) {
        const k = i * 3; const x = f.p[k], y = f.p[k + 1] - cy, front = f.p[k + 2] > 0; const r = Math.hypot(x, y) || 0.01;
        /* the back stays shut and falls into shadow: a pocket, not a hole */
        if (!front) { const deep = ease((R + 0.9 - r) / 1.6) * Math.min(1, open); out.p[k + 2] = f.p[k + 2] - deep * 0.7; out.k[i * 2 + 1] = deep * 0.86; continue; }
        const far = Math.sqrt(r * r + R * R * (1.05 - Math.min(0.72, r / 15))); const q = far / r; const crowd = Math.exp(-Math.pow(far - R - 0.8, 2) / 3.5) * open; const ca = x / r, sa = y / r;
        out.p[k] = x * q; out.p[k + 1] = Math.max(0.5, y * q + cy); out.p[k + 2] = f.p[k + 2] + crowd * 1.15;
        join(-sa * crowd * -0.8, ca * crowd * -0.8, 0, f.r[k], f.r[k + 1], f.r[k + 2], out.r, k); const sq = 1 - crowd * 0.1; out.s[k] *= sq; out.s[k + 1] *= sq + (f.part[i] === CORAL ? crowd * 0.55 : 0);
      }
    },
  });
}

/* ---------- Compress: the same tiles, packed into a small dense block ---------- */

function makeBlock(home: Form): Form {
  const W = 9, H = 10, D = 6, K = 4, q = 0.86, out: Cell[] = []; const has = (fr: number, ft: number) => fr >= 0 && ft >= 0 && fr < W && ft < H && fr + ft >= K - 1 && !(fr + ft === K - 1 && (fr === 0 || ft === 0)) ? 1 : 0;
  for (let l = 0; l < D; l++) for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
    const fr = W - 1 - i, ft = H - 1 - j; if (fr + ft < K) continue; const inside = i > 0 && i < W - 1 && j > 0 && j < H - 1 && l > 0 && l < D - 1 && fr + ft > K + 1;
    out.push(trim({ x: (i - 4) * q, y: (j + 0.5) * q, z: (l - 2.5) * q, sx: q, sy: q, sz: q, hid: inside, nb: [has(fr - 1, ft), has(fr, ft - 1), l < D - 1 ? 1 : 0, has(fr + 1, ft), has(fr, ft + 1), l > 0 ? 1 : 0], round: 0.1 }, fr + ft === K && fr > 0 && ft > 0, q));
  }
  const face = (D / 2) * q, lip = face + 0.62; for (const z of [0, 1]) out.push(...crease((W / 2) * q, H * q, K, z ? 0 : -face + 0.02, z ? face - 0.02 : 0, q, K, false, IVORY).map((c) => ({ ...c, nb: [c.nb![0], 0, 1, c.nb![3], 1, z ? 1 : 0] as Six })));
  out.push(...crease((W / 2) * q, H * q, K, face, lip, q, K, true, FLAP), ...flapOf((W / 2) * q, H * q, K, face + 0.02, lip, q, FLAP));
  out.push(...button(0, 3.35, face + 0.16, 1.7, 21, 0.72), ...button(0, 3.35, -face - 0.16, 1.7, 21, 0.72, true));
  return build("compress", out, home, {
    frame: [-3.87, 0, 7.74, 8.6],
    w: 8, h: 8.6, yaw: -0.5, give: 0.6, delay: (c) => (c.y / 8.6) * 0.24 + Math.abs(c.x) * 0.012,
    live: (f, pose, w) => {
      /* the press comes down, the block gives, and pushes back */
      const t = w.since - 0.42; const slam = t > 0 ? Math.exp(-t * 5.2) * Math.cos(t * 19) * 0.42 : 0; const knock = w.poke < 1.4 ? Math.exp(-w.poke * 5) * Math.cos(w.poke * 18) * 0.24 : 0;
      const sq = clamp(1 - slam - knock - w.press * 0.3, 0.45, 1.3), fat = 1 / Math.sqrt(sq); if (Math.abs(sq - 1) < 0.002) return;
      for (let i = 0; i < N; i++) { const k = i * 3; pose.p[k] = f.p[k] * fat; pose.p[k + 1] = f.p[k + 1] * sq; pose.p[k + 2] = f.p[k + 2] * fat; pose.s[k] = f.s[k] * fat; pose.s[k + 1] = f.s[k + 1] * sq; pose.s[k + 2] = f.s[k + 2] * fat; }
    },
  });
}

/* ---------- Split: five separate sheets, standing in a row ---------- */

function makeSheets(home: Form): Form {
  const W = 8, H = 11, K = 3, out: Cell[] = [], half = 0.3; const has = (fr: number, ft: number) => fr >= 0 && ft >= 0 && fr < W && ft < H && fr + ft >= K ? 1 : 0;
  for (let s = 0; s < 5; s++) {
    const put = (c: Cell) => out.push({ ...c, part: s, mx: c.x * 0.32 + (s - 2) * 3.1 });
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const fr = W - 1 - i, ft = H - 1 - j; if (fr + ft >= K) put(trim({ x: i - 3.5, y: j + 0.5, z: 0, sz: half * 2, nb: [fr && fr + ft === K ? 1 : has(fr - 1, ft), ft && fr + ft === K ? 1 : has(fr, ft - 1), 0, has(fr + 1, ft), has(fr, ft + 1), 0] }, fr + ft === K && fr > 0 && ft > 0)); }
    crease(W / 2, H, K, -half + 0.02, half - 0.02, 1, 2, false, IVORY).forEach(put); crease(W / 2, H, K, half, 0.86, 1, 1, true, FLAP).forEach(put); flapOf(W / 2, H, K, half, 0.86, 1, FLAP).forEach(put);
    button(0, 5.2, 0.5, 1.75, 8, 0.6).forEach(put); for (const spare of [0, 1]) put({ x: 0, y: 4.8 + spare, z: 0, sx: 0.4, sy: 0.4, sz: 0.3, tone: s < 2 && !spare ? CORAL : IVORY, nb: [1, 1, 1, 1, 1, 1], pic: false });
  }
  return build("split", out, home, {
    frame: [-4, 0, 8, 11],
    w: 36.5, h: 11, give: 0.8, delay: (c) => c.part! * 0.075 + (11 - c.y) * 0.012,
    live: (f, pose, w) => {
      const settle = ease((w.since - 0.1) / 0.5); const hx = w.hand.x, on = w.hand.in;
      const sheet = [0, 1, 2, 3, 4].map((s) => {
        const base = (s - 2) * 7.15; const near = on * Math.exp(-Math.pow((base - hx) / 5.5, 2)); const push = on * Math.tanh((base - hx) / 2) * Math.exp(-Math.pow((base - hx) / 9, 2)) * 1.3;
        const turn = -0.52 + near * 0.52 + Math.sin(w.t * 0.7 + s * 0.9) * 0.02 * (w.param.idle ?? 0); return { x: (base + push) * (0.35 + 0.65 * settle), z: (s - 2) * 0.7 + near * 2.4, turn, c: Math.cos(turn), n: Math.sin(turn) };
      });
      for (let i = 0; i < N; i++) { const q = sheet[f.part[i]], k = i * 3; const x = f.p[k], z = f.p[k + 2]; pose.p[k] = q.x + x * q.c + z * q.n; pose.p[k + 2] = q.z - x * q.n + z * q.c; if (f.r[k + 2] === 0) pose.r[k + 1] = q.turn; else join(0, q.turn, 0, f.r[k], f.r[k + 1], f.r[k + 2], pose.r, k); }
    },
  });
}

/* ---------- Merge: two files, zipped into one by the coral button ---------- */

function makeZip(home: Form): Form {
  const W = 9, H = 13, K = 4, T = 1.1, MID = 6.5, WIDE = 3.3, LONG = 13, out: Cell[] = [];
  const has = (fr: number, ft: number) => fr >= 0 && ft >= 0 && fr < W && ft < H ? 1 : 0;
  const tooth = (j: number) => (j % 2 === 0 ? 0.5 : -0.5);
  /* the left corner lies flat once the two are one: which tile fills which place */
  const FILL = [[0, 3], [1, 2], [0, 2], [2, 1], [1, 1], [0, 1], [3, 0], [2, 0], [1, 0], [0, 0]];
  for (const side of [-1, 1]) {
    const right = side < 0 ? 0 : W, tone = side < 0 ? IVORY : SAND;
    for (const layer of [1, -1]) for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const fr = W - 1 - i, ft = H - 1 - j; if (fr + ft < K) continue; const seam = side < 0 ? fr === 0 : i === 0; const through = fr < K && ft < K; if (through && layer < 0) continue;
      const t = seam ? tooth(j) : 0;
      out.push(trim({ x: (side < 0 ? i - W + 0.5 : i + 0.5) + t / 2, y: j + 0.5, z: through ? 0 : (layer * T) / 2, sx: 1 - side * t, sz: through ? T * 2 : T, tone, a: side, b: seam ? 2 : 0, part: side, round: 0.1, nb: [seam && side < 0 ? 0 : has(fr - 1, ft), has(fr, ft - 1), through || layer > 0 ? 0 : 1, seam && side > 0 ? 0 : has(fr + 1, ft), has(fr, ft + 1), through || layer < 0 ? 0 : 1] }, side > 0 && fr + ft === K && fr > 0 && ft > 0));
    }
    const fold = [...flapOf(right, H, K, T, T + 0.66, 1, side < 0 ? IVORY : FLAP), ...crease(right, H, K, T, T + 0.66, 1, K, true, side < 0 ? IVORY : FLAP)];
    fold.forEach((c, i) => { if (side > 0) out.push({ ...c, a: side, part: side, b: 1 }); else { const [fr, ft] = FILL[i], g = fr === 0 ? tooth(H - 1 - ft) : 0; out.push({ ...c, a: side, part: side, b: 10 + i, pic: true, spot: [-fr - 0.5 + g / 2, H - ft - 0.5, 1 + g, 1] }); } });
    for (const spare of [3, 5]) out.push({ x: side * spare, y: 4, z: 0, sx: 0.4, sy: 0.4, sz: 0.4, tone, a: side, part: side, nb: [1, 1, 1, 1, 1, 1], pic: false });
    crease(right, H, K, -T + 0.03, T - 0.03, 1, K, false, tone).forEach((c) => out.push({ ...c, a: side, part: side, b: 1 }));
  }
  for (const c of [...button(0, 0, T + 0.28, 2.5, 21, 0.95), ...button(0, 0, -T - 0.28, 2.5, 21, 0.95, true)]) out.push({ ...c, a: 0, b: c.y, y: c.y + MID });
  return build("merge", out, home, {
    frame: [-9, 0, 18, 13],
    w: 19, h: 14, yaw: -0.3, delay: (c) => (c.a === 0 ? 0.12 : 0.02 + Math.abs(c.x) * 0.014),
    live: (f, pose, w) => {
      /* two files with the button between them; it runs up the middle, then settles where a file wears it. The hand can run it back down */
      const t = w.since; const run = -LONG + (H + LONG) * ease((t - 0.62) / 0.95); const knock = w.poke < 1.9 && t > 2 ? ease(w.poke / 0.4) * (1 - ease((w.poke - 0.75) / 0.8)) : 0;
      const inside = w.hand.in * clamp(2 - Math.abs(w.hand.x) / 6) * ease((t - 1.9) / 0.5); let want = run + (clamp(w.hand.y - 0.5, 1, H) - run) * inside; want += (-4 - want) * knock;
      const first = t < 0.05 || w.param.zip === undefined; const zip = (w.param.zip = first ? want : w.param.zip + (want - w.param.zip) * 0.14); const goal = zip > H - 0.5 ? MID : clamp(zip, 2.6, 10.6); const dot = (w.param.dot = first ? goal : w.param.dot + (goal - w.param.dot) * 0.075);
      const flat = ease((zip - 9.4) / 3); const shut = (y: number) => y - zip < 0.6;
      for (let i = 0; i < N; i++) {
        const k = i * 3, side = f.a[i], kind = f.b[i]; if (side === 0) { pose.p[k + 1] = dot + kind; continue; }
        let x = f.p[k], y = f.p[k + 1]; const fold = kind === 1 || kind >= 10; if (kind === 1 && side < 0) pose.s[k + 2] = f.s[k + 2] * (1 - 0.25 * flat); if (kind === 2) (side < 0 ? f.near : f.far)[k] = shut(y) ? 1 : 0;
        if (kind >= 10) {
          const [fr, ft] = FILL[kind - 10], j = H - 1 - ft, g = fr === 0 ? tooth(j) : 0; x += (-fr - 0.5 + g / 2 - x) * flat; y += (j + 0.5 - y) * flat; pose.p[k + 2] = f.p[k + 2] * (1 - flat) + Math.sin(flat * Math.PI) * 1.4; pose.r[k + 2] = f.r[k + 2] * (1 - flat);
          pose.s[k] = f.s[k] + (1 + g - f.s[k]) * flat; pose.s[k + 1] = f.s[k + 1] + (1 - f.s[k + 1]) * flat; pose.s[k + 2] = f.s[k + 2] + (T * 2 - f.s[k + 2]) * flat; if (flat > 0.9) { f.near[k] = 1; f.far[k] = 1; f.near[k + 1] = ft ? 1 : 0; f.far[k + 1] = 1; } else { const crease = kind > 15; f.near[k] = kind === 19 ? 0 : 1; f.far[k] = kind === 16 ? 0 : 1; f.near[k + 1] = crease ? 0 : 1; }
        }
        const at = fold ? H - 2 : y, u = clamp((at - zip) / LONG); if (u <= 0) { pose.p[k] = x; pose.p[k + 1] = y; continue; }
        const gap = WIDE * ease(u), lean = Math.atan((WIDE * 6 * u * (1 - u)) / LONG), curl = u < 1 ? (WIDE * (6 - 12 * u)) / (LONG * LONG) : 0; const c = Math.cos(lean), n = Math.sin(lean) * side, lx = x - side * 4.5, dy = y - at;
        pose.p[k] = side * (4.5 + gap) + lx * c + dy * n; pose.p[k + 1] = at + dy * c - lx * n; pose.r[k + 2] -= side * lean; if (!fold) pose.s[k + 1] = f.s[k + 1] * clamp(1 - side * lx * curl, 0.4, 1.7) + 0.02;
      }
    },
  });
}

/* ---------- Turn into sound: twenty-one bars standing in a row, and the coral one in the middle ---------- */

const LEVELS = [2, 5, 9, 7, 12, 15, 11, 16, 13, 17, 17, 16, 12, 17, 14, 10, 15, 11, 8, 6, 2];
const PITCH = 1.54;
function makeBars(home: Form): Form {
  const C = LEVELS.length, out: Cell[] = []; const heights = [...LEVELS]; const coral = (c: number) => c === 0 || c === 10 || c === C - 1; let more = N / 2 - LEVELS.reduce((a, b) => a + b, 0); for (let k = 3; more !== 0; k = (k + 5) % C) if (!coral(k)) { heights[k] += Math.sign(more); more -= Math.sign(more); }
  heights.forEach((h, c) => { for (let j = 0; j < h; j++) for (const l of [1, 0]) out.push({ x: (c - (C - 1) / 2) * PITCH, y: j + 0.5, z: l ? 0.55 : -0.55, sx: 1.16, sz: 1.1, tone: coral(c) ? CORAL : IVORY, part: c, a: j, b: h, round: 0.12, bond: 0.7, nb: [0, j < h - 1 ? 1 : 0, l ? 0 : 1, 0, j ? 1 : 0, l ? 1 : 0] }); });
  const phrase = (c: number, t: number) => 0.5 + 0.5 * Math.sin(t * 9.1 + c * 1.31) * Math.sin(t * 5.3 - c * 0.74 + 1);
  return build("sound", out, home, {
    frame: [-16.2, 0, 32.4, 17.5],
    w: 33, h: 17, yaw: -0.24, give: 0.25, delay: (c) => Math.abs(c.x) * 0.017 + c.y * 0.008,
    live: (f, pose, w) => {
      const play = Math.max(ease((w.since - 0.5) / 0.4) * (1 - ease((w.since - 2.6) / 1.3)), w.poke < 3.4 ? ease(w.poke / 0.15) * (1 - ease((w.poke - 1.8) / 1.4)) : 0);
      const calm = 0.05 * (w.param.idle ?? 0); const lift: number[] = [];
      for (let c = 0; c < C; c++) { const x = (c - (C - 1) / 2) * PITCH; const hand = w.hand.in * Math.exp(-Math.pow((x - w.hand.x) / 2.6, 2)); lift[c] = Math.max(0.16, 1 + play * (phrase(c, w.t) * 0.85 - 0.72) + calm * Math.sin(w.t * 1.3 - c * 0.5) + hand * (0.14 + 0.2 * w.press)); }
      for (let i = 0; i < N; i++) { const k = i * 3, h = f.b[i]; const q = Math.min(lift[f.part[i]], 17 / h); pose.p[k + 1] = f.p[k + 1] * q; pose.s[k + 1] = f.s[k + 1] * q; }
    },
  });
}

/* ---------- Dub: a screen with a mouth that talks ---------- */

const SAY = [[0.1, 1], [0.95, 0.92], [0.35, 1.12], [0.75, 0.7], [0.15, 1.05], [1, 1.08], [0.5, 0.66], [0.2, 0.7], [0.85, 1.15], [0.4, 1], [0.12, 1.08]];
function makeScreen(home: Form): Form {
  const W = 21, H = 14, Y = 2.6, HALF = 13, out: Cell[] = []; const cy = Y + 6.8; const rim = (i: number, j: number) => i === 0 || i === W - 1 || j === 0 || j === H - 1;
  const in2 = (i: number, j: number) => i >= 0 && j >= 0 && i < W && j < H ? 1 : 0;
  /* the glass, and a raised frame round it */
  for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) { const edge = rim(i, j); out.push({ x: i - 10, y: Y + j + 0.5, z: edge ? 0.35 : 0, sz: edge ? 1.7 : 1, a: 1, pic: !edge, round: edge ? 0.12 : 0, nb: [in2(i + 1, j) && (!edge || rim(i + 1, j)) ? 1 : 0, in2(i, j + 1) && (!edge || rim(i, j + 1)) ? 1 : 0, 0, in2(i - 1, j) && (!edge || rim(i - 1, j)) ? 1 : 0, in2(i, j - 1) && (!edge || rim(i, j - 1)) ? 1 : 0, 0] }); }
  /* its soft back */
  for (let j = 2; j < H - 2; j++) for (let i = 2; i < W - 2; i++) out.push({ x: i - 10, y: Y + j + 0.5, z: -0.9, a: 2, pic: false, hid: i > 3 && i < W - 4 && j > 3 && j < H - 4, nb: [i < W - 3 ? 1 : 0, j < H - 3 ? 1 : 0, 1, i > 2 ? 1 : 0, j > 2 ? 1 : 0, 0] });
  /* the foot */
  for (let i = 0; i < 9; i++) for (const z of [-1.5, -0.5, 0.5, 1.5]) out.push({ x: i - 4, y: 0.4, z, sy: 0.8, a: 3, pic: false, nb: [i < 8 ? 1 : 0, 0, z < 1.5 ? 1 : 0, i ? 1 : 0, 0, z > -1.5 ? 1 : 0] }); for (let i = 0; i < 3; i++) for (const z of [-0.5, 0.5]) for (let j = 0; j < 2; j++) out.push({ x: i - 1, y: 1.2 + j, z, a: 3, pic: false, nb: [i < 2 ? 1 : 0, 1, z < 0 ? 1 : 0, i ? 1 : 0, 1, z > 0 ? 1 : 0] });
  /* the dark of the mouth, teeth, lips and tongue: each a row of tiles that follows the lips */
  for (let i = 0; i < HALF; i++) out.push({ x: i * 0.8 - 4.8, y: cy, z: 0.62, sz: 0.4, a: 8, b: i, bond: 1, pic: false, nb: [1, 1, 0, 1, 1, 1] });
  for (let i = 0; i < 9; i++) out.push({ x: i - 4, y: cy + 1.2, z: 0.9, sz: 0.5, a: 7, b: i, bond: 1, pic: false, nb: [i < 8 ? 1 : 0, 1, 0, i ? 1 : 0, 0, 1] });
  for (let i = 0; i < HALF * 2; i++) { const q = i % HALF, u = ((q + 0.5) / HALF) * 2 - 1; out.push({ x: u * 5.5, y: cy + (i < HALF ? 2 : -2) * (1 - u * u), z: 1.2, tone: CORAL, part: 1, a: 4, b: i, round: 0.5, bond: 1, nb: [0, q === HALF - 1 ? 0 : 1, 0, 0, q === 0 ? 0 : 1, 0] }); }
  button(0, 0, 0, 1, 8, 1).forEach((c) => out.push({ ...c, x: c.x, y: c.y + cy, z: 0.8, part: 1, a: 5, solid: 0, b: Math.atan2(c.y, c.x) })); for (let i = 0; i < 8; i++) out.push({ x: i - 3.5, y: cy - 1, z: 0, sx: 0.4, sy: 0.4, sz: 0.4, tone: CORAL, part: 1, a: 6, bond: 1, nb: [1, 1, 1, 1, 1, 1] });
  return build("dub", out, home, {
    frame: [-9.5, 3.6, 19, 12],
    w: 21, h: 17, yaw: -0.3, give: 0.55, delay: (c) => (c.part ? 0.3 : Math.hypot(c.x, c.y - 10) * 0.02),
    live: (f, pose, w) => {
      const clock = Math.min(w.since - 0.75, w.poke); const last = SAY.length / 6.4; let open = 0.42, wide = 1.02;
      if (clock > 0 && clock < last) { const k = clock * 6.4, i = Math.min(SAY.length - 1, Math.floor(k)), u = ease(k - i); const A = SAY[i], B = SAY[Math.min(SAY.length - 1, i + 1)]; open = A[0] + (B[0] - A[0]) * u; wide = A[1] + (B[1] - A[1]) * u; }
      const near = w.hand.in * Math.exp(-(w.hand.x * w.hand.x) / 90 - Math.pow((w.hand.y - cy) / 7, 2)); open = clamp(open + near * 0.28 + w.press * 0.5, 0, 1.12);
      const aw = 6 * wide, bh = 0.62 + 2.75 * open, lift = cy + 0.6 * (1 - open * 0.7);
      const up = (x: number) => { const u = Math.min(1, Math.abs(x) / aw); return lift + bh * (1 - Math.pow(u, 2.1)) * (1 - 0.15 * Math.exp(-Math.pow(u / 0.17, 2))); };
      const low = (x: number) => { const u = Math.min(1, Math.abs(x) / aw); return lift - bh * 1.12 * (1 - Math.pow(u, 1.9)); };
      const place = (g: number) => (Math.sin(((g / HALF) * 2 - 1) * 1.22) / Math.sin(1.22)) * aw;
      for (let i = 0; i < N; i++) {
        const k = i * 3, kind = f.a[i];
        if (kind === 4) {
          const q = f.b[i] % HALF, top = f.b[i] < HALF, line = top ? up : low; const x0 = place(q), x1 = place(q + 1), y0 = line(x0), y1 = line(x1); const turn = (x: number) => Math.atan((line(Math.min(aw, x + 0.04)) - line(Math.max(-aw, x - 0.04))) / (Math.min(aw, x + 0.04) - Math.max(-aw, x - 0.04)));
          const t0 = turn(x0), t1 = turn(x1), bend = t1 - t0; const len = Math.hypot(x1 - x0, y1 - y0) * (1 + (bend * bend) / 24); const fat = (x: number) => (top ? 0.8 + 0.72 * (1 - Math.pow(x / aw, 2)) : 0.84 + 0.92 * (1 - Math.pow(x / aw, 2))); const w0 = fat(x0), w1 = fat(x1), wm = (w0 + w1) / 2; const a = Math.atan2(y1 - y0, x1 - x0) - Math.PI / 2, sag = (len * bend) / 8;
          pose.p[k] = (x0 + x1) / 2 + Math.cos(a) * sag; pose.p[k + 1] = (y0 + y1) / 2 + Math.sin(a) * sag; pose.p[k + 2] = 0.95 + 0.3 * (wm - 0.8); pose.r[k + 2] = a; pose.s[k] = wm; pose.s[k + 1] = len + 0.05; pose.s[k + 2] = 0.9 + wm * 0.5; pose.k[i * 2] = bend / len; pose.o[i * 4 + 2] = (w1 - w0) / (wm * len);
        } else if (kind === 8) { const x0 = place(f.b[i]), x1 = place(f.b[i] + 1), x = (x0 + x1) / 2, a = up(x), b = low(x); pose.p[k] = x; pose.p[k + 1] = (a + b) / 2; pose.s[k] = x1 - x0 + 0.03; pose.s[k + 1] = Math.max(0.1, a - b); pose.k[i * 2 + 1] = 1; }
        else if (kind === 7) { const x = (f.b[i] - 4) * 0.17 * aw, a = up(x), room = a - low(x); const tall = Math.max(0.06, Math.min(room, a - lift - bh * 0.14)); pose.p[k] = x; pose.p[k + 1] = a - tall / 2; pose.s[k] = 0.17 * aw + 0.02; pose.s[k + 1] = tall; }
        else if (kind === 6) { /* the spare ones sit in the middle of the tongue */ const R = Math.min(2.1, 0.2 + bh * 0.72); pose.p[k] = 0; pose.p[k + 1] = low(0) + R * 0.62; pose.p[k + 2] = 0.72 + open * 0.12 + 0.17 * R; pose.s[k] = pose.s[k + 1] = 0.7; pose.s[k + 2] = 0.58; pose.k[i * 2 + 1] = 0.32; }
        else if (kind === 5) { const R = Math.min(2.1, 0.2 + bh * 0.72), rc = R / 2, a = f.b[i]; pose.p[k] = Math.cos(a) * rc; pose.p[k + 1] = low(0) + R * 0.62 + Math.sin(a) * rc; pose.p[k + 2] = 0.72 + open * 0.12; pose.s[k] = R + 0.12; pose.s[k + 1] = (Math.PI * R) / 8 + 0.06; pose.s[k + 2] = 0.6; pose.k[i * 2] = Math.sign(f.k[i * 2]) / rc; pose.k[i * 2 + 1] = 0.32; pose.o[i * 4] = 0.34 / R; }
      }
    },
  });
}

/** The file is made at once; the others when they are first asked for, or one by one while nothing else is going on. */
export function makeForms() {
  const file = makeFile(), all: Record<string, Form> = { file }; const make: Record<string, (home: Form) => Form> = { compress: makeBlock, split: makeSheets, merge: makeZip, sound: makeBars, dub: makeScreen };
  return { all, names: Object.keys(make), need: (name: string) => { if (!all[name]) all[name] = make[name](file); } };
}

/** Where each tile of a shape sits on a picture that covers its front. */
export function picUv(form: Form, aspect: number): Float32Array {
  const uv = new Float32Array(N * 4); const [x0, y0, W, H] = form.frame; const frame = W / H; const cw = aspect > frame ? frame / aspect : 1, ch = aspect > frame ? 1 : aspect / frame;
  for (let i = 0; i < N; i++) { const [x, y, w, h] = form.spot.subarray(i * 4, i * 4 + 4); uv.set([(1 - cw) / 2 + ((x - w / 2 - x0) / W) * cw, (1 - ch) / 2 + ((y - h / 2 - y0) / H) * ch, (cw * w) / W, (ch * h) / H], i * 4); }
  return uv;
}
