/** The belt itself: a caterpillar track on round wheels, all turned by the scroll. And the tray it ends at. */
import * as THREE from "three";
import { INK, ball, clay, cushion, join, paint, polar, rim, roundedPoly, roundedRect, slab } from "@/components/clay/kit";
import { FLOOR, mesh, tint } from "./machines";
import { END, STOPS } from "./track";

export const DEEP = 3.5;
/** Middle line of the loop, and how thick the band is. Its cleats end at y = 0. */
const R = 0.54, THICK = 0.17, TOP = -0.045, MIDDLE = TOP - THICK / 2 - R, START = -30;

export function makeBelt() {
  const root = new THREE.Group(), painted = clay({ painted: true, tint, rough: 0.62 });
  const long = END - START;
  root.add(mesh(join([
    paint(rim(roundedRect(long + R * 2, R * 2, R - 0.001, 14, 12), THICK, DEEP, 0.07, 4).translate((START + END) / 2, MIDDLE, 0), INK.pine),
    paint(cushion(roundedRect(long + 0.3, R * 2 - 0.22, 0.42, 8, 12), 0.5, 0.05, 0, 1, 2).translate((START + END) / 2, MIDDLE, 0.92), INK.deep),
  ]), painted));
  const STEP = 1.06, r = 0.4;
  const wheel = join([paint(cushion(polar(() => r, 30), 0.4, 0.12, 0, 1, 4, false), INK.sun), paint(ball(0.13, 11).scale(1, 1, 0.5).translate(0, 0, 0.19), INK.coral), ...[0, 1, 2, 3, 4].map((i) => paint(ball(0.062, 7).scale(1, 1, 0.45).translate(Math.cos((i / 5) * Math.PI * 2) * 0.25, Math.sin((i / 5) * Math.PI * 2) * 0.25, 0.185), "#b26a10"))]);
  const wheels = new THREE.InstancedMesh(wheel, painted, 22), PITCH = 0.56, ARC = Math.PI * (R + THICK / 2);
  const cleats = new THREE.InstancedMesh(cushion(roundedRect(0.17, 0.12, 0.052, 2, 1), DEEP + 0.05, 0.045, 0, 1, 2), clay({ color: "#1d7059", tint, rough: 0.6 }), 76);
  for (const m of [wheels, cleats]) { m.castShadow = m.receiveShadow = true; m.frustumCulled = false; root.add(m); }
  cleats.castShadow = wheels.castShadow = false;
  const o = new THREE.Object3D();
  return {
    root,
    /** `gone` is how far the belt has moved, `eye` what the camera is beside. */
    step(gone: number, eye: number) {
      o.scale.setScalar(1);
      const first = Math.floor((eye - 9.5 - START) / STEP);
      for (let i = 0; i < 22; i++) { const x = START + (first + i) * STEP, at = x > END - 0.5 ? END : x; o.position.set(at, MIDDLE, 1.42); o.rotation.set(0, 0, -gone / r + (at === END ? 0 : (first + i) * 0.9)); o.updateMatrix(); wheels.setMatrixAt(i, o.matrix); }
      wheels.instanceMatrix.needsUpdate = true;
      // The cleats run along the top, round the end, and back underneath.
      const wrap = ((gone % PITCH) + PITCH) % PITCH, right = Math.min(END, eye + 10.5), begin = right < END ? Math.floor((right - END) / PITCH) : 5;
      let k = 0;
      for (let i = 0; i < 38; i++) { const s = (begin - i) * PITCH + wrap; place(s); cleats.setMatrixAt(k++, o.matrix); }
      const back = Math.max(ARC, ARC + END - (eye + 10.5)), from = Math.ceil((back - wrap) / PITCH);
      for (let i = 0; i < 38; i++) { const s = (from + i) * PITCH + wrap; place(s); cleats.setMatrixAt(k++, o.matrix); }
      cleats.instanceMatrix.needsUpdate = true;
    },
  };
  function place(s: number) {
    const rr = R + THICK / 2 - 0.012;
    if (s <= 0) { o.position.set(END + s, MIDDLE + rr, 0); o.rotation.set(0, 0, 0); }
    else if (s < ARC) { const a = Math.PI / 2 - (s / ARC) * Math.PI; o.position.set(END + Math.cos(a) * rr, MIDDLE + Math.sin(a) * rr, 0); o.rotation.set(0, 0, a - Math.PI / 2); }
    else { o.position.set(END - (s - ARC), MIDDLE - rr, 0); o.rotation.set(0, 0, Math.PI); }
    o.updateMatrix();
  }
}

/** The little slope that helps the picture up onto the other two. Heights are from the belt. */
export const RAMP = { from: -2.62, to: -1.36, high: 0.4 };
export function makeRamp() {
  const w = RAMP.to - RAMP.from, s = new THREE.Shape(roundedPoly([[0, 0.02, 0.02], [w, 0.02, 0.06], [w, RAMP.high, 0.08], [w - 0.16, RAMP.high, 0.08]], 5, 9).p);
  // Ridges across the slope, to grip.
  const tilt = Math.atan2(RAMP.high - 0.02, w - 0.16), ridges = [0.3, 0.52, 0.74].map((k) => paint(cushion(roundedRect(0.085, 0.05, 0.022, 3, 1), 1.72, 0.02, 0, 1, 2).rotateZ(tilt).translate((w - 0.16) * k, 0.03 + (RAMP.high - 0.01) * k, 0), INK.cream));
  const m = mesh(join([paint(slab(s, 2.0, 0.05, 8), INK.coral), ...ridges]), clay({ painted: true, tint, rough: 0.5 })); m.position.set(STOPS[3] + RAMP.from, 0, -0.1); return m;
}

export const LEAN = 0.5;
export function makeTray() {
  const root = new THREE.Group(), W = 3.3, D = 3.7;
  const floor = paint(cushion(roundedRect(W, D, 0.34, 8, 1), 0.2, 0.08, 0, 1, 4).rotateX(-Math.PI / 2).translate(0, -0.14, 0), "#eda51f");
  const wall = paint(rim(roundedRect(W, D, 0.36, 9, 1), 0.24, 0.62, 0.11, 5).rotateX(-Math.PI / 2).translate(0, 0.08, 0), INK.sun);
  const leg = (x: number) => paint(cushion(roundedRect(0.42, 1.9, 0.16, 6, 1), 0.42, 0.14, 0, 1, 4).rotateX(-LEAN).translate(x, -1.0, -1.15), INK.coral);
  root.add(mesh(join([floor, wall, leg(-1.1), leg(1.1)]), clay({ painted: true, tint, rough: 0.5 })));
  root.rotation.x = LEAN;
  return root;
}
