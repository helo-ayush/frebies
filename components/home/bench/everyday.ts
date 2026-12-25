/** Two of the everyday jobs: a form that gets a name under it, and a voice note that settles into words. */
import * as THREE from "three";
import { Spring, clamp, ease, mix, shiftLens, turned } from "./kit";
import type { Rect } from "./plan";
import { CORAL, CREAM, FULL_RECT, GREEN, Set } from "./set";

const v = new THREE.Vector3(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), e = new THREE.Euler();

/* ---------- The form ---------- */

const FORM = { w: 1.06, h: 1.36 }, STRIP: Rect = { x0: 0.09, y0: 0.625, x1: 0.91, y1: 0.885 };

/** The page twice: with the name on the line, and before that. */
export function formPictures(font: string) {
  return [true, false].map((signed) => {
    const W = 848, H = 1088, c = document.createElement("canvas"); c.width = W; c.height = H; const d = c.getContext("2d")!;
    const bar = (x: number, y: number, w: number, h: number, color: string) => { d.fillStyle = color; d.beginPath(); d.roundRect(x, y, w, h, h / 2); d.fill(); };
    d.fillStyle = "#fbf2e2"; d.fillRect(0, 0, W, H);
    d.fillStyle = "#1b1310"; d.font = `500 118px ${font}`; d.letterSpacing = "-5px"; d.fillText("School trip", 76, 172);
    [[250, 330, 200], [330, 260, 330]].forEach(([y, a, b]) => { bar(78, y, a, 20, "#d9c9ad"); bar(78 + a + 26, y, b, 20, "#e8dabf"); });
    [430, 536].forEach((y, i) => {
      d.fillStyle = i ? "#123c2e" : "#f2552c"; d.beginPath(); d.roundRect(78, y, 66, 66, 18); d.fill();
      d.strokeStyle = "#fbf2e2"; d.lineWidth = 12; d.lineCap = d.lineJoin = "round"; d.beginPath(); d.moveTo(96, y + 34); d.lineTo(107, y + 47); d.lineTo(127, y + 21); d.stroke();
      bar(176, y + 23, i ? 430 : 520, 20, "#d9c9ad");
    });
    // The strip the name goes on is a lighter paper of its own.
    const x = STRIP.x0 * W, y = STRIP.y0 * H, w = (STRIP.x1 - STRIP.x0) * W, h = (STRIP.y1 - STRIP.y0) * H;
    d.fillStyle = "#fffaf0"; d.fillRect(x - 4, y - 4, w + 8, h + 8);
    bar(x + 44, y + h - 54, w - 88, 7, "#cdbb9b");
    if (signed) {
      d.save(); d.translate(x + 40, y + 4); d.scale(1.0, 1.0); d.strokeStyle = "#0f5a44"; d.lineWidth = 17; d.lineCap = d.lineJoin = "round";
      const pen = new Path2D("M26 214 C62 166 104 84 128 34 C134 92 144 160 166 214 M60 150 C92 136 128 134 172 142 M196 134 C200 164 198 190 194 214 C206 164 234 122 254 138 C268 152 250 200 266 212 C278 218 292 200 300 186 M356 146 C326 120 294 154 300 188 C306 222 344 208 356 166 C358 156 358 146 358 142 C352 176 350 206 372 212 C408 218 430 154 470 166 C500 178 470 214 516 204 C546 198 560 178 590 176");
      d.stroke(pen); d.restore();
    }
    return c;
  });
}

/** Paper on a stand, the line for the name lifted out of it, and a pen that writes as far as the cursor goes. */
export class Form extends Set {
  /** How far the name is written, across the strip. */
  ink = new Spring(0.04, 26, 9); lift = new Spring(0.3, 90, 11); hop = new Spring(0, 90, 10);
  private page: ReturnType<Form["sheets"]>; private strip: ReturnType<Form["sheets"]>; private pen: THREE.Mesh[];
  constructor(signed: THREE.Texture, blank: THREE.Texture, back: THREE.Texture) {
    super();
    this.page = this.sheets(1, blank, blank, back, 0, 0.05); this.strip = this.sheets(1, signed, blank, back, 0, 0.03);
    const part = (points: [number, number][], color: THREE.Color, shine = 1.15) => this.solid(turned(points, 40), color, shine);
    this.pen = [
      part([[0, 0], [0.012, 0.004], [0.03, 0.05], [0.036, 0.08], [0, 0.081]], CREAM),
      part([[0, 0.066], [0.034, 0.068], [0.078, 0.2], [0.09, 0.26], [0.09, 0.335], [0, 0.336]], GREEN),
      part([[0, 0.325], [0.094, 0.327], [0.099, 0.338], [0.099, 0.392], [0.094, 0.402], [0, 0.403]], CREAM),
      part([[0, 0.39], [0.092, 0.392], [0.096, 0.5], [0.096, 0.94], [0.086, 1.02], [0.05, 1.068], [0, 1.08]], CORAL),
    ];
  }
  step(dt: number) {
    const n = this.near.x, here = this.enter.x > 0.72;
    this.ink.t = here ? mix(0.94, clamp(this.px.x / 0.94 + 0.5, 0.05, 0.98), n) : 0.04; this.ink.k = mix(26, 120, n); this.ink.c = mix(9, 17, n); this.ink.step(dt);
    this.lift.t = 0.3 + n * 0.7; this.lift.step(dt);
    // Written to the end, the pen comes off the paper.
    this.hop.t = this.ink.x > 0.9 && Math.abs(this.ink.v) < 0.5 ? 1 : 0; this.hop.step(dt);
  }
  get busy() { return super.busy || this.ink.busy || this.lift.busy || this.hop.busy; }
  pose() {
    const k = Math.min(1.1, this.enter.x), F = this.floor; this.ground.position.y = F; const { w: W, h: H } = FORM, lean = this.near.x * clamp(this.px.x, -1.2, 1.2), yaw = 0.36 + lean * 0.1;
    q.setFromEuler(e.set(-0.07, yaw, 0.035, "YXZ")); const c = v.set(-0.16, F + H / 2 + 0.03 + (1 - Math.min(1, k)) * 0.7, -0.3).clone();
    this.page.s.put(0, c, q, W, H, 0.16, FULL_RECT); this.page.s.flush();
    const up = 0.1 + this.lift.x * 0.07, sw = (STRIP.x1 - STRIP.x0) * W * 1.1, sh = (STRIP.y1 - STRIP.y0) * H * 1.1, sy = (0.5 - (STRIP.y0 + STRIP.y1) / 2) * H;
    this.strip.u.uCut.value = mix(STRIP.x0 + 0.03, STRIP.x1, clamp(this.ink.x));
    v.set(0, sy, up).applyQuaternion(q).add(c); this.strip.s.put(0, v, q, sw, sh, 0.1, STRIP); this.strip.s.flush();
    // The tip runs along the line with a hand's own wobble, and stands off once the name is done.
    const at = clamp(this.ink.x), off = this.hop.x, tipX = (at - 0.5) * sw * 0.96 + off * 0.09, tipY = sy + Math.sin(at * 34) * 0.045 * (1 - at * 0.5) * (1 - off) - 0.03 + off * 0.02;
    v.set(tipX, tipY, up + 0.062 + off * 0.1).applyQuaternion(q).add(c); const tip = v.clone(); q2.setFromEuler(e.set(0.62 - off * 0.1, 0.1, -0.5 - lean * 0.06 + off * 0.06, "YXZ"));
    for (const m of this.pen) { m.position.copy(tip); m.quaternion.copy(q2); (m.material as THREE.ShaderMaterial).uniforms.uFloor2.value = F - 1; }
    this.shade(0, -0.16, -0.3, W / 2, 0.1, yaw, 0.02, 0.5 * Math.min(1, k)); this.shade(1, tip.x + 0.3, 0.2, 0.2, 0.09, 0.5, 0.35, 0.3 * Math.min(1, k));
    shiftLens(this.camera, this.w, this.h, lean * 0.2, F + 1.5, 9);
  }
}

/* ---------- The voice note ---------- */

interface Word { row: number; x: number; w: number; rect: Rect; plain: Rect }
const LINES: { words: string[]; paper: string; ink: string; off: number }[] = [
  { words: ["Running", "late,"], paper: "#f2552c", ink: "#fff3df", off: -0.05 },
  { words: ["start", "without"], paper: "#123c2e", ink: "#fbe8c9", off: 0.05 },
  { words: ["me,", "sorry"], paper: "#f6bd45", ink: "#1b1310", off: -0.02 },
];
/** Pixels to a metre of the word sheet, and how tall a line stands. */
const PER = 640, TALL = 0.4, GAP = 0.035, WIDE = 2.0;

/** Every word on its own piece of coloured paper, and where each piece is. */
export function notePicture(font: string) {
  const c = document.createElement("canvas"); c.width = WIDE * PER; c.height = LINES.length * TALL * PER; const d = c.getContext("2d")!, W = c.width, H = c.height, h = TALL * PER, words: Word[] = [];
  LINES.forEach((line, row) => {
    d.fillStyle = line.paper; d.fillRect(0, row * h, W, h); d.fillStyle = line.ink; d.font = `500 ${h * 0.56}px ${font}`; d.letterSpacing = "-3px"; d.textBaseline = "alphabetic";
    let x = 0; const own: Word[] = [];
    for (const word of line.words) {
      const w = d.measureText(word).width + h * 0.46; d.fillText(word, x + h * 0.23, row * h + h * 0.675);
      own.push({ row, x: x / PER + own.length * GAP, w: w / PER, rect: { x0: x / W, y0: (row * h) / H, x1: (x + w) / W, y1: ((row + 1) * h) / H }, plain: { x0: 0.97, y0: (row * h + h * 0.3) / H, x1: 0.99, y1: (row * h + h * 0.6) / H } }); x += w;
    }
    // Each line stands in the middle, a little out of true.
    const full = own[own.length - 1].x + own[own.length - 1].w; own.forEach((o) => { o.x += o.w / 2 - full / 2 + line.off; words.push(o); });
  });
  return { canvas: c, words };
}

/** Three lines of a message. What has been heard is a word; what comes after the cursor is still sound. */
export class Note extends Set {
  open: Spring[]; private s: ReturnType<Note["sheets"]>; private bars: { word: number; x: number; tall: number }[];
  constructor(map: THREE.Texture, private words: Word[]) {
    super();
    this.bars = words.flatMap((o, word) => { const n = Math.max(3, Math.round(o.w / 0.108)); return Array.from({ length: n }, (_, i) => ({ word, x: o.x + ((i + 0.5) / n - 0.5) * o.w, tall: 0.34 + 0.62 * Math.abs(Math.sin(i * 1.9 + word * 2.3)) * (0.72 + 0.28 * Math.sin(i * 0.8 + word)) })); });
    this.open = words.map(() => new Spring(0, 90, 10.5));
    this.s = this.sheets(words.length + this.bars.length, map, map, map, 0, 0.05);
  }
  step(dt: number) {
    const n = this.near.x > 0.4, row = clamp(Math.floor((this.floor + 0.02 + TALL * 3 + GAP * 2 - this.py.x) / (TALL + GAP)), 0, 2);
    this.words.forEach((o, i) => { const heard = n ? o.row < row || (o.row === row && o.x - o.w * 0.4 < this.px.x) : i < 4; this.open[i].t = heard && this.enter.x > 0.5 + i * 0.09 ? 1 : 0; this.open[i].step(dt); });
  }
  get busy() { return super.busy || this.open.some((s) => s.busy); }
  pose(time: number) {
    const k = Math.min(1.1, this.enter.x), F = this.floor; this.ground.position.y = F; const lean = this.near.x * clamp(this.px.x, -1.2, 1.2), yaw = -0.34 + lean * 0.1; q.setFromEuler(e.set(-0.05, yaw, 0, "YXZ"));
    // Each line drops onto the one below it.
    const put = (i: number, x: number, row: number, w: number, h: number, depth: number, r: Rect) => { v.set(x, 0, 0).applyQuaternion(q); v.y += F + 0.02 + (2 - row) * (TALL + GAP) + TALL / 2 + (1 - Math.min(1, k)) * (0.5 + (2 - row) * 0.4); v.z -= 0.3; if (h < 0.012) this.s.s.hide(i); else this.s.s.put(i, v, q, w, h, depth, r); };
    this.words.forEach((o, i) => { const t = clamp(this.open[i].x, 0, 1.12), g = ease(0.36, 1, t) * (t > 1 ? t : 1); put(i, o.x, o.row, o.w * mix(0.9, 1, Math.min(1, g)), TALL * g, 0.26, o.rect); });
    this.bars.forEach((b, i) => { const o = this.words[b.word], t = this.open[b.word].x, g = 1 - ease(0.02, 0.62, t), live = 1 + Math.sin(time * 2.1 + i * 1.7) * 0.08; put(this.words.length + i, b.x, o.row, 0.074, TALL * b.tall * live * g, 0.15, o.plain); });
    this.s.s.flush(); this.shade(0, 0, -0.3, 0.72, 0.12, yaw, 0.02, 0.5 * Math.min(1, k)); shiftLens(this.camera, this.w, this.h, lean * 0.2, F + 1.5, 9);
  }
}
