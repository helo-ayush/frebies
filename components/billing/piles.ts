/**
 * Piles of credits for the price cards. One coin is 25 credits and every pile is drawn at the same size, so a bigger
 * pass really is a bigger pile. They are clay objects like the others (components/clay) and share their one renderer.
 */
import * as THREE from "three";
import { INK, Spring, clamp, clay, cushion, join, newTint, paint, polar, rim, roundedPoly } from "@/components/clay/kit";
import { pieces } from "@/components/clay/objects/extra";
import type { MakePiece, PieceFeel } from "@/components/clay/piece";

export const COIN_CREDITS = 25;
const R = 0.62, T = 0.2;
/** Where the towers of a pile stand [x, z], the tallest first, and how the coins are shared between them. */
const SPOTS: [number, number][] = [[0, -0.1], [-1.22, 0.16], [1.24, 0.06], [0.66, 1.02], [-0.62, 1.06], [2.36, 0.5]];
const SHARE: Record<number, number[]> = { 4: [3, 1], 8: [5, 3], 11: [6, 4, 1], 18: [8, 6, 4], 24: [9, 7, 5, 3], 44: [12, 10, 9, 6, 5, 2] };

/** Any other number of coins, shared so each tower is a little lower than the one before. */
function share(count: number): number[] {
  const known = SHARE[count]; if (known) return known;
  const towers = clamp(Math.round(Math.sqrt(count) / 1.4), 1, SPOTS.length), out = Array.from({ length: towers }, () => 0);
  for (let i = 0, left = count; left > 0; i = (i + 1) % towers, left--) out[i]++;
  return out;
}

/** The credit coin of components/clay lying down: honey rims with a coral slice between them, and the mark on its faces. */
function flatCoin() {
  const circle = (r: number, count: number) => polar(() => r, count), m = 0.23, c = 0.135;
  const mark = roundedPoly([[-m, -m, 0.05], [m, -m, 0.05], [m, m - c, 0.035], [m - c, m, 0.035], [-m, m, 0.05]], 3, 0.4);
  const face = () => join([
    paint(cushion(circle(R, 44), 0.078, 0.03, 0, 1, 3).translate(0, 0, T / 2 - 0.039), INK.sun),
    paint(rim(circle(R - 0.085, 44), 0.1, 0.05, 0.022, 2).translate(0, 0, T / 2 - 0.012), INK.sun),
    paint(cushion(circle(R - 0.12, 40), 0.03, 0.01, 0, 1, 1, false).translate(0, 0, T / 2), INK.cream),
    paint(cushion(mark, 0.05, 0.018, 0, 1, 2, false).translate(0, 0, T / 2 + 0.008), INK.coral),
  ]);
  return join([face(), face().rotateX(Math.PI), paint(cushion(circle(R - 0.028, 44), 0.07, 0.02, 0, 1, 2), INK.coral)]).rotateX(-Math.PI / 2);
}

interface Coin { tower: number; level: number; x: number; z: number; turn: number; y: number; v: number; wait: number; lean: Spring; flip: Spring; axis: number }

const pile = (count: number): MakePiece => () => {
  const tint = newTint(), root = new THREE.Group(), towers = share(count), wide = towers.length;
  const mid = (Math.min(...SPOTS.slice(0, wide).map((s) => s[0])) + Math.max(...SPOTS.slice(0, wide).map((s) => s[0]))) / 2;
  const coins: Coin[] = towers.flatMap((n, tower) => Array.from({ length: n }, (_, level) => {
    const s = tower * 7.3 + level * 2.1;
    return { tower, level, x: SPOTS[tower][0] - mid + Math.sin(s * 1.7) * 0.035, z: SPOTS[tower][1] + Math.cos(s * 2.3) * 0.035, turn: Math.sin(s) * 0.5, y: 0, v: 0, wait: 0, lean: new Spring(0, 240, 11), flip: new Spring(0, 60, 11), axis: s };
  }));
  const mesh = new THREE.InstancedMesh(flatCoin(), clay({ painted: true, tint, rough: 0.5 }), coins.length);
  mesh.castShadow = mesh.receiveShadow = true; mesh.frustumCulled = false; root.add(mesh);
  const bend = towers.map(() => new Spring(0, 70, 6)), at = new THREE.Object3D(), spin = new THREE.Quaternion(), tilt = new THREE.Quaternion(), axis = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
  let asked = 0, arrived = false, waiting = false, awake = false;

  /** Every coin jumps, the lowest first and the top one furthest. */
  const riffle = (power: number) => coins.forEach((c) => { c.wait = 0.02 + c.level * 0.022 + c.tower * 0.03; c.v = Number.NaN; c.lean.v += Math.sin(c.axis) * power; });
  const jump = (c: Coin) => { c.v = 1.5 + c.level * 0.24; if (c.level === towers[c.tower] - 1) { c.flip.x -= c.flip.to; c.flip.to = Math.PI; } };

  return {
    root, tint, size: new THREE.Vector3(1.3 + (wide - 1) * 0.8, 2.3, 1.6), tall: 2.75, across: 4.9, yaw: -0.14,
    step(dt: number, f: PieceFeel) {
      if (f.calm) { arrived = true; asked = f.job; }
      // The first time it is seen, the coins are put down one by one.
      if (!arrived && !waiting && dt > 0.002) { waiting = true; arrived = true; coins.forEach((c) => { c.y = 3.4 + c.level * 0.05; c.v = 0; c.wait = 0.1 + c.tower * 0.09 + c.level * 0.055; }); }
      if (f.job > asked + 0.5 && !waiting) riffle(1.2); asked = f.job;
      awake = false;
      towers.forEach((n, i) => { const away = f.px - (SPOTS[i][0] - mid), pull = f.near * clamp(1 - Math.abs(away) / 2.2); bend[i].to = f.calm ? 0 : clamp(away, -1, 1) * pull * 0.07 * Math.min(1, n / 5); bend[i].step(dt); });
      let floor = 0, last = -1;
      coins.forEach((c, i) => {
        if (c.tower !== last) { floor = 0; last = c.tower; }
        const hidden = waiting && c.wait > 0 && c.y > 3;
        if (c.wait > 0) { c.wait -= dt; awake = true; if (c.wait <= 0 && Number.isNaN(c.v)) jump(c); }
        else {
          c.v -= 17 * dt; c.y += c.v * dt;
          if (c.y <= floor) { c.y = floor; if (c.v < -0.9) { c.lean.v += Math.min(2.2, -c.v * 0.32) * Math.sin(c.axis * 3); c.v *= -0.24; } else c.v = 0; }
        }
        if (c.y < floor) c.y = floor;
        if (c.y > floor + 0.002 || c.v) awake = true;
        floor = c.y + T;
        c.lean.step(dt); c.flip.step(dt);
        const h = c.y + T / 2, b = bend[c.tower].x;
        at.position.set(c.x + b * h * h * 0.6, h + Math.abs(Math.sin(c.flip.x)) * R * 0.5, c.z);
        spin.setFromAxisAngle(up, c.turn); axis.set(Math.cos(c.axis), 0, Math.sin(c.axis)); tilt.setFromAxisAngle(axis, c.lean.x * 0.12 + c.flip.x); at.quaternion.copy(tilt).multiply(spin);
        axis.set(0, 0, 1); tilt.setFromAxisAngle(axis, -b * h * 1.2); at.quaternion.premultiply(tilt);
        at.scale.setScalar(hidden ? 0.0001 : 1); at.updateMatrix(); mesh.setMatrixAt(i, at.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      if (!awake) waiting = false;
    },
    settle() { [...bend, ...coins.flatMap((c) => [c.lean, c.flip])].forEach((s) => s.set(s.to)); let floor = 0, last = -1; coins.forEach((c) => { if (c.tower !== last) { floor = 0; last = c.tower; } c.y = floor; c.v = 0; c.wait = 0; floor += T; }); },
    busy: () => !arrived || awake || bend.some((s) => s.busy) || coins.some((c) => c.lean.busy || c.flip.busy),
    press() { if (!waiting) { riffle(2.4); awake = true; } },
  };
};

/** Make the pile for that many credits known to the clay engine, and give its name. */
export function pileOf(credits: number): string {
  const name = `pile-${credits}`;
  pieces[name] ??= pile(Math.max(1, Math.round(credits / COIN_CREDITS)));
  return name;
}
