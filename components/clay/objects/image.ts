/** The clay objects of the image tools. */
import * as THREE from "three";
import { ball, clamp, clay, cushion, INK, join, mixNum, newTint, paint, rim, roundedPoly, roundedRect, slab, Spring } from "../kit";
import { blob, mesh, tile } from "../shapes";
import type { MakePiece, Piece, PieceFeel } from "../piece";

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
    root, tint, size: new THREE.Vector3(W, 1.89, D), tall: 3, across: 3.65, yaw: -0.52,
    step(dt, f) {
      thick.to = 1 - 0.8 * clamp(f.job) - (f.held ? 0.18 : 0);
      wide.to = 1 + (f.held ? 0.05 : 0) - f.open * 0.05;
      yaw.to = clamp(f.px * 0.09, -0.24, 0.24) * f.near + clamp(f.job) * 0.1; tilt.to = clamp(-f.py * 0.07, -0.12, 0.12) * f.near - f.open * 0.12;
      hop.to = f.open * 0.15;
      all.forEach((s) => s.step(dt));
      const z = Math.max(0.08, thick.x), w = wide.x + Math.max(0, thick.to - thick.x) * 0.14;
      body.scale.set(w, w, z); front.scale.z = 1 / Math.sqrt(z);
      const breath = f.calm ? 0 : Math.sin(f.time * 1.2) * 0.008;
      body.position.set(0, (H / 2) * (w + breath) + Math.max(0, hop.x), 0); body.scale.y = w + breath; body.rotation.set(tilt.x, yaw.x, 0);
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

/** Draws in metres (y up) on a w by h canvas, takes `edge` metres off all round, and walks round what is left. */
function trace(w: number, h: number, px: number, edge: number, draw: (c: CanvasRenderingContext2D) => void): THREE.Shape[] {
  const W = Math.ceil(w * px), H = Math.ceil(h * px), canvas = document.createElement("canvas"); canvas.width = W; canvas.height = H;
  const c = canvas.getContext("2d", { willReadFrequently: true })!; c.translate(W / 2, H / 2); c.scale(px, -px); draw(c);
  const data = c.getImageData(0, 0, W, H).data;
  const ring = Array.from({ length: 20 }, (_, k) => Math.round(Math.sin((k / 20) * Math.PI * 2) * edge * px) * W + Math.round(Math.cos((k / 20) * Math.PI * 2) * edge * px)), soft = 1;
  let f = new Float32Array(W * H);
  for (let i = 0; i < f.length; i++) { let v = data[i * 4 + 3]; for (let k = 0; v && k < 20; k++) { const o = data[(i + ring[k]) * 4 + 3]; if (!(o >= v)) v = o || 0; } f[i] = v / 255; }
  for (const [n, m, across, down] of [[W, H, 1, W], [H, W, W, 1], [W, H, 1, W], [H, W, W, 1]]) {
    const out = new Float32Array(W * H);
    for (let j = 0; j < m; j++) for (let i = 0; i < n; i++) { let sum = 0; for (let k = -soft; k <= soft; k++) if (i + k >= 0 && i + k < n) sum += f[j * down + (i + k) * across]; out[j * down + i * across] = sum / (soft * 2 + 1); }
    f = out;
  }
  const next = new Map<number, number>(), full = (i: number) => (f[i] > 0.5 ? 1 : 0);
  for (let y = 0; y < H - 1; y++) for (let x = 0; x < W - 1; x++) {
    const i = y * W + x, way = WALK[full(i) * 8 + full(i + 1) * 4 + full(i + W + 1) * 2 + full(i + W)]; if (!way) continue;
    const side: Record<string, number> = { T: i * 2, L: i * 2 + 1, B: (i + W) * 2, R: (i + 1) * 2 + 1 };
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

/** A traced shape as a solid lying on z = 0. The shape is its flat face; the soft edge grows `edge` out of it. */
function solid(shape: THREE.Shape, depth: number, edge: number, color: string, round = 4) {
  const pos: number[] = [], nor: number[] = [], idx: number[] = [], face: number[] = [], foot: number[] = [], rows = round + 2;
  const { shape: outer, holes } = shape.extractPoints(1);
  for (const l of [outer, ...holes]) {
    const N = l.length, start = pos.length / 3, rim: { p: THREE.Vector2; n: THREE.Vector2; far: number }[] = [], first: number[] = [];
    l.forEach((p, i) => {
      const a = l[(i + N - 1) % N], b = l[(i + 1) % N], u = Math.atan2(a.x - p.x, p.y - a.y); let turn = Math.atan2(p.x - b.x, b.y - p.y) - u; turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      // Outside corners become an arc, inside corners stay one crease.
      const steps = turn > 0.45 ? Math.ceil(turn / 0.4) : 0; first.push(rim.length);
      for (let k = 0; k <= steps; k++) { const t = u + turn * (steps ? k / steps : 0.5); rim.push({ p, n: new THREE.Vector2(Math.cos(t), Math.sin(t)), far: steps ? 1 : Math.min(1.35, 1 / Math.cos(turn / 2)) }); }
    });
    const M = rim.length;
    for (let r = 0; r < rows; r++) { const a = (Math.min(r, round) / round) * (Math.PI / 2), out = edge * Math.sin(a), z = r > round ? 0 : depth - edge + edge * Math.cos(a); for (const { p, n, far } of rim) { pos.push(p.x + n.x * out * far, p.y + n.y * out * far, z); nor.push(n.x * Math.sin(a), n.y * Math.sin(a), Math.cos(a)); } }
    for (let r = 0; r < rows - 1; r++) for (let i = 0; i < M; i++) { const j = (i + 1) % M, a = start + r * M, b = a + M; idx.push(a + i, b + i, b + j, a + i, b + j, a + j); }
    first.forEach((i) => { face.push(start + i); foot.push(start + (rows - 1) * M + i); });
  }
  for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(outer, holes)) idx.push(face[a], face[b], face[c], foot[c], foot[b], foot[a]);
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx);
  return paint(g, color);
}

/** Chunky letters, cut from clay and lying on z = 0, at most `w` wide and `h` tall. */
function letters(word: string, w: number, h: number, depth: number, color: string) {
  const px = 120, family = getComputedStyle(document.body).fontFamily, style = (c: CanvasRenderingContext2D, s: number) => { c.font = `800 ${s}px ${family}`; if ("letterSpacing" in c) c.letterSpacing = `${s * 0.075}px`; };
  const ruler = document.createElement("canvas").getContext("2d")!; style(ruler, 100);
  const m = ruler.measureText(word), wide = m.actualBoundingBoxLeft + m.actualBoundingBoxRight, tall = m.actualBoundingBoxAscent, k = Math.min(w / wide, h / tall), edge = Math.min(k * 4.6, depth * 0.45);
  return join(trace(w + 0.1, h + 0.3, px, edge, (c) => {
    c.scale(1 / px, -1 / px); style(c, k * px * 100);
    // Fattened a little: clay has no thin strokes.
    c.lineWidth = k * px * 4.4; c.lineJoin = "round"; for (const go of ["fillText", "strokeText"] as const) c[go](word, (m.actualBoundingBoxLeft - wide / 2) * k * px, (tall / 2) * k * px);
  }).map((s) => solid(s, depth, edge, color)));
}

/* ---------- Converter: a die with a format on every face, rolled over its edge ---------- */

const convert: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(), cube = new THREE.Group(); root.add(body); body.add(cube);
  const S = 1.66, R = 0.27, inner = S / 2 - R, OUT = 0.075, N = 11, ARC = 5;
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
    ["JPG", INK.pine, INK.cream, Z, Y], ["PNG", INK.sun, INK.deep, Y, minus(Z)], ["GIF", INK.leaf, INK.deep, X, Y],
    ["SVG", INK.coral, INK.cream, minus(Z), minus(Y)], ["TIFF", INK.moss, INK.cream, minus(Y), Z], ["WebP", INK.sun, INK.deep, minus(X), Y],
  ];
  const parts = FACES.flatMap(([word, pad, ink, look, up]) => {
    const z = new THREE.Vector3(...look), y = new THREE.Vector3(...up), m = new THREE.Matrix4().makeBasis(y.clone().cross(z), y, z).setPosition(z.clone().multiplyScalar(S / 2));
    return [tile(0, 0, S - 0.42, S - 0.42, 0.2, 0.1, 0.035, pad, -0.065, 0).applyMatrix4(m), letters(word, 0.98, 0.5, 0.06, ink).translate(0, 0, 0.015).applyMatrix4(m)];
  });
  cube.add(mesh(join([paint(g, INK.cream), ...parts]), clay({ painted: true, tint, rough: 0.52 })));

  const roll = new Spring(0, 44, 7.4), sq = new Spring(1, 300, 13), hop = new Spring(0, 150, 9), yaw = new Spring(0, 70, 10), tx = new Spring(0, 80, 8), tz = new Spring(0, 80, 8), up = new Spring(0, 90, 9);
  const all = [roll, sq, hop, yaw, tx, tz, up], q = new THREE.Quaternion(), e = new THREE.Euler(), m = new THREE.Matrix4();
  return {
    root, tint, size: new THREE.Vector3(1.8, 1.83, 1.8), tall: 2.82, across: 3.3, yaw: -0.6,
    step(dt, f) {
      roll.to = clamp(f.job); up.to = f.open * (1 - 0.8 * Math.sin(Math.PI * clamp(roll.x))); sq.to = f.held ? 0.88 : 1;
      yaw.to = clamp(f.px * 0.1, -0.2, 0.2) * f.near;
      // It tips on its edge towards the cursor.
      tz.to = clamp(-f.px * 0.1, -0.11, 0.11) * f.near; tx.to = clamp(-f.py * 0.07, -0.08, 0.08) * f.near;
      all.forEach((s) => s.step(dt));
      // It lands on its face, not beyond it: a knock, and a small rock back.
      if (roll.x > 1 || roll.x < 0) { const hit = Math.abs(roll.v); roll.x = roll.x > 1 ? 1 : 0; if (hit > 0.5) { sq.v -= Math.min(3.4, hit * 0.75); roll.v *= -0.26; } else roll.v = 0; }
      if (hop.x < 0) { if (hop.v < -0.6) sq.v += hop.v * 0.6; hop.x = 0; hop.v = Math.max(0, -hop.v * 0.25); }
      // Slow to lift, quick to fall.
      const r = roll.x, a = (Math.PI / 2) * (0.6 * r + 0.4 * r * r * r);
      e.set(a + tx.x - up.x * 0.18, 0, tz.x - up.x * 0.14, "ZXY"); q.setFromEuler(e); cube.quaternion.copy(q);
      // How far down its lowest point reaches, so it always just touches the floor.
      const t = m.makeRotationFromQuaternion(q).elements, d = [Math.abs(t[1]), Math.abs(t[5]), Math.abs(t[9])], sum = d[0] + d[1] + d[2];
      const low = Math.max(inner * sum + R, ...d.map((k) => (S / 2 + OUT) * k + 0.45 * (sum - k)));
      const go = inner + R * a - inner * Math.cos(a) + inner * Math.sin(a) - inner - 0.3, k = sq.x, w = 1 + (1 - k) * 0.55, far = 1 - 0.1 * Math.sin(Math.PI * r);
      body.scale.set(w, k, w).multiplyScalar(far); body.rotation.y = yaw.x; cube.position.y = low;
      body.position.set(go * 0.2, Math.max(0, hop.x) + (f.calm ? 0 : Math.sin(f.time * 1.6) * 0.012 * clamp(up.x)), go * 0.74);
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
  const leaf = (l: number, w: number): [number, number, number][] => [[0, 0, 0.03], [w * 0.44, l * 0.3, l * 0.5], [w * 0.47, l * 0.68, l * 0.48], [0, l, 0.06], [-w * 0.47, l * 0.68, l * 0.48], [-w * 0.44, l * 0.3, l * 0.5]];
  const cutOut = (c: CanvasRenderingContext2D) => {
    c.save(); c.translate(0, FOOT - H / 2); c.lineWidth = 0.02; c.lineJoin = "round";
    const fill = (o: { p: THREE.Vector2[] }) => { c.beginPath(); o.p.forEach((q) => c.lineTo(q.x, q.y)); c.closePath(); c.fill(); c.stroke(); };
    fill(roundedPoly([[-0.27, 0, 0.08], [0.27, 0, 0.08], [0.38, POT, 0.08], [-0.38, POT, 0.08]], 6));
    for (const [x, lean, l, w] of LEAVES) { c.save(); c.translate(x, POT - 0.06); c.rotate(-lean); fill(roundedPoly(leaf(l, w), 6)); c.restore(); }
    c.restore();
  };
  const without = (paintIt: (c: CanvasRenderingContext2D) => void) => trace(W + 0.1, H + 0.1, 100, 0.035, (c) => { paintIt(c); c.globalCompositeOperation = "destination-out"; cutOut(c); });
  const iw = W - 0.24, ih = H - 0.24;
  const wall = without((c) => c.fillRect(-iw / 2, 0.54 - ih / 2, iw, ih - 0.54)), table = without((c) => c.fillRect(-iw / 2, -ih / 2, iw, 0.56));
  frame.add(mesh(join([
    paint(rim(roundedRect(W - 0.22, H - 0.22, 0.16, 8, 1), 0.22, D, 0.075, 5), INK.cream),
    ...wall.map((s) => solid(s, D - 0.1, 0.035, INK.sun, 3).translate(0, 0, 0.05 - D / 2)),
    ...table.map((s) => solid(s, D - 0.05, 0.035, "#f9d3a0", 3).translate(0, 0, 0.03 - D / 2)),
  ]), clay({ painted: true, tint, rough: 0.55 })));
  frame.position.y = H / 2;

  const skin = clay({ painted: true, tint, rough: 0.55 });
  const lathe = (pts: Pt[], color: string) => { const g = new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 36); g.deleteAttribute("uv"); return paint(g, color); };
  const pot = mesh(join([
    lathe([[0, 0], [0.2, 0], [0.26, 0.015], [0.278, 0.06], [0.33, 0.4], [0.335, 0.42]], INK.cream),
    lathe([[0.3, 0.385], [0.36, 0.385], [0.385, 0.41], [0.39, 0.45], [0.39, 0.54], [0.375, 0.58], [0.345, 0.6], [0.31, 0.58], [0.3, 0.5]], INK.blush),
    lathe([[0.32, 0.51], [0.2, 0.55], [0.001, 0.57]], "#7c3a22"), paint(ball(0.2, 16).scale(1, 1.1, 0.6).translate(0, POT + 0.02, -0.04), INK.pine),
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
    root, tint, size: new THREE.Vector3(W, 2.18, 0.9), tall: 3.1, across: 4.3, yaw: -0.5,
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
      plant.position.set(-out * 0.62, FOOT * (1 - fall) + Math.sin(Math.PI * k) * 0.24, mixNum(-0.02, 0.86, out));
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

/* ---------- Clay that a few lines of shader can push about, with shadows that follow ---------- */

/** `body` changes `vec3 p` (and can read the attributes and uniforms in `head`) before anything else happens to it. */
function reshaped(m: THREE.MeshStandardMaterial, key: string, uniforms: Record<string, { value: unknown }>, head: string, body: string) {
  const put = (shader: { uniforms: object; vertexShader: string }) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${head}`).replace("#include <begin_vertex>", `vec3 p = position;\n${body}\nvec3 transformed = p;`);
  };
  const first = m.onBeforeCompile, depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (shader, r) => { first.call(m, shader, r); put(shader); };
  depth.onBeforeCompile = put; m.customProgramCacheKey = () => `clay-${key}`; depth.customProgramCacheKey = () => `depth-${key}`;
  m.addEventListener("dispose", () => depth.dispose());
  return { m, depth };
}
/** The same four numbers on every corner of a solid. */
function mark(g: THREE.BufferGeometry, a: number, b: number, c = 0, d = 0) {
  const n = g.getAttribute("position").count, out = new Float32Array(n * 4); for (let i = 0; i < n; i++) out.set([a, b, c, d], i * 4);
  g.setAttribute("aMark", new THREE.BufferAttribute(out, 4)); return g;
}
const ease = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };

/* ---------- Resize and crop: four corners close in, and what they hold comes forward ---------- */

const resize: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 3, H = 2.06, D = 0.34, RIM = 0.17, LIP = 0.11, B = 0.4;
  // One small picture whose corners can be pulled apart, so its frame is never stretched. What is modelled on it is cut off at the frame.
  const part = (g: THREE.BufferGeometry) => { g.computeBoundingBox(); const b = g.boundingBox!; return mark(g, b.min.x, b.min.y, b.max.x, b.max.y); };
  const wide = (points: [number, number, number][], depth: number, color: string, z = 0) => {
    if (THREE.ShapeUtils.area(points.map(([a, b]) => new THREE.Vector2(a, b))) < 0) points = [...points].reverse();
    const xs = points.map((q) => q[0]), ys = points.map((q) => q[1]), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
    return part(paint(cushion(roundedPoly(points.map(([a, b, r]) => [a - x, b - y, r]), 6, 0.06), depth, 0.045, 0, 1, 4, false).translate(x, y, z + depth / 2 - 0.02), color));
  };
  const picture = join([
    mark(paint(rim(roundedRect(B * 2 - RIM, B * 2 - RIM, 0.13, 7, 9), RIM, D + LIP, 0.07, 5).translate(0, 0, (LIP - D) / 2), INK.cream), 99, 0),
    mark(paint(cushion(roundedRect(B * 2 - RIM, B * 2 - RIM, 0.1, 5, 9), 0.2, 0.02, 0, 1, 2).translate(0, 0, -0.1), "#fbd9a8"), 99, 0),
    wide([[-1.5, -0.6, 0.05], [-1.5, 0.02, 0.1], [-0.98, 0.3, 0.3], [-0.52, 0.02, 0.2], [0.1, -0.6, 0.1]], 0.06, INK.leaf),
    part(paint(cushion(roundedRect(0.46, 0.46, 0.229, 9, 9), 0.13, 0.055, 0, 1, 5, false).translate(-0.38, 0.5, 0.045), INK.coral)),
    wide([[-1.6, -1.1, 0.02], [-1.6, -0.3, 0.05], [-1.14, -0.18, 0.2], [-0.72, -0.34, 0.2], [-0.28, -0.18, 0.2], [0.14, -0.34, 0.2], [0.58, -0.18, 0.2], [1, -0.34, 0.2], [1.3, -0.2, 0.2], [1.6, -0.3, 0.05], [1.6, -1.1, 0.02]], 0.085, INK.moss),
    // The boat.
    wide([[0.54, -0.34, 0.02], [0.61, -0.34, 0.02], [0.61, 0.72, 0.03], [0.54, 0.72, 0.03]], 0.1, "#7c3a22"),
    wide([[0.66, -0.13, 0.05], [1.2, -0.13, 0.05], [0.66, 0.78, 0.04]], 0.14, INK.paper),
    wide([[0.49, -0.13, 0.05], [0.1, -0.13, 0.05], [0.49, 0.54, 0.04]], 0.14, INK.sun),
    wide([[0.28, -0.5, 0.12], [0.96, -0.5, 0.14], [1.2, -0.2, 0.05], [0.06, -0.2, 0.05]], 0.17, INK.coral),
    wide([[-1.6, -1.1, 0.02], [-1.6, -0.56, 0.05], [-1.3, -0.44, 0.2], [-0.86, -0.6, 0.2], [-0.42, -0.44, 0.2], [0.02, -0.6, 0.2], [0.46, -0.42, 0.2], [0.9, -0.58, 0.2], [1.3, -0.44, 0.2], [1.6, -0.56, 0.05], [1.6, -1.1, 0.02]], 0.105, INK.pine, 0.02),
  ]);
  const HEAD = "attribute vec4 aMark; uniform vec4 uCut;", CUT = `
    vec2 mid = (uCut.xy + uCut.zw) * 0.5, span = (uCut.zw - uCut.xy) * 0.5;
    if (aMark.x > 90.0) p.xy = mid + p.xy + sign(p.xy) * (span - ${B.toFixed(2)});
    else {
      span -= ${(RIM * 0.62).toFixed(3)};
      vec2 lap = min(aMark.zw, mid + span) - max(aMark.xy, mid - span), q = clamp(p.xy - mid, -span, span), over = abs(q) - span + 0.09;
      if (min(over.x, over.y) > 0.0 && length(over) > 0.09) q = sign(q) * (span - 0.09 + normalize(over) * 0.09);
      p.xy = mid + q; lap /= min(aMark.zw - aMark.xy, vec2(0.22)); p.z = mix(-0.06, p.z, smoothstep(0.0, 1.0, min(lap.x, lap.y)));
    }`;
  const layer = (t: typeof tint, cut: THREE.Vector4) => { const { m, depth } = reshaped(clay({ painted: true, tint: t, rough: 0.55 }), "cut", { uCut: { value: cut } }, HEAD, CUT), o = mesh(picture, m); o.customDepthMaterial = depth; o.frustumCulled = false; body.add(o); return o; };
  const pale = newTint(); pale.color.value.set("#f3a98f");
  const cut = new THREE.Vector4(), kept = layer(tint, cut), left = layer(pale, new THREE.Vector4(-W / 2, -H / 2, W / 2, H / 2));
  // The corners.
  const L = roundedPoly([[0, 0, 0.09], [0.6, 0, 0.09], [0.6, 0.2, 0.09], [0.2, 0.2, 0.05], [0.2, 0.6, 0.09], [0, 0.6, 0.09]], 6, 9);
  const horn = paint(slab(new THREE.Shape(L.p), 0.4, 0.075, 1), INK.deep), skin = clay({ painted: true, tint, rough: 0.45 });
  const horns = [0, 1, 2, 3].map((q) => { const o = mesh(horn, skin); o.rotation.z = (q * Math.PI) / 2; body.add(o); return { o, z: new Spring(0, 130 - q * 16, 10) }; });
  const x0 = new Spring(-W / 2, 104, 12), y0 = new Spring(-H / 2, 88, 11.5), x1 = new Spring(W / 2, 72, 11), y1 = new Spring(H / 2, 62, 10.5);
  const lift = new Spring(0, 70, 8), sink = new Spring(0, 60, 11), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), edges = [x0, y0, x1, y1], all = [...edges, lift, sink, yaw, tilt, ...horns.map((h) => h.z)];
  return {
    root, tint, size: new THREE.Vector3(W, 2.17, 0.8), tall: 3.08, across: 4, yaw: -0.36,
    step(dt, f) {
      const j = clamp(f.job), near = f.near, squeeze = f.held ? 0.09 : 0, wideBy = f.open * 0.09 * (1 - j) - squeeze, cx = clamp(f.px * 0.1, -0.12, 0.12) * near * j, cy = clamp(f.py * 0.1, -0.08, 0.08) * near * j, pull = near * 0.12 * (1 - j);
      // Each side is drawn a little towards the cursor.
      x0.to = mixNum(-W / 2, -0.32, j) - wideBy + cx - clamp(-f.px / 1.2) * pull; x1.to = mixNum(W / 2, 1.36, j) + wideBy + cx + clamp(f.px / 1.2) * pull;
      y0.to = mixNum(-H / 2, -0.8, j) - wideBy * 0.4 + cy; y1.to = mixNum(H / 2, 0.9, j) + wideBy + cy + clamp(f.py / 0.8) * pull;
      lift.to = j * 0.5 - squeeze; sink.to = j;
      yaw.to = clamp(f.px * 0.05, -0.14, 0.14) * near; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * near - f.open * 0.1;
      horns.forEach((h, q) => { h.z.to = near * 0.1 * clamp(1 - Math.hypot((q === 1 || q === 2 ? x1.x : x0.x) - f.px, (q > 1 ? y1.x : y0.x) - f.py) / 1.1) + f.open * 0.12; });
      all.forEach((s) => s.step(dt));
      cut.set(x0.x, y0.x, x1.x, y1.x);
      const s = clamp(sink.x, 0, 1.2), z = lift.x;
      kept.position.z = z; kept.scale.z = 1 + clamp(z, -0.1, 1) * 0.5;
      left.scale.set(0.985 + s * 0.015, 0.985 + s * 0.015, mixNum(0.9, 0.42, s)); left.position.z = -D * (1 - left.scale.z) - 0.02; pale.mix.value = clamp(s) * 0.78;
      const o = 0.1, front = z + LIP * kept.scale.z - 0.06;
      horns.forEach((h, q) => h.o.position.set(q === 1 || q === 2 ? x1.x + o : x0.x - o, q > 1 ? y1.x + o : y0.x - o, front + h.z.x));
      body.position.y = H / 2 + 0.1; body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press() { lift.v -= 1.2; },
    release() { edges.forEach((s, i) => (s.v += i < 2 ? -1 : 1)); lift.v += 1.4; },
  };
};

/* ---------- Image to PDF: three photos drop into one sleeve, and a clip bites it shut ---------- */

const toPdf: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(), front = new THREE.Group(); root.add(body);
  const W = 1.56, H = 1.86, EAR = 0.36, GAP = 0.36, skin = clay({ painted: true, tint, rough: 0.62 });
  const sheet = roundedPoly([[-W / 2, -H / 2, 0.14], [W / 2, -H / 2, 0.14], [W / 2, H / 2 - EAR, 0.07], [W / 2 - EAR, H / 2, 0.07], [-W / 2, H / 2, 0.14]], 7, 9);
  const u = W / 2 - 0.05, wall = 0.13, side = new THREE.Shape(roundedPoly([[-u, -H / 2 + 0.05, 0.12], [u, -H / 2 + 0.05, 0.12], [u, H / 2 - EAR - 0.05, 0.05], [u - wall, H / 2 - EAR - 0.05, 0.05], [u - wall, -H / 2 + 0.05 + wall, 0.05], [-u + wall, -H / 2 + 0.05 + wall, 0.05], [-u + wall, H / 2 - 0.12, 0.05], [-u, H / 2 - 0.12, 0.05]], 5, 9).p);
  body.add(mesh(join([paint(cushion(sheet, 0.14, 0.06, 0, 1, 5).translate(0, H / 2, -GAP / 2 - 0.05), INK.paper), paint(slab(side, GAP, 0.03, 1).translate(0, H / 2, 0), INK.sun)]), skin));
  // The front leaf hangs from its lower edge. It has a window, and the last photo to drop in shows there.
  const LOOK = H / 2 + 0.24, page = new THREE.Shape(sheet.p.map((q, i) => q.clone().addScaledVector(sheet.n[i], -0.065).add(new THREE.Vector2(0, H / 2))));
  page.holes.push(new THREE.Path(roundedRect(1.03, 0.73, 0.14, 7, 9).p.map((q) => q.add(new THREE.Vector2(0, LOOK))).reverse()));
  const ear = roundedPoly([[W / 2 - EAR + 0.01, H / 2 - EAR + 0.01, 0.08], [W / 2 - 0.02, H / 2 - EAR + 0.01, 0.03], [W / 2 - EAR + 0.01, H / 2 - 0.02, 0.03]], 5, 9);
  front.add(mesh(join([
    solid(page, 0.15, 0.065, INK.paper, 5), paint(cushion(ear, 0.09, 0.04, 0, 2, 4).translate(0, H / 2, 0.17), INK.sun),
    letters("PDF", 1.1, 0.5, 0.1, INK.coral).translate(-0.02, 0.44, 0.14),
  ]), skin));
  front.position.z = GAP / 2 - 0.02; body.add(front);
  // Three photos: a moon, a house, the sun behind a mountain.
  const PW = 1.12, PH = 0.92, ink = (g: THREE.BufferGeometry) => g.translate(0, 0, 0.055);
  const photo = (sky: string, ...things: THREE.BufferGeometry[]) => mesh(join([paint(cushion(roundedRect(PW, PH, 0.12, 6, 9), 0.11, 0.045, 0, 1, 4), INK.cream), ink(tile(0, 0, PW - 0.2, PH - 0.2, 0.07, 0.035, 0.012, sky, 0, 0)), ...things.map((g) => ink(g))]), skin);
  const photos = [
    { o: photo(INK.pine, tile(-0.18, 0.12, 0.3, 0.3, 0.149, 0.08, 0.036, INK.sun, 0.02, 0), tile(0.18, 0.2, 0.11, 0.11, 0.054, 0.06, 0.025, INK.paper, 0.02, 0)), x: -0.84, y: 0.74, r: 0.34, z: -0.12, k: 96 },
    { o: photo("#f9c18b", tile(0, -0.12, 0.4, 0.4, 0.05, 0.07, 0.03, INK.paper, 0.02, 0), blob([[-0.31, 0.04, 0.05], [0.31, 0.04, 0.05], [0, 0.32, 0.06]], 0.1, 0.04, INK.coral, 0).translate(0, 0, 0.02), tile(0, -0.06, 0.12, 0.12, 0.03, 0.02, 0.008, INK.pine, 0.09, 0)), x: 0.02, y: 0.98, r: 0.03, z: -0.045, k: 80 },
    { o: photo(INK.leaf, tile(0.23, 0.17, 0.24, 0.24, 0.119, 0.09, 0.04, INK.coral, 0.02, 0), blob([[-0.42, -0.34, 0.05], [-0.42, -0.24, 0.05], [0.02, 0.28, 0.12], [0.42, -0.2, 0.05], [0.42, -0.34, 0.05]], 0.12, 0.045, INK.pine, 0).translate(0, 0, 0.02), blob([[-0.17, 0.05, 0.04], [0.02, 0.3, 0.12], [0.2, 0.05, 0.04]], 0.15, 0.045, INK.paper, 0).translate(0, 0, 0.02)), x: 0.74, y: 0.68, r: -0.36, z: 0.07, k: 66 },
  ].map((p) => { body.add(p.o); return { ...p, go: new Spring(0, p.k, 10.5), up: new Spring(0, 90, 8) }; });
  // A fat pushpin. Its needle points away from you once it sits in the page.
  const RIM = 0.27, CAP = 0.21, turned = (pts: [number, number][], color: string) => { const g = new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 40); g.deleteAttribute("uv"); return paint(g.rotateX(Math.PI / 2), color); };
  const pin = mesh(join([
    turned([[0.001, 0], [RIM - 0.05, 0], [RIM - 0.015, 0.015], [RIM, 0.05], [RIM, 0.08], [RIM - 0.015, 0.115], [RIM - 0.05, 0.13], [0.17, 0.14], [0.135, 0.19], [0.13, 0.32], [0.16, 0.4], [CAP - 0.02, 0.43], [CAP, 0.46], [CAP, 0.5], [CAP - 0.02, 0.535], [CAP - 0.06, 0.55], [0.001, 0.56]], INK.sun),
    turned([[0.001, -0.42], [0.02, -0.4], [0.042, -0.3], [0.042, 0.02], [0.001, 0.02]], INK.cream),
  ]), skin);
  body.add(pin);
  const leaf = new Spring(0.2, 90, 9), go = new Spring(0, 60, 11), sq = new Spring(1, 260, 13), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10);
  const all = [leaf, go, sq, yaw, tilt, ...photos.flatMap((p) => [p.go, p.up])];
  let was = 0, felt: PieceFeel | null = null;
  const piece: Piece = {
    root, tint, size: new THREE.Vector3(2.5, 2.36, 0.9), tall: 3.32, across: 3.9, yaw: -0.38,
    step(dt, f) {
      felt = f;
      // The pin waits for the last photo, and the photos wait for the pin to let go.
      const j = clamp(f.job), last = Math.min(...photos.map((p) => p.go.x)), shut = clamp(go.x);
      photos.forEach((p, i) => { p.go.to = shut > 0.4 ? 1 : clamp(j * 2.1 - i * 0.13); p.up.to = f.open * 0.16 + f.near * 0.2 * clamp(1 - Math.abs(f.px - p.x) / 0.7) * clamp(f.py + 0.7); });
      go.to = clamp((j - 0.55) / 0.45) * (last > 0.72 ? 1 : 0); sq.to = f.held ? 0.94 : 1;
      yaw.to = clamp(f.px * 0.07, -0.18, 0.18) * f.near; tilt.to = clamp(-f.py * 0.04, -0.07, 0.07) * f.near;
      leaf.to = 0.2 * (1 - ease((last - 0.55) * 2.4)) + f.open * 0.2 * (1 - shut);
      all.forEach((s) => s.step(dt));
      const g = clamp(go.x);
      if (was < 0.95 && g >= 0.95 && go.v > 0.4) { sq.v -= Math.min(1.4, go.v * 0.8); tilt.v -= Math.min(1.1, go.v * 0.6); }
      was = g;
      photos.forEach((p) => {
        const t = p.go.x, near = ease(t * 1.7), down = clamp((t - 0.3) / 0.7, 0, 1.15);
        p.o.position.set(p.x * (1 - near), LOOK + (p.y - 0.22) * (1 - near * 0.12) * (1 - down * down) + 0.04 * Math.sin(Math.min(1, t * 3) * Math.PI) + p.up.x * (1 - clamp(t)), p.z * 0.95); p.o.rotation.set(0.05 * (1 - near), 0, p.r * (1 - near) + p.go.v * 0.03 * Math.sign(p.r));
      });
      front.rotation.x = Math.max(-0.01, leaf.x);
      // The pin hops up in front of the page, turns its needle to it and pushes in.
      const a = ease((g - 0.04) / 0.62), in_ = ease((g - 0.66) / 0.34), lie = Math.asin((RIM - CAP) / 0.46);
      pin.position.set(mixNum(1.34, -0.06, a), mixNum(RIM, 1.7, a) + 0.22 * Math.sin(Math.PI * a), mixNum(0.42 + 0.72 * a, 0.325, in_)); pin.rotation.set(lie * (1 - a), mixNum(-1.15, 0, a), 0, "YXZ");
      body.scale.set(1 + (1 - sq.x) * 0.5, sq.x, 1); body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { for (let k = 0; k < 3; k++) { all.forEach((s) => s.set(s.to)); if (felt) piece.step(0, felt); } },
    busy: () => all.some((s) => s.busy),
    press() { sq.v -= 1.2; photos.forEach((p, i) => (p.up.v += 1.6 + i * 0.4)); },
    release() { sq.v += 0.8; },
  };
  return piece;
};

/* ---------- Upscaler: a few coarse blocks grow until they fill the big frame, and melt into a duck ---------- */

const upscaler: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(), pic = new THREE.Group(), frame = new THREE.Group(); root.add(body); body.add(frame, pic);
  const C = 0.33, IW = C * 6, IH = C * 5, RIM = 0.12, PW = IW + RIM * 2 - 0.02, PH = IH + RIM * 2 - 0.02, WALL = 0.23, W = PW + WALL * 2, H = PH + WALL * 2, SMALL = 0.46;
  const corner = roundedRect(C, C, 0.06, 3, C / 9), angles = corner.p.map((q) => Math.atan2(q.y, q.x));
  const block = (w: number, h: number, x: number, y: number) => ({ p: corner.p.map((q) => new THREE.Vector2((q.x / C) * w + x, (q.y / C) * h + y)), n: corner.n.map((q) => q.clone()) });
  /** An oval (soft = 2) or something squarer, turned and placed; `taper` draws it to a point. Its points sit where a block has them. */
  const oval = (a: number, b: number, x: number, y: number, turn = 0, taper = 0, soft = 2) => {
    const e = 2 / soft, mid = new THREE.Vector2(), at = (angle: number) => { const t = angle - turn, c = Math.cos(t), s = Math.sin(t), v = Math.sign(s) * Math.abs(s) ** e; return new THREE.Vector2(a * Math.sign(c) * Math.abs(c) ** e * (1 - taper * (v * 0.5 + 0.5)), b * v).rotateAround(mid, turn).add(new THREE.Vector2(x, y)); };
    return { p: angles.map(at), n: angles.map((t) => { const d = at(t + 0.06).sub(at(t - 0.06)).normalize(); return new THREE.Vector2(d.y, -d.x); }) };
  };
  type Lump = { shape: ReturnType<typeof oval>; depth: number; edge: number; puff?: number; z?: number };
  /** One lump of clay in two states: a block at first, something smooth at the end. */
  const melt = (from: ReturnType<typeof block>, high: number, color: string, to: Lump, x: number, y: number, z = 0) => {
    const g = cushion(from, high, Math.min(0.045, high * 0.45), 0, 2, 4, false).translate(0, 0, z + high / 2), end = cushion(to.shape, to.depth, to.edge, to.puff ?? 0, 2, 4, false).translate(0, 0, (to.z ?? 0) + to.depth / 2);
    g.morphAttributes.position = [end.getAttribute("position") as THREE.BufferAttribute]; g.morphAttributes.normal = [end.getAttribute("normal") as THREE.BufferAttribute];
    return mark(paint(g, color), x, y);
  };
  // The same duck twice: as six by five blocks, and as it should look.
  const GRID = ["wwwwww", ".abcd.", ".neuv.", "khi..t", ".jl..."], night = ["#155c4a", INK.pine, "#17604d"], sky: THREE.BufferGeometry[] = [], duck: THREE.BufferGeometry[] = [], water: THREE.BufferGeometry[] = [];
  // Width, height and place of every wave: three at the back, three in front.
  const WAVES: [number, number, number, number][] = [[0.32, 0.21, -0.69, -0.62], [0.42, 0.17, -0.58, -0.69], [0.36, 0.21, -0.13, -0.62], [0.4, 0.17, 0.08, -0.69], [0.36, 0.21, 0.48, -0.62], [0.33, 0.17, 0.68, -0.69]];
  const LIGHT = "#ffc64a", DARK = "#eb9f17", trunk = (k: number): Lump => ({ shape: oval(0.62 * k, 0.33 * k, 0.12, -0.2, 0.06, 0, 2.3), depth: 0.3 * k, edge: 0.13 * k, puff: 0.03 }), skull = (k: number): Lump => ({ shape: oval(0.285 * k, 0.275 * k, -0.36, 0.34), depth: 0.36 * k, edge: 0.15 * k, puff: 0.03 });
  const PARTS: Record<string, [string, number, Lump]> = {
    a: [INK.sun, 0.24, trunk(1)], b: [INK.sun, 0.24, trunk(0.93)], c: [DARK, 0.24, trunk(0.86)], d: [INK.sun, 0.24, trunk(0.8)],
    n: [INK.sun, 0.24, { shape: oval(0.23, 0.3, -0.29, 0.04, 0.2), depth: 0.27, edge: 0.11, puff: 0.02 }], e: [INK.sun, 0.24, trunk(0.74)],
    u: [DARK, 0.29, { shape: oval(0.185, 0.33, 0.27, -0.12, -1.25, 0.5), depth: 0.2, edge: 0.08, puff: 0.03, z: 0.19 }], v: [DARK, 0.29, { shape: oval(0.15, 0.28, 0.27, -0.12, -1.25, 0.5), depth: 0.18, edge: 0.07, puff: 0.02, z: 0.18 }],
    t: [INK.sun, 0.24, { shape: oval(0.17, 0.3, 0.68, 0.06, -0.62, 0.72), depth: 0.22, edge: 0.07, puff: 0.02 }],
    h: [LIGHT, 0.27, skull(1)], i: [INK.sun, 0.27, skull(0.93)], j: [LIGHT, 0.27, skull(0.86)], l: [INK.sun, 0.27, skull(0.8)],
    k: [INK.coral, 0.24, { shape: oval(0.19, 0.095, -0.68, 0.3, 0.08), depth: 0.2, edge: 0.08, puff: 0.02, z: 0.08 }],
  };
  GRID.forEach((line, row) => [...line].forEach((kind, col) => {
    const x = (col - 2.5) * C, y = (row - 2) * C, from = block(C * 0.97, C * 0.97, x, y), part = PARTS[kind];
    if (part) duck.push(melt(from, part[1], part[0], part[2], x, y));
    else if (kind === "w") water.push(melt(from, col % 2 ? 0.17 : 0.13, col % 2 ? INK.leaf : INK.moss, { shape: oval(...WAVES[col], 0, 0, 2.4), depth: col % 2 ? 0.27 : 0.2, edge: 0.07, puff: 0.01, z: 0.04 }, x, y));
    if (kind !== "w") sky.push(melt(from, part ? 0.06 : 0.09 + ((col * 7 + row * 5) % 4) * 0.02, night[(col * 2 + row) % 3], { shape: block(C * 1.2, C * 1.2, x, y), depth: 0.1, edge: 0.03, z: -0.095 }, x, y));
  }));
  // Its eye is the one small block.
  duck.push(melt(block(0.12, 0.12, -0.5, 0.36), 0.07, INK.deep, { shape: oval(0.05, 0.062, -0.43, 0.4), depth: 0.07, edge: 0.03, z: 0.345 }, -0.5, 0.36, 0.255));
  const at = { value: new THREE.Vector3() };
  const lump = (parts: THREE.BufferGeometry[]) => { const { m, depth } = reshaped(clay({ painted: true, tint, rough: 0.55 }), "keys", { uAt: at }, "attribute vec4 aMark; uniform vec3 uAt;", "float away = distance(aMark.xy, uAt.xy); p.z += uAt.z * exp(-away * away * 6.0);"), o = mesh(join(parts), m); o.customDepthMaterial = depth; o.frustumCulled = false; o.updateMorphTargets(); pic.add(o); return o; };
  const lumps = [lump(sky), lump(water)], bird = lump(duck), skin = clay({ painted: true, tint, rough: 0.55 });
  pic.add(mesh(join([paint(rim(roundedRect(PW - RIM, PH - RIM, 0.12, 6, 9), RIM, 0.32, 0.055, 4), INK.coral), paint(cushion(roundedRect(IW + 0.04, IH + 0.04, 0.06, 4, 9), 0.1, 0.02, 0, 1, 2).translate(0, 0, -0.05), INK.pine)]), skin));
  // The big frame, with steps up to its full size.
  const step = (k: number, color: string, z: number) => { const w = PW * k, h = PH * k; return paint(cushion(roundedRect(w, h, 0.16, 7, 9), 0.1, 0.04, 0, 1, 4).translate((w - PW) / 2, (h - PH) / 2, z - 0.05), color); };
  frame.add(mesh(join([paint(rim(roundedRect(W - WALL, H - WALL, 0.24, 9, 9), WALL, 0.62, 0.095, 6), INK.cream), paint(cushion(roundedRect(PW + 0.06, PH + 0.06, 0.1, 5, 9), 0.12, 0.03, 0, 1, 2).translate(0, 0, -0.18), "#f9c390"), step(0.76, "#ffdcae", -0.07)]), skin));
  const grow = new Spring(0, 74, 9.5), melted = new Spring(0, 46, 11), bloom = new Spring(0, 44, 8.5), sq = new Spring(1, 240, 12), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), push = new Spring(0, 120, 11), rock = new Spring(0, 60, 4.5), burst = new Spring(0, 260, 11);
  const all = [grow, melted, bloom, sq, yaw, tilt, push, rock, burst];
  return {
    root, tint, size: new THREE.Vector3(W, 2.24, 0.8), tall: 3.12, across: 3.4, yaw: 0.3,
    step(dt, f) {
      const j = clamp(f.job);
      grow.to = j + f.open * 0.2 * (1 - j) - (f.held ? 0.08 : 0); melted.to = clamp(j * 1.15 - 0.05); bloom.to = clamp(j * 1.25 - 0.2); sq.to = f.held ? 0.96 : 1; burst.to = 0;
      push.to = f.near * (f.held ? -0.08 : 0.13) * (1 - j * 0.55); yaw.to = clamp(f.px * 0.06, -0.16, 0.16) * f.near; tilt.to = clamp(-f.py * 0.05, -0.09, 0.09) * f.near - f.open * 0.08; rock.to = j * clamp(-f.px * 0.08, -0.1, 0.1) * f.near - grow.v * 0.02;
      all.forEach((s) => s.step(dt));
      // It cannot grow past the frame, so it bumps against it.
      if (grow.x > 1) { burst.v += grow.v * 0.35; grow.x = 1; grow.v *= -0.2; }
      const size = mixNum(SMALL, 1, grow.x), big = 1 + burst.x, z = mixNum(0.16, 0.13, grow.x);
      pic.scale.set(size, size, mixNum(0.82, 1, grow.x)); pic.position.set((-PW / 2) * (1 - size) * 0.985, (-PH / 2) * (1 - size) * 0.985, z);
      frame.scale.set(big, big, 1);
      lumps.forEach((o) => (o.morphTargetInfluences![0] = clamp(melted.x))); bird.morphTargetInfluences![0] = clamp(bloom.x, 0, 1.08);
      bird.rotation.z = rock.x; bird.position.set(rock.x * 0.2, -Math.abs(rock.x) * 0.1, 0);
      if (f.near > 0) at.value.set((f.px - pic.position.x) / size, (f.py - pic.position.y) / size, 0); at.value.z = push.x;
      body.position.y = (H / 2) * sq.x; body.scale.set(1 + (1 - sq.x) * 0.5, sq.x, 1 + (1 - sq.x) * 0.5); body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press() { sq.v -= 1; push.v -= 1.6; },
    release() { sq.v += 0.5; push.v += 1.2; grow.v += 0.8; },
  };
};

export const pieces: Record<string, MakePiece> = {
  "/image/compress": compress, "/image/convert": convert, "/image/resize": resize, "/image/to-pdf": toPdf, "/image/upscaler": upscaler, "/image/remove-background": removeBackground,
};
