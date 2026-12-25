/** The clay objects that are not tools: the box that catches files, the credit, the key, and the quiet pages. */
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ball, clamp, clay, cushion, INK, join, mixNum, newTint, paint, polar, rim, roundedPoly, roundedRect, Spring, type Outline } from "../kit";
import { blob, mesh, tile } from "../shapes";
import type { MakePiece } from "../piece";

const SAND = "#dcbf9a", HONEY = "#f7b545", RUST = "#d8431b";

/** 0 before a, 1 after b, soft in between. */
const ease = (x: number, a: number, b: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/** Up and down again between a and b. */
const hump = (x: number, a: number, b: number) => Math.sin(clamp((x - a) / (b - a)) * Math.PI);
const pill = (x: number, y: number, w: number, h: number, depth: number, color: string, z = 0) => tile(x, y, w, h, Math.min(w, h) / 2 - 0.001, depth, Math.min(depth / 2, Math.min(w, h) / 2) * 0.8, color, z, 0);
const circle = (r: number, count = 56) => polar(() => r, count);
const tube = (points: [number, number, number][], r: number, color: string, steps = 40, sides = 14) =>
  paint(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), steps, r, sides), color);

/** A thrown pot: an outline carried along a profile of [outwards, height, colour], from the middle of the inside, over the lip, to the underside. */
function pot({ p, n }: Outline, profile: [number, number, string][]) {
  const N = p.length, pos: number[] = [], col: number[] = [], idx: number[] = [], c = new THREE.Color();
  const put = (x: number, y: number, z: number, color: string) => { pos.push(x, y, z); c.set(color); col.push(c.r, c.g, c.b); };
  put(0, profile[0][1], 0, profile[0][2]);
  for (const [u, h, color] of profile) for (let i = 0; i < N; i++) put(p[i].x + n[i].x * u, h, -(p[i].y + n[i].y * u), color);
  const last = profile[profile.length - 1], end = pos.length / 3;
  put(0, last[1], 0, last[2]);
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N, l = 1 + (profile.length - 1) * N;
    idx.push(0, 1 + i, 1 + j, l + i, end, l + j);
    for (let r = 0; r < profile.length - 1; r++) { const a = 1 + r * N, b = a + N; idx.push(a + i, b + i, b + j, a + i, b + j, a + j); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3)); g.setIndex(idx); g.computeVertexNormals();
  return g;
}
/** Part of a circle for a profile, angles in quarter turns. */
const bow = (x: number, y: number, r: number, from: number, to: number, steps: number, color: string) =>
  Array.from({ length: steps + 1 }, (_, i): [number, number, string] => { const a = mixNum(from, to, i / steps) * Math.PI / 2; return [x + Math.cos(a) * r, y + Math.sin(a) * r, color]; });
const wall = (u: number, from: number, to: number, steps: number, color: string) => Array.from({ length: steps }, (_, i): [number, number, string] => [u, mixNum(from, to, (i + 1) / (steps + 1)), color]);

/** Clay that is reshaped point by point, so its shadow follows. `move` gets a point and writes the new one into `out`. */
function supple(g: THREE.BufferGeometry, m: THREE.Material) {
  const o = mesh(g, m), p = g.getAttribute("position") as THREE.BufferAttribute, n = g.getAttribute("normal") as THREE.BufferAttribute;
  const P = p.array.slice(), Q = n.array.slice(); let was = 0;
  p.setUsage(THREE.DynamicDrawUsage); n.setUsage(THREE.DynamicDrawUsage); o.frustumCulled = false;
  return {
    mesh: o,
    /** Roll it up along its height, k radians for every metre, towards +z. */
    curl(k: number) {
      if (Math.abs(k - was) < 2e-4) return;
      was = k; const flat = Math.abs(k) < 1e-3;
      for (let i = 0; i < p.count; i++) {
        const y = P[i * 3 + 1], z = P[i * 3 + 2], s = Math.sin(y * k), c = Math.cos(y * k), ny = Q[i * 3 + 1], nz = Q[i * 3 + 2];
        p.setXYZ(i, P[i * 3], (flat ? y : s / k) - z * s, (flat ? 0 : (1 - c) / k) + z * c); n.setXYZ(i, Q[i * 3], ny * c - nz * s, nz * c + ny * s);
      }
      p.needsUpdate = n.needsUpdate = true;
    },
    shape(move: (x: number, y: number, z: number, out: THREE.Vector3) => void) {
      const v = new THREE.Vector3();
      for (let i = 0; i < p.count; i++) { move(P[i * 3], P[i * 3 + 1], P[i * 3 + 2], v); p.setXYZ(i, v.x, v.y, v.z); }
      p.needsUpdate = true;
    },
  };
}

/* ---------- Catcher: a box whose four flaps are its arms. It swallows a file and shuts them ---------- */

const catcher: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 2.12, D = 1.46, H = 1.12, T = 0.17;
  const painted = clay({ painted: true, tint, rough: 0.56 });
  const box = supple(pot(roundedRect(W, D, 0.4, 8, 0.3), [
    ...bow(-T - 0.24, 0.4, 0.24, -1, 0, 4, HONEY), ...wall(-T, 0.4, H - T / 2, 2, HONEY), ...bow(-T / 2, H - T / 2, T / 2, 2, 1.5, 2, HONEY),
    ...bow(-T / 2, H - T / 2, T / 2, 1.45, 0, 6, INK.coral), ...wall(0, H - T / 2, 0.26, 6, INK.coral), ...bow(-0.26, 0.26, 0.26, 0, -1, 5, INK.coral),
  ]), painted);
  body.add(box.mesh);

  // Flaps: coral outside, a sunny lining inside. Every one hangs on its own hinge.
  const flap = (w: number, l: number) => join([
    paint(cushion(roundedRect(w, l, 0.2, 6, 0.24), 0.15, 0.07, 0.01, 4, 4).translate(0, l / 2, 0), INK.coral),
    paint(cushion(roundedRect(w - 0.15, l - 0.15, 0.15, 6, 0.24), 0.08, 0.035, 0.015, 4, 3, false).rotateY(Math.PI).translate(0, l / 2, -0.055), INK.sun),
  ]);
  const hinges = ([[0, -D / 2 + 0.08, Math.PI, W - 0.24, 0.86], [-W / 2 + 0.08, 0, -Math.PI / 2, D - 0.3, 0.92], [W / 2 - 0.08, 0, Math.PI / 2, D - 0.3, 0.92], [0, D / 2 - 0.08, 0, W - 0.24, 0.7]] as const).map(([x, z, turn, w, l], i) => {
    const f = supple(flap(w, l), painted), hold = new THREE.Group(); hold.rotation.order = "YXZ"; hold.add(f.mesh); body.add(hold);
    return { f, hold, x, z, turn, a: new Spring(0.6, 150 - i * 12, 9.5), c: new Spring(0, 120, 8), r: new Spring(0, 90, 7) };
  });

  // The samples: a picture, a page and a sound.
  const picture = mesh(join([
    tile(0, 0.52, 1.02, 0.96, 0.17, 0.17, 0.07, INK.paper, -0.085), tile(0, 0.52, 0.8, 0.74, 0.1, 0.05, 0.02, "#fbc9a4", 0.07, 0), tile(0.17, 0.66, 0.22, 0.22, 0.109, 0.1, 0.045, INK.coral, 0.09, 0.02),
    blob([[-0.4, 0.15, 0.09], [-0.4, 0.44, 0.06], [-0.16, 0.6, 0.12], [0.22, 0.15, 0.08]], 0.09, 0.035, INK.leaf).translate(0, 0, 0.08),
    blob([[-0.18, 0.15, 0.08], [0.16, 0.48, 0.13], [0.4, 0.34, 0.06], [0.4, 0.15, 0.09]], 0.11, 0.04, INK.moss).translate(0, 0, 0.09),
  ]), painted);
  const PW = 0.94, PH = 1.3, cut = 0.28;
  const page = supple(join([
    paint(cushion(roundedPoly([[-PW / 2, -PH / 2, 0.12], [PW / 2, -PH / 2, 0.12], [PW / 2, PH / 2 - cut, 0.06], [PW / 2 - cut, PH / 2, 0.06], [-PW / 2, PH / 2, 0.12]], 5, 0.2), 0.13, 0.055, 0, 5, 3).translate(0, PH / 2, 0), INK.cream),
    blob([[PW / 2 - cut + 0.01, PH - cut + 0.01, 0.06], [PW / 2 - 0.02, PH - cut + 0.01, 0.03], [PW / 2 - cut + 0.01, PH - 0.02, 0.03]], 0.08, 0.03, INK.coral, 0).translate(0, 0, 0.05),
    pill(-0.13, 1.06, 0.4, 0.13, 0.07, INK.coral, 0.045), pill(0, 0.82, 0.66, 0.07, 0.05, SAND, 0.045), pill(0, 0.66, 0.66, 0.07, 0.05, SAND, 0.045), pill(-0.1, 0.5, 0.46, 0.07, 0.05, SAND, 0.045),
  ]), painted);
  const heights = [0.72, 1.12, 0.86, 1.22, 0.62], hold = heights.map(() => 0);
  const sound = supple(join(heights.map((h, i) => paint(cushion(roundedRect(0.158, h, 0.078, 6, 0.3), 0.22, 0.077, 0, 1, 5).translate((i - 2) * 0.172, h / 2, 0), i % 2 ? INK.moss : INK.leaf))), painted);
  body.add(picture, page.mesh, sound.mesh);
  const files = ([[picture, -0.47, 0.2, 0.17, 1.02], [page.mesh, 0.1, -0.2, -0.07, 0.94], [sound.mesh, 0.44, 0.2, -0.1, 0.88]] as const).map(([m, x, z, r, y], i) => ({ m, x, z, r, y, up: new Spring(0, 130 - i * 14, 9), sway: new Spring(0, 80 - i * 8, 5) }));

  const go = new Spring(0, 90, 17), lx = new Spring(0, 70, 7.5), lz = new Spring(0, 70, 8), tall = new Spring(1, 190, 9), fat = new Spring(0, 170, 9), wide = new Spring(0, 130, 9), yaw = new Spring(0, 50, 9), nod = new Spring(0, 70, 8), care = new Spring(0, 40, 11);
  const all = [go, lx, lz, tall, fat, wide, yaw, nod, care, ...hinges.flatMap((h) => [h.a, h.c, h.r]), ...files.flatMap((f) => [f.up, f.sway])];
  const at = new THREE.Vector3(); let seenX = 0, seenY = 0, still = 9, shaped = "";
  /** Where a point of the box ends up when it leans, swells and stretches. */
  const warp = (x: number, y: number, z: number, out: THREE.Vector3) => {
    const t = y / H, u = Math.min(t, 1), g = 1 + fat.x * Math.sin(u * Math.PI * 0.8 + 0.3) + wide.x * u;
    out.set(x * g + lx.x * t * t, y * tall.x - (x * lx.x + z * lz.x) * u * 0.55, z * g + lz.x * t * t);
  };
  return {
    root, tint, size: new THREE.Vector3(2.9, 1.95, 1.6), tall: 2.9, across: 4.3, yaw: -0.3,
    step(dt, f) {
      // It looks where the cursor is, keeps looking for a moment after it has gone, then loses interest.
      if (f.px !== seenX || f.py !== seenY) { seenX = f.px; seenY = f.py; still = 0; } else still += dt;
      care.to = f.near > 0 || still < 1.6 ? 1 : 0; go.to = clamp(f.job);
      const j = clamp(go.x, 0, 1.05), o = f.open * (1 - ease(j, 0.1, 0.4)), idle = f.calm ? 0 : 1, breath = idle * Math.sin(f.time * 1.5) * (1 - o * 0.6);
      const gx = clamp(f.px / 2.2, -1, 1) * care.x, gy = clamp((f.py + 0.2) / 1.6, -1, 1) * care.x, awake = 1 - ease(j, 0.3, 0.8);
      const gulp = hump(j, 0.05, 0.5), shut = ease(j, 0.72, 1);
      yaw.to = gx * 0.3; lx.to = gx * 0.24 * (1 - shut * 0.5); lz.to = gy * -0.1 + o * 0.16 - gulp * 0.08; nod.to = o * 0.2 - gy * 0.05 * awake;
      tall.to = 1 + gy * 0.05 * awake + breath * 0.008 + o * 0.12 + gulp * 0.12 - shut * 0.16 - (f.held ? 0.16 : 0); fat.to = -gulp * 0.04 - o * 0.03 + shut * 0.12 + (f.held ? 0.07 : 0); wide.to = o * 0.08 - gulp * 0.03 - shut * 0.02;
      // Back, left, right, front.
      const twitch = idle * Math.pow(Math.max(0, Math.sin(f.time * 0.9)), 60) * 0.3, folds = [ease(j, 0.44, 0.74), ease(j, 0.28, 0.6), ease(j, 0.36, 0.68), ease(j, 0.56, 0.9)];
      const rest = [0.2 - gy * 0.12, 0.86 + gx * 0.5, 0.86 - gx * 0.5 + twitch, 2.25 - Math.max(0, gy) * 0.35], bent = [0.3, -0.75 + gx * 0.25, -0.75 - gx * 0.25, 0.7];
      const reach = [0.1, 1.02, 1.02, 1.95], cup = [0.2, -1.1, -1.1, -0.7], over = [-1.18, -1.5, -1.48, -1.24], lie = [-0.6, -0.1, -0.1, -0.6];
      hinges.forEach((h, i) => {
        h.a.to = mixNum(mixNum(rest[i], reach[i], o), over[i], folds[i]) + breath * (i === 0 ? 0.015 : 0.03); h.c.to = mixNum(mixNum(bent[i], cup[i], o), lie[i], folds[i]) - clamp(h.a.v * 0.09, -0.9, 0.9);
        h.r.to = (i === 0 ? gx * 0.13 : i === 3 ? -gx * 0.08 : 0) * (1 - folds[i]);
      });
      files.forEach((s, i) => {
        const close = clamp(1 - Math.abs(gx * 2.2 - s.x) / 0.8) * care.x * awake;
        s.up.to = close * 0.13 - o * 0.4 - ease(j, 0.02 + i * 0.05, 0.36 + i * 0.05) * 0.5 + (i === 1 ? ease(j, 0.62, 0.92) * 0.46 : 0) + breath * 0.006; s.sway.to = -gx * 0.07 - lx.v * 0.05;
      });
      all.forEach((s) => s.step(dt));

      const key = [lx.x, lz.x, tall.x, fat.x, wide.x].map((v) => v.toFixed(4)).join();
      if (key !== shaped) { shaped = key; box.shape(warp); }
      body.rotation.set(nod.x, yaw.x, 0, "YXZ");
      hinges.forEach((h, i) => {
        warp(h.x, H - 0.05 + folds[i] * (i % 3 ? 0 : 0.11), h.z, at); h.hold.position.copy(at);
        const down = i === 0 ? -lz.x : i === 3 ? lz.x : i === 1 ? -lx.x : lx.x;
        h.hold.rotation.set(h.a.x + down * 0.5, h.turn, h.r.x); h.f.curl(h.c.x);
      });
      files.forEach((s, i) => {
        warp(s.x, H, s.z, at); const small = i === 1 ? 1 : 1 - ease(j, 0.05, 0.4) * 0.4, mid = i === 1 ? ease(j, 0.3, 0.7) : 0;
        s.m.position.set(at.x, at.y - H + s.y + s.up.x - 0.3, at.z + mid * 0.14); s.m.rotation.set(-0.06, 0, s.r * (1 + mid * 2.4) + s.sway.x - lx.x * 0.4); s.m.scale.setScalar(small);
      });
      // One corner of the page stays out between the flaps.
      page.curl(ease(j, 0.5, 0.9) * -0.3);
      sound.shape((x, y, z, out) => { const i = clamp(Math.round(x / 0.172) + 2, 0, 4), up = y > heights[i] / 2 ? hold[i] : 0; out.set(x, y + up, z); });
    },
    settle() { all.forEach((s) => s.set(s.to)); still = 9; },
    busy: () => still < 1.7 || all.some((s) => s.busy),
    press() { tall.v -= 3.4; fat.v += 1.6; hinges.forEach((h, i) => { h.a.v += [2, -5, -5, 4][i]; }); files.forEach((s, i) => { s.up.v += 2.2 + i * 0.3; s.sway.v += (i - 1) * 1.4; }); },
    release() { tall.v += 2.4; },
  };
};

/* ---------- Coin: one credit, three thick slices of clay. It tosses itself once ---------- */

const coin: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const R = 0.98, D = 0.5, spin = new THREE.Group(); body.add(spin);
  // The edge is notched by hand, the middle slice is smooth.
  const notched = polar((a) => R - 0.016 + 0.016 * Math.cos(a * 22), 176), side = D / 2;
  const m = 0.34, c = 0.2, mark = roundedPoly([[-m, -m, 0.09], [m, -m, 0.09], [m, m - c, 0.06], [m - c, m, 0.06], [-m, m, 0.09]], 5, 0.3);
  const face = () => join([
    paint(cushion(notched, 0.19, 0.08, 0, 1, 5).translate(0, 0, side - 0.095), INK.coral),
    paint(rim(circle(R - 0.14, 72), 0.17, 0.16, 0.07, 4).translate(0, 0, side), INK.coral),
    paint(cushion(circle(R - 0.2, 60), 0.09, 0.03, 0.03, 3, 3, false).translate(0, 0, side), INK.cream),
    paint(cushion(mark, 0.15, 0.055, 0.02, 2, 4, false).translate(0, 0, side + 0.06), INK.coral),
    paint(cushion(circle(0.155, 32), 0.12, 0.055, 0.02, 2, 4, false).translate(0, 0, side + 0.13), INK.cream),
  ]);
  spin.add(mesh(join([face(), face().rotateX(Math.PI), paint(cushion(circle(R - 0.05, 72), 0.18, 0.07, 0, 1, 4), INK.cream)]), clay({ painted: true, tint, rough: 0.5 })));
  const go = new Spring(0, 62, 11), roll = new Spring(0, 46, 5), lean = new Spring(0, 80, 7), yaw = new Spring(0, 70, 9), sq = new Spring(1, 260, 12), all = [go, roll, lean, yaw, sq];
  let air = 0;
  return {
    root, tint, size: new THREE.Vector3(1.96, 1.96, 0.7), tall: 3, across: 3.5, yaw: -0.52,
    step(dt, f) {
      go.to = clamp(f.job);
      const n = f.near, idle = f.calm ? 0 : Math.sin(f.time * 1.1);
      roll.to = clamp(f.px * 0.22, -0.3, 0.3) * n + idle * 0.012; yaw.to = clamp(f.px * 0.16, -0.3, 0.3) * n; lean.to = clamp(-f.py * 0.14, -0.16, 0.16) * n - f.open * 0.2;
      const j = clamp(go.x, -0.05, 1.08), up = Math.max(0, Math.sin(clamp(j) * Math.PI)) * 0.36 + f.open * 0.1;
      sq.to = 1 - (f.held ? 0.12 : 0) + Math.min(0.08, up * 0.12);
      if (air > 0.05 && up <= 0.05) sq.v -= 2.6;
      air = up;
      all.forEach((s) => s.step(dt));
      // Rolling is real: as far as the edge has turned.
      const k = clamp(sq.x, 0.6, 1.3); body.scale.set(1 + (1 - k) * 0.7, k, 1 + (1 - k) * 0.7);
      body.position.set(roll.x, R * k + up, 0); body.rotation.set(0, yaw.x, 0);
      spin.rotation.set(lean.x * (1 - hump(j, 0, 1)) - j * Math.PI * 2, 0, 0); spin.children[0].rotation.z = -roll.x / R;
      if (up < 0.02) body.position.z = Math.sin(lean.x) * R * 0.4; else body.position.z *= 0.9;
    },
    settle() { all.forEach((s) => s.set(s.to)); air = 0; },
    busy: () => all.some((s) => s.busy),
    press(x, y) { sq.v -= 2.2; lean.v -= y * 2.6; roll.v += x * 0.8; },
  };
};

/* ---------- Key: a round lock with a big key in it. Push, half a turn, and the lock jumps open ---------- */

const key: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.52 }), turned = new THREE.Group(); turned.rotation.y = -0.78; turned.position.set(0.42, 0, -0.1); body.add(turned);
  const W = 1.46, H = 1.34, D = 0.66, mid = H / 2;
  turned.add(mesh(join([
    paint(cushion(roundedRect(W, H, 0.58, 14, 0.4), D, 0.17, 0.03, 3, 6).translate(0, mid, 0), INK.moss),
    paint(cushion(circle(0.5), 0.12, 0.05, 0, 2, 4, false).translate(0, mid, D / 2), INK.cream),
  ]), painted));
  // The barrel turns with the key.
  const barrel = mesh(join([paint(cushion(circle(0.29, 40), 0.16, 0.06, 0, 2, 4, false), INK.coral), paint(cushion(roundedRect(0.13, 0.4, 0.06, 5), 0.03, 0.012, 0, 1, 2, false).translate(0, 0, 0.075), "#7c2410")]), painted);
  barrel.position.set(0, mid, D / 2 + 0.03); turned.add(barrel);
  const arch = 0.38, bar: [number, number, number][] = [[-arch, -0.3, 0], [-arch, 0.16, 0], ...Array.from({ length: 9 }, (_, i): [number, number, number] => { const a = Math.PI * (1 - (i + 0.5) / 9); return [Math.cos(a) * arch, 0.18 + Math.sin(a) * arch, 0]; }), [arch, 0.16, 0], [arch, -0.12, 0]];
  const shackle = new THREE.Group(); shackle.position.set(-arch, H - 0.12, 0); turned.add(shackle);
  shackle.add(mesh(join([tube(bar, 0.135, INK.cream, 48, 16), paint(ball(0.135, 16).translate(arch, -0.12, 0), INK.cream)]).translate(arch, 0, 0), painted));
  // The key looks along -z, its ring towards you.
  const ring = polar((a) => 0.42 - 0.022 * Math.cos(a * 3), 48);
  const bow3 = mesh(join([
    paint(rim(ring, 0.26, 0.26, 0.115, 6).translate(0, 0, 0), INK.sun).rotateY(Math.PI / 2).translate(0, 0, 1.22),
    paint(new THREE.CylinderGeometry(0.115, 0.115, 1.2, 20).rotateX(Math.PI / 2).translate(0, 0, 0.22), INK.sun), paint(ball(0.115, 18).translate(0, 0, -0.38), INK.sun),
    paint(rim(circle(0.12, 28), 0.12, 0.12, 0.055, 4).translate(0, 0, 0.68), INK.sun),
    tile(0, 0, 0.17, 0.34, 0.06, 0.15, 0.055, INK.sun).rotateY(Math.PI / 2).translate(-0.075, -0.2, -0.22), tile(0, 0, 0.17, 0.26, 0.06, 0.15, 0.055, INK.sun).rotateY(Math.PI / 2).translate(-0.075, -0.17, 0.04),
  ]), painted);
  const hand = new THREE.Group(); hand.position.set(0, mid, D / 2); hand.add(bow3); turned.add(hand);
  const go = new Spring(0, 62, 13), into = new Spring(0, 170, 13), turn = new Spring(0, 120, 9), pop = new Spring(0, 210, 9), swing = new Spring(0, 70, 7), droop = new Spring(0, 90, 6), side = new Spring(0, 90, 6), sq = new Spring(1, 240, 11), yaw = new Spring(0, 70, 9), all = [go, into, turn, pop, swing, droop, side, sq, yaw];
  return {
    root, tint, size: new THREE.Vector3(2.5, 1.95, 1.3), tall: 2.75, across: 3.6, yaw: 0,
    step(dt, f) {
      go.to = clamp(f.job); const j = go.x, n = f.near * (1 - ease(j, 0.1, 0.4));
      into.to = ease(j, 0, 0.3); turn.to = ease(j, 0.28, 0.72); pop.to = ease(j, 0.7, 0.86); swing.to = ease(j, 0.76, 1);
      droop.to = clamp(-f.py * 0.16, -0.16, 0.16) * n + (f.calm ? 0 : Math.sin(f.time * 1.3) * 0.012); side.to = clamp(f.px * 0.12, -0.16, 0.16) * n + f.open * 0.1;
      sq.to = 1 - (f.held ? 0.09 : 0) - hump(j, 0.05, 0.3) * 0.05 + pop.x * 0.03; yaw.to = clamp(f.px * 0.08, -0.2, 0.2) * f.near;
      all.forEach((s) => s.step(dt));
      const k = sq.x; body.scale.set(1 + (1 - k) * 0.6, k, 1 + (1 - k) * 0.6); body.rotation.y = yaw.x;
      hand.position.z = D / 2 + 0.66 - into.x * 0.66; hand.rotation.set(0.05 + droop.x, side.x, turn.x * Math.PI, "XYZ"); barrel.rotation.z = turn.x * Math.PI;
      shackle.position.y = H - 0.12 + pop.x * 0.3; shackle.rotation.y = swing.x * 0.7; shackle.rotation.z = pop.v * 0.01;
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press(x) { sq.v -= 1.8; droop.v += 2.4; side.v += x > 0 ? 1.4 : -1.4; pop.v += 1.6; },
  };
};

/* ---------- Lost: a page folded into a plane that always lands on its nose ---------- */

const lost: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.6 });
  // The ground it hits: a soft hill with a dent, and the crumbs that jump out of it.
  const dome = new THREE.LatheGeometry([[0, 0.12], [0.12, 0.13], [0.22, 0.2], [0.32, 0.3], [0.42, 0.345], [0.54, 0.35], [0.68, 0.33], [0.82, 0.29], [0.94, 0.235], [1.02, 0.17], [1.06, 0.1], [1.05, 0.04], [1, 0], [0, 0]].map(([x, y]) => new THREE.Vector2(x, y)).reverse(), 48);
  { const p = dome.getAttribute("position"); for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), a = Math.atan2(z, x), k = 1 + 0.05 * Math.sin(a * 2 + 0.6) + 0.04 * Math.sin(a * 3); p.setXYZ(i, x * k * 1.12, p.getY(i) * (1 + 0.12 * Math.sin(a + 2)), z * k * 0.72); } }
  dome.deleteAttribute("uv"); dome.deleteAttribute("normal");
  const hill = mergeVertices(dome, 1e-4); hill.computeVertexNormals();
  const ground = mesh(paint(hill, INK.moss), painted); body.add(ground);
  const crumbs = ([[-0.55, 0.36, 0.13, 0.28], [0.1, 0.86, 0.08, 0.06], [0.74, 0.3, 0.1, 0.24], [-0.86, 0.82, 0.095, 0.07], [0.62, 0.92, 0.12, 0.08]] as const).map(([x, z, r, y], i) => {
    const m = mesh(paint(ball(r, 12).scale(1, 0.85, 1), i % 2 ? INK.leaf : INK.moss), painted); body.add(m); return { m, x, z, h: y, y: new Spring(0, 90, 5) };
  });
  // Nose at zero, tail up. Coral outside, paper inside, with the lines of the page still on it.
  const L = 1.95, S = 0.98, plane = new THREE.Group(); body.add(plane);
  const wing = (k: number) => join([
    blob([[0, 0, 0.04], [k * 0.16, 0.06, 0.05], [k * S, L * 0.9, 0.12], [k * 0.04, L, 0.05]], 0.1, 0.04, INK.coral, 0),
    blob([[k * 0.03, 0.2, 0.03], [k * 0.16, 0.24, 0.04], [k * (S - 0.13), L * 0.87, 0.08], [k * 0.07, L - 0.07, 0.04]], 0.05, 0.02, INK.paper, 0).translate(0, 0, 0.07),
    ...[0.98, 1.26, 1.54].map((y, i) => pill(k * (0.13 + (y / L) * 0.31), y, (y / L) * 0.55 + (i === 2 ? 0.02 : 0), 0.085, 0.05, i === 2 && k < 0 ? INK.coral : SAND, 0.1)),
  ]);
  const keel = (k: number) => blob([[0, 0, 0.04], [0.42, L * 0.92, 0.08], [0, L, 0.05]], 0.08, 0.035, INK.coral, 0).translate(0, 0, -0.04).rotateY(Math.PI / 2 + k * 0.12);
  // Folded wrong: the wings do not match, and one corner was turned down by mistake.
  const left = wing(-1).rotateY(0.3), right = join([wing(1), blob([[S - 0.44, L * 0.93, 0.05], [S + 0.02, L * 0.88, 0.05], [S - 0.24, L * 0.62, 0.09]], 0.1, 0.04, "#ff7a52", 0).translate(0, 0, 0.1)]).rotateY(-0.42);
  plane.add(mesh(join([left, right, keel(1), keel(-1)]), painted));
  const go = new Spring(0, 46, 12), wob = new Spring(0, 70, 2.6), nod = new Spring(0, 80, 3.4), sink = new Spring(0, 200, 10), hillSq = new Spring(1, 200, 9), yaw = new Spring(0, 60, 9), all = [go, wob, nod, sink, hillSq, yaw, ...crumbs.map((c) => c.y)];
  let high = 0;
  return {
    root, tint, size: new THREE.Vector3(2.4, 2, 1.4), tall: 2.8, across: 4, yaw: 0,
    step(dt, f) {
      go.to = clamp(f.job); const j = clamp(go.x, 0, 1), up = Math.sin(ease(j, 0.14, 0.86) * Math.PI), grounded = 1 - clamp(up * 3);
      wob.to = (clamp(f.px * 0.2, -0.3, 0.3) * f.near + (f.calm ? 0 : Math.sin(f.time * 1.2) * 0.015)) * grounded; nod.to = clamp(-f.py * 0.1, -0.14, 0.14) * f.near * grounded; yaw.to = clamp(f.px * 0.05, -0.12, 0.12) * f.near;
      hillSq.to = 1 - (f.held ? 0.12 : 0); sink.to = 0;
      if (high > 0.08 && up <= 0.08) { hillSq.v -= 2.4; wob.v += j > 0.5 ? -2.4 : 2.4; crumbs.forEach((c, i) => (c.y.v += 3 + (i % 3) * 0.9)); }
      if (high <= 0.08 && up > 0.08) crumbs.forEach((c, i) => (c.y.v += 1.6 + (i % 2)));
      high = up;
      all.forEach((s) => s.step(dt));
      body.rotation.y = yaw.x; const h = clamp(hillSq.x, 0.6, 1.4); ground.scale.set(1 + (1 - h) * 0.2, h, 1 + (1 - h) * 0.2);
      crumbs.forEach((c) => c.m.position.set(c.x, c.h * h + Math.abs(c.y.x) * 0.9, c.z));
      // Out of the ground, once head over heels, and down on the nose again, leaning the other way.
      const turn = ease(j, 0.1, 0.9), a = mixNum(0.52, Math.PI * 2 - 0.62, turn) + wob.x, half = L / 2;
      const cx = mixNum(-0.18, 0.2, turn), cy = mixNum(0.16 + Math.cos(0.52) * half, 0.16 + Math.cos(0.62) * half, turn) + up * 0.3 - hump(j, 0, 0.16) * 0.05;
      const nose = grounded > 0 ? 1 : 0, nx = turn < 0.5 ? cx + Math.sin(0.52) * half : cx - Math.sin(0.62) * half;
      // In the ground it swings on its nose, in the air round its middle.
      plane.position.set(mixNum(cx + Math.sin(a) * half, nx, nose * grounded), mixNum(cy - Math.cos(a) * half, 0.16 * h, nose * grounded), 0.02);
      plane.rotation.set(-0.12 + nod.x, mixNum(0.42, -0.4, turn) + up * 0.3, a, "ZXY");
    },
    settle() { all.forEach((s) => s.set(s.to)); high = 0; },
    busy: () => all.some((s) => s.busy),
    press(x) { wob.v += x > 0 ? -2.6 : 2.6; nod.v += 1; hillSq.v -= 1.6; crumbs.forEach((c, i) => (c.y.v += 1.4 + i * 0.2)); },
  };
};

/* ---------- Nothing: an empty box on its side and one ball that goes looking in it ---------- */

const nothing: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.58 });
  const W = 2.5, H = 1.66, D = 1.05, T = 0.17, R = 0.56, r = 0.23, inside = INK.pine;
  const g = pot(roundedRect(W, H, R, 12, 0.3), [
    ...bow(-T - 0.12, 0.3, 0.12, -1, 0, 3, inside), ...wall(-T, 0.3, D - T / 2, 3, inside), ...bow(-T / 2, D - T / 2, T / 2, 2, 1.5, 2, inside),
    ...bow(-T / 2, D - T / 2, T / 2, 1.45, 0, 6, INK.sun), ...wall(0, D - T / 2, 0.16, 2, INK.sun), ...bow(-0.16, 0.16, 0.16, 0, -1, 4, INK.sun),
  ]).rotateX(Math.PI / 2).translate(0, 0, -D / 2);
  // The flaps lie as they fell open: only the top one still swings.
  const flap = (w: number, l: number) => join([
    paint(cushion(roundedRect(w, l, 0.17, 6, 0.4), 0.14, 0.065, 0.01, 2, 4).translate(0, l / 2, 0), INK.sun),
    paint(cushion(roundedRect(w - 0.14, l - 0.14, 0.13, 6, 0.4), 0.07, 0.03, 0.01, 2, 3, false).rotateY(Math.PI).translate(0, l / 2, -0.055), inside),
  ]);
  const at = (f: THREE.BufferGeometry, out: number, turn: number, x: number, y: number) => f.rotateX(out).rotateY(Math.PI).rotateX(Math.PI / 2).rotateZ(turn).translate(x, y, D / 2 - 0.08);
  const box = new THREE.Group(); body.add(box);
  const shell = mesh(join([g, at(flap(H - 0.72, 0.62), 1.15, -Math.PI / 2, -W / 2 + 0.07, 0), at(flap(H - 0.72, 0.62), 1.3, Math.PI / 2, W / 2 - 0.07, 0)]), painted); shell.position.y = H / 2; box.add(shell);
  const top = mesh(flap(W - 0.8, 0.62), painted), lid = new THREE.Group(); lid.position.set(0, H - 0.07, D / 2 - 0.08); lid.add(top); box.add(lid);
  const orb = mesh(join([paint(ball(r, 26), INK.coral), paint(rim(circle(r - 0.018, 36), 0.05, 0.1, 0.022, 3), INK.cream)]).rotateY(1.2), painted); box.add(orb);
  // The way round the inside wall, starting from the middle of the floor.
  const a = W / 2 - T - r, b = H / 2 - T - r, k = R - T - r, fx = a - k, fy = b - k, q = (Math.PI / 2) * k, lap = 4 * fx + 4 * fy + 4 * q;
  const track = (s: number): [number, number] => {
    let u = (((s % lap) + lap) % lap); const go = (l: number) => { if (u < l) return true; u -= l; return false; };
    if (go(fx)) return [u, -b]; if (go(q)) return [fx + Math.sin(u / k) * k, -fy - Math.cos(u / k) * k]; if (go(2 * fy)) return [a, -fy + u]; if (go(q)) return [fx + Math.cos(u / k) * k, fy + Math.sin(u / k) * k];
    if (go(2 * fx)) return [fx - u, b]; if (go(q)) return [-fx - Math.sin(u / k) * k, fy + Math.cos(u / k) * k]; if (go(2 * fy)) return [-a, fy - u]; if (go(q)) return [-fx - Math.cos(u / k) * k, -fy - Math.sin(u / k) * k];
    return [-fx + u, -b];
  };
  const go = new Spring(0, 34, 11.5), roll = new Spring(0, 26, 3), rock = new Spring(0, 90, 6), sq = new Spring(1, 220, 11), yaw = new Spring(0, 60, 9), swing = new Spring(0, 80, 4.5), all = [go, roll, rock, sq, yaw, swing];
  return {
    root, tint, size: new THREE.Vector3(W + 0.5, H + 0.3, D), tall: 2.7, across: 4.4, yaw: -0.3,
    step(dt, f) {
      go.to = clamp(f.job); const reach = fx + q * 0.55;
      roll.to = clamp(f.px * 1.1, -reach, reach) * f.near * (1 - hump(go.x, 0, 1)); yaw.to = clamp(f.px * 0.07, -0.16, 0.16) * f.near;
      sq.to = 1 - (f.held ? 0.08 : 0) + f.open * 0.04;
      roll.step(dt); go.step(dt);
      const s = roll.x + go.x * lap, [x, y] = track(s);
      rock.to = -x * 0.05 * (1 + hump(go.x, 0, 1)); swing.to = (f.calm ? 0 : Math.sin(f.time * 1.1) * 0.02) + f.open * 0.3; swing.v += rock.v * dt * 14; [rock, sq, yaw, swing].forEach((v) => v.step(dt));
      body.rotation.y = yaw.x; const c = clamp(sq.x, 0.7, 1.3); body.scale.set(1 + (1 - c) * 0.6, c, 1);
      // The box tips over its own round corner under the weight of the ball.
      box.rotation.z = rock.x; box.position.set(-rock.x * R, 0, 0);
      lid.rotation.x = 0.62 - swing.x; orb.position.set(x, H / 2 + y, 0.08); orb.rotation.z = -s / r;
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press(x) { sq.v -= 1.8; swing.v += 2.6; roll.v += (x > 0 ? -1 : 1) * 3.4; },
  };
};

/* ---------- Letter: the flap lifts and a card comes out ---------- */

const letter: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.6 });
  const W = 2.5, H = 1.62, cw = 2.06, ch = 1.36;
  const back = mesh(tile(0, H / 2, W, H, 0.17, 0.12, 0.05, INK.coral, -0.27, 0), painted);
  const front = mesh(join([
    blob([[-W / 2, 0, 0.17], [W / 2, 0, 0.17], [W / 2, H - 0.02, 0.07], [0, H * 0.42, 0.2], [-W / 2, H - 0.02, 0.07]], 0.2, 0.08, INK.sun, 0).translate(0, 0, 0.03),
    blob([[-W / 2 + 0.12, 0.02, 0.1], [W / 2 - 0.12, 0.02, 0.1], [0, H * 0.6, 0.24]], 0.12, 0.05, "#fbc452", 0.01).translate(0, 0, 0.17),
  ]), painted);
  const card = mesh(join([
    tile(0, ch / 2, cw, ch, 0.13, 0.12, 0.05, INK.cream, -0.06, 0), pill(-0.52, ch - 0.26, 0.66, 0.17, 0.08, INK.coral, 0.03),
    pill(-0.05, ch - 0.53, 1.6, 0.085, 0.06, SAND, 0.03), pill(-0.05, ch - 0.72, 1.6, 0.085, 0.06, SAND, 0.03), pill(-0.35, ch - 0.91, 1, 0.085, 0.06, SAND, 0.03),
    tile(0.72, ch - 0.27, 0.34, 0.27, 0.06, 0.08, 0.03, INK.moss, 0.03),
  ]), painted);
  const flapShape = (c: number, z: number, color: string, d: number) => blob([[-W / 2 + c * 1.4, -c * 0.4, 0.09], [W / 2 - c * 1.4, -c * 0.4, 0.09], [0, -H * 0.66 + c, 0.26]], d, 0.045, color, 0).translate(0, 0, z);
  const flap = mesh(join([flapShape(0, 0, INK.sun, 0.12), flapShape(0.1, -0.045, INK.coral, 0.1), paint(ball(0.15, 20).scale(1, 1, 0.5).translate(0, -H * 0.66 + 0.3, 0.13), INK.coral)]), painted);
  const hinge = new THREE.Group(); hinge.position.set(0, H - 0.03, 0); hinge.add(flap); flap.position.z = 0.24;
  body.add(back, front, card, hinge);
  const go = new Spring(0, 60, 13), lid = new Spring(0, 95, 8), out = new Spring(0, 100, 8.5), tip = new Spring(0, 80, 6), yaw = new Spring(0, 70, 9), lean = new Spring(0, 80, 8), sq = new Spring(1, 230, 11), all = [go, lid, out, tip, yaw, lean, sq];
  return {
    root, tint, size: new THREE.Vector3(W, 2, 0.8), tall: 3.2, across: 3.7, yaw: -0.34,
    step(dt, f) {
      go.to = clamp(f.job); const j = go.x, n = f.near;
      lid.to = Math.max(ease(j, 0, 0.45), f.open * 0.8, n * 0.1, 0.02 + (f.calm ? 0 : Math.max(0, Math.sin(f.time * 0.8)) * 0.012)); out.to = Math.max(ease(j, 0.32, 1), f.open * 0.15);
      tip.to = out.x * 0.07 - out.v * 0.02 + clamp(-f.px * 0.05, -0.08, 0.08) * n * out.x; yaw.to = clamp(f.px * 0.1, -0.24, 0.24) * n; lean.to = clamp(-f.py * 0.07, -0.1, 0.1) * n - 0.03;
      sq.to = 1 - (f.held ? 0.08 : 0) - hump(j, 0.25, 0.6) * 0.04;
      all.forEach((s) => s.step(dt));
      const k = clamp(sq.x, 0.7, 1.3); body.scale.set(1 + (1 - k) * 0.5, k, 1); body.rotation.set(lean.x, yaw.x, 0);
      hinge.rotation.x = -Math.max(0, lid.x) * 3.24; card.position.set(0, 0.13 + out.x * 0.8, -0.09); card.rotation.z = tip.x;
    },
    settle() { all.forEach((s) => s.set(s.to)); tip.set(tip.to = out.x * 0.07); },
    busy: () => all.some((s) => s.busy),
    press() { sq.v -= 1.6; lid.v += 2.6; },
  };
};

/* ---------- Shield: papers under a clip, with a seal that gets pressed on ---------- */

const shield: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.6 });
  const W = 1.72, H = 2, T = 0.14, N = 5, cut = 0.34, colors = [INK.moss, INK.cream, INK.sun, INK.cream, INK.cream];
  const outline = roundedPoly([[-W / 2, -H / 2, 0.14], [W / 2, -H / 2, 0.14], [W / 2, H / 2, 0.14], [-W / 2, H / 2, 0.14]], 6, 0.4);
  const z0 = ((N - 1) / 2) * T, back = mesh(join(colors.slice(0, N - 1).map((c, i) => paint(cushion(outline, T, 0.055, 0, 1, 4).rotateZ([0.035, -0.02, 0.028, -0.012][i]).translate([0.03, -0.02, 0.02, 0][i], H / 2 + 0.02, i * T - z0), c))), painted);
  const front = mesh(join([
    paint(cushion(outline, T, 0.055, 0, 4, 4).translate(0, H / 2, 0), INK.cream), pill(-0.22, H - 0.62, 0.86, 0.17, 0.08, INK.moss, T / 2 - 0.02),
    pill(0, H - 0.92, 1.3, 0.085, 0.06, SAND, T / 2 - 0.02), pill(0, H - 1.12, 1.3, 0.085, 0.06, SAND, T / 2 - 0.02), pill(-0.3, H - 1.32, 0.7, 0.085, 0.06, SAND, T / 2 - 0.02),
  ]), painted);
  front.position.z = z0;
  const deep = N * T + 0.22, clip = mesh(join([
    paint(cushion(roundedPoly([[-0.5, -0.2, 0.1], [0.5, -0.2, 0.1], [0.4, 0.2, 0.12], [-0.4, 0.2, 0.12]], 6, 0.4), deep, 0.09, 0, 2, 5), INK.pine),
    tube([[-0.2, 0.1, 0], [-0.24, 0.3, 0], [-0.13, 0.46, 0], [0.13, 0.46, 0], [0.24, 0.3, 0], [0.2, 0.1, 0]], 0.065, INK.sun, 30, 12),
  ]), painted);
  clip.position.set(0, H - 0.04, 0);
  // Ribbons first, then the wax, then the shield raised on it.
  const seal = new THREE.Group(), wax = mesh(join([
    paint(cushion(polar((a) => 0.47 + 0.028 * Math.cos(a * 11), 110), 0.2, 0.085, 0.01, 2, 5), INK.coral), paint(rim(circle(0.345, 48), 0.055, 0.06, 0.025, 3).translate(0, 0, 0.1), "#ff7a52"),
    blob([[0, -0.27, 0.04], [0.22, -0.09, 0.15], [0.22, 0.17, 0.05], [0, 0.24, 0.1], [-0.22, 0.17, 0.05], [-0.22, -0.09, 0.15]], 0.12, 0.045, INK.cream, 0.015).translate(0, 0, 0.085),
  ]), painted);
  const tail = (k: number) => blob([[k * 0.03, 0, 0.03], [k * 0.27, 0, 0.03], [k * 0.32, -0.6, 0.03], [k * 0.2, -0.5, 0.02], [k * 0.06, -0.63, 0.03]], 0.07, 0.025, RUST, 0);
  const ribbon = mesh(join([tail(1).rotateZ(0.16), tail(-1).rotateZ(-0.1).translate(0, 0, 0.03)]), painted);
  seal.add(ribbon, wax); body.add(back, front, clip, seal);
  const go = new Spring(0, 62, 13), off = new Spring(1, 210, 12), flat = new Spring(0, 260, 11), hang = new Spring(1, 120, 8), rock = new Spring(0, 90, 6), yaw = new Spring(0, 70, 9), tilt = new Spring(0, 80, 9), rib = new Spring(0, 90, 5), jaw = new Spring(0, 200, 8), all = [go, off, flat, hang, rock, yaw, tilt, rib, jaw];
  return {
    root, tint, size: new THREE.Vector3(1.9, 2.4, 0.9), tall: 3, across: 3.5, yaw: -0.42,
    step(dt, f) {
      go.to = clamp(f.job); const j = go.x, press = ease(j, 0.42, 0.66), away = ease(j, 0, 0.36) * (1 - press), after = ease(j, 0.7, 1);
      off.to = 0.12 * (1 - press) + away * 0.42 + f.open * 0.1 - (f.held ? 0.08 : 0); hang.to = (1 - press) * (1 + away * 0.8); flat.to = hump(j, 0.44, 0.92) * 0.55 + after * 0.24 + (f.held ? 0.25 : 0);
      rock.to = -hump(j, 0.46, 0.86) * 0.11 + away * 0.03; yaw.to = clamp(f.px * 0.1, -0.24, 0.24) * f.near; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near;
      rib.to = clamp(-f.px * 0.1, -0.2, 0.2) * f.near - off.v * 0.05; jaw.to = 0;
      all.forEach((s) => s.step(dt));
      body.rotation.set(rock.x + tilt.x, yaw.x, 0); front.scale.z = 1; clip.rotation.z = jaw.x;
      seal.position.set(0.46, 0.9, z0 + T / 2 + 0.1 + off.x); seal.rotation.set(hang.x * -0.12, hang.x * 0.16, 0.06 - hang.x * 0.14);
      const w = clamp(flat.x, -0.3, 1); wax.scale.set(1 + w * 0.26, 1 + w * 0.26, 1 - w * 0.5); wax.position.z = -w * 0.03; ribbon.position.set(0, -0.2, -0.1); ribbon.rotation.set(-off.x * 0.4, 0, rib.x);
    },
    settle() { all.forEach((s) => s.set(s.to)); rib.set(0); },
    busy: () => all.some((s) => s.busy),
    press() { flat.v += 5; rock.v -= 0.9; rib.v += 2.4; jaw.v += 1; },
  };
};

export const pieces: Record<string, MakePiece> = { catcher, coin, key, lost, nothing, letter, shield };
