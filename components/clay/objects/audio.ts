/** The clay objects of the audio tools. */
import * as THREE from "three";
import { ball, clamp, clay, cushion, INK, join, mixNum, newTint, type Outline, paint, polar, roundedPoly, roundedRect, Spring } from "../kit";
import { mesh, tile } from "../shapes";
import type { MakePiece, Piece, PieceFeel } from "../piece";

/* ---------- Tools of the workshop ---------- */

const ease = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const round = (r: number, count = 56) => polar(() => r, count);
const flat = (g: THREE.BufferGeometry) => g.rotateX(-Math.PI / 2);

/** Many moving parts in one draw: every solid follows its own bone. */
function rig(parts: [THREE.BufferGeometry, THREE.Object3D][], material: THREE.Material) {
  const bones = [...new Set(parts.map((p) => p[1]))];
  parts.forEach(([g, bone]) => {
    const n = g.getAttribute("position").count, at = new Uint16Array(n * 4), much = new Float32Array(n * 4), k = bones.indexOf(bone);
    for (let i = 0; i < n; i++) { at[i * 4] = k; much[i * 4] = 1; }
    g.setAttribute("skinIndex", new THREE.BufferAttribute(at, 4)); g.setAttribute("skinWeight", new THREE.BufferAttribute(much, 4));
  });
  const m = new THREE.SkinnedMesh(join(parts.map((p) => p[0])), material), s = new THREE.Skeleton(bones as THREE.Bone[], bones.map(() => new THREE.Matrix4()));
  m.bind(s, new THREE.Matrix4()); m.castShadow = m.receiveShadow = true; m.frustumCulled = false;
  m.geometry.addEventListener("dispose", () => s.dispose());
  return m;
}
const bone = (parent: THREE.Object3D, x = 0, y = 0, z = 0) => { const b = new THREE.Bone(); b.position.set(x, y, z); parent.add(b); return b; };

function solid(pos: number[], idx: number[]) {
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}

/** A rolled string of clay along a flat path, with round ends. `square` under 1 gives it flatter sides. */
function noodle(path: [number, number][], r: number, wide = r, square = 1, around = 14) {
  const p = path.map(([x, y]) => new THREE.Vector2(x, y)), last = p.length - 1, rings: [THREE.Vector2, THREE.Vector2, number][] = [], pos: number[] = [], idx: number[] = [];
  const way = (i: number) => p[Math.min(last, i + 1)].clone().sub(p[Math.max(0, i - 1)]).normalize();
  const cap = (i: number, s: number, k: number) => { const a = (k / 5) * (Math.PI / 2), t = way(i); rings.push([p[i].clone().addScaledVector(t, s * r * Math.cos(a)), t, Math.sin(a)]); };
  for (let k = 0; k < 5; k++) cap(0, -1, k);
  p.forEach((c, i) => rings.push([c, way(i), 1]));
  for (let k = 4; k >= 0; k--) cap(last, 1, k);
  const pow = (v: number) => Math.sign(v) * Math.pow(Math.abs(v), square);
  for (const [c, t, s] of rings) for (let k = 0; k < around; k++) {
    const a = (k / around) * Math.PI * 2, u = pow(Math.cos(a)) * r * s; pos.push(c.x - t.y * u, c.y + t.x * u, pow(Math.sin(a)) * wide * s);
  }
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < around; k++) { const k2 = (k + 1) % around, a = i * around, b = a + around; idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k); }
  return solid(pos, idx);
}
const arc = (r: number, from: number, to: number, steps = 22): [number, number][] => Array.from({ length: steps + 1 }, (_, i) => { const a = mixNum(from, to, i / steps); return [Math.cos(a) * r, Math.sin(a) * r]; });

/** Adds the two things every object does alike: jump to the end of all its movements, and tell when it rests. */
function sprung(p: Omit<Piece, "settle" | "busy">, all: Spring[]): Piece {
  let last: PieceFeel | null = null;
  return {
    ...p,
    step(dt, f) { last = f; p.step(dt, f); },
    // Some movements lead others, so a few rounds bring them all home.
    settle() { for (let k = 0; k < 3; k++) { all.forEach((s) => s.set(s.to)); if (last) p.step(0, last); } },
    busy: () => all.some((s) => s.busy),
  };
}

/** A standing wall turned round an outline: `profile` runs anticlockwise, x outwards and y up. */
function pot({ p, n }: Outline, profile: THREE.Vector2[]) {
  const N = p.length, K = profile.length, pos: number[] = [], idx: number[] = [];
  for (let i = 0; i < N; i++) for (const q of profile) pos.push(p[i].x + n[i].x * q.x, q.y, -(p[i].y + n[i].y * q.x));
  for (let i = 0; i < N; i++) for (let k = 0; k < K; k++) { const i2 = (i + 1) % N, k2 = (k + 1) % K; idx.push(i * K + k, i2 * K + k, i2 * K + k2, i * K + k, i2 * K + k2, i * K + k2); }
  return solid(pos, idx);
}

/** Colour every point by where it is. */
function dye(g: THREE.BufferGeometry, how: (x: number, y: number, z: number) => THREE.Color) {
  const p = g.getAttribute("position"), a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) how(p.getX(i), p.getY(i), p.getZ(i)).toArray(a, i * 3);
  g.setAttribute("color", new THREE.BufferAttribute(a, 3)); return g;
}

/** Something turned on a wheel, from the axis at the bottom to the axis at the top. */
function turned(points: [number, number, number][], seg = 40, steps = 5) {
  const path = roundedPoly(points, steps, 9).p, clean = path.filter((q, i) => i === 0 || q.distanceTo(path[i - 1]) > 1e-4).map((q) => new THREE.Vector2(Math.max(0, q.x), q.y));
  const g = new THREE.LatheGeometry(clean, seg); g.deleteAttribute("uv"); return g;
}

/** A thick record facing +z, middle on 0, with a few fat grooves. */
function record(R: number, T: number, label: number, grooves: number, color: string, deep: string, seg = 72) {
  const e = T * 0.36, pts: THREE.Vector2[] = [new THREE.Vector2(0, -T / 2), new THREE.Vector2(R - e, -T / 2)], cut = 0.032, inner = label - 0.02, outer = R - e, light = new THREE.Color(color), dark = new THREE.Color(deep);
  for (let k = 1; k <= 6; k++) { const a = -Math.PI / 2 + (k / 6) * (Math.PI / 2); pts.push(new THREE.Vector2(R - e + e * Math.cos(a), -T / 2 + e + e * Math.sin(a))); }
  for (let k = 1; k <= 6; k++) { const a = (k / 6) * (Math.PI / 2); pts.push(new THREE.Vector2(R - e + e * Math.cos(a), T / 2 - e + e * Math.sin(a))); }
  const steps = grooves * 6;
  const low = (r: number) => r <= inner || r >= outer ? 0 : Math.pow(0.5 - 0.5 * Math.cos(((r - inner) / (outer - inner)) * grooves * Math.PI * 2), 1.6);
  for (let k = 1; k <= steps; k++) { const r = mixNum(outer, inner, k / steps); pts.push(new THREE.Vector2(r, T / 2 - cut * low(r))); }
  pts.push(new THREE.Vector2(0, T / 2));
  const g = new THREE.LatheGeometry(pts, seg); g.deleteAttribute("uv");
  return dye(g, (x, y, z) => light.clone().lerp(dark, y > 0 ? low(Math.hypot(x, z)) * 0.8 : 0)).rotateX(Math.PI / 2);
}

/* ---------- Converter: a toaster for sound. A record goes down, a cassette pops up ---------- */

const convert: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 2.34, D = 1.16, H = 1.36, WALL = 0.39, FOOT = 0.09, R = 0.65;
  const box = bone(body, 0, FOOT), rec = bone(body), cas = bone(body), lever = bone(box), knob = bone(box, 0.62, 0.62, 0.6), reels = [-0.3, 0.3].map((x) => bone(cas, x, 0.05, 0.17));
  const wall = pot(roundedRect(W, D, 0.44, 9, 0.5), roundedPoly([[-0.1, 0, 0.1], [0.04, H * 0.42, 1.3], [-0.05, H, 0.17], [-WALL, H, 0.13], [-WALL, 0.06, 0.02]], 6, 0.4).p);
  const hot = new THREE.Color(INK.coral), inside = new THREE.Color("#a32f10");
  dye(wall, (x, y, z) => { const slot = Math.max(Math.abs(x) - (W / 2 - WALL), Math.abs(z) - (D / 2 - WALL)); return slot < 0.05 && y > 0.05 ? inside : hot; });
  const foot = (x: number, z: number) => paint(ball(0.16, 12).scale(1.1, 0.8, 1).translate(x, 0.02, z), INK.sun);
  const dots: [number, number][] = [[0, 0], ...Array.from({ length: 6 }, (_, i) => [Math.cos((i * Math.PI) / 3) * 0.21, Math.sin((i * Math.PI) / 3) * 0.21] as [number, number])];
  body.add(rig([
    [wall, box], [foot(-0.8, 0.28), box], [foot(0.8, 0.28), box], [foot(-0.8, -0.28), box], [foot(0.8, -0.28), box],
    // The speaker, the dial, and the lever at the side.
    [paint(cushion(round(0.4), 0.16, 0.07, 0.02, 2, 5).translate(-0.5, 0.63, 0.58), INK.cream), box],
    ...dots.map(([x, y]) => [paint(ball(0.068, 10).scale(1, 1, 0.35).translate(-0.5 + x, 0.63 + y, 0.665), "#a32f10"), box] as [THREE.BufferGeometry, THREE.Object3D]),
    [paint(turned([[0, 0, 0], [0.31, 0, 0.03], [0.27, 0.24, 0.08], [0, 0.26, 0]], 36).rotateX(Math.PI / 2), INK.sun), knob],
    [paint(cushion(roundedRect(0.08, 0.2, 0.039, 5, 5), 0.07, 0.03).translate(0, 0.13, 0.25), INK.cream), knob],
    [paint(cushion(roundedRect(0.12, 0.78, 0.059, 6, 5), 0.05, 0.02).rotateY(Math.PI / 2).translate(W / 2 + 0.03, 0.7, 0), "#a32f10"), box],
    [paint(cushion(roundedRect(0.44, 0.24, 0.11, 7, 5), 0.24, 0.1).rotateY(Math.PI / 2).translate(W / 2 + 0.14, 0, 0), INK.sun), lever],
    [record(R, 0.24, 0.27, 3, INK.cream, "#d9b283", 56), rec],
    [paint(cushion(round(0.26, 40), 0.06, 0.025, 0.01, 1, 3).translate(0, 0, 0.12), INK.coral), rec], [paint(ball(0.06, 14).scale(1, 1, 0.4).translate(0, 0, 0.155), INK.cream), rec],
    [paint(cushion(roundedRect(1.38, 0.92, 0.13, 7, 0.6), 0.27, 0.08, 0.01, 2, 5), INK.sun), cas],
    [tile(0, 0.075, 1.16, 0.6, 0.09, 0.05, 0.02, INK.paper, 0.125), cas], [tile(0, 0.3, 0.96, 0.08, 0.039, 0.04, 0.015, INK.coral, 0.16, 0), cas],
    [tile(0, 0.05, 1.04, 0.36, 0.179, 0.04, 0.015, "#7a2513", 0.155, 0), cas], [tile(0, -0.36, 0.72, 0.13, 0.05, 0.06, 0.025, "#d9921a", 0.12, 0), cas],
    ...reels.flatMap((b) => [[paint(cushion(round(0.13, 30), 0.05, 0.02).translate(0, 0, 0.03), INK.paper), b], ...[0, 1, 2].map((k) => [paint(cushion(roundedRect(0.06, 0.1, 0.028, 3, 5), 0.05, 0.02).translate(0, 0.068, 0.045).rotateZ((k * Math.PI * 2) / 3), INK.coral), b])] as [THREE.BufferGeometry, THREE.Object3D][]),
  ], clay({ painted: true, tint, rough: 0.52 })));
  const UP = 0.82, OUT = 0.85;
  const go = new Spring(0, 120, 20), y1 = new Spring(UP, 260, 19), y2 = new Spring(0, 240, 13), push = new Spring(1, 300, 13), hop = new Spring(0, 260, 13), arm = new Spring(1, 260, 15), dial = new Spring(0, 90, 9), wag = new Spring(0, 110, 7), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10);
  const all = [go, y1, y2, push, hop, arm, dial, wag, yaw, tilt];
  return sprung({
    root, tint, size: new THREE.Vector3(2.5, 2.35, D), tall: 3.09, across: 3.6, yaw: -0.42,
    step(dt, f) {
      go.to = clamp(f.job);
      const down = ease(go.x / 0.48), up = ease((go.x - 0.37) / 0.5), full = down * (1 - up);
      y1.to = UP * (1 - down) + f.open * (1 - down) * 0.15 - (f.held ? 0.3 * (1 - down) : 0); y2.to = OUT * up + f.open * up * 0.1 - (f.held ? 0.3 * up : 0);
      arm.to = Math.max(1 - down, up) - (f.held ? 0.3 : 0); dial.to = go.x * 2.1 - 1.05 + clamp(f.px * 0.2, -0.3, 0.3) * f.near;
      // It swells while its mouth is full, and is pushed down when something shoots out.
      push.to = 1 - full * 0.07 + f.open * 0.03 + clamp(y1.v * 0.004 - y2.v * 0.012, -0.08, 0.05); hop.to = 0;
      wag.to = clamp(f.px * 0.08, -0.12, 0.12) * f.near + (f.calm ? 0 : Math.sin(f.time * 1.3) * 0.012);
      yaw.to = clamp(f.px * 0.06, -0.16, 0.16) * f.near + go.x * 0.1; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near - f.open * 0.05;
      all.forEach((s) => s.step(dt));
      if (hop.x < 0) { hop.x = 0; hop.v = Math.max(0, -hop.v * 0.3); }
      const k = push.x, fat = 1 + (1 - k) * 0.75, top = FOOT + H * k;
      box.scale.set(fat, k, fat); lever.position.y = 0.4 + arm.x * 0.56; knob.rotation.z = -dial.x;
      const a = Math.max(0, y1.x), b = Math.max(0, y2.x);
      rec.visible = a > 0.01; rec.scale.setScalar(a > 0.02 ? 1 : 0.001); rec.position.y = top - R - 0.03 + a; rec.rotation.z = -wag.x * clamp(a) * 1.2 - a * 0.5;
      cas.scale.setScalar(b > 0.02 ? 1 : 0.001); cas.position.y = top - 0.52 + b; cas.rotation.z = -wag.x * clamp(b) - y2.v * 0.006;
      reels.forEach((r, i) => (r.rotation.z = b * 6.6 + i * 0.6 - dial.x));
      body.position.y = hop.x; body.rotation.set(tilt.x, yaw.x, 0);
    },
    press() { push.v -= 1.6; wag.v += 0.8; },
    release() { y1.v += 2.2; y2.v += 2.2; hop.v += 1.2; },
  }, all);
};

/* ---------- Trimmer: what leaves the two gates falls over like dominoes ---------- */

const trim: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const HIGH = [0.5, 0.86, 0.64, 1.02, 1.42, 1.02, 1.58, 1.18, 0.72, 0.9, 0.48], N = HIGH.length, GAP = 0.275, w = 0.2, deep = 0.5, BASE = 0.2, KEEP = 2, WIDE = 1.66, CLOSE = 0.83;
  const xOf = (i: number) => (i - (N - 1) / 2) * GAP;
  const bars = HIGH.map((h, i) => {
    const out = i < (N - 1) / 2 ? -1 : 1, cut = Math.abs(i - (N - 1) / 2) > KEEP;
    const foot = bone(body, xOf(i) + (cut ? out * (w / 2 - 0.03) : 0), BASE), g = cushion(roundedRect(w, h, 0.075, 6, 5), deep, 0.075, 0, 2, 4).translate(cut ? -out * (w / 2 - 0.03) : 0, h / 2, 0);
    return { h, out, cut, foot, g, x: xOf(i), fall: new Spring(0, 120, 7.5), size: new Spring(1, 210, 10), rest: 0, last: -1 };
  });
  // How far each one can fall before it lies on the one outside it.
  for (const side of [bars.slice(0, 3), bars.slice(-3).reverse()]) side.forEach((b, i) => {
    if (!i) { b.rest = 1.5; return; }
    const p = side[i - 1], px = Math.abs(p.foot.position.x), bx = Math.abs(b.foot.position.x), tipX = px + Math.sin(p.rest) * p.h - Math.cos(p.rest) * w, tipY = Math.cos(p.rest) * p.h + Math.sin(p.rest) * w, near = px - w * Math.cos(p.rest), nearY = w * Math.sin(p.rest);
    // The falling side must stay above both top corners of the one that already lies there.
    b.rest = Math.min(Math.atan2(tipX - bx, tipY), Math.atan2(Math.max(0.01, near - bx), nearY)) + 0.03;
  });
  const gates = [-1, 1].map((s) => { const b = bone(body, s * WIDE, 0.05); return { s, b, x: new Spring(s * WIDE, 150, 15), lean: new Spring(0, 130, 8) }; });
  const parts: [THREE.BufferGeometry, THREE.Object3D][] = [], ground = bone(body);
  bars.forEach((b) => parts.push([paint(b.g, INK.cream), b.foot]));
  const inBars = parts.reduce((a, [g]) => a + g.getAttribute("position").count, 0);
  parts.push([paint(flat(cushion(roundedRect(4.05, 0.96, 0.3, 8, 0.6), BASE, 0.08, 0, 1, 4)).translate(0, BASE / 2, 0), INK.sun), ground]);
  const hoopPath: [number, number][] = [[-0.42, 0.1], [-0.42, 0.7], [-0.42, 1.3], ...arc(0.42, Math.PI, 0, 14).map(([x, y]) => [x, y + 1.38] as [number, number]), [0.42, 1.3], [0.42, 0.7], [0.42, 0.1]];
  gates.forEach(({ b }) => {
    parts.push([paint(noodle(hoopPath, 0.13, 0.18, 0.62, 20).rotateY(-Math.PI / 2), INK.coral), b]);
    // Three ridges to hold it by.
    [0.62, 0.8, 0.98].forEach((y) => parts.push([paint(cushion(roundedRect(0.21, 0.09, 0.044, 5, 5), 0.09, 0.04).translate(0, y, 0.555), INK.cream), b]));
  });
  const skin = rig(parts, clay({ painted: true, tint, rough: 0.56 })); body.add(skin);
  const colour = skin.geometry.getAttribute("color") as THREE.BufferAttribute, bright = new THREE.Color(INK.cream), dull = new THREE.Color(INK.moss), now = new THREE.Color(), each = inBars / N;
  colour.setUsage(THREE.DynamicDrawUsage);
  const go = new Spring(0, 110, 20), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), hop = new Spring(0, 240, 12), all = [go, yaw, tilt, hop, ...gates.flatMap((g) => [g.x, g.lean]), ...bars.flatMap((b) => [b.fall, b.size])];
  return sprung({
    root, tint, size: new THREE.Vector3(4.05, 1.86, 0.96), tall: 3.12, across: 4.8, yaw: -0.36,
    step(dt, f) {
      go.to = clamp(f.job);
      const shut = go.x;
      gates.forEach((g) => {
        const d = f.px - g.x.x;
        g.x.to = g.s * (mixNum(WIDE, CLOSE, shut) + f.open * 0.1 * (1 - shut) - (f.held ? 0.09 : 0)) + clamp(d * 0.1, -0.05, 0.05) * f.near * Math.exp(-d * d);
        g.lean.to = clamp(g.x.v * 0.1, -0.24, 0.24) + g.s * -f.open * 0.13;
      });
      bars.forEach((b, i) => {
        const gate = gates[b.out < 0 ? 0 : 1], gone = b.cut && b.x * b.out > gate.x.x * b.out - 0.06, d = f.px - b.x;
        b.fall.to = gone ? b.rest : 0;
        b.size.to = 1 + (gone ? 0 : 0.12 * f.near * Math.exp((-d * d) / 0.12)) + (b.cut ? 0 : shut * 0.04) + (f.calm ? 0 : Math.sin(f.time * 1.6 + i * 0.7) * 0.012 * (1 - (gone ? 1 : 0))) + f.open * 0.05;
      });
      yaw.to = clamp(f.px * 0.04, -0.11, 0.11) * f.near; tilt.to = clamp(-f.py * 0.04, -0.06, 0.06) * f.near;
      all.forEach((s) => s.step(dt));
      let painted = false;
      bars.forEach((b, i) => {
        // Bounces off what it lands on.
        if (b.fall.x > b.rest && b.fall.to > 0) { b.fall.x = b.rest; b.fall.v *= -0.32; }
        b.foot.rotation.z = -b.out * Math.max(-0.12, b.fall.x); b.foot.scale.set(1 - (b.size.x - 1) * 0.4, b.size.x, 1);
        const fade = Math.round(clamp(b.fall.x / (b.rest * 0.92)) * 60) / 60;
        if (!b.cut || fade === b.last) return;
        b.last = fade; painted = true; now.copy(bright).lerp(dull, fade);
        for (let v = i * each; v < (i + 1) * each; v++) colour.setXYZ(v, now.r, now.g, now.b);
      });
      if (painted) colour.needsUpdate = true;
      gates.forEach((g) => { g.b.position.x = g.x.x; g.b.rotation.z = -g.lean.x * 0.55; });
      body.position.y = Math.max(0, hop.x); body.rotation.set(tilt.x, yaw.x, 0);
    },
    press(x) { bars.forEach((b) => (b.size.v -= 5.5 * Math.exp(-((b.x - x) ** 2) / 0.3))); gates.forEach((g) => (g.lean.v -= g.s * 0.8)); },
    release() { bars.forEach((b) => (b.size.v += b.cut ? 0 : 1.2)); },
  }, all);
};

/* ---------- Text to speech: a book that opens its mouth ---------- */

const speak: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const L = 1.86, Z = 1.5, R = 0.42, C = 0.15, P = R - C, HX = -0.95;
  const low = bone(body, HX, R), jaw = bone(body, HX, R), tongue = bone(low, L - 0.12, 0.05), eyes = [-0.36, 0.36].map((z) => bone(jaw, L - 0.3, R + 0.2, z)), lids = eyes.map((e) => bone(e));
  const cover = (y: number) => paint(flat(cushion(roundedRect(L, Z, 0.17, 7, 0.6), C, 0.065, 0, 1, 5)).translate(L / 2, y, 0), INK.sun);
  const pages = (y: number, dir: number) => [0, 1, 2].map((k) => paint(flat(cushion(roundedRect(L - 0.17, Z - 0.17, 0.08, 5, 0.6), P / 3, 0.035, 0, 1, 3)).translate(L / 2 - 0.02 - (k % 2) * 0.02, y + dir * (P / 3) * (k + 0.5), 0), dir < 0 && k === 2 ? new THREE.Color("#ffdfb4").multiplyScalar(1.75) : k % 2 ? "#f3d9b8" : INK.paper));
  const spine = paint(turned([[0, -Z / 2, 0], [R, -Z / 2, 0.12], [R, Z / 2, 0.12], [0, Z / 2, 0]], 36).rotateX(Math.PI / 2), INK.sun);
  // The words on the page. They leave it as sound.
  const lines = [0.62, 0.98, 1.34].map((x, i) => { const b = bone(jaw, x, -0.012, 0); return { b, s: new Spring(1, 200, 14), g: flat(cushion(roundedRect(0.18, [1.04, 1.04, 0.72][i], 0.089, 6, 5), 0.12, 0.055)) }; });
  const ribbon = join([
    paint(flat(cushion(roundedRect(0.9, 0.4, 0.1, 6, 5), 0.1, 0.045)).translate(-0.36, 0, 0), INK.coral),
    paint(noodle([[-0.02, 0], [0.09, -0.02], [0.15, -0.09], [0.17, -0.2], [0.175, -0.32]], 0.05, 0.2, 0.55, 16), INK.coral),
  ]);
  const parts: [THREE.BufferGeometry, THREE.Object3D][] = [
    [cover(-R + C / 2), low], [spine, low], ...pages(-P, 1).map((g) => [g, low] as [THREE.BufferGeometry, THREE.Object3D]),
    [cover(R - C / 2), jaw], ...pages(P, -1).map((g) => [g, jaw] as [THREE.BufferGeometry, THREE.Object3D]),
    [ribbon, tongue], ...lines.map((l) => [paint(l.g, INK.pine), l.b] as [THREE.BufferGeometry, THREE.Object3D]),
    ...eyes.flatMap((e, i) => [[paint(ball(0.29, 26), INK.paper), e], [paint(ball(0.14, 18).scale(1, 1, 0.42).translate(0, 0, 0.25), INK.deep), e], [paint(ball(0.042, 8).translate(0.05, 0.055, 0.302), INK.paper), e],
      [paint(new THREE.SphereGeometry(0.315, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2), "#eda51a"), lids[i]]] as [THREE.BufferGeometry, THREE.Object3D][]),
  ];
  parts.forEach(([g]) => g.deleteAttribute("uv"));
  body.add(rig(parts, clay({ painted: true, tint, rough: 0.56 })));
  // Three waves of sound, each fatter than the last.
  const voice = new THREE.Group(); body.add(voice);
  const waves = [0, 1, 2].map((i) => ({ b: bone(voice), s: new Spring(0, 130 - i * 16, 9.5) }));
  voice.add(rig(waves.map((v, i) => [paint(noodle(arc(0.5 + i * 0.36, -0.62 - i * 0.03, 0.62 + i * 0.03), 0.082 + i * 0.022, 0.12 + i * 0.03), [INK.cream, INK.blush, INK.coral][i]), v.b]), clay({ painted: true, tint, rough: 0.5 })));
  const go = new Spring(0, 110, 19), gape = new Spring(0.4, 170, 10), back = new Spring(0, 90, 10), lick = new Spring(0, 130, 7), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), lookX = new Spring(0, 160, 16), lookY = new Spring(0, 160, 16), lid = new Spring(0, 260, 20), hop = new Spring(0, 220, 11);
  const all = [go, gape, back, lick, yaw, tilt, lookX, lookY, lid, hop, ...waves.map((w) => w.s), ...lines.map((l) => l.s)];
  const YAW = -0.72;
  return sprung({
    root, tint, size: new THREE.Vector3(2.3, 1.98, Z), tall: 3.11, across: 4.25, yaw: YAW,
    step(dt, f) {
      go.to = clamp(f.job);
      const t = go.x;
      // One word, one opening of the mouth.
      gape.to = 0.36 + 0.3 * ease(t * 3) + Math.sin(t * Math.PI * 6) * 0.13 * ease(t * 5) * ease((1 - t) * 5) + f.open * 0.22 * (1 - t) - (f.held ? 0.3 : 0);
      waves.forEach((w, i) => { w.s.to = ease((t - i * 0.28) / 0.4); });
      lines.forEach((l, i) => { l.s.to = 1 - ease((t - (2 - i) * 0.28) / 0.28); });
      back.to = t * 0.62; lick.to = clamp(gape.v * 0.12, -0.5, 0.5) + (f.calm ? 0 : Math.sin(f.time * 1.7) * 0.03) - t * 0.18;
      lookX.to = clamp(f.px * 0.35, -0.6, 0.6) * f.near + t * 0.35; lookY.to = clamp(-f.py * 0.3, -0.45, 0.4) * f.near; lid.to = f.held ? 1 : -0.1 + (1 - t) * 0.22 - f.open * 0.4;
      yaw.to = clamp(f.px * 0.05, -0.14, 0.14) * f.near; tilt.to = clamp(-f.py * 0.04, -0.07, 0.07) * f.near; hop.to = 0;
      all.forEach((s) => s.step(dt));
      const g = Math.max(0.02, gape.x);
      jaw.rotation.z = g; low.rotation.z = Math.max(0, hop.x) * 0.2; tongue.rotation.z = lick.x * 0.5;
      eyes.forEach((e, i) => { e.rotation.set(0, 0, -g); e.rotation.order = "ZYX"; e.rotation.y = -YAW - yaw.x + lookX.x * 0.8; e.rotation.x = lookY.x + 0.08; e.position.y = R + 0.19 + 0.09 * clamp((g - 0.36) * 4); lids[i].rotation.x = mixNum(-0.95, 0.35, clamp(lid.x, -0.4, 1.1)); });
      lines.forEach((l) => l.b.scale.setScalar(l.s.x > 0.2 ? l.s.x : 0.001));
      voice.position.set(HX + L * 0.78, R + 0.34, 0.2); voice.rotation.set(0, -YAW * 0.6, 0.34);
      waves.forEach((w, i) => { const k = Math.max(0.001, w.s.x); w.b.scale.setScalar(k); w.b.position.x = (1 - k) * -0.2; w.b.visible = k > 0.02; w.b.rotation.z = f.calm ? 0 : Math.sin(f.time * 2.2 - i) * 0.012; });
      body.position.set(-back.x * Math.cos(YAW), Math.max(0, hop.x), back.x * Math.sin(YAW) * -0.2); body.rotation.set(tilt.x, yaw.x, 0);
    },
    press() { gape.v -= 3; lick.v += 2; },
    release() { gape.v += 4; hop.v += 0.8; },
  }, all);
};

/* ---------- Speech to text: a microphone that writes ---------- */

/** Soft little sticks that change length and height without losing their round ends. */
function sticks(count: number, tint: ReturnType<typeof newTint>) {
  const ring: [number, number, number, number][] = [], tips = [Math.PI / 2, Math.PI / 2, 1.05, 0.55, 0];
  for (let q = 0; q < 4; q++) for (let k = 0; k <= 4; k++) { const a = (q + k / 4) * (Math.PI / 2); ring.push([Math.cos(a), Math.sin(a), q === 0 || q === 3 ? 1 : -1, q < 2 ? 1 : -1]); }
  const K = ring.length, per = K * tips.length + 1, pos = new Float32Array(count * per * 3), nor = new Float32Array(count * per * 3), col = new Float32Array(count * per * 3), idx: number[] = [];
  for (let i = 0; i < count; i++) {
    const at = i * per;
    tips.forEach((t, j) => ring.forEach(([c, s], k) => { nor.set([Math.sin(t) * c, Math.sin(t) * s, Math.cos(t)], (at + j * K + k) * 3); if (j < tips.length - 1) { const a = at + j * K + k, b = at + j * K + ((k + 1) % K); idx.push(a, b, b + K, a, b + K, a + K); } }));
    nor.set([0, 0, 1], (at + per - 1) * 3);
    for (let k = 0; k < K; k++) idx.push(at + per - 1, at + (tips.length - 1) * K + k, at + (tips.length - 1) * K + ((k + 1) % K));
  }
  const g = new THREE.BufferGeometry(); g.setIndex(idx);
  const p = new THREE.BufferAttribute(pos, 3), c = new THREE.BufferAttribute(col, 3); p.setUsage(THREE.DynamicDrawUsage); c.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute("position", p); g.setAttribute("normal", new THREE.BufferAttribute(nor, 3)); g.setAttribute("color", c);
  const m = mesh(g, clay({ painted: true, tint, rough: 0.5 })); m.frustumCulled = false;
  return {
    m,
    set(i: number, x: number, y: number, w: number, h: number, r: number, color: THREE.Color) {
      const at = i * per, hx = Math.max(0, w / 2 - r), hy = Math.max(0, h / 2 - r);
      tips.forEach((t, j) => ring.forEach(([co, s, sx, sy], k) => p.setXYZ(at + j * K + k, x + sx * hx + co * r * Math.sin(t), y + sy * hy + s * r * Math.sin(t), j ? 0.02 + r * 0.8 * Math.cos(t) : -0.02)));
      p.setXYZ(at + per - 1, x, y, 0.02 + r * 0.8);
      for (let k = 0; k < per; k++) c.setXYZ(at + k, color.r, color.g, color.b);
    },
    done() { p.needsUpdate = c.needsUpdate = true; },
  };
}

const write: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 1.98, H = 1.9, T = 0.09, LAYERS = [INK.coral, "#f3d9b8", INK.paper, "#f3d9b8", INK.paper], F = LAYERS.length * T;
  const pad = bone(body, -0.42, 0, 0), pen = bone(body), head = bone(pen, 0, 1.32, 0);
  pad.rotation.x = -0.09;
  const dentLight = new THREE.Color(INK.cream), dentDark = new THREE.Color("#bf8850");
  const foam = ball(0.4, 76), fp = foam.getAttribute("position"), v = new THREE.Vector3(), tone = new Float32Array(fp.count * 3);
  for (let i = 0; i < fp.count; i++) {
    v.fromBufferAttribute(fp, i).normalize(); const lat = Math.asin(clamp(v.y, -1, 1)), lon = Math.atan2(v.z, v.x), soft = ease((1.35 - Math.abs(lat)) * 2.4);
    const e = Math.abs(Math.sin(lon * 5 + lat * 6) * Math.sin(lon * 5 - lat * 6)) * soft + (1 - soft) * 0.6;
    v.multiplyScalar(0.4 * (0.93 + 0.09 * e)); fp.setXYZ(i, v.x, v.y, v.z); dentDark.clone().lerp(dentLight, clamp(e * 2.2)).toArray(tone, i * 3);
  }
  foam.computeVertexNormals(); foam.setAttribute("color", new THREE.BufferAttribute(tone, 3));
  const hoop = (x: number) => paint(noodle(arc(0.15, -2.2, 3.6, 18), 0.045, 0.045, 1, 10).rotateY(-Math.PI / 2).translate(x, H - 0.02, F / 2), INK.sun);
  body.add(rig([
    ...LAYERS.map((c, i) => [paint(cushion(roundedRect(W - (i ? 0.07 : 0), H - (i ? 0.05 : 0), 0.15, 7, 0.6), T, 0.035, i === LAYERS.length - 1 ? 0.01 : 0, 1, 3).translate(0, H / 2, T * (i + 0.5)), c), pad] as [THREE.BufferGeometry, THREE.Object3D]),
    ...[-0.68, -0.34, 0, 0.34, 0.68].map((x) => [hoop(x), pad] as [THREE.BufferGeometry, THREE.Object3D]),
    // A pencil whose rubber is a microphone.
    [paint(turned([[0, 0, 0], [0.05, 0.02, 0.03], [0.09, 0.14, 0], [0, 0.14, 0]], 24), INK.deep), pen],
    [paint(turned([[0, 0.12, 0], [0.085, 0.12, 0.01], [0.225, 0.46, 0.05], [0, 0.46, 0]], 28), "#f3d9b8"), pen],
    [paint(turned([[0, 0.42, 0], [0.235, 0.42, 0.04], [0.25, 0.96, 0.04], [0, 0.96, 0]], 28), INK.sun), pen],
    [paint(turned([[0, 0.9, 0], [0.27, 0.9, 0.05], [0.33, 1.12, 0.07], [0, 1.12, 0]], 32), INK.coral), pen],
    [foam, head], [paint(turned([[0, -0.07, 0], [0.425, -0.07, 0.05], [0.425, 0.07, 0.05], [0, 0.07, 0]], 40), INK.coral), head],
  ], clay({ painted: true, tint, rough: 0.55 })));

  // The sound on the page: bumps, in groups that become words.
  const LINES = [[3, 5], [4, 4], [2, 4]], STEP = 0.18, WAVES = [[0.2, 0.34, 0.24, 0.16, 0.36, 0.42, 0.26, 0.17], [0.3, 0.4, 0.22, 0.16, 0.2, 0.36, 0.3, 0.18], [0.24, 0.36, 0.18, 0.4, 0.3, 0.16]], Y = [1.34, 0.9, 0.46];
  const marks = LINES.flatMap((words, l) => { let x = -0.76, n = 0; return words.flatMap((count) => { const from = x, mid = from + (count * STEP) / 2; const w = Array.from({ length: count }, (_, k) => ({ x: from + (k + 0.5) * STEP, mid, y: Y[l], h: WAVES[l][n++], at: (l + (from + (k + 0.5) * STEP + 0.76) / 1.6) / 3, s: new Spring(0, 190, 12) })); x += count * STEP + 0.13; return w; }); });
  const ink = sticks(marks.length, tint); ink.m.position.z = F; pad.add(ink.m);
  const loud = new THREE.Color(INK.coral), text = new THREE.Color(INK.pine), mixed = new THREE.Color();
  const go = new Spring(0, 85, 17), px = new Spring(0, 260, 22), py = new Spring(0, 260, 20), pz = new Spring(0, 240, 16), lx = new Spring(0, 120, 9), lz = new Spring(0, 120, 9), hum = new Spring(1, 300, 12), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10), nod = new Spring(0, 130, 8);
  const all = [go, px, py, pz, lx, lz, hum, yaw, tilt, nod, ...marks.map((m) => m.s)];
  return sprung({
    root, tint, size: new THREE.Vector3(2.7, 2.28, 0.9), tall: 2.86, across: 3.8, yaw: -0.3,
    step(dt, f) {
      go.to = clamp(f.job);
      const t = go.x, busyT = clamp(t / 0.94) * 2.999, l = Math.floor(busyT), u = busyT - l, writing = ease(t * 14) * ease((1 - t) * 14), end = Math.max(ease((t - 0.94) / 0.06), 1 - ease(t / 0.05));
      // From line to line, a little hop back at each end.
      const row = ease((u - 0.86) / 0.14), wx = mixNum(-0.78, l === 2 ? 0.42 : 0.8, clamp(u / 0.86)), nx = l < 2 ? mixNum(wx, -0.78, row) : wx, ny = l < 2 ? mixNum(Y[l], Y[l + 1], row) : Y[l];
      px.to = mixNum(nx, 1.04, end) - 0.42 + clamp(f.px * 0.08, -0.1, 0.1) * f.near * (1 - writing); py.to = mixNum(ny, 0.27, end) + 0.02 + Math.sin(u * 40) * 0.05 * writing;
      pz.to = F + 0.03 + (l < 2 ? Math.sin(row * Math.PI) * 0.16 : 0) + (1 - writing) * 0.1 + f.open * 0.12;
      lx.to = 0.36 + end * 0.12 - f.open * 0.3 + clamp(f.py * 0.05, -0.08, 0.08) * f.near; lz.to = mixNum(-1.12 + (1.34 - ny) * 0.3, t > 0.5 ? -0.4 : -0.52, end) + clamp(px.v * 0.05, -0.2, 0.2) - clamp(f.px * 0.05, -0.1, 0.1) * f.near;
      hum.to = 1 + f.open * 0.1 + (f.calm ? 0 : Math.sin(f.time * 1.9) * 0.008) + Math.sin(busyT * 14) * 0.05 * writing - (f.held ? 0.14 : 0);
      marks.forEach((m) => { const d = Math.hypot(f.px + 0.42 - m.x, f.py + H / 2 + 0.05 - m.y); m.s.to = t / 0.94 > m.at ? 1 : -0.35 * f.near * Math.exp((-d * d) / 0.05); });
      yaw.to = clamp(f.px * 0.05, -0.12, 0.12) * f.near; tilt.to = clamp(-f.py * 0.04, -0.06, 0.06) * f.near; nod.to = 0;
      all.forEach((s) => s.step(dt));
      marks.forEach((m, i) => {
        const k = m.s.x, q = clamp(k, 0, 1);
        const x = mixNum(m.x, m.mid + (m.x - m.mid) * 0.9, q), wide = mixNum(0.115, STEP + 0.1, q), h = Math.max(0.1, mixNum(m.h, 0.15, k)), r = Math.min(mixNum(0.057, 0.074, q), h / 2);
        ink.set(i, x, m.y, wide, h, r, mixed.copy(loud).lerp(text, q));
      });
      ink.done();
      pen.position.set(px.x, py.x, pz.x - py.x * 0.09); pen.rotation.set(lx.x, 0, lz.x + nod.x, "YZX");
      const s = hum.x; head.scale.set(s, 2 - s, s);
      body.rotation.set(tilt.x, yaw.x, 0);
    },
    press() { hum.v -= 3; nod.v += 1.2; },
    release() { hum.v += 2; },
  }, all);
};

/* ---------- Vocal remover: one thick record that was two all along ---------- */

const split: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const R = 0.94, T = 0.36;
  const voice = bone(body, 0, R, T / 2), music = bone(body, 0, R, -T / 2), face = bone(voice, 0, 0, T / 2), lip = bone(face, 0, 0, 0.05), note = bone(music, 0, 0, T / 2);
  const lips = polar((a) => 0.31 + 0.03 * Math.cos(a * 2), 40);
  const noteParts = [noodle([[0.12, -0.18], [0.12, 0.1], [0.12, 0.27]], 0.048, 0.07), noodle([[0.12, 0.26], [0.135, 0.2], [0.18, 0.145], [0.235, 0.1], [0.265, 0.045], [0.262, -0.02], [0.235, -0.07]], 0.052, 0.07), ball(0.145, 22).scale(1.18, 0.92, 0.55).rotateZ(0.35).translate(0.0, -0.2, 0)];
  body.add(rig([
    [record(R, T, 0.46, 3, INK.coral, "#b5350f"), voice], [paint(cushion(round(0.45, 48), 0.1, 0.04, 0.015, 2, 4).translate(0, 0, T / 2), INK.cream), voice],
    [paint(cushion(lips, 0.14, 0.06, 0, 1, 5), "#c23a14"), lip], [paint(cushion(polar((a) => 0.205 + 0.03 * Math.cos(a * 2), 36), 0.06, 0.02).translate(0, 0, 0.055), "#5c160a"), lip],
    [paint(ball(0.12, 16).scale(1.15, 0.62, 0.35).translate(0, -0.115, 0.085), "#f58f78"), lip], [paint(cushion(roundedRect(0.25, 0.075, 0.035, 4, 5), 0.04, 0.018).translate(0, 0.145, 0.095), INK.paper), lip],
    [record(R, T, 0.46, 3, INK.sun, "#c98310"), music], [paint(cushion(round(0.45, 48), 0.1, 0.04, 0.015, 2, 4).translate(0, 0, T / 2), INK.cream), music],
    ...noteParts.map((g) => [paint(g.translate(-0.07, -0.03, 0.1), INK.pine), note] as [THREE.BufferGeometry, THREE.Object3D]),
  ], clay({ painted: true, tint, rough: 0.5 })));
  const go = new Spring(0, 120, 19), xv = new Spring(0, 120, 11), xm = new Spring(0, 105, 11.5), sing = new Spring(0, 220, 11), sway = new Spring(0, 90, 6), yv = new Spring(0, 240, 10), ym = new Spring(0, 240, 10), turnV = new Spring(0, 90, 9), turnM = new Spring(0, 90, 9), yaw = new Spring(0, 70, 10), tilt = new Spring(0, 90, 10);
  const all = [go, xv, xm, sing, sway, yv, ym, turnV, turnM, yaw, tilt];
  return sprung({
    root, tint, size: new THREE.Vector3(2.2, 1.84, T * 2), tall: 2.5, across: 4.95, yaw: -0.4,
    step(dt, f) {
      go.to = clamp(f.job);
      const t = go.x, part = ease(t);
      xv.to = -1.0 * part - 0.05 - f.open * 0.12 * (1 - part); xm.to = 0.95 * part + 0.09 + f.open * 0.12 * (1 - part);
      sing.to = 0.32 + part * 0.68 + f.open * 0.5 * (1 - part) + (f.held ? 0.3 : 0) + (f.calm ? 0 : Math.sin(f.time * 2.1) * 0.03 * part);
      sway.to = clamp(-(xv.v + xm.v) * 0.05, -0.3, 0.3) + clamp(f.px * 0.05, -0.08, 0.08) * f.near;
      turnV.to = part * 0.22 + clamp(f.px * 0.05, -0.12, 0.12) * f.near; turnM.to = part * 0.1 + clamp(f.px * 0.05, -0.12, 0.12) * f.near; yv.to = ym.to = 0;
      yaw.to = clamp(f.px * 0.04, -0.1, 0.1) * f.near + part * 0.12; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near;
      all.forEach((s) => s.step(dt));
      const free = clamp(-xv.x), gap = T / 2 + f.open * 0.08 * (1 - free);
      voice.position.set(xv.x, R + Math.max(0, yv.x), gap); voice.rotation.set(0, turnV.x, clamp(-xv.v * 0.03, -0.2, 0.2));
      music.position.set(xm.x, R + Math.max(0, ym.x), mixNum(-gap, gap * 0.4, ease((xm.x - xv.x - R * 2) * 6))); music.rotation.set(0, turnM.x, clamp(-xm.v * 0.03, -0.2, 0.2));
      lip.scale.set(1.12 - sing.x * 0.2, Math.max(0.2, 0.24 + sing.x * 0.8), 1); face.rotation.z = sway.x; note.rotation.z = -sway.x * 1.6 + (f.calm ? 0 : Math.sin(f.time * 2.1) * 0.03 * part);
      body.rotation.set(tilt.x, yaw.x, 0);
    },
    press(x) { if (x < 0.3) { sing.v += 5; yv.v += 1.5; } else ym.v += 1.9; sway.v += 1.4; },
  }, all);
};

export const pieces: Record<string, MakePiece> = {
  "/audio/convert": convert, "/audio/trim": trim, "/audio/text-to-speech": speak, "/audio/speech-to-text": write, "/audio/vocal-remover": split,
};
