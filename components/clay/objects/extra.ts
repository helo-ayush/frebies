/** The clay objects that are not tools: the box that catches files, the credit, the key, and the quiet pages. */
import * as THREE from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ball, clamp, clay, cushion, INK, join, mixNum, newTint, paint, polar, rim, roundedPoly, roundedRect, Spring, type Outline } from "../kit";
import { blob, mesh, tile } from "../shapes";
import type { MakePiece, PieceFeel } from "../piece";

const SAND = "#dcbf9a", HONEY = "#f7b545", RUST = "#d8431b";

/** 0 before a, 1 after b, soft in between. */
const ease = (x: number, a: number, b: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
/** Up and down again between a and b. */
const hump = (x: number, a: number, b: number) => Math.sin(clamp((x - a) / (b - a)) * Math.PI);
const pill = (x: number, y: number, w: number, h: number, depth: number, color: string, z = 0) => tile(x, y, w, h, Math.min(w, h) / 2 - 0.001, depth, Math.min(depth / 2, Math.min(w, h) / 2) * 0.8, color, z, 0);
const circle = (r: number, count = 56) => polar(() => r, count);
const tube = (points: [number, number, number][], r: number, color: string, steps = 40, sides = 14) =>
  paint(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p))), steps, r, sides), color);

/** Every movement to its end. Some follow others, so go round a few times. */
const rest = (springs: Spring[], again: () => void) => { for (let i = 0; i < 4; i++) { springs.forEach((s) => s.set(s.to)); again(); } springs.forEach((s) => s.set(s.to)); };
/** Slow idle movement, from -1 to 1. It is no spring, so it never keeps an object awake. */
const drift = (speed: number) => { let x = 0; return (dt: number, f: PieceFeel) => (x += ((f.calm ? 0 : Math.sin(f.time * speed)) - x) * Math.min(1, dt * 6)); };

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
  // The frebies mark on the front, seen when the front flap is up.
  const mark = join([
    paint(cushion(roundedPoly([[-0.22, -0.23, 0.07], [0.22, -0.23, 0.07], [0.22, 0.1, 0.05], [0.09, 0.23, 0.05], [-0.22, 0.23, 0.07]], 5, 0.12), 0.09, 0.035, 0.01, 2, 4, false).translate(0, 0.7, D / 2 + 0.01), INK.cream),
    paint(cushion(circle(0.1, 28), 0.08, 0.035, 0.01, 2, 4, false).scale(0.94, 1.08, 1).translate(0, 0.7, D / 2 + 0.05), "#f85e35"),
  ]);
  const box = supple(join([pot(roundedRect(W, D, 0.4, 8, 0.3), [
    ...bow(-T - 0.24, 0.4, 0.24, -1, 0, 4, HONEY), ...wall(-T, 0.4, H - T / 2, 2, HONEY), ...bow(-T / 2, H - T / 2, T / 2, 2, 1.5, 2, HONEY),
    ...bow(-T / 2, H - T / 2, T / 2, 1.45, 0, 6, INK.coral), ...wall(0, H - T / 2, 0.26, 6, INK.coral), ...bow(-0.26, 0.26, 0.26, 0, -1, 5, INK.coral),
  ]), mark]), painted);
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
  const heights = [0.72, 1.12, 0.86, 1.22, 0.62], hold = heights.map(() => 0), held = heights.map(() => 0);
  const sound = supple(join(heights.map((h, i) => paint(cushion(roundedRect(0.158, h, 0.078, 6, 0.3), 0.22, 0.077, 0, 1, 5).translate((i - 2) * 0.172, h / 2, 0), i % 2 ? INK.moss : INK.leaf))), painted);
  body.add(picture, page.mesh, sound.mesh);

  // In a coral room a coral box would vanish, so its outside turns green there.
  const hot = new THREE.Color(INK.coral), cool = new THREE.Color("#176653"), now = new THREE.Color(), away = new Spring(0, 60, 14); let dyed = 0;
  const skins = [box, ...hinges.map((h) => h.f)].map(({ mesh: o }) => { const c = o.geometry.getAttribute("color") as THREE.BufferAttribute, all: number[] = []; for (let i = 0; i < c.count; i++) if (Math.abs(c.getX(i) - hot.r) + Math.abs(c.getY(i) - hot.g) + Math.abs(c.getZ(i) - hot.b) < 0.01) all.push(i); return { c, all }; });
  const dye = (k: number) => { if (Math.abs(k - dyed) < 0.004) return; dyed = k; now.copy(hot).lerp(cool, clamp(k)); skins.forEach(({ c, all }) => { all.forEach((i) => c.setXYZ(i, now.r, now.g, now.b)); c.needsUpdate = true; }); };
  const files = ([[picture, -0.47, 0.2, 0.17, 1.02], [page.mesh, 0.1, -0.2, -0.07, 0.94], [sound.mesh, 0.44, 0.2, -0.1, 0.88]] as const).map(([m, x, z, r, y], i) => ({ m, x, z, r, y, up: new Spring(0, 130 - i * 14, 9), sway: new Spring(0, 80 - i * 8, 5) }));

  const go = new Spring(0, 90, 17), room = tint.color.value, lx = new Spring(0, 70, 7.5), lz = new Spring(0, 70, 8), tall = new Spring(1, 190, 9), fat = new Spring(0, 170, 9), wide = new Spring(0, 130, 9), yaw = new Spring(0, 50, 9), nod = new Spring(0, 70, 8), care = new Spring(0, 40, 11);
  const breathe = drift(1.5);
  const all = [go, lx, lz, tall, fat, wide, yaw, nod, care, away, ...hinges.flatMap((h) => [h.a, h.c, h.r]), ...files.flatMap((f) => [f.up, f.sway])];
  const at = new THREE.Vector3(); let seenX = 0, seenY = 0, still = 9, high = 1, droop = 0, shaped = "";
  /** Where a point of the box ends up when it leans, swells and stretches. */
  const warp = (x: number, y: number, z: number, out: THREE.Vector3) => {
    const t = y / H, u = Math.min(t, 1), g = 1 + fat.x * Math.sin(u * Math.PI * 0.8 + 0.3) + wide.x * u;
    out.set(x * g + lx.x * t * t, y * high - (x * lx.x + z * lz.x) * u * 0.55, z * g + lz.x * t * t);
  };
  // Reshaping the clay costs the most, so it happens once for every picture and not for every small step.
  root.updateMatrixWorld = (force) => {
    const key = [lx.x, lz.x, high, fat.x, wide.x].map((v) => v.toFixed(4)).join();
    if (key !== shaped) { shaped = key; box.shape(warp); }
    hinges.forEach((h) => h.f.curl(h.c.x)); page.curl(droop);
    if (hold.some((v, i) => Math.abs(v - held[i]) > 1e-3)) { hold.forEach((v, i) => (held[i] = v)); sound.shape((x, y, z, out) => { const i = clamp(Math.round(x / 0.172) + 2, 0, 4); out.set(x, y + (y > heights[i] / 2 ? hold[i] : 0), z); }); }
    THREE.Group.prototype.updateMatrixWorld.call(root, force);
  };
  let seen: PieceFeel | null = null;
  return {
    root, tint, size: new THREE.Vector3(2.9, 2.06, 1.6), tall: 3.05, across: 4.65, yaw: -0.3,
    step(dt, f) {
      seen = f;
      // It looks where the cursor is, keeps looking for a moment after it has gone, then loses interest.
      if (f.px !== seenX || f.py !== seenY) { seenX = f.px; seenY = f.py; still = 0; } else still += dt;
      care.to = f.near > 0 || still < 1.6 ? 1 : 0; go.to = clamp(f.job);
      const j = clamp(go.x, 0, 1.05), o = f.open * (1 - ease(j, 0.1, 0.4)), breath = breathe(dt, f) * (1 - o * 0.6);
      const gx = clamp(f.px / 2.2, -1, 1) * care.x, gy = clamp((f.py + 0.2) / 1.6, -1, 1) * care.x, awake = 1 - ease(j, 0.3, 0.8);
      const gulp = hump(j, 0.05, 0.5), shut = ease(j, 0.72, 1);
      yaw.to = gx * 0.3; lx.to = gx * 0.24 * (1 - shut * 0.5); lz.to = gy * -0.1 + o * 0.16 - gulp * 0.08; nod.to = o * 0.2 - gy * 0.05 * awake;
      tall.to = 1 + gy * 0.05 * awake + o * 0.12 + gulp * 0.12 - shut * 0.16 - (f.held ? 0.16 : 0); fat.to = -gulp * 0.04 - o * 0.03 + shut * 0.12 + (f.held ? 0.07 : 0); wide.to = o * 0.08 - gulp * 0.03 - shut * 0.02;
      // Back, left, right, front.
      const twitch = f.calm ? 0 : Math.pow(Math.max(0, Math.sin(f.time * 0.9)), 60) * 0.3, folds = [ease(j, 0.44, 0.74), ease(j, 0.28, 0.6), ease(j, 0.36, 0.68), ease(j, 0.56, 0.9)];
      // The flap on the cursor's side points at it like an arm, the other one goes up.
      const arm = (side: number) => { const dx = side * f.px - W / 2, w = clamp(dx / 0.5) * care.x, other = clamp((-side * f.px - W / 2) / 0.5) * care.x; return [mixNum(0.86, clamp(Math.atan2(dx, f.py), 0.3, 1.7) + 0.2, w) - other * 0.4, -0.75 + w * 0.35]; };
      const left = arm(-1), right = arm(1), calmly = [0.2 - gy * 0.12, left[0], right[0], 2.25 - Math.max(0, gy) * 0.35], bent = [0.3, left[1], right[1], 0.7];
      const reach = [0.1, 1.02, 1.02, 1.95], cup = [0.2, -1.1, -1.1, -0.7], over = [-1.18, -1.5, -1.48, -1.24], lie = [-0.6, -0.1, -0.1, -0.6];
      hinges.forEach((h, i) => {
        h.a.to = mixNum(mixNum(calmly[i], reach[i], o), over[i], folds[i]); h.c.to = mixNum(mixNum(bent[i], cup[i], o), lie[i], folds[i]) - clamp(h.a.v * 0.09, -0.9, 0.9);
        h.r.to = (i === 0 ? gx * 0.13 : i === 3 ? -gx * 0.08 : 0) * (1 - folds[i]);
      });
      files.forEach((s, i) => {
        const close = clamp(1 - Math.abs(gx * 2.2 - s.x) / 0.8) * care.x * awake;
        s.up.to = close * 0.13 - o * 0.4 - ease(j, 0.02 + i * 0.05, 0.36 + i * 0.05) * (i === 1 ? 0.66 : 0.5) + (i === 1 ? ease(j, 0.64, 0.94) * 0.62 : shut * 0.24); s.sway.to = -gx * 0.07 - lx.v * 0.05;
      });
      // Near the cursor the sound starts to play.
      const loud = f.calm ? 0 : clamp(1 - Math.abs(f.px - 0.44) / 0.9) * f.near * awake; hold.forEach((v, i) => { const to = loud * Math.sin(f.time * (5 + i * 1.3) + i * 2) * 0.13; hold[i] += (to - v) * Math.min(1, dt * 12); });
      away.to = room.r > 0.5 && room.g < 0.16 && room.b < 0.1 ? 1 : 0;
      all.forEach((s) => s.step(dt)); dye(away.x);

      high = tall.x + breath * 0.008; droop = ease(j, 0.5, 0.9) * -0.3;
      // It tips over its front or its back edge, never through the floor.
      body.rotation.set(nod.x, yaw.x, 0, "YXZ"); body.position.y = Math.abs(Math.sin(nod.x)) * 0.55;
      hinges.forEach((h, i) => {
        warp(h.x, H - 0.05 + folds[i] * (i % 3 ? 0 : 0.11), h.z, at); h.hold.position.copy(at);
        const down = i === 0 ? -lz.x : i === 3 ? lz.x : i === 1 ? -lx.x : lx.x;
        h.hold.rotation.set(h.a.x + down * 0.5 + (1 - folds[i]) * (breath * (i ? 0.03 : 0.015) + (i === 2 ? twitch : 0)), h.turn, h.r.x);
      });
      files.forEach((s, i) => {
        warp(s.x, H, s.z, at); const small = 1 - ease(j, 0.05, 0.4) * (i === 1 ? 0.24 - ease(j, 0.64, 0.94) * 0.2 : 0.4), mid = i === 1 ? ease(j, 0.3, 0.7) : 0;
        s.m.position.set(at.x, Math.max(0.12, at.y - H + s.y + s.up.x - 0.3), at.z + mid * 0.14); s.m.rotation.set(-0.06, 0, s.r * (1 + mid * 2.4) + s.sway.x - lx.x * 0.4); s.m.scale.setScalar(small);
      });
    },
    settle() { still = 9; rest(all, () => { if (seen) this.step(0, seen); }); },
    busy: () => still < 1.7 || (!seen?.near && hold.some((v) => Math.abs(v) > 0.004)) || all.some((s) => s.busy),
    press() { tall.v -= 3.4; fat.v += 1.6; hinges.forEach((h, i) => { h.a.v += [2, -5, -5, 4][i]; }); files.forEach((s, i) => { s.up.v += 2.2 + i * 0.3; s.sway.v += (i - 1) * 1.4; }); },
    release() { tall.v += 2.4; },
  };
};

/* ---------- Coin: one credit, three thick slices of clay. It tosses itself once ---------- */

const coin: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const R = 0.98, D = 0.5, spin = new THREE.Group(); body.add(spin);
  // The edge is notched by hand, the middle slice is smooth.
  const notched = polar((a) => R - 0.011 + 0.011 * Math.cos(a * 30), 180), side = D / 2;
  const m = 0.39, c = 0.23, mark = roundedPoly([[-m, -m, 0.09], [m, -m, 0.09], [m, m - c, 0.06], [m - c, m, 0.06], [-m, m, 0.09]], 5, 0.3);
  const face = () => join([
    paint(cushion(notched, 0.19, 0.08, 0, 1, 5).translate(0, 0, side - 0.095), INK.sun),
    paint(rim(circle(R - 0.14, 72), 0.17, 0.16, 0.07, 4).translate(0, 0, side), INK.sun),
    paint(cushion(circle(R - 0.2, 60), 0.09, 0.03, 0.03, 3, 3, false).translate(0, 0, side), INK.cream),
    paint(cushion(mark, 0.15, 0.055, 0.02, 2, 4, false).translate(0, 0, side + 0.06), INK.coral),
    paint(cushion(circle(0.18, 32), 0.12, 0.055, 0.02, 2, 4, false).translate(0, 0, side + 0.13), INK.cream),
  ]);
  spin.add(mesh(join([face(), face().rotateX(Math.PI), paint(cushion(circle(R - 0.05, 72), 0.18, 0.07, 0, 1, 4), INK.coral)]), clay({ painted: true, tint, rough: 0.5 })));
  const go = new Spring(0, 62, 11), roll = new Spring(0, 46, 5), lean = new Spring(0, 80, 7), yaw = new Spring(0, 70, 9), sq = new Spring(1, 260, 12), all = [go, roll, lean, yaw, sq];
  const sway = drift(1.1); let air = 0;
  let seen: PieceFeel | null = null;
  return {
    root, tint, size: new THREE.Vector3(1.96, 2.12, 0.7), tall: 2.62, across: 3.05, yaw: -0.52,
    step(dt, f) {
      seen = f;
      go.to = clamp(f.job);
      const n = f.near, idle = sway(dt, f) * 0.014;
      roll.to = clamp(f.px * 0.22, -0.3, 0.3) * n; yaw.to = clamp(f.px * 0.16, -0.3, 0.3) * n; lean.to = clamp(-f.py * 0.14, -0.16, 0.16) * n - f.open * 0.2;
      const j = clamp(go.x, -0.05, 1.08), up = Math.max(0, Math.sin(clamp(j) * Math.PI)) * 0.2 + f.open * 0.06 * (1 - hump(j, 0, 1));
      sq.to = 1 - (f.held ? 0.12 : 0) + Math.min(0.08, up * 0.12);
      if (air > 0.03 && up <= 0.03 && f.open < 0.1) sq.v -= 2.4;
      air = up;
      all.forEach((s) => s.step(dt));
      // Rolling is real: as far as the edge has turned.
      const k = clamp(sq.x, 0.6, 1.3); body.scale.set(1 + (1 - k) * 0.7, k, 1 + (1 - k) * 0.7);
      const at = roll.x + idle; body.position.set(at, R * k + up, 0); body.rotation.set(0, yaw.x, 0);
      spin.rotation.set(lean.x * (1 - hump(j, 0, 1)) - j * Math.PI * 2, 0, 0); spin.children[0].rotation.z = -at / R;
      if (up < 0.02) body.position.z = Math.sin(lean.x) * R * 0.4; else body.position.z *= 0.9;
    },
    settle() { rest(all, () => { if (seen) this.step(0, seen); }); },
    busy: () => all.some((s) => s.busy),
    press(x, y) { sq.v -= 2.2; lean.v -= y * 2.6; roll.v += x * 0.8; },
  };
};

/* ---------- Key: a round lock with a big key in it. Push, half a turn, and the lock jumps open ---------- */

const key: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.52 }), turned = new THREE.Group(); turned.rotation.y = -0.78; turned.position.set(0.5, 0, -0.2); body.add(turned);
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
  shackle.add(mesh(join([tube(bar, 0.135, INK.coral, 48, 16), paint(ball(0.135, 16).translate(arch, -0.12, 0), INK.coral)]).translate(arch, 0, 0), painted));
  // The key looks along -z, its ring towards you.
  const ring = polar((a) => 0.42 - 0.022 * Math.cos(a * 3), 48);
  const bow3 = mesh(join([
    paint(rim(ring, 0.26, 0.26, 0.115, 6).translate(0, 0, 0), INK.sun).rotateY(Math.PI / 2).translate(0, 0, 1.04),
    paint(new THREE.CylinderGeometry(0.115, 0.115, 1.04, 20).rotateX(Math.PI / 2).translate(0, 0, 0.14), INK.sun), paint(ball(0.115, 18).translate(0, 0, -0.38), INK.sun),
    paint(rim(circle(0.12, 28), 0.12, 0.12, 0.055, 4).translate(0, 0, 0.54), INK.sun),
    tile(0, 0, 0.17, 0.34, 0.06, 0.15, 0.055, INK.sun).rotateY(Math.PI / 2).translate(-0.075, -0.2, -0.3), tile(0, 0, 0.17, 0.26, 0.06, 0.15, 0.055, INK.sun).rotateY(Math.PI / 2).translate(-0.075, -0.17, -0.06),
  ]), painted);
  const hand = new THREE.Group(); hand.position.set(0, mid, D / 2); hand.add(bow3); turned.add(hand);
  const go = new Spring(0, 62, 13), into = new Spring(0, 170, 13), turn = new Spring(0, 120, 9), pop = new Spring(0, 210, 9), swing = new Spring(0, 70, 7), droop = new Spring(0, 90, 6), side = new Spring(0, 90, 6), sq = new Spring(1, 240, 11), yaw = new Spring(0, 70, 9), sway = drift(1.3), all = [go, into, turn, pop, swing, droop, side, sq, yaw];
  let seen: PieceFeel | null = null;
  return {
    root, tint, size: new THREE.Vector3(2.5, 1.9, 1.3), tall: 3.15, across: 3.7, yaw: 0,
    step(dt, f) {
      seen = f;
      go.to = clamp(f.job); const j = go.x, n = f.near * (1 - ease(j, 0.1, 0.4));
      into.to = ease(j, 0, 0.3); turn.to = ease(j, 0.28, 0.72); pop.to = ease(j, 0.7, 0.86); swing.to = ease(j, 0.76, 1);
      droop.to = clamp(-f.py * 0.14, -0.16, 0.05) * n; side.to = clamp(f.px * 0.1, -0.1, 0.16) * n + f.open * 0.1;
      sq.to = 1 - (f.held ? 0.09 : 0) - hump(j, 0.05, 0.3) * 0.05 + pop.x * 0.03; yaw.to = clamp(f.px * 0.08, -0.2, 0.2) * f.near;
      all.forEach((s) => s.step(dt));
      const k = sq.x; body.scale.set(1 + (1 - k) * 0.6, k, 1 + (1 - k) * 0.6); body.rotation.y = yaw.x;
      hand.position.z = D / 2 + 0.52 - into.x * 0.5; hand.rotation.set(0.02 + droop.x + sway(dt, f) * 0.012, side.x, turn.x * Math.PI, "XYZ"); barrel.rotation.z = turn.x * Math.PI;
      shackle.position.y = H - 0.12 + pop.x * 0.25; shackle.rotation.y = swing.x * 0.7; shackle.rotation.z = pop.v * 0.01;
    },
    settle() { rest(all, () => { if (seen) this.step(0, seen); }); },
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
  const crumbs = ([[-0.6, 0.3, 0.12, 0.3], [-1.32, 0.3, 0.06, 0.04], [0.82, 0.26, 0.085, 0.24], [-1.12, 0.62, 0.09, 0.05], [1.34, 0.42, 0.075, 0.05]] as const).map(([x, z, r, y], i) => {
    const m = mesh(paint(ball(r, 12).scale(1, 0.85, 1), i % 2 ? INK.leaf : INK.moss), painted); body.add(m); return { m, x, z, h: y, y: new Spring(0, 90, 5) };
  });
  // Nose at zero, tail up: two swept wings of page over a coral keel, and the page's lines still on them.
  const L = 2.3, S = 1.06, plane = new THREE.Group(); body.add(plane);
  const row = (k: number, y: number, from: number, w: number, color: string, h = 0.09) => pill(k * (from + w / 2), y, w, h, 0.06, color, 0.095);
  const wing = (k: number) => join([
    blob([[0, 0, 0.05], [k * S, L, 0.09], [k * 0.03, L * 0.84, 0.05]], 0.12, 0.05, INK.paper, 0),
    blob([[k * 0.02, 0.12, 0.04], [k * (S - 0.03), L * 0.985, 0.07], [k * 0.05, L * 0.825, 0.04]], 0.08, 0.035, INK.coral, 0).translate(0, 0, -0.045),
    row(k, L * 0.77, 0.13, k > 0 ? 0.42 : 0.5, k > 0 ? INK.coral : SAND, k > 0 ? 0.13 : 0.09), row(k, L * 0.665, 0.12, 0.42, SAND), row(k, L * 0.56, 0.11, k > 0 ? 0.3 : 0.2, SAND),
    // Folded wrong: one corner was turned over by mistake.
    ...(k > 0 ? [] : [blob([[k * S * 0.99, L * 0.99, 0.05], [k * S * 0.62, L * 0.93, 0.05], [k * S * 0.74, L * 0.72, 0.07]], 0.1, 0.045, "#ff7a52", 0).translate(0, 0, 0.09)]),
  ]).rotateY(-k * 0.3);
  const keel = blob([[0, 0.04, 0.04], [0, L * 0.84, 0.05], [0.64, L * 0.9, 0.09]], 0.16, 0.07, INK.coral, 0).translate(0, 0, -0.08).rotateY(Math.PI / 2);
  plane.add(mesh(join([wing(1), wing(-1), keel]), painted));
  const go = new Spring(0, 46, 12), wob = new Spring(0, 74, 4.2), nod = new Spring(0, 80, 5), sink = new Spring(0, 200, 10), hillSq = new Spring(1, 200, 9), yaw = new Spring(0, 60, 9), all = [go, wob, nod, sink, hillSq, yaw, ...crumbs.map((c) => c.y)];
  const sway = drift(1.2); let high = 0;
  let seen: PieceFeel | null = null;
  return {
    root, tint, size: new THREE.Vector3(2.4, 2.16, 1.4), tall: 2.92, across: 3.9, yaw: 0,
    step(dt, f) {
      seen = f;
      go.to = clamp(f.job); const j = clamp(go.x, 0, 1), up = Math.sin(ease(j, 0.14, 0.86) * Math.PI), grounded = 1 - clamp(up * 3);
      wob.to = (clamp(f.px * 0.2, -0.3, 0.3) * f.near) * grounded; nod.to = clamp(-f.py * 0.1, -0.14, 0.14) * f.near * grounded; yaw.to = clamp(f.px * 0.05, -0.12, 0.12) * f.near;
      hillSq.to = 1 - (f.held ? 0.12 : 0); sink.to = 0;
      if (high > 0.08 && up <= 0.08) { hillSq.v -= 2.4; wob.v += j > 0.5 ? -2.4 : 2.4; crumbs.forEach((c, i) => (c.y.v += 3 + (i % 3) * 0.9)); }
      if (high <= 0.08 && up > 0.08) crumbs.forEach((c, i) => (c.y.v += 1.6 + (i % 2)));
      high = up;
      all.forEach((s) => s.step(dt));
      body.rotation.y = yaw.x; const h = clamp(hillSq.x, 0.6, 1.4); ground.scale.set(1 + (1 - h) * 0.2, h, 1 + (1 - h) * 0.2);
      crumbs.forEach((c) => c.m.position.set(c.x, c.h * h + Math.abs(c.y.x) * 0.9, c.z));
      // Out of the ground, once head over heels, and down on the nose again, leaning the other way.
      const A = 0.78, B = 0.86, turn = ease(j, 0.1, 0.9), a = mixNum(A, Math.PI * 2 - B, turn) + wob.x + sway(dt, f) * 0.018 * grounded, half = L / 2;
      const cx = mixNum(-0.24, 0.28, turn), cy = 0.16 + mixNum(Math.cos(A), Math.cos(B), turn) * half + up * 0.4 - hump(j, 0, 0.16) * 0.05;
      const nose = grounded > 0 ? 1 : 0, nx = turn < 0.5 ? cx + Math.sin(A) * half : cx - Math.sin(B) * half;
      // In the ground it swings on its nose, in the air round its middle.
      plane.position.set(mixNum(cx + Math.sin(a) * half, nx, nose * grounded), mixNum(cy - Math.cos(a) * half, 0.16 * h, nose * grounded), 0.02 - up * 0.8);
      plane.rotation.set(-0.25 - up * 0.75 + nod.x, mixNum(1.14, -1.14, turn), a, "ZXY");
    },
    settle() { rest(all, () => { if (seen) this.step(0, seen); }); },
    busy: () => all.some((s) => s.busy),
    press(x) { wob.v += x > 0 ? -2.6 : 2.6; nod.v += 1; hillSq.v -= 1.6; crumbs.forEach((c, i) => (c.y.v += 1.4 + i * 0.2)); },
  };
};

/* ---------- Nothing: an empty box on its side and one ball that goes looking in it ---------- */

const nothing: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.58 });
  const W = 2.3, H = 1.62, D = 1.05, T = 0.17, R = 0.52, r = 0.23, inside = INK.pine;
  const g = pot(roundedRect(W, H, R, 12, 0.3), [
    ...bow(-T - 0.12, 0.3, 0.12, -1, 0, 3, inside), ...wall(-T, 0.3, D - T / 2, 3, inside), ...bow(-T / 2, D - T / 2, T / 2, 2, 1.5, 2, inside),
    ...bow(-T / 2, D - T / 2, T / 2, 1.45, 0, 6, INK.sun), ...wall(0, D - T / 2, 0.16, 2, INK.sun), ...bow(-0.16, 0.16, 0.16, 0, -1, 4, INK.sun),
  ]).rotateX(Math.PI / 2).translate(0, 0, -D / 2);
  // The flaps lie as they fell open: only the top one still swings.
  const flap = (w: number, l: number) => join([
    paint(cushion(roundedRect(w, l, 0.17, 6, 0.4), 0.14, 0.065, 0.01, 2, 4).translate(0, l / 2, 0), INK.sun),
    paint(cushion(roundedRect(w - 0.14, l - 0.14, 0.13, 6, 0.4), 0.07, 0.03, 0.01, 2, 3, false).rotateY(Math.PI).translate(0, l / 2, -0.055), inside),
  ]);
  const at = (f: THREE.BufferGeometry, lean: number, turn: number, x: number) => f.rotateY(Math.PI).rotateX(lean).rotateZ(turn).translate(x, 0, D / 2 - 0.08);
  const box = new THREE.Group(); body.add(box);
  const shell = mesh(join([g, at(flap(H - 0.66, 0.62), 0.72, Math.PI / 2, -W / 2 + 0.08), at(flap(H - 0.66, 0.62), 1.02, -Math.PI / 2, W / 2 - 0.08)]), painted); shell.position.y = H / 2; box.add(shell);
  const top = mesh(flap(W - 0.7, 0.62).rotateY(Math.PI), painted), lid = new THREE.Group(); lid.position.set(0, H - 0.07, D / 2 - 0.08); lid.add(top); box.add(lid);
  const orb = mesh(join([paint(ball(r, 26), INK.coral), paint(rim(circle(r - 0.018, 36), 0.05, 0.1, 0.022, 3), INK.cream)]).rotateY(1.2), painted); box.add(orb);
  // The way round the inside wall, starting from the middle of the floor.
  const a = W / 2 - T - r, b = H / 2 - T - r, k = R - T - r, fx = a - k, fy = b - k, q = (Math.PI / 2) * k, lap = 4 * fx + 4 * fy + 4 * q;
  const track = (s: number): [number, number] => {
    let u = (((s % lap) + lap) % lap); const go = (l: number) => { if (u < l) return true; u -= l; return false; };
    if (go(fx)) return [u, -b]; if (go(q)) return [fx + Math.sin(u / k) * k, -fy - Math.cos(u / k) * k]; if (go(2 * fy)) return [a, -fy + u]; if (go(q)) return [fx + Math.cos(u / k) * k, fy + Math.sin(u / k) * k];
    if (go(2 * fx)) return [fx - u, b]; if (go(q)) return [-fx - Math.sin(u / k) * k, fy + Math.cos(u / k) * k]; if (go(2 * fy)) return [-a, fy - u]; if (go(q)) return [-fx - Math.cos(u / k) * k, -fy - Math.sin(u / k) * k];
    return [-fx + u, -b];
  };
  const go = new Spring(0, 34, 11.5), roll = new Spring(0, 26, 4), rock = new Spring(0, 90, 6), sq = new Spring(1, 220, 11), yaw = new Spring(0, 60, 9), swing = new Spring(0, 80, 4.5), sway = drift(1.1), all = [go, roll, rock, sq, yaw, swing];
  let seen: PieceFeel | null = null;
  return {
    root, tint, size: new THREE.Vector3(W + 0.6, 2.12, D), tall: 2.95, across: 4.4, yaw: -0.3,
    step(dt, f) {
      seen = f;
      go.to = clamp(f.job); const reach = fx + q * 0.55;
      roll.to = clamp(f.px * 1.1, -reach, reach) * f.near * (1 - hump(go.x, 0, 1)); yaw.to = clamp(f.px * 0.07, -0.16, 0.16) * f.near;
      sq.to = 1 - (f.held ? 0.08 : 0) + f.open * 0.04;
      roll.step(dt); go.step(dt);
      const s = roll.x + go.x * (lap + 0.5), [x, y] = track(s);
      rock.to = -x * 0.05 * (1 + hump(go.x, 0, 1)); swing.to = f.open * 0.2; swing.v += rock.v * dt * 14; [rock, sq, yaw, swing].forEach((v) => v.step(dt));
      body.rotation.y = yaw.x; const c = clamp(sq.x, 0.7, 1.3); body.scale.set(1 + (1 - c) * 0.6, c, 1);
      // The box tips over its own round corner under the weight of the ball.
      box.rotation.z = rock.x; box.position.set(-rock.x * R, 0, 0);
      lid.rotation.x = 0.4 - swing.x + sway(dt, f) * 0.025; orb.position.set(x, H / 2 + y, 0.08); orb.rotation.z = -s / r;
    },
    settle() { rest(all, () => { if (seen) this.step(0, seen); }); },
    busy: () => all.some((s) => s.busy),
    press(x) { sq.v -= 1.8; swing.v += 2.6; roll.v += (x > 0 ? -1 : 1) * 3.4; },
  };
};

/* ---------- Letter: the flap lifts and a card comes out ---------- */

const letter: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.6 });
  const W = 3.05, H = 1.8, cw = 2.56, ch = 1.5, TIP = H * 0.52;
  const back = mesh(tile(0, H / 2, W, H, 0.17, 0.12, 0.05, RUST, -0.27, 0), painted);
  const front = mesh(join([
    blob([[-W / 2, 0, 0.17], [W / 2, 0, 0.17], [W / 2, H - 0.02, 0.07], [0, H * 0.56, 0.26], [-W / 2, H - 0.02, 0.07]], 0.2, 0.08, INK.coral, 0).translate(0, 0, 0.03),
    blob([[-W / 2 + 0.12, 0.02, 0.1], [W / 2 - 0.12, 0.02, 0.1], [0, H * 0.6, 0.24]], 0.12, 0.05, "#ff7148", 0.01).translate(0, 0, 0.17),
  ]), painted);
  const card = mesh(join([
    tile(0, ch / 2, cw, ch, 0.13, 0.12, 0.05, INK.cream, -0.06, 0), pill(-0.62, ch - 0.27, 0.78, 0.18, 0.08, INK.coral, 0.03),
    pill(-0.03, ch - 0.55, 1.94, 0.09, 0.06, SAND, 0.03), pill(-0.03, ch - 0.75, 1.94, 0.09, 0.06, SAND, 0.03), pill(-0.4, ch - 0.95, 1.2, 0.09, 0.06, SAND, 0.03),
    tile(0.86, ch - 0.27, 0.36, 0.28, 0.06, 0.08, 0.03, INK.moss, 0.03),
  ]), painted);
  const flapShape = (c: number, z: number, color: string, d: number) => blob([[-W / 2 + c * 1.4, -c * 0.4, 0.09], [W / 2 - c * 1.4, -c * 0.4, 0.09], [0, -TIP + c, 0.3]], d, 0.045, color, 0).translate(0, 0, z);
  const flap = mesh(join([flapShape(0, 0, INK.coral, 0.12), flapShape(0.1, -0.045, INK.sun, 0.1), paint(ball(0.17, 22).scale(1, 1, 0.5).translate(0, -TIP + 0.26, 0.13), INK.cream)]), painted);
  const hinge = new THREE.Group(); hinge.add(flap);
  body.add(back, front, card, hinge);
  const go = new Spring(0, 60, 13), lid = new Spring(0, 95, 8), out = new Spring(0, 100, 8.5), tip = new Spring(0, 80, 6), yaw = new Spring(0, 70, 9), lean = new Spring(0, 80, 8), sq = new Spring(1, 230, 11), sway = drift(0.9), all = [go, lid, out, tip, yaw, lean, sq];
  let seen: PieceFeel | null = null;
  return {
    root, tint, size: new THREE.Vector3(W, 2.2, 0.8), tall: 3.56, across: 3.85, yaw: -0.34,
    step(dt, f) {
      seen = f;
      go.to = clamp(f.job); const j = go.x, n = f.near;
      lid.to = Math.max(ease(j, 0, 0.45), f.open * 0.8, n * 0.1, 0.02); out.to = Math.max(ease(j, 0.32, 1), f.open * 0.15);
      tip.to = out.x * 0.05 - out.v * 0.02 + clamp(-f.px * 0.05, -0.08, 0.08) * n * out.x; yaw.to = clamp(f.px * 0.1, -0.24, 0.24) * n; lean.to = clamp(-f.py * 0.07, -0.1, 0.1) * n - 0.03;
      sq.to = 1 - (f.held ? 0.08 : 0) - hump(j, 0.25, 0.6) * 0.04;
      all.forEach((s) => s.step(dt));
      const k = clamp(sq.x, 0.7, 1.3); body.scale.set(1 + (1 - k) * 0.5, k, 1); body.rotation.set(lean.x, yaw.x, 0);
      const up = Math.max(0, lid.x + (1 - clamp(lid.x * 4)) * (0.012 + sway(dt, f) * 0.012));
      // The fold rolls over the edge, from the front of the envelope to its back.
      hinge.rotation.x = -up * 3.4; hinge.position.set(0, H - 0.05 + Math.sin(clamp(up) * Math.PI) * 0.05, mixNum(0.25, -0.21, clamp(up * 1.15 - 0.08))); card.position.set(0, 0.13 + out.x * 0.66 + Math.abs(tip.x) * 0.7, -0.09); card.rotation.z = tip.x;
    },
    settle() { rest(all, () => { if (seen) this.step(0, seen); }); },
    busy: () => all.some((s) => s.busy),
    press() { sq.v -= 1.6; lid.v += 2.6; },
  };
};

/* ---------- Shield: it stands in front of a shy page. Something flies at it and only bounces off ---------- */

const shield: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const painted = clay({ painted: true, tint, rough: 0.56 });
  const W = 1.84, H = 2.1, w = W / 2, line = roundedPoly([[0, -H / 2, 0.24], [w * 0.98, -H * 0.2, 0.95], [w, H / 2 - 0.12, 0.17], [0, H / 2, 1.4], [-w, H / 2 - 0.12, 0.17], [-w * 0.98, -H * 0.2, 0.95]], 9, 0.16);
  const inset = (by: number): Outline => ({ p: line.p.map((q, i) => q.clone().addScaledVector(line.n[i], -by)), n: line.n });
  /** Everything on it follows its bulge. */
  const bulge = (g: THREE.BufferGeometry) => { const p = g.getAttribute("position"); for (let i = 0; i < p.count; i++) p.setZ(i, p.getZ(i) - p.getX(i) ** 2 * 0.3 - (p.getY(i) * 0.32) ** 2 * 0.5); g.computeVertexNormals(); return g; };
  const m = 0.33, c = 0.2, mark = roundedPoly([[-m, -m, 0.09], [m, -m, 0.09], [m, m - c, 0.06], [m - c, m, 0.06], [-m, m, 0.09]], 5, 0.12);
  const plate = mesh(join([
    paint(rim(inset(0.11), 0.24, 0.42, 0.105, 5), INK.cream), paint(cushion(inset(0.16), 0.24, 0.06, 0.06, 6, 3), INK.coral),
    paint(cushion(mark, 0.16, 0.06, 0.02, 4, 4, false).translate(0, 0.12, 0.2), INK.cream), paint(cushion(circle(0.15, 30), 0.12, 0.05, 0.02, 2, 4, false).translate(0, 0.12, 0.28), INK.pine),
  ].map(bulge)), painted);
  const guard = new THREE.Group(); plate.position.y = H / 2; guard.add(plate);
  // The page it looks after.
  const PW = 1.2, PH = 1.98, cut = 0.34, page = new THREE.Group();
  page.add(mesh(join([
    paint(cushion(roundedPoly([[-PW / 2, -PH / 2, 0.13], [PW / 2, -PH / 2, 0.13], [PW / 2, PH / 2 - cut, 0.06], [PW / 2 - cut, PH / 2, 0.06], [-PW / 2, PH / 2, 0.13]], 6, 0.4), 0.24, 0.085, 0, 1, 5).translate(0, PH / 2, 0), INK.moss),
    blob([[PW / 2 - cut + 0.01, PH - cut + 0.01, 0.07], [PW / 2 - 0.03, PH - cut + 0.01, 0.03], [PW / 2 - cut + 0.01, PH - 0.03, 0.03]], 0.1, 0.045, INK.leaf, 0).translate(0, 0, 0.1),
    pill(-0.14, PH - 0.24, 0.5, 0.15, 0.08, INK.cream, 0.1), pill(0.02, PH - 0.52, 0.86, 0.1, 0.07, INK.leaf, 0.1), pill(0.02, PH - 0.74, 0.86, 0.1, 0.07, INK.leaf, 0.1), pill(-0.1, PH - 0.96, 0.62, 0.1, 0.07, INK.leaf, 0.1),
  ]), painted));
  const R = 0.2, shot = mesh(join([paint(ball(R, 24), INK.deep), paint(rim(circle(R - 0.012, 32), 0.045, 0.08, 0.02, 3), INK.leaf)]).rotateY(0.7), painted);
  body.add(guard, page, shot);
  const go = new Spring(0, 40, 11.5), rock = new Spring(0, 85, 6), turn = new Spring(0, 80, 8), x = new Spring(0, 80, 9), sq = new Spring(1, 230, 10), px = new Spring(0, 70, 9), py = new Spring(0, 120, 9), low = new Spring(1, 150, 9), lean = new Spring(0, 80, 7), yaw = new Spring(0, 70, 9), pat = new Spring(1, 300, 10), sway = drift(1.1), all = [go, rock, turn, x, sq, px, py, low, lean, yaw, pat];
  const HIT = 0.46, from = [-1.42, 0.62], at = [-0.14, 0.42], to = [1.28, 0.66];
  let seen: PieceFeel | null = null, was = 0;
  return {
    root, tint, size: new THREE.Vector3(2.5, 1.95, 1.2), tall: 2.92, across: 4.1, yaw: -0.3,
    step(dt, f) {
      seen = f;
      go.to = clamp(f.job); go.step(dt); const j = clamp(go.x), n = f.near, danger = ease(j, 0.08, 0.34) * (1 - ease(j, 0.6, 0.86)), over = ease(j, 0.62, 0.95);
      // It keeps itself between the cursor and the page; the page hides on the far side.
      const side = clamp(f.px / 0.9, -1, 1) * n;
      x.to = side * 0.16 - f.open * 0.24; turn.to = side * 0.22 + f.open * 0.2; rock.to = clamp(-f.py * 0.04, -0.06, 0.06) * n - f.open * 0.06; sq.to = 1 - (f.held ? 0.07 : 0);
      px.to = (mixNum(0.62, -0.62, over) - side * 0.3) * (1 - danger * 0.9) + f.open * 0.2; low.to = 1 - danger * 0.2; py.to = 0; lean.to = (mixNum(-0.13, 0.13, over) - side * 0.06) * (1 - danger); yaw.to = clamp(f.px * 0.05, -0.12, 0.12) * n; pat.to = 1;
      if ((was < HIT && j >= HIT) || (was > HIT && j <= HIT)) { const hard = Math.min(3, Math.abs(go.v)); rock.v -= 0.75 * hard; sq.v -= 0.35 * hard; pat.v -= 3 * hard; x.v += 0.25 * hard; }
      was = j;
      all.forEach((s) => s !== go && s.step(dt));
      const k = sq.x; guard.position.set(x.x, 0, 0.2); guard.scale.set(1 + (1 - k) * 0.5, k, 1); guard.rotation.set(rock.x, turn.x, -0.035 + sway(dt, f) * 0.01 - x.v * 0.05, "YXZ");
      page.position.set(px.x, Math.abs(Math.sin(lean.x)) * PW * 0.5 + Math.max(0, py.x), -0.36); page.rotation.set(0, 0, lean.x); page.scale.set(1 + (1 - low.x) * 0.3, low.x, 1);
      // A throw, a knock and two small hops away.
      const a = clamp(j / HIT), b = clamp((j - HIT) / (1 - HIT)), hop = b < 0.55 ? 1.12 * (1 - (b / 0.55) ** 2) : b < 0.85 ? 0.22 * Math.sin(((b - 0.55) / 0.3) * Math.PI) : 0;
      if (j < HIT) shot.position.set(mixNum(from[0], at[0], a), R + 1.12 * Math.sin((a * Math.PI) / 2) , mixNum(from[1], at[1], a)); else shot.position.set(mixNum(at[0], to[0], b), R + hop, mixNum(at[1], to[1], Math.sqrt(b)));
      const p = clamp(pat.x, 0.6, 1.3); shot.scale.set(1 + (1 - p) * 0.4, 1 + (1 - p) * 0.4, p); shot.rotation.set(0, 0, -shot.position.x / R);
      body.rotation.y = yaw.x;
    },
    settle() { rest(all, () => { if (seen) this.step(0, seen); }); },
    busy: () => all.some((s) => s.busy),
    press(px) { rock.v -= 1.5; sq.v -= 1.2; x.v += px > 0 ? -0.5 : 0.5; py.v += 1.6; },
  };
};

export const pieces: Record<string, MakePiece> = { catcher, coin, key, lost, nothing, letter, shield };
