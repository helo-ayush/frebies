/** The clay objects of the document tools. */
import * as THREE from "three";
import { ball, clamp, clay, cushion, INK, join, mixNum, newTint, paint, polar, rim, roundedPoly, roundedRect, slab, Spring } from "../kit";
import { blob, mesh, tile } from "../shapes";
import type { MakePiece, Piece, PieceFeel } from "../piece";

const TAN = "#dcbd93", FOLD = "#f0d2a8";
type Geo = THREE.BufferGeometry;
type V3 = [number, number, number];

/* ---------- Sculpting ---------- */

/** How far x is on its way from a to b, starting and ending softly. */
const win = (x: number, a: number, b: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

/** Adds the ending to a piece. Some springs wait for others, so settling goes round a few times. */
function alive(all: Spring[], piece: Omit<Piece, "settle" | "busy">): Piece {
  let feel: PieceFeel | null = null;
  const { step } = piece;
  return {
    ...piece,
    step(dt, f) { feel = f; step(dt, f); },
    settle() { for (let i = 0; i < 4; i++) { all.forEach((s) => s.set(s.to)); if (feel) step(0, feel); } },
    busy: () => all.some((s) => s.busy),
  };
}

/** A fat text line that starts at x, with its middle at y and its back on z. */
const line = (x: number, y: number, w: number, h: number, color: string, z = 0, depth = 0.1) =>
  paint(cushion(roundedRect(w, h, h / 2 - 0.001, 6, 9), depth, Math.min(depth, h) * 0.45, 0, 1, 4, false).translate(x + w / 2, y, z + depth / 2), color);

/** A page with one corner folded over. Centred, facing +z. */
function sheet(w: number, h: number, d: number, cut: number, color: string, fold: string, edge = 0.08, r = 0.14) {
  const a = w / 2, b = h / 2;
  const page = cushion(roundedPoly([[-a, -b, r], [a, -b, r], [a, b - cut, 0.07], [a - cut, b, 0.07], [-a, b, r]], 6, 0.5), d, edge, 0, 1, 5);
  const flap = cushion(roundedPoly([[a - cut + 0.01, b - cut + 0.01, cut * 0.22], [a - 0.03, b - cut + 0.01, cut * 0.1], [a - cut + 0.01, b - 0.03, cut * 0.1]], 5, 0.4), 0.1, Math.min(0.045, cut * 0.1), 0, 1, 4, false);
  return [paint(page, color), paint(flap.translate(0, 0, d / 2 + 0.04), fold)];
}

/** Turned on a wheel: rings of [radius, height], each of which may depend on the angle. */
function turned(rings: ((a: number) => [number, number])[], color: string, seg = 24) {
  const pos: number[] = [], idx: number[] = [];
  for (const ring of rings) for (let i = 0; i < seg; i++) { const a = (i / seg) * Math.PI * 2, [r, y] = ring(a); pos.push(Math.cos(a) * r, y, Math.sin(a) * r); }
  for (let k = 0; k < rings.length - 1; k++) for (let i = 0; i < seg; i++) { const a = k * seg + i, b = k * seg + ((i + 1) % seg); idx.push(a, a + seg, b, b, a + seg, b + seg); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  return paint(g, color);
}
const lathe = (profile: [number, number][], color: string, seg = 24) => turned(profile.map((p) => () => p), color, seg);

/** A hand-rolled coil of clay laid along points. */
function coil(points: V3[], r: number, color: string, steps = 40, flat = 0.75) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2] / flat)), false, "centripetal");
  const parts = [points[0], points[points.length - 1]].map((p) => ball(r, 12).translate(p[0], p[1], p[2] / flat));
  return paint(join([...parts, new THREE.TubeGeometry(curve, steps, r, 10)]).scale(1, 1, flat), color);
}

/** A coil that grows thin towards its end. */
function horn(points: V3[], from: number, to: number, color: string, steps = 14) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), false, "centripetal"), g = new THREE.TubeGeometry(curve, steps, 1, 14), p = g.getAttribute("position"), c = new THREE.Vector3(), v = new THREE.Vector3();
  for (let i = 0; i <= steps; i++) { curve.getPointAt(i / steps, c); for (let k = 0; k <= 14; k++) { const at = i * 15 + k; v.fromBufferAttribute(p, at).sub(c).multiplyScalar(mixNum(from, to, i / steps)).add(c); p.setXYZ(at, v.x, v.y, v.z); } }
  return paint(join([g, ball(to, 12).translate(...points[points.length - 1])]), color);
}

/** A coil that is squeezed out little by little. */
function squeeze(points: V3[], r: number, color: string, steps: number, flat = 0.75) {
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p[0], p[1], p[2] / flat)), false, "centripetal");
  const cap = ball(r, 12).translate(points[0][0], points[0][1], points[0][2] / flat), first = cap.index!.count;
  const g = paint(join([cap, new THREE.TubeGeometry(curve, steps, r, 10)]).scale(1, 1, flat), color), at = new THREE.Vector3();
  return {
    g,
    at(t: number) { curve.getPointAt(clamp(t), at); at.z *= flat; return at; },
    show(t: number) { g.setDrawRange(0, t <= 0.001 ? 0 : first + Math.round(clamp(t) * steps) * 60); },
  };
}

/** Many loose parts in one draw. Each has its own place, turn and size; `long` pulls its right half out sideways. */
interface Part { at: THREE.Vector3; turn: THREE.Euler; size: THREE.Vector3; long: number }
function cast(geos: Geo[], material: THREE.Material) {
  const count = geos.map((g) => g.getAttribute("position").count), g = join(geos);
  const p = g.getAttribute("position") as THREE.BufferAttribute, n = g.getAttribute("normal") as THREE.BufferAttribute;
  p.setUsage(THREE.DynamicDrawUsage); n.setUsage(THREE.DynamicDrawUsage);
  const home = Float32Array.from(p.array), face = Float32Array.from(n.array), P = p.array as Float32Array, N = n.array as Float32Array;
  const parts: Part[] = count.map(() => ({ at: new THREE.Vector3(), turn: new THREE.Euler(), size: new THREE.Vector3(1, 1, 1), long: 0 }));
  const was = count.map(() => new Float64Array(17).fill(NaN)), m = new THREE.Matrix4(), q = new THREE.Quaternion();
  const o = mesh(g, material); o.frustumCulled = false;
  const move = () => {
    let from = 0, any = false;
    parts.forEach((t, k) => {
      const end = from + count[k], w = was[k], e = m.compose(t.at, q.setFromEuler(t.turn), t.size).elements;
      let same = w[16] === t.long; for (let i = 0; i < 16 && same; i++) same = w[i] === e[i];
      if (!same) {
        any = true; w.set(e); w[16] = t.long;
        const sx = 1 / Math.max(1e-4, t.size.x * t.size.x), sy = 1 / Math.max(1e-4, t.size.y * t.size.y), sz = 1 / Math.max(1e-4, t.size.z * t.size.z);
        for (let i = from * 3; i < end * 3; i += 3) {
          let x = home[i]; const y = home[i + 1], z = home[i + 2]; if (t.long) x += x > 1e-4 ? t.long : x > -1e-4 ? t.long / 2 : 0;
          P[i] = e[0] * x + e[4] * y + e[8] * z + e[12]; P[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; P[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
          const a = face[i] * sx, b = face[i + 1] * sy, c = face[i + 2] * sz, nx = e[0] * a + e[4] * b + e[8] * c, ny = e[1] * a + e[5] * b + e[9] * c, nz = e[2] * a + e[6] * b + e[10] * c, l = 1 / (Math.hypot(nx, ny, nz) || 1);
          N[i] = nx * l; N[i + 1] = ny * l; N[i + 2] = nz * l;
        }
      }
      from = end;
    });
    if (any) p.needsUpdate = n.needsUpdate = true;
  };
  return { mesh: o, parts, move };
}

/* ---------- Edit PDF: a pencil rubs out one line, writes a better one and signs ---------- */

/** A stubby six-sided pencil standing on its tip. */
function pencil() {
  const flat = 0.215, hex = (a: number) => Math.min(flat / Math.cos(((a % (Math.PI / 3)) + Math.PI / 3) % (Math.PI / 3) - Math.PI / 6), 0.238);
  const slope = 0.36, r0 = 0.085, y0 = 0.15, scallop = (a: number): [number, number] => [hex(a), y0 + (hex(a) - r0) / slope], seg = 48;
  return join([
    lathe([[0, 0], [0.03, 0.006], [0.05, 0.04], [r0, y0]], INK.pine, seg),
    turned([() => [r0, y0], () => [0.15, y0 + (0.15 - r0) / slope], scallop], "#f6d6a6", seg),
    turned([scallop, (a) => [hex(a), 0.9], (a) => [hex(a), 1.44], (a) => [hex(a) - 0.02, 1.46], () => [0, 1.46]], INK.coral, seg),
    lathe([[0.2, 1.42], [0.236, 1.435], [0.246, 1.48], [0.228, 1.525], [0.246, 1.57], [0.228, 1.615], [0.246, 1.66], [0.236, 1.7], [0.2, 1.71]], INK.cream, seg),
    lathe([[0.2, 1.68], [0.222, 1.73], [0.222, 1.82], [0.195, 1.9], [0.135, 1.95], [0.05, 1.97], [0, 1.971]], "#f3a88f", seg),
  ]);
}

const editPdf: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 2.05, H = 2.3, D = 0.4, F = D / 2, x0 = -0.74, painted = clay({ painted: true, tint, rough: 0.6 });
  const page = new THREE.Group(); body.add(page);
  page.add(mesh(join(sheet(W, H, D, 0.46, INK.paper, FOLD, 0.1, 0.16)), painted));
  const fresh = squeeze([[x0 + 0.08, 0.14, 0], [x0 + 0.4, 0.152, 0], [x0 + 0.75, 0.13, 0], [x0 + 1.1, 0.15, 0], [x0 + 1.4, 0.14, 0]], 0.085, INK.pine, 40);
  // A name: one tall loop, two smaller ones that hurry after it, and a long tail.
  const name: V3[] = [];
  for (let i = 0; i <= 48; i++) { const t = i / 48, a = t * Math.PI * 6, big = mixNum(0.29, 0.155, Math.pow(t, 0.7)); name.push([-0.58 + t * 0.72 + Math.sin(a) * big * 0.62, -0.84 + big * (1 - Math.cos(a)), t * 0.03]); }
  name.push([0.34, -0.79, 0.03], [0.5, -0.7, 0.03], [0.64, -0.75, 0.03], [0.78, -0.68, 0.03]);
  const sign = squeeze(name, 0.052, INK.pine, 150, 0.9);
  const wet = [fresh, sign].map((s, i) => { const m = mesh(s.g, painted); m.position.z = F + (i ? 0.02 : 0.03); page.add(m); return m; });
  const rows = [0.8, 0.44, 0.14, -0.16, -0.97];
  const lines = cast([
    line(x0, rows[0], 0.78, 0.2, INK.coral, 0, 0.12), line(x0, rows[1], 1.48, 0.14, TAN), line(x0, rows[2], 0.72, 0.14, "#c99f70"), line(x0, rows[3], 1.48, 0.14, TAN), line(x0, rows[4], 1.48, 0.05, TAN, 0, 0.05),
    paint(ball(0.085, 14).scale(1, 1, 0.75), INK.pine), paint(ball(0.052, 12).scale(1, 1, 0.9), INK.pine),
  ], painted);
  page.add(lines.mesh);
  const pen = mesh(pencil(), painted); page.add(pen);
  const go = new Spring(0, 40, 11.5), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), hop = new Spring(0, 160, 9), lx = new Spring(0, 130, 9), ly = new Spring(0, 130, 9), up = new Spring(0, 170, 12), dip = new Spring(0, 260, 13);
  const keys = rows.map(() => new Spring(0, 220, 12)), all = [go, yaw, tilt, hop, lx, ly, up, dip, ...keys];
  const tip = new THREE.Vector3(), was = new THREE.Vector3(), dir = new THREE.Vector3(), Y = new THREE.Vector3(0, 1, 0), a = new THREE.Vector3(), b = new THREE.Vector3();
  return alive(all, {
    root, tint, size: new THREE.Vector3(W, 2.59, 0.8), tall: 3.14, across: 4, yaw: -0.42,
    step(dt, f) {
      go.to = clamp(f.job);
      yaw.to = clamp(f.px * 0.08, -0.2, 0.2) * f.near; tilt.to = clamp(-f.py * 0.06, -0.1, 0.1) * f.near - 0.05 - f.open * 0.1;
      hop.to = f.open * 0.05; up.to = f.open * 0.28; dip.to = f.held ? 1 : 0;
      go.step(dt);
      const p = clamp(go.x), wipe = win(p, 0, 0.14), text = clamp((p - 0.14) / 0.38), over = win(p, 0.52, 0.62), ink = clamp((p - 0.62) / 0.35), rest = win(p, 0.96, 1);
      fresh.show(text); sign.show(ink); wet[0].visible = text > 0.001; wet[1].visible = ink > 0.001;
      const L = lines.parts, end = fresh.at(text);
      L[5].at.copy(end).setZ(F + 0.03 + end.z); L[5].size.setScalar(text > 0.001 ? 1.04 : 0.001);
      a.copy(end); const n = sign.at(ink); L[6].at.copy(n).setZ(F + 0.02 + n.z); L[6].size.setScalar(ink > 0.001 ? 1.04 : 0.001); b.copy(n);
      // The tip goes back over the old line, along the new one, across, and through the name.
      if (p < 0.14) tip.set(mixNum(x0 + 0.8, x0, wipe), rows[2] + Math.sin(wipe * 14) * 0.035 * (1 - wipe), 0.03);
      else if (p < 0.52) tip.copy(a).setZ(0.09);
      else if (p < 0.62) { tip.lerpVectors(a, b, over); tip.z = 0.09 + Math.sin(over * Math.PI) * 0.3; }
      else { tip.copy(b).setZ(0.08 + rest * 0.12); tip.x += rest * 0.06; tip.y += rest * 0.05; }
      if (dt > 0.002) { lx.to = clamp((was.x - tip.x) / dt * 0.045, -0.4, 0.4); ly.to = clamp((was.y - tip.y) / dt * 0.05, -0.3, 0.3); } else lx.to = ly.to = 0;
      was.copy(tip);
      lx.to += clamp(f.px * 0.1, -0.2, 0.2) * f.near; ly.to += clamp(f.py * 0.1, -0.2, 0.2) * f.near;
      keys.forEach((k, i) => { k.to = f.near * Math.exp(-((f.py + 0.08 - rows[i]) ** 2) / 0.02) * (Math.abs(f.px + 0.32) < W / 2 ? 0.05 : 0); });
      all.forEach((s) => s !== go && s.step(dt));
      // The old line sinks into the page as the pencil goes back over it.
      keys.forEach((k, i) => { L[i].at.z = F - 0.012 + (i === 2 ? mixNum(k.x, -0.108, wipe) : k.x); });
      lines.move();
      const away = up.x * (1 - p * 0.8); dir.set(0.76 + lx.x + away * 0.5, 0.45 + ly.x - away * 0.45, 0.5 + up.x * 0.3).normalize(); pen.quaternion.setFromUnitVectors(Y, dir);
      pen.position.copy(tip).addScaledVector(dir, Math.max(-0.05, away * 0.7 - dip.x * 0.04) + (f.calm ? 0 : 0.012 + Math.sin(f.time * 1.3) * 0.012)); pen.position.z += F;
      body.position.set(-0.32, H / 2 + Math.max(0, hop.x), 0); body.rotation.set(tilt.x, yaw.x, 0);
    },
    press(_x, y) { tilt.v += y > 0 ? -1.3 : 1.1; lx.v += 3; ly.v += 3.4; up.v += 4.5; hop.v += 0.9; },
  });
};

/* ---------- Merge PDF: three loose documents land in one stack and a clip bites ---------- */

const mergePdf: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 1.44, H = 1.88, D = 0.33, F = D / 2 - 0.012, x = -0.5, painted = clay({ painted: true, tint, rough: 0.6 });
  const pages = [
    [...sheet(W, H, D, 0.36, INK.coral, "#f8b49c", 0.08, 0.14), tile(-0.02, 0.24, 0.74, 0.74, 0.369, 0.13, 0.06, INK.cream, F, 0.02), line(x, -0.36, 1.0, 0.14, INK.cream, F), line(x, -0.61, 0.62, 0.14, INK.cream, F)],
    [...sheet(W, H, D, 0.36, INK.paper, FOLD, 0.08, 0.14), line(x, 0.24, 0.56, 0.18, INK.coral, F, 0.12), ...[-0.04, -0.26, -0.48, -0.7].map((y, i) => line(x, y, i === 3 ? 0.6 : 1.0, 0.12, TAN, F))],
    [...sheet(W, H, D, 0.36, INK.moss, INK.leaf, 0.08, 0.14), line(x, 0.58, 0.54, 0.18, INK.cream, F, 0.12), line(x, 0.3, 1.0, 0.12, INK.leaf, F), line(x, 0.08, 0.74, 0.12, INK.leaf, F), tile(0, -0.42, 1.0, 0.6, 0.12, 0.11, 0.05, INK.leaf, F, 0)],
  ].map((parts) => { const m = mesh(join(parts), painted); body.add(m); return m; });
  // The clip: a deep back as thick as all three, two jaws that hang from it and two ears.
  const HALF = D * 1.5 + 0.04, jaw = (k: number) => tile(0, -0.2, 0.84, 0.5, 0.12, 0.12, 0.055, INK.pine, -0.06 + k * 0.02, 0);
  const ear = () => paint(rim(roundedRect(0.27, 0.31, 0.13, 6, 0.4), 0.105, 0.105, 0.051, 4).translate(0, 0.21, 0), INK.cream);
  const clip = cast([jaw(1), jaw(-1), ear(), ear(), tile(0, 0, 0.84, 0.17, 0.08, 2 * HALF + 0.1, 0.07, INK.pine, -HALF - 0.05, 0)], painted);
  body.add(clip.mesh);
  const loose: { x: number; z: number; ry: number; rz: number; k: Spring; hop: Spring; tip: Spring }[] = [
    { x: -1.2, z: -0.28, ry: 0.16, rz: 0.1, k: new Spring(0, 70, 11), hop: new Spring(0, 150, 9), tip: new Spring(0, 90, 7) },
    { x: 0, z: 0.1, ry: 0, rz: 0, k: new Spring(0, 90, 12), hop: new Spring(0, 150, 9), tip: new Spring(0, 90, 7) },
    { x: 1.22, z: -0.3, ry: -0.14, rz: -0.08, k: new Spring(0, 70, 11), hop: new Spring(0, 150, 9), tip: new Spring(0, 90, 7) },
  ];
  const slot = [0, D, -D];
  const go = new Spring(0, 60, 12), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), jaws = new Spring(0.6, 260, 13), lift = new Spring(0, 200, 13), ears = new Spring(0, 190, 7), sq = new Spring(1, 260, 13);
  const all = [go, yaw, tilt, jaws, lift, ears, sq, ...loose.flatMap((l) => [l.k, l.hop, l.tip])];
  let seen = 0;
  return alive(all, {
    root, tint, size: new THREE.Vector3(3.8, 2.47, 0.7), tall: 3.28, across: 5, yaw: -0.34,
    step(dt, f) {
      go.to = clamp(f.job); go.step(dt); const p = clamp(go.x);
      const bite = win(p, 0.86, 1), wide = win(p, 0.05, 0.3) * (1 - bite);
      loose[0].k.to = win(p, 0.05, 0.6); loose[1].k.to = win(p, 0.1, 0.4); loose[2].k.to = win(p, 0.3, 0.85);
      yaw.to = clamp(f.px * 0.05, -0.14, 0.14) * f.near - p * 0.26; tilt.to = clamp(-f.py * 0.05, -0.09, 0.09) * f.near - f.open * 0.05;
      jaws.to = mixNum(mixNum(0.6, 0.04, bite), -0.42, wide) - f.open * 0.6 * (1 - wide); lift.to = Math.max(wide * 0.2, f.open * 0.08); sq.to = f.held ? 0.95 : 1;
      if (seen < 0.93 && p >= 0.93) { sq.v -= 1.3; ears.v += 5; } seen = p;
      loose.forEach((l) => { const at = mixNum(l.x, 0, l.k.x), d = f.px - at; l.hop.to = f.near * Math.exp(-(d * d) / 0.25) * 0.05 * (1 - l.k.to); l.tip.to = f.open * Math.sign(l.x) * -0.08; });
      all.forEach((s) => s !== go && s.step(dt));
      loose.forEach((l, i) => {
        const k = l.k.x, arc = Math.sin(clamp(k) * Math.PI), m = pages[i];
        const rz = l.rz * (1 - k) + l.tip.x - arc * Math.sign(l.x) * 0.16;
        m.rotation.set(0, l.ry * (1 - k), rz);
        m.position.set(l.x * (1 - k) + Math.sign(l.x) * f.open * 0.03, H / 2 + Math.abs(Math.sin(rz)) * W * 0.46 + arc * (i === 1 ? 0 : 0.34) + Math.max(-0.02, l.hop.x), mixNum(l.z, slot[i], k));
      });
      const c = clip.parts, top = H + 0.09 + Math.max(-0.03, lift.x);
      c[0].at.set(0, top, HALF); c[0].turn.x = jaws.x; c[1].at.set(0, top, -HALF); c[1].turn.x = -jaws.x; c[4].at.set(0, top, 0);
      c[2].at.set(0, top, HALF - 0.12); c[2].turn.x = -0.2 + ears.x * 0.3; c[3].at.set(0, top, 0.12 - HALF); c[3].turn.x = 0.2 + ears.x * 0.3;
      clip.mesh.position.x = -0.1; clip.mesh.position.z = pages[1].position.z * (1 - win(loose[1].k.x, 0, 1)); clip.move();
      const s = sq.x; body.scale.set(2 - s > 1.1 ? 1.1 : 2 - s, s, 1); body.rotation.set(tilt.x, yaw.x, 0);
    },
    press(px) { const l = loose.reduce((a, b) => (Math.abs(mixNum(b.x, 0, b.k.x) - px) < Math.abs(mixNum(a.x, 0, a.k.x) - px) ? b : a)); l.hop.v += 2; l.tip.v += 1.2; ears.v += 4; },
  });
};

/* ---------- Split PDF: scissors go down through one thick document, and the halves peel apart ---------- */

/** One half of the document, standing with its cut face on x = 0. `s` is -1 for the left half. */
function half(s: number, w: number, h: number, d: number) {
  const o = roundedPoly(s > 0 ? [[0, 0, 0.001], [w, 0, 0.16], [w, h, 0.16], [0, h, 0.001]] : [[0, 0, 0.001], [0, h, 0.001], [-w, h, 0.16], [-w, 0, 0.16]], 6, 0.14);
  const N = o.p.length, edge = 0.09, rings = 6, round = 5, pos: number[] = [], idx: number[] = [], cut = o.p.map((p) => Math.abs(p.x) < 0.004), c = new THREE.Vector2((s * w) / 2, h / 2);
  const inner = o.p.map((p, i) => new THREE.Vector2(p.x - o.n[i].x * (cut[i] ? 0 : edge), clamp(p.y, edge, h - edge))), H = d / 2 - edge;
  let rows = 0; const ring = (f: (i: number) => V3) => { for (let i = 0; i < N; i++) pos.push(...f(i)); rows++; };
  pos.push(c.x, c.y, d / 2);
  for (let r = 1; r <= rings; r++) ring((i) => [mixNum(c.x, inner[i].x, r / rings), mixNum(c.y, inner[i].y, r / rings), d / 2]);
  const roll = (a: number, z: number) => ring((i) => [mixNum(inner[i].x, o.p[i].x, Math.sin(a)), mixNum(inner[i].y, o.p[i].y, Math.sin(a)), z + edge * Math.cos(a)]);
  for (let k = 1; k <= round; k++) roll((k / round) * (Math.PI / 2), H);
  for (let k = 0; k <= round; k++) roll((1 + k / round) * (Math.PI / 2), -H);
  const end = pos.length / 3; pos.push(c.x, c.y, -d / 2);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N; idx.push(0, 1 + i, 1 + j);
    for (let r = 0; r < rows - 1; r++) { const a = 1 + r * N, b = a + N; idx.push(a + i, b + i, b + j, a + i, b + j, a + j); }
    const l = 1 + (rows - 1) * N; idx.push(l + i, end, l + j);
  }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals();
  // The front stays flat right up to the cut, so the two halves look like one piece until they part.
  const n = g.getAttribute("normal"); for (let i = 0; i < N; i++) if (cut[i]) { const v = 1 + (rings - 1) * N + i; n.setXYZ(v, 0, clamp((o.p[i].y - h + edge) / edge) - clamp((edge - o.p[i].y) / edge), 1); }
  return g;
}

const splitPdf: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const w = 1.22, H = 1.72, D = 0.4, F = D / 2 - 0.012, painted = clay({ painted: true, tint, rough: 0.6 });
  /** The pages inside, seen only once it is cut. */
  const core = (s: number) => {
    const colors = [INK.cream, INK.sun, INK.cream, INK.coral, INK.cream, INK.pine, INK.cream], t = (D - 0.1) / colors.length;
    return colors.map((c, i) => { const g = new THREE.PlaneGeometry(t, H - 0.1, 1, 14); g.rotateY((s * -Math.PI) / 2); g.translate(s * -0.004, H / 2, (i - 3) * t); return paint(g, c); });
  };
  const dash = (s: number) => [0, 1, 2, 3, 4].map((i) => paint(cushion(roundedPoly(s > 0 ? [[0, -0.08, 0.001], [0.035, -0.08, 0.03], [0.035, 0.08, 0.03], [0, 0.08, 0.001]] : [[0, -0.08, 0.001], [0, 0.08, 0.001], [-0.035, 0.08, 0.03], [-0.035, -0.08, 0.03]], 3, 9), 0.03, 0.01, 0, 1, 2, false).translate(0, 0.2 + i * 0.33, D / 2), INK.cream));
  const sides = [-1, 1].map((s) => {
    const deco = s < 0
      ? [line(-1.0, 1.36, 0.5, 0.17, INK.cream, F, 0.12), line(-1.0, 1.06, 0.8, 0.12, INK.blush, F), line(-1.0, 0.84, 0.8, 0.12, INK.blush, F), line(-1.0, 0.62, 0.8, 0.12, INK.blush, F), line(-1.0, 0.4, 0.46, 0.12, INK.blush, F)]
      : [tile(0.6, 1.14, 0.8, 0.6, 0.11, 0.11, 0.05, INK.cream, F, 0), line(0.2, 0.62, 0.8, 0.12, INK.blush, F), line(0.2, 0.4, 0.6, 0.12, INK.blush, F)];
    const g = join([paint(half(s, w, H, D), INK.coral), ...core(s), ...dash(s), ...deco]);
    const p = g.getAttribute("position") as THREE.BufferAttribute; p.setUsage(THREE.DynamicDrawUsage);
    const m = mesh(g, painted); m.frustumCulled = false; const box = new THREE.Group(); box.add(m); body.add(box);
    return { s, p, home: Float32Array.from(p.array), box, was: "" };
  });
  // Scissors: two arms crossing at a screw, tips down.
  const arm = (s: number) => join([
    blob([[-0.12 * s, 0.16, 0.06], [0.1 * s, 0.16, 0.06], [0.13 * s, -0.16, 0.12], [0.045 * s, -0.95, 0.03], [-0.03 * s, -0.95, 0.03], [-0.06 * s, -0.2, 0.1]], 0.1, 0.04, "#f3e3cc", 0).translate(0, 0, -0.05),
    coil([[0, 0.04, 0], [0.03 * s, 0.16, 0], [0.14 * s, 0.3, 0]], 0.09, INK.pine, 10, 0.95),
    paint(rim(polar((a) => 0.225 + 0.035 * Math.cos(2 * (a - Math.PI / 2 + 0.55 * s)), 40), 0.145, 0.17, 0.07, 5).translate(0.27 * s, 0.5, 0), INK.pine),
  ]);
  const scissors = new THREE.Group(); body.add(scissors);
  const arms = cast([arm(1), arm(-1), paint(ball(0.085, 16).scale(1, 1, 0.6), INK.sun)], painted); scissors.add(arms.mesh);
  const go = new Spring(0, 40, 11), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), apart = new Spring(0, 85, 8.5), bow = new Spring(0, 120, 9), jaw = new Spring(0.5, 260, 16), sx = new Spring(0, 120, 9), sy = new Spring(0, 130, 13);
  const all = [go, yaw, tilt, apart, bow, jaw, sx, sy];
  return alive(all, {
    root, tint, size: new THREE.Vector3(2.44, 2.56, 0.6), tall: 3.34, across: 4, yaw: -0.4,
    step(dt, f) {
      go.to = clamp(f.job); go.step(dt); const p = clamp(go.x), c = clamp(p / 0.82), done = win(p, 0.8, 0.98);
      yaw.to = clamp(f.px * 0.06, -0.16, 0.16) * f.near; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near - 0.02;
      apart.to = done + f.open * 0.35 * (1 - done); bow.to = win(c, 0.05, 0.35) * (1 - done);
      jaw.to = done > 0.5 ? 0.02 : 0.1 + 0.36 * (0.5 + 0.5 * Math.cos(c * Math.PI * 2 * 3)) + (f.held ? -0.2 : 0) + f.open * 0.14;
      sx.to = clamp(f.px * 0.08, -0.16, 0.16) * f.near; sy.to = f.open * 0.08;
      all.forEach((s) => s !== go && s.step(dt));
      const low = mixNum(H + 0.22, 0.98, c), front = H * (1 - clamp(c * 1.05 - 0.02));
      for (const half of sides) {
        const k = (0.44 * bow.x) / Math.max(0.9, H - front), key = `${front.toFixed(4)} ${k.toFixed(4)}`;
        if (key !== half.was) {
          half.was = key; const P = half.p.array as Float32Array, h = half.home;
          for (let i = 0; i < P.length; i += 3) { const y = h[i + 1], u = Math.max(0, y - front), a = u * k; P[i] = h[i] + half.s * (a * u * 0.5 + (h[i] * half.s) * (Math.cos(a) - 1)); P[i + 1] = y - h[i] * half.s * Math.sin(a) - a * a * u / 6; }
          half.p.needsUpdate = true;
        }
        const lean = apart.x * 0.13; half.box.rotation.z = -half.s * lean; half.box.position.set(half.s * apart.x * 0.25, Math.max(0, Math.sin(lean)) * w, 0);
      }
      arms.parts[0].turn.z = -jaw.x; arms.parts[1].turn.z = jaw.x; arms.parts[0].at.z = 0.06; arms.parts[1].at.z = -0.06; arms.parts[2].at.z = 0.13; arms.move();
      scissors.position.set(0, low + Math.sin(done * Math.PI) * 0.18 + done * 0.06 + sy.x + (f.calm ? 0 : Math.sin(f.time * 1.3) * 0.012 * (1 - done)), 0.2 + done * 0.22); scissors.rotation.set(0, 0.62 - done * 0.24, -sx.x);
      body.rotation.set(tilt.x, yaw.x, 0);
    },
    press() { jaw.v -= 6; sy.v -= 0.8; tilt.v += 0.4; },
  });
};

/* ---------- PDF to JPG: pages on spindles; each one turns round and is a picture ---------- */

const pdfToJpg: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const N = 3, W = 1.18, H = 1.56, D = 0.26, F = D / 2 - 0.012, gap = 1.3, foot = 0.3, painted = clay({ painted: true, tint, rough: 0.58 });
  const x = -0.38, z = F;
  const fronts: Geo[][] = [
    [line(x, 0.46, 0.44, 0.15, INK.coral, z, 0.12), ...[0.2, 0, -0.2, -0.4].map((y, i) => line(x, y, i === 3 ? 0.46 : 0.76, 0.1, TAN, z))],
    [...[0.46, 0.27, 0.08].map((y, i) => line(x, y, i ? 0.76 : 0.5, 0.1, TAN, z)), tile(0, -0.34, 0.76, 0.5, 0.09, 0.09, 0.04, INK.leaf, z, 0)],
    [tile(0, 0.3, 0.5, 0.5, 0.249, 0.1, 0.045, INK.sun, z), ...[-0.12, -0.31, -0.5].map((y, i) => line(x, y, i === 2 ? 0.4 : 0.76, 0.1, TAN, z))],
  ];
  // One wide view runs on through the three pictures.
  const a = W / 2 - 0.13, b = H / 2 - 0.13, Z = D / 2 - 0.03;
  const land = (pts: [number, number][], color: string, up: number, depth: number) => {
    const s = new THREE.Shape(), c = 0.06; s.moveTo(-a + c, -b); s.lineTo(a - c, -b); s.quadraticCurveTo(a, -b, a, -b + c); s.lineTo(a, pts[pts.length - 1][1]);
    s.splineThru(pts.slice(0, -1).reverse().map(([px, py]) => new THREE.Vector2(px * a, py))); s.lineTo(-a, -b + c); s.quadraticCurveTo(-a, -b, -a + c, -b);
    return paint(slab(s, depth, 0.03, 14).translate(0, 0, Z + up + depth / 2), color);
  };
  const at = (g: Geo, x: number, y: number, up: number, color: string) => paint(g.translate(x, y, Z + up), color);
  const views: Geo[][] = [
    [land([[-1, -0.06], [-0.35, 0.12], [0.35, 0.02], [1, -0.2]], INK.leaf, 0.03, 0.08), land([[-1, -0.36], [-0.2, -0.42], [0.5, -0.32], [1, -0.18]], INK.moss, 0.08, 0.1), at(ball(0.2, 22).scale(1, 1, 0.55), 0.06, 0.32, 0.06, INK.coral)],
    [land([[-1, -0.2], [-0.2, 0.14], [0.4, 0.2], [1, -0.02]], INK.leaf, 0.03, 0.08), land([[-1, -0.18], [-0.1, -0.06], [0.5, -0.16], [1, -0.32]], INK.moss, 0.08, 0.1),
      at(cushion(roundedRect(0.3, 0.3, 0.03, 3, 1), 0.12, 0.03), 0.02, 0.04, 0.16, INK.cream), at(slab(new THREE.Shape([[-0.22, 0], [0.22, 0], [0, 0.2]].map(([u, v]) => new THREE.Vector2(u, v))), 0.16, 0.025, 4), 0.02, 0.17, 0.17, INK.coral), at(cushion(roundedRect(0.09, 0.16, 0.044, 4, 1), 0.04, 0.015), 0.02, -0.02, 0.23, "#7c3a22"),
      ...[[-0.2, 0.5, 0.06], [-0.1, 0.53, 0.085], [0.02, 0.5, 0.065]].map(([u, v, r]) => at(ball(r, 12).scale(1, 1, 0.6), u, v, 0.06, INK.paper))],
    [land([[-1, -0.02], [-0.3, -0.12], [0.4, 0.06], [1, 0.2]], INK.leaf, 0.03, 0.08), land([[-1, -0.32], [-0.2, -0.36], [0.5, -0.26], [1, -0.3]], INK.moss, 0.08, 0.1),
      at(new THREE.CylinderGeometry(0.035, 0.05, 0.5, 10), -0.02, -0.18, 0.18, "#7c3a22"), at(ball(0.21, 22).scale(1, 1.15, 0.6), -0.02, 0.2, 0.18, INK.pine)],
  ];
  const leaves = Array.from({ length: N }, (_, i) => join([
    ...sheet(W, H, D, 0.27, INK.paper, FOLD, 0.075, 0.12), ...fronts[i], join([tile(0, 0, 2 * a + 0.02, 2 * b + 0.02, 0.07, 0.05, 0.02, "#fbcdb4", Z, 0), ...views[i]]).rotateY(Math.PI),
    lathe([[0.075, -H / 2 - 0.16], [0.075, -H / 2 + 0.05]], INK.coral, 14),
  ])).map((g) => { const m = mesh(g, painted); body.add(m); return m; });
  const stand = [
    paint(cushion(roundedRect(N * gap + 0.12, foot, foot / 2 - 0.01, 8, 0.8), 0.62, 0.13, 0, 1, 6).translate(0, foot / 2, 0), INK.pine),
    ...Array.from({ length: N }, (_, i) => lathe([[0.2, -0.02], [0.2, 0.02], [0.17, 0.055], [0.09, 0.07], [0, 0.07]], INK.coral, 20).translate((i - 1) * gap, foot, 0)),
  ];
  body.add(mesh(join(stand), painted));
  const spin = Array.from({ length: N }, () => new Spring(0, 78, 7.6)), rise = spin.map(() => new Spring(0, 150, 9)), go = new Spring(0, 44, 12), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), all = [go, ...spin, ...rise, yaw, tilt];
  const base = foot + 0.13 + H / 2; body.position.x = -0.06;
  return alive(all, {
    root, tint, size: new THREE.Vector3(N * gap + 0.12, 1.94, 0.62), tall: 3.05, across: 4.6, yaw: -0.3,
    step(dt, f) {
      go.to = clamp(f.job); go.step(dt); const p = clamp(go.x);
      yaw.to = clamp(f.px * 0.04, -0.12, 0.12) * f.near; tilt.to = clamp(-f.py * 0.05, -0.07, 0.07) * f.near;
      spin.forEach((s, i) => {
        const px = (i - 1) * gap, d = f.px + 0.06 - px, near = f.near * Math.exp(-(d * d) / 0.22);
        s.to = win(p, i * 0.27, i * 0.27 + 0.46) * Math.PI + near * clamp(d * 0.8, -0.35, 0.35) + f.open * 0.6 * (1 - p);
        rise[i].to = near * 0.03 + (f.held ? near * -0.06 : 0) + clamp(Math.abs(s.v) * 0.012, 0, 0.07);
      });
      all.forEach((s) => s !== go && s.step(dt));
      leaves.forEach((m, i) => { m.position.set((i - 1) * gap, base + rise[i].x, 0); m.rotation.set(0, spin[i].x, -spin[i].v * 0.004); });
      body.rotation.set(tilt.x, yaw.x, 0);
    },
    press(px) { const i = clamp(Math.round(px / gap) + 1, 0, N - 1); spin[i].v += 17; rise[i].v -= 0.8; },
  });
};

/* ---------- OCR: a crumpled scan is ironed flat by a bar of light, and its smudges rise as letters ---------- */

const ocr: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 2.0, H = 2.2, D = 0.3, F = D / 2, painted = clay({ painted: true, tint, rough: 0.66 });
  // What is written on it: x, y, width, height of every word.
  const words: [number, number, number, number][] = [[-0.78, -0.02, 0.62, 0.14], [-0.04, -0.02, 0.8, 0.14], [-0.78, -0.27, 0.92, 0.14], [0.26, -0.27, 0.5, 0.14], [-0.78, -0.52, 0.42, 0.14], [-0.24, -0.52, 1.0, 0.14]];
  const strokes: V3[][][] = [
    [[[-0.76, 0.24, 0], [-0.53, 0.86, 0], [-0.3, 0.24, 0]], [[-0.66, 0.42, 0], [-0.4, 0.42, 0]]],
    [[[-0.06, 0.88, 0], [-0.06, 0.24, 0]], [0, 1, 2, 3, 4, 5, 6, 7, 8].map((i) => [0.12 + Math.cos((i / 8) * Math.PI * 2 + 3.14) * 0.18, 0.42 + Math.sin((i / 8) * Math.PI * 2 + 3.14) * 0.18, 0] as V3)],
    [[0.75, 1.5, 2.3, 3.14, 3.98, 4.78, 5.53].map((t) => [0.6 + Math.cos(t) * 0.18, 0.42 + Math.sin(t) * 0.18, 0] as V3)],
  ];
  const letters = strokes.map((l) => join(l.map((pts) => coil(pts, 0.082, INK.coral, pts.length * 4))));
  const spots: [number, number, number, number][] = [[-0.76, 0.54, 0.46, 0.6], [-0.08, 0.54, 0.4, 0.6], [0.42, 0.42, 0.36, 0.36], ...words];
  const dots = strokes.flat().flatMap((pts) => new THREE.CatmullRomCurve3(pts.map((q) => new THREE.Vector3(...q)), false, "centripetal").getSpacedPoints(10));
  const raised = cast([...letters, ...words.map(([x, y, w, h], i) => line(x, y, w, h, i === 1 || i === 4 ? INK.moss : TAN))], painted); body.add(raised.mesh);

  // The page is a fine net, kept twice: crumpled and dirty, flat and clean.
  let g: Geo = new THREE.BoxGeometry(W, H, D, 46, 50, 2); g.deleteAttribute("uv"); g.deleteAttribute("normal"); g = weld(g);
  const p = g.getAttribute("position") as THREE.BufferAttribute, n = p.count, R = 0.16, e = 0.1, flat = new Float32Array(n * 3), rough = new Float32Array(n * 3), clean = new Float32Array(n * 3), dirty = new Float32Array(n * 3);
  const folds = Array.from({ length: 6 }, (_, i) => { const a = i * 2.399 + 0.5, q = 0.42 + ((i * 37) % 11) * 0.055; return [Math.cos(a) * q, Math.sin(a) * q, (i * 0.618) % 1, 0.095 / (1 + i * 0.2)] as const; });
  const crease = (x: number, y: number) => folds.reduce((s, [a, b, o, k]) => { const u = x * a + y * b + o, t = u - Math.floor(u); return s + (Math.abs(t - 0.5) * 4 - 1) * k; }, 0);
  const paper = new THREE.Color(INK.paper), old = new THREE.Color("#d9b78c"), ink = new THREE.Color("#7a4f31"), col = new THREE.Color();
  for (let i = 0; i < n; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const cx = clamp(x, -W / 2 + R, W / 2 - R), cy = clamp(y, -H / 2 + R, H / 2 - R), dx = x - cx, dy = y - cy, far = Math.max(Math.abs(dx), Math.abs(dy)), len = Math.hypot(dx, dy) || 1;
    x = cx + (dx / len) * far; y = cy + (dy / len) * far;
    const t = R - far; z = Math.abs(z) > F - 1e-4 ? Math.sign(z) * (F - e + (t < e ? Math.sqrt(Math.max(0, e * e - (e - t) ** 2)) : e)) : z * ((F - e) / F);
    flat.set([x, y, z], i * 3); clean.set([paper.r, paper.g, paper.b], i * 3);
    let smudge = 0;
    for (const d of dots) smudge = Math.max(smudge, 1 - clamp((Math.hypot(d.x - x, d.y - y) - 0.02) / 0.15));
    for (const [sx, sy, sw, sh] of words) { const ax = Math.max(0, Math.abs(x - sx - sw / 2) - sw / 2 + 0.05), ay = Math.max(0, Math.abs(y - sy) - sh / 2 + 0.05); smudge = Math.max(smudge, 0.85 - clamp(Math.hypot(ax, ay) / 0.12)); }
    const f = z > 0 ? 1 : 0.4, c = crease(x, y), s = smudge * smudge * (3 - 2 * smudge);
    rough.set([x * (1 - Math.abs(c) * 0.12) + crease(y, x + 3) * 0.32, y + crease(x + 5, y) * 0.3, z + (c - s * 0.05) * f], i * 3);
    col.copy(old).lerp(paper, clamp(c * 2.4)).lerp(ink, z > 0 ? s * 0.8 : 0); dirty.set([col.r, col.g, col.b], i * 3);
  }
  const bent = (from: Float32Array) => { p.array.set(from); g.computeVertexNormals(); return Float32Array.from(g.getAttribute("normal").array); };
  const roughN = bent(rough), flatN = bent(flat), color = new THREE.BufferAttribute(Float32Array.from(dirty), 3); g.setAttribute("color", color);
  const normal = g.getAttribute("normal") as THREE.BufferAttribute; [p, normal, color].forEach((q) => q.setUsage(THREE.DynamicDrawUsage));
  // Warm light falls on the page just under the bar.
  const lit = clay({ painted: true, tint, rough: 0.66 }), basic = lit.onBeforeCompile, lamplight = { value: 0 };
  lit.onBeforeCompile = (shader, r) => {
    basic.call(lit, shader, r); shader.uniforms.uLamp = lamplight;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nvarying vec3 vLie;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvLie = position;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", "#include <common>\nvarying vec3 vLie; uniform float uLamp;")
      .replace("#include <opaque_fragment>", "float under = uLamp - vLie.y; outgoingLight += diffuseColor.rgb * vec3(1.0, 0.66, 0.26) * smoothstep(0.0, 0.12, under) * exp(-under * under * 9.0) * smoothstep(0.02, 0.1, vLie.z) * 1.7;\n#include <opaque_fragment>");
  };
  lit.customProgramCacheKey = () => "clay-lamplit";
  const page = mesh(g, lit); page.frustumCulled = false; body.add(page);

  // The bar rides on the edges of the page.
  const bar = new THREE.Group(); body.add(bar);
  bar.add(mesh(join([
    paint(cushion(roundedRect(W + 0.5, 0.34, 0.168, 8, 0.8), 0.34, 0.12, 0.01, 1, 6).translate(0, 0.05, F + 0.27), INK.pine),
    ...[-1, 1].map((s) => tile(s * (W / 2 + 0.13), 0.05, 0.24, 0.46, 0.11, D + 0.5, 0.1, INK.coral, -F - 0.12)),
  ]), painted));
  const lamp = mesh(paint(cushion(roundedRect(W + 0.06, 0.14, 0.069, 6, 9), 0.24, 0.06, 0, 1, 4).translate(0, -0.14, F + 0.25), "#ffe08f"), clay({ painted: true, tint, emit: 0.9 })); lamp.castShadow = false; bar.add(lamp);
  const go = new Spring(0, 60, 11.5), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), hop = new Spring(0, 160, 9), rock = new Spring(0, 170, 8), crush = new Spring(1, 200, 11);
  const pops = spots.map(() => new Spring(0, 260, 12)), all = [go, yaw, tilt, hop, rock, crush, ...pops];
  let was = "";
  return alive(all, {
    root, tint, size: new THREE.Vector3(W + 0.5, 2.6, 0.8), tall: 3.49, across: 3.3, yaw: 0.36,
    step(dt, f) {
      go.to = clamp(f.job); go.step(dt); const at = mixNum(H / 2 + 0.06, -H / 2 + 0.2, go.x);
      yaw.to = clamp(f.px * 0.08, -0.18, 0.18) * f.near; tilt.to = clamp(-f.py * 0.06, -0.1, 0.1) * f.near - 0.07; hop.to = f.open * 0.08; crush.to = 1 + (f.held ? 0.5 : 0) - f.open * 0.35;
      rock.to = clamp(f.px * 0.03, -0.05, 0.05) * f.near;
      pops.forEach((s, i) => { const [x, y, w, h] = spots[i]; s.to = at < y - h * 0.2 ? 1 + 0.5 * f.near * Math.exp(-((f.px - x - w / 2) ** 2 + (f.py + 0.16 - y) ** 2) / 0.05) : 0; });
      all.forEach((s) => s !== go && s.step(dt));
      raised.parts.forEach((t, i) => { const k = pops[i].x; t.at.z = F - 0.02 - 0.35 * (1 - clamp(k * 4)); t.size.z = Math.max(0.02, k); }); raised.move();
      lamplight.value = at + f.open * 0.06 - 0.02;
      const key = `${at.toFixed(4)} ${crush.x.toFixed(3)}`;
      if (key !== was) {
        was = key; const P = p.array as Float32Array, M = normal.array as Float32Array, C = color.array as Float32Array, c = crush.x;
        for (let i = 0; i < n; i++) {
          const y = flat[i * 3 + 1], k = clamp((at + 0.1 - y) / 0.22) * c, kk = Math.min(1, k);
          for (let j = 0; j < 3; j++) { const q = i * 3 + j; P[q] = flat[q] + (rough[q] - flat[q]) * k; M[q] = mixNum(flatN[q], roughN[q], kk); C[q] = mixNum(clean[q], dirty[q], kk); }
        }
        p.needsUpdate = normal.needsUpdate = color.needsUpdate = true;
      }
      bar.position.set(0, at + f.open * 0.06, f.open * 0.05); bar.rotation.set(0, 0, rock.x);
      body.position.set(0, H / 2 + 0.02 + Math.max(0, hop.x), 0); body.rotation.set(tilt.x, yaw.x, 0);
    },
    press(px) { rock.v += px > 0 ? -1 : 1; crush.v += 3; tilt.v += 0.5; },
  });
};

/** Share the corners that lie in the same place, so light runs smoothly over them. */
function weld(g: Geo) {
  const p = g.getAttribute("position"), seen = new Map<string, number>(), to: number[] = [], pos: number[] = [];
  for (let i = 0; i < p.count; i++) { const k = [p.getX(i), p.getY(i), p.getZ(i)].map((v) => Math.round(v * 1e4)).join(); let at = seen.get(k); if (at === undefined) { at = pos.length / 3; seen.set(k, at); pos.push(p.getX(i), p.getY(i), p.getZ(i)); } to.push(at); }
  const out = new THREE.BufferGeometry(); out.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); out.setIndex(Array.from(g.index!.array, (i) => to[i])); g.dispose(); return out;
}

/* ---------- AI PDF Editor: the thoughts in a speech bubble hop onto the page and roll out into lines ---------- */

const aiEditor: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 1.75, H = 2.2, D = 0.34, F = D / 2, x0 = -0.62, painted = clay({ painted: true, tint, rough: 0.58 });
  const page = new THREE.Group(); page.position.set(-0.8, H / 2, 0); body.add(page); body.position.x = -0.08;
  const rows = [-0.1, -0.38, -0.66], long = [1.02, 0.8, 0.46], h = 0.17;
  page.add(mesh(join([
    ...sheet(W, H, D, 0.4, INK.pine, INK.leaf, 0.09, 0.15), line(x0, 0.78, 0.62, 0.18, INK.cream, F - 0.012, 0.12), line(x0, 0.5, 1.2, 0.13, INK.moss, F - 0.012), line(x0, 0.24, 0.9, 0.13, INK.moss, F - 0.012),
    // Three empty places wait for their words.
    ...rows.map((y, i) => line(x0 - 0.03, y, long[i] + h + 0.06, h + 0.06, INK.deep, F - 0.045, 0.05)),
  ]), painted));
  const bubble = new THREE.Group(); body.add(bubble);
  const BW = 1.95, BH = 1.2, BD = 0.5, spots = [-0.48, 0, 0.48];
  bubble.add(mesh(join([
    paint(cushion(roundedRect(BW, BH, 0.5, 9, 0.4), BD, 0.2, 0.04, 3, 7), INK.cream),
    horn([[-0.4, -0.3, 0], [-0.5, -0.56, 0.02], [-0.66, -0.74, 0], [-0.86, -0.84, -0.06]], 0.24, 0.045, INK.cream),
    ...spots.map((x) => paint(cushion(roundedRect(0.34, 0.34, 0.169, 8, 9), 0.05, 0.02, 0, 1, 3, false).translate(x, 0, BD / 2 + 0.03), "#e8cda6")),
  ]), painted));
  const drops = cast(spots.map(() => paint(cushion(roundedRect(h * 2, h * 2, h - 0.001, 8, 9), h * 1.9, h * 0.94, 0, 1, 7), INK.coral)), painted); body.add(drops.mesh);
  const go = new Spring(0, 50, 11), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), bx = new Spring(0, 90, 9), by = new Spring(0, 110, 8), sq = new Spring(1, 240, 11), ex = new Spring(0, 160, 12), ey = new Spring(0, 160, 12);
  const roll = spots.map(() => new Spring(0, 120, 11)), all = [go, yaw, tilt, bx, by, sq, ex, ey, ...roll], from = new THREE.Vector3(), to = new THREE.Vector3();
  return alive(all, {
    root, tint, size: new THREE.Vector3(3.4, 2.4, 0.8), tall: 3, across: 4.4, yaw: -0.3,
    step(dt, f) {
      go.to = clamp(f.job); go.step(dt); const p = clamp(go.x);
      yaw.to = clamp(f.px * 0.05, -0.14, 0.14) * f.near; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near - 0.03;
      bx.to = clamp(f.px * 0.05, -0.1, 0.1) * f.near + Math.max(f.open * 0.14, p * 0.1); by.to = clamp(f.py * 0.05, -0.08, 0.08) * f.near + f.open * 0.05;
      ex.to = clamp(f.px - 0.7, -1, 1) * 0.06 * f.near; ey.to = clamp(f.py - 0.4, -1, 1) * 0.06 * f.near; sq.to = (f.held ? 0.88 : 1) - p * 0.05;
      roll.forEach((s, i) => { s.to = win(p, 0.3 + i * 0.22, 0.56 + i * 0.22); });
      all.forEach((s) => s !== go && s.step(dt));
      bubble.position.set(0.86 + bx.x, 1.66 + by.x + (f.calm ? 0 : Math.sin(f.time * 1.1) * 0.015), 0.5); bubble.rotation.set(0, -bx.x * 0.4, -0.04 - bx.x * 0.4); bubble.scale.set(2 - sq.x, sq.x, 2 - sq.x); bubble.updateMatrix();
      drops.parts.forEach((t, i) => {
        const k = win(p, i * 0.22, 0.34 + i * 0.22), r = Math.max(0, roll[i].x), typing = f.calm || k > 0 ? 0 : Math.max(0, Math.sin(f.time * 3 - i * 0.7)) ** 4 * 0.05;
        from.set(spots[i] + ex.x, ey.x + typing, BD / 2 + 0.1).applyMatrix4(bubble.matrix); to.set(page.position.x + x0 + h / 2, page.position.y + rows[i], F + 0.05);
        t.at.lerpVectors(from, to, k); t.at.z += Math.sin(k * Math.PI) * 0.45; t.at.y += Math.sin(k * Math.PI) * 0.12;
        const s = mixNum(0.82, 0.5, r); t.size.set(s, s, mixNum(0.82, 0.5, clamp(r * 1.4))); t.long = (long[i] * r) / s;
      });
      drops.move();
      page.rotation.y = f.open * 0.12; body.rotation.set(tilt.x, yaw.x, 0);
    },
    press() { sq.v -= 2.4; by.v += 0.7; bx.v += 0.4; },
  });
};

export const pieces: Record<string, MakePiece> = {
  "/document/edit-pdf": editPdf, "/document/merge-pdf": mergePdf, "/document/split-pdf": splitPdf, "/document/pdf-to-jpg": pdfToJpg, "/document/ocr": ocr, "/document/ai-editor": aiEditor,
};
