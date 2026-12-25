/** The clay objects of the image tools. */
import * as THREE from "three";
import { ball, clamp, clay, cushion, INK, join, mixNum, newTint, paint, rim, roundedPoly, roundedRect, slab, Spring } from "../kit";
import { blob, mesh, tile } from "../shapes";
import type { MakePiece } from "../piece";

/** Compressor: a picture as thick as its file is big. The job presses it flat. */
const compress: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 2.5, H = 1.95, D = 1.5, outline = roundedRect(W, H, 0.22, 8, 0.5), T = D / 7;
  const layers = [INK.cream, INK.coral, INK.cream, INK.sun, INK.cream, INK.pine, INK.cream];
  const parts = layers.map((c, i) => paint(cushion(outline, T, 0.07, i ? 0 : 0.02, 1, 5).translate(0, 0, D / 2 - T * (i + 0.5)), c));
  body.add(mesh(join(parts), clay({ painted: true, tint, rough: 0.55 })));
  // The picture on the front: a sun over two hills.
  const front = new THREE.Group(); front.position.z = D / 2; body.add(front);
  const scene = join([
    tile(0, 0, W - 0.34, H - 0.34, 0.13, 0.05, 0.02, "#f9d3a0", 0, 0),
    tile(0.5, 0.34, 0.46, 0.46, 0.229, 0.14, 0.06, INK.coral, 0.03, 0.04),
    blob([[-1.08, -0.805, 0.13], [-1.08, -0.16, 0.12], [-0.5, 0.2, 0.3], [0.42, -0.805, 0.12]], 0.12, 0.05, INK.moss).translate(0, 0, 0.03),
    blob([[-0.5, -0.805, 0.12], [0.34, 0, 0.32], [1.08, -0.4, 0.12], [1.08, -0.805, 0.13]], 0.16, 0.06, INK.pine).translate(0, 0, 0.04),
  ]);
  front.add(mesh(scene, clay({ painted: true, tint, rough: 0.5 })));
  const thick = new Spring(1, 190, 11), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), hop = new Spring(0, 160, 9), wide = new Spring(1, 240, 13), all = [thick, yaw, tilt, hop, wide];
  return {
    root, tint, size: new THREE.Vector3(W, H, D), tall: 2.75, across: 3.7, yaw: -0.52,
    step(dt, f) {
      thick.to = 1 - 0.8 * clamp(f.job) - (f.held ? 0.18 : 0);
      wide.to = 1 + (f.held ? 0.05 : 0) - f.open * 0.05;
      yaw.to = clamp(f.px * 0.09, -0.24, 0.24) * f.near + clamp(f.job) * 0.1; tilt.to = clamp(-f.py * 0.07, -0.12, 0.12) * f.near - f.open * 0.12;
      hop.to = f.open * 0.22 + (f.calm ? 0 : Math.sin(f.time * 1.2) * 0.012);
      all.forEach((s) => s.step(dt));
      const z = Math.max(0.08, thick.x), w = wide.x + Math.max(0, thick.to - thick.x) * 0.14;
      body.scale.set(w, w, z); front.scale.z = 1 / Math.sqrt(z);
      body.position.set(0, (H / 2) * w + Math.max(0, hop.x), 0); body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press() { thick.v -= 3; hop.v += 0.6; },
  };
};

/* ---------- Soft shapes traced from a drawing: letters, and the hole a plant leaves ---------- */

type Pt = [number, number];
/** Which sides of a square the edge walks between (Top, Right, Bottom, Left), for each way its four corners can be filled. */
const WALK = ["", "BL", "RB", "RL", "TR", "TRBL", "TB", "TL", "LT", "BT", "LTRB", "RT", "LR", "BR", "LB", ""];

/** Draws in metres (y up) on a w by h canvas, softens it by `soft` pixels and walks round what is filled. */
function trace(w: number, h: number, px: number, soft: number, draw: (c: CanvasRenderingContext2D) => void): THREE.Shape[] {
  const W = Math.ceil(w * px), H = Math.ceil(h * px), canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const c = canvas.getContext("2d", { willReadFrequently: true })!; c.translate(W / 2, H / 2); c.scale(px, -px); draw(c);
  const data = c.getImageData(0, 0, W, H).data;
  let f = Float32Array.from({ length: W * H }, (_, i) => data[i * 4 + 3] / 255);
  for (const [n, m, across, down] of [[W, H, 1, W], [H, W, W, 1], [W, H, 1, W], [H, W, W, 1]]) {
    const out = new Float32Array(W * H);
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) { let sum = 0; for (let k = -soft; k <= soft; k++) if (i + k >= 0 && i + k < n) sum += f[j * down + (i + k) * across]; out[j * down + i * across] = sum / (soft * 2 + 1); }
    f = out;
  }
  const next = new Map<number, number>(), full = (i: number) => (f[i] > 0.5 ? 1 : 0);
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const i = y * W + x, way = WALK[full(i) * 8 + full(i + 1) * 4 + full(i + W + 1) * 2 + full(i + W)], side: Record<string, number> = { T: i * 2, L: i * 2 + 1, B: (i + W) * 2, R: (i + 1) * 2 + 1 };
    for (let k = 0; k < way.length; k += 2) next.set(side[way[k]], side[way[k + 1]]);
  }
  const spot = (key: number): Pt => { const i = key >> 1, j = key & 1 ? i + W : i + 1, t = (0.5 - f[i]) / (f[j] - f[i]), x = i % W, y = Math.floor(i / W); return key & 1 ? [x, y + t] : [x + t, y]; };
  const loops: Pt[][] = [];
  while (next.size) { const loop: Pt[] = []; let k = next.keys().next().value as number; while (next.has(k)) { loop.push(spot(k)); const n = next.get(k)!; next.delete(k); k = n; } if (loop.length > 8) loops.push(loop); }
  // Keep only the points that matter.
  const thin = (l: Pt[]): Pt[] => {
    if (l.length < 3) return l;
    const [ax, ay] = l[0], [bx, by] = l[l.length - 1], d = Math.hypot(bx - ax, by - ay) || 1; let far = 0, at = 0;
    l.forEach(([x, y], i) => { const e = Math.abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / d; if (e > far) { far = e; at = i; } });
    return far < 0.22 ? [l[0], l[l.length - 1]] : [...thin(l.slice(0, at + 1)).slice(0, -1), ...thin(l.slice(at))];
  };
  const shapes: { s: THREE.Shape; l: THREE.Vector2[] }[] = [], holes: THREE.Vector2[][] = [];
  for (const loop of loops) {
    const half = loop.length >> 1, l = [...thin(loop.slice(0, half + 1)).slice(0, -1), ...thin([...loop.slice(half), loop[0]]).slice(0, -1)].map(([x, y]) => new THREE.Vector2((x + 0.5 - W / 2) / px, (H / 2 - y - 0.5) / px));
    if (THREE.ShapeUtils.area(l) > 0) shapes.push({ s: new THREE.Shape(l), l }); else holes.push(l);
  }
  const within = (q: THREE.Vector2, l: THREE.Vector2[]) => l.reduce((a, p, i) => { const n = l[(i + 1) % l.length]; return p.y > q.y !== n.y > q.y && q.x < ((n.x - p.x) * (q.y - p.y)) / (n.y - p.y) + p.x ? !a : a; }, false);
  for (const h of holes) shapes.find(({ l }) => within(h[0], l))?.s.holes.push(new THREE.Path(h));
  return shapes.map(({ s }) => s);
}

/** Chunky letters, cut from clay and lying on z = 0, at most `w` wide and `h` tall. */
function letters(word: string, w: number, h: number, depth: number, color: string) {
  const px = 110, bevel = depth * 0.42, family = getComputedStyle(document.body).fontFamily;
  const shapes = trace(w + 0.1, h + 0.3, px, 2, (c) => {
    c.scale(1 / px, -1 / px); const font = (s: number) => (c.font = `800 ${s}px ${family}`); font(100);
    let m = c.measureText(word); const size = Math.min((w * px) / m.width, (h * px) / m.actualBoundingBoxAscent) * 100; font(size); m = c.measureText(word);
    c.textAlign = "center"; c.fillText(word, 0, m.actualBoundingBoxAscent / 2);
  });
  const g = join(shapes.map((s) => slab(s, depth, bevel, 1))).translate(0, 0, depth / 2);
  // Nobody sees the side that is stuck down.
  const p = g.getAttribute("position"), all = g.index!.array, keep: number[] = [];
  for (let i = 0; i < all.length; i += 3) if (Math.max(p.getZ(all[i]), p.getZ(all[i + 1]), p.getZ(all[i + 2])) > bevel + 1e-4) keep.push(all[i], all[i + 1], all[i + 2]);
  g.setIndex(keep); return paint(g, color);
}

/* ---------- Converter: a die with a format on every face, rolled over its edge ---------- */

const convert: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(), cube = new THREE.Group(); root.add(body); body.add(cube);
  const S = 1.66, R = 0.27, inner = S / 2 - R, OUT = 0.1, N = 11, ARC = 5;
  // A cube whose edges are true quarter circles: all its lines are spent on the corners.
  const g = new THREE.BoxGeometry(2, 2, 2, N, N, N), p = g.getAttribute("position"), n = g.getAttribute("normal"), v = new THREE.Vector3(), c = new THREE.Vector3();
  const place = (u: number) => { const i = Math.round(((u + 1) / 2) * N), k = Math.min(i, N - i); return (i <= ARC ? -1 : 1) * (inner + R * Math.tan(((ARC - k) / ARC) * (Math.PI / 4))); };
  for (let i = 0; i < p.count; i++) {
    v.set(place(p.getX(i)), place(p.getY(i)), place(p.getZ(i))); c.copy(v).clampScalar(-inner, inner);
    v.sub(c).normalize(); n.setXYZ(i, v.x, v.y, v.z); v.multiplyScalar(R).add(c); p.setXYZ(i, v.x, v.y, v.z);
  }
  const X = [1, 0, 0], Y = [0, 1, 0], Z = [0, 0, 1], minus = (a: number[]) => a.map((k) => -k);
  // Word, pad, letters, which way the face looks, which way is up on it. Rolling forward brings the top to the front.
  const FACES: [string, string, string, number[], number[]][] = [
    ["JPG", INK.pine, INK.cream, Z, Y], ["PNG", INK.sun, INK.deep, Y, minus(Z)], ["WebP", INK.leaf, INK.deep, X, Y],
    ["SVG", INK.coral, INK.cream, minus(Z), minus(Y)], ["TIFF", INK.moss, INK.cream, minus(Y), Z], ["GIF", INK.sun, INK.deep, minus(X), Y],
  ];
  const parts = FACES.flatMap(([word, pad, ink, look, up]) => {
    const z = new THREE.Vector3(...look), y = new THREE.Vector3(...up), m = new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z).setPosition(z.clone().multiplyScalar(S / 2));
    return [tile(0, 0, S - 0.36, S - 0.36, 0.2, 0.1, 0.035, pad, -0.065, 0).applyMatrix4(m), letters(word, 1.1, 0.56, OUT - 0.02, ink).translate(0, 0, 0.03).applyMatrix4(m)];
  });
  cube.add(mesh(join([paint(g, INK.cream), ...parts]), clay({ painted: true, tint, rough: 0.52 })));

  const roll = new Spring(0, 62, 8.5), sq = new Spring(1, 300, 13), hop = new Spring(0, 150, 9), yaw = new Spring(0, 70, 10), tx = new Spring(0, 80, 8), tz = new Spring(0, 80, 8), up = new Spring(0, 90, 9);
  const all = [roll, sq, hop, yaw, tx, tz, up], q = new THREE.Quaternion(), e = new THREE.Euler(), m = new THREE.Matrix4();
  return {
    root, tint, size: new THREE.Vector3(1.8, S + OUT, 1.8), tall: 2.85, across: 4, yaw: -0.6,
    step(dt, f) {
      roll.to = clamp(f.job); up.to = f.open; sq.to = f.held ? 0.88 : 1;
      yaw.to = clamp(f.px * 0.1, -0.2, 0.2) * f.near;
      // It tips on its edge towards the cursor.
      tz.to = clamp(-f.px * 0.07, -0.1, 0.1) * f.near; tx.to = clamp(-f.py * 0.05, -0.07, 0.07) * f.near;
      all.forEach((s) => s.step(dt));
      // It lands on its face, not beyond it: a knock, and a small rock back.
      if (roll.x > 1 || roll.x < 0) { const hit = Math.abs(roll.v); roll.x = roll.x > 1 ? 1 : 0; if (hit > 0.5) { sq.v -= Math.min(3.4, hit * 0.75); roll.v *= -0.26; } else roll.v = 0; }
      if (hop.x < 0) { if (hop.v < -0.6) sq.v += hop.v * 0.6; hop.x = 0; hop.v = Math.max(0, -hop.v * 0.25); }
      // Slow to lift, quick to fall.
      const r = roll.x, a = (Math.PI / 2) * (0.6 * r + 0.4 * r * r * r);
      e.set(a + tx.x - up.x * 0.42, 0, tz.x - up.x * 0.26, "ZXY"); q.setFromEuler(e); cube.quaternion.copy(q);
      // How far down its lowest point reaches, so it always just touches the floor.
      const t = m.makeRotationFromQuaternion(q).elements, d = [Math.abs(t[1]), Math.abs(t[5]), Math.abs(t[9])], sum = d[0] + d[1] + d[2];
      const low = Math.max(inner * sum + R, ...d.map((k) => (S / 2 + OUT) * k + 0.45 * (sum - k)));
      const go = inner + R * a - inner * Math.cos(a) + inner * Math.sin(a), k = sq.x, w = 1 + (1 - k) * 0.55;
      body.scale.set(w, k, w); body.rotation.y = yaw.x; cube.position.y = low;
      body.position.set(0, Math.max(0, hop.x) + clamp(up.x, 0, 1.2) * 0.1 + (f.calm ? 0 : Math.sin(f.time * 1.2) * 0.012 * clamp(up.x)), (go - inner - 0.2) * 0.9);
    },
    settle() { all.forEach((s) => s.set(s.to)); hop.set(0); },
    busy: () => all.some((s) => s.busy),
    press(x, y) { sq.v -= 2.4; tz.v -= x * 0.9; tx.v -= y * 0.9; },
    release() { hop.v += 2.2; },
  };
};

/* ---------- Background remover: the plant steps out of its picture ---------- */

const removeBackground: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(), frame = new THREE.Group(), plant = new THREE.Group(); root.add(body); body.add(frame, plant);
  const W = 1.96, H = 2.34, D = 0.3, FOOT = 0.26, POT = 0.6;
  // The plant, measured from the foot of its pot: [where the stem starts, lean, length, width, colour, how far forward].
  const LEAVES: [number, number, number, number, string, number][] = [
    [0.1, 1.12, 0.74, 0.4, INK.moss, 0.02], [-0.1, -1.12, 0.74, 0.4, INK.moss, 0.02], [0, 0.03, 1.14, 0.52, INK.pine, -0.1],
    [0.06, 0.6, 0.94, 0.46, INK.leaf, 0.1], [-0.06, -0.56, 0.98, 0.46, INK.pine, 0.12],
  ];
  const leaf = (l: number, w: number): [number, number, number][] => [[0, 0, 0.03], [w * 0.42, l * 0.3, w * 0.5], [w * 0.46, l * 0.68, w * 0.5], [0, l, 0.07], [-w * 0.46, l * 0.68, w * 0.5], [-w * 0.42, l * 0.3, w * 0.5]];
  const cutOut = (c: CanvasRenderingContext2D) => {
    c.save(); c.translate(0, FOOT - H / 2); c.lineWidth = 0.02; c.lineJoin = "round";
    const fill = (o: { p: THREE.Vector2[] }) => { c.beginPath(); o.p.forEach((q) => c.lineTo(q.x, q.y)); c.closePath(); c.fill(); c.stroke(); };
    fill(roundedPoly([[-0.27, 0, 0.08], [0.27, 0, 0.08], [0.38, POT, 0.08], [-0.38, POT, 0.08]], 6));
    for (const [x, lean, l, w] of LEAVES) { c.save(); c.translate(x, POT - 0.06); c.rotate(-lean); fill(roundedPoly(leaf(l, w), 6)); c.restore(); }
    c.restore();
  };
  const without = (paintIt: (c: CanvasRenderingContext2D) => void) => trace(W + 0.1, H + 0.1, 90, 1, (c) => { paintIt(c); c.globalCompositeOperation = "destination-out"; cutOut(c); });
  const iw = W - 0.24, ih = H - 0.24;
  const wall = without((c) => c.fillRect(-iw / 2, -ih / 2, iw, ih)), table = without((c) => c.fillRect(-iw / 2, -ih / 2, iw, 0.56));
  frame.add(mesh(join([
    paint(rim(roundedRect(W - 0.22, H - 0.22, 0.16, 8, 1), 0.22, D, 0.075, 5), INK.cream),
    ...wall.map((s) => paint(slab(s, D - 0.1, 0.03, 1), INK.sun)),
    ...table.map((s) => paint(slab(s, D - 0.05, 0.03, 1), "#f9d3a0")),
  ]), clay({ painted: true, tint, rough: 0.55 })));
  frame.position.y = H / 2;

  const skin = clay({ painted: true, tint, rough: 0.55 });
  const lathe = (pts: Pt[], color: string) => { const g = new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 36); g.deleteAttribute("uv"); return paint(g, color); };
  const pot = mesh(join([
    lathe([[0, 0], [0.2, 0], [0.26, 0.015], [0.278, 0.06], [0.33, 0.4], [0.335, 0.42]], INK.cream),
    lathe([[0.3, 0.385], [0.36, 0.385], [0.385, 0.41], [0.39, 0.45], [0.39, 0.54], [0.375, 0.58], [0.345, 0.6], [0.31, 0.58], [0.3, 0.5]], INK.coral),
    lathe([[0.32, 0.51], [0.2, 0.55], [0.001, 0.57]], "#7c3a22"),
  ]), skin);
  plant.add(pot);
  const leaves = LEAVES.map(([x, lean, l, w, color, z], i) => {
    const pts = leaf(l, w), g = join([
      paint(cushion(roundedPoly(pts, 7, 0.12), 0.13, 0.06, 0.03, 4, 5), color),
      blob([[-0.018, 0.06, 0.01], [0.018, 0.06, 0.01], [0.008, l * 0.8, 0.008], [-0.008, l * 0.8, 0.008]], 0.03, 0.012, i === 3 ? INK.moss : INK.leaf, 0).translate(0, 0, 0.072),
    ]);
    // Leaves arch: the tips come forward and down.
    const q = g.getAttribute("position"); for (let k = 0; k < q.count; k++) { const t = q.getY(k) / l; q.setZ(k, q.getZ(k) + t * t * 0.14 + Math.abs(q.getX(k)) * 0.16); } g.computeVertexNormals();
    const o = mesh(g, skin); o.position.set(x, POT - 0.06, z); plant.add(o);
    return { o, lean, z, s: new Spring(0, 90 - i * 7, 6), b: new Spring(0, 80 - i * 6, 6) };
  });
  const go = new Spring(0, 58, 10), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 8), sq = new Spring(1, 260, 12), turn = new Spring(0, 60, 9);
  const all = [go, yaw, tilt, sq, turn, ...leaves.flatMap((l) => [l.s, l.b])];
  let was = 0;
  return {
    root, tint, size: new THREE.Vector3(W, H, 0.9), tall: 3, across: 4.1, yaw: -0.5,
    step(dt, f) {
      go.to = clamp(f.job) + f.open * 0.12 * (1 - clamp(f.job)); sq.to = f.held ? 0.9 : 1;
      yaw.to = clamp(f.px * 0.06, -0.14, 0.14) * f.near; tilt.to = clamp(-f.py * 0.04, -0.07, 0.07) * f.near - f.open * 0.1;
      const k = clamp(go.x), free = clamp(k * 3 - 0.3);
      turn.to = free * (0.16 + clamp(f.px * 0.2, -0.3, 0.3) * f.near);
      leaves.forEach((l, i) => {
        l.s.to = free * (clamp(-f.px * 0.09, -0.16, 0.16) * f.near + (f.calm ? 0 : Math.sin(f.time * 1.1 + i * 1.7) * 0.02)) - go.v * 0.03 * Math.sign(l.lean);
        l.b.to = free * (clamp(-f.py * 0.1, -0.14, 0.14) * f.near) - go.v * 0.05;
      });
      all.forEach((s) => s.step(dt));
      // Pushing off rocks the picture; landing squashes the pot.
      if (was < 0.12 && k >= 0.12 && go.v > 1) tilt.v -= 0.9;
      if (was < 0.94 && k >= 0.94 && go.v > 0.6) sq.v -= Math.min(2.6, go.v * 1.1);
      was = k;
      const out = k * k * (3 - 2 * k), down = clamp((k - 0.3) / 0.7), fall = down * down * (3 - 2 * down), s = sq.x, big = 1 + out * 0.1, round = mixNum(0.42, 1, clamp(k * 1.6));
      frame.position.x = out * 0.42; frame.position.z = -out * 0.25; frame.rotation.x = tilt.x;
      plant.position.set(-out * 0.62, FOOT * (1 - fall) + Math.sin(Math.PI * k) * 0.24, mixNum(0.02, 0.98, out));
      plant.scale.set(big * (1 + (1 - s) * 0.6), big * s, big * round * (1 + (1 - s) * 0.6)); plant.rotation.y = turn.x;
      leaves.forEach((l) => { l.o.rotation.set(l.b.x + free * 0.1, 0, -l.lean + l.s.x, "ZXY"); });
      body.rotation.y = yaw.x;
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press() { sq.v -= 1.8; leaves.forEach((l, i) => { l.s.v += i % 2 ? 1.6 : -1.6; l.b.v += 1; }); },
    release() { sq.v += 1; },
  };
};

export const pieces: Record<string, MakePiece> = { "/image/compress": compress, "/image/convert": convert, "/image/remove-background": removeBackground };
