/** The four machines. Each stands at x = its stop, sits on the belt while it sleeps, gets up when the picture comes, and does its one job. */
import * as THREE from "three";
import { INK, ball, clamp, clay, cushion, join, mixNum, newTint, paint, polar, rim, roundedRect, slab, Spring } from "@/components/clay/kit";
import { CUT, PICTURE, STOPS } from "./track";

/** Metres to a pixel of the sample picture. */
export const PX = 1 / 500;
export const FLOOR = -1.36;

export interface Moment {
  /** 0 asleep to 1 standing, and 0 to 1 pressed down. */
  up: number; down: number;
  /** Height of whatever lies under it. */
  contact: number;
  /** Where to look, in the room's own metres. */
  eyes: THREE.Vector3;
  /** 0 to 1: how close the cursor is, and which side it is on. */
  near: number; side: number;
  time: number; calm: boolean;
}
export interface Machine {
  root: THREE.Group; x: number;
  step(dt: number, m: Moment): void;
  /** Bang it down by hand. */
  thump(): void;
  /** It has just landed: shut your eyes and take the knock. */
  feel(force: number): void;
  settle(): void; busy(): boolean;
}

export const tint = newTint();
export const mesh = (g: THREE.BufferGeometry, m: THREE.Material, shade = true) => { const o = new THREE.Mesh(g, m); o.castShadow = shade; o.receiveShadow = true; return o; };
export const family = () => getComputedStyle(document.querySelector(".ld-h2") ?? document.body).fontFamily;
export const pillar = (r: number, h: number, x: number, y: number, z: number, color: string, top = r) => { const g = new THREE.CylinderGeometry(top, r, h, 24); g.deleteAttribute("uv"); return paint(g.translate(x, y, z), color); };
export const coin = (r: number, depth: number, x: number, y: number, z: number, color: string, edge = 0.05) => paint(cushion(polar(() => r, 36), depth, Math.min(edge, depth / 2 - 0.002), 0, 1, 4).translate(x, y, z), color);

/* ---------- Eyes ---------- */

/** Two eyes that follow things, and lids that shut. */
function makeEyes(xs: number[], y: number, z: number, r: number, lid: string, wide = 0.08) {
  const root = new THREE.Group();
  const white = clay({ painted: true, tint, rough: 0.3, emit: 0.1 }), skin = clay({ painted: true, tint, rough: 0.5 });
  const eye = join([paint(ball(r, 28), INK.paper), paint(ball(r * 0.52, 20).scale(1, 1, 0.34).translate(0, 0, r * 0.87), "#1b120e"), paint(ball(r * 0.14, 10).scale(1, 1, 0.5).translate(-r * 0.17, r * 0.2, r * 1.03), "#ffffff")]);
  const cap = new THREE.SphereGeometry(r * 1.1, 28, 12, 0, Math.PI * 2, 0, Math.PI * 0.53); cap.deleteAttribute("uv");
  // The edge of the lid is a dark lash, so a shut eye is still an eye.
  const lash = new THREE.TorusGeometry(r * 1.1, r * 0.055, 6, 32); lash.deleteAttribute("uv");
  const dome = join([paint(cap, lid), paint(lash.rotateX(Math.PI / 2).translate(0, -r * 0.1, 0), "#1b120e")]);
  const all = xs.map((x) => {
    const socket = new THREE.Group(); socket.position.set(x, y, z); socket.scale.z = 0.62;
    const e = mesh(eye, white, false), l = mesh(dome, skin, false); socket.add(e, l); root.add(socket); return { socket, e, l };
  });
  const yaw = new Spring(0, 130, 15), pitch = new Spring(0, 130, 15), shut = new Spring(1, 260, 24), at = new THREE.Vector3();
  let wink = 0, next = 3 + Math.random() * 4;
  return {
    root,
    squeeze(t: number) { wink = Math.max(wink, t); },
    step(dt: number, m: Moment, asleep: number) {
      all[0].socket.getWorldPosition(at); const cx = root.parent ? at.x - xs[0] : 0;
      yaw.to = clamp((m.eyes.x - cx) / 4.2, -0.72, 0.72) * (1 - asleep); pitch.to = clamp((at.y - m.eyes.y) / 4, -0.45, 0.55) * (1 - asleep);
      wink -= dt; if (!m.calm && (next -= dt) < 0) { wink = Math.max(wink, 0.11); next = 2.5 + Math.random() * 4.5; }
      shut.to = wink > 0 ? 1 : mixNum(wide, 0.86, asleep);
      yaw.step(dt); pitch.step(dt); shut.step(dt);
      for (const { e, l } of all) { e.rotation.set(pitch.x, yaw.x, 0); l.rotation.x = mixNum(-0.62, 1.5, clamp(shut.x, -0.5, 1.05)); }
    },
    settle() { wink = 0; [yaw, pitch, shut].forEach((s) => s.set(s.to)); },
    busy: () => [yaw, pitch, shut].some((s) => s.busy),
  };
}

/* ---------- What the first three share: a head that comes down ---------- */

function headed(i: number, open: number, build: (head: THREE.Group, root: THREE.Group) => { eyes: ReturnType<typeof makeEyes>; also?(m: Moment, y: number, dt: number): void }): Machine {
  const root = new THREE.Group(), head = new THREE.Group(); root.position.x = STOPS[i]; root.add(head);
  const { eyes, also } = build(head, root);
  const knock = new Spring(0, 150, 11), fat = new Spring(0, 330, 12), lean = new Spring(0, 70, 9), nod = new Spring(0, 70, 10);
  const all = [knock, fat, lean, nod];
  let before = open, pace = 0;
  return {
    root, x: STOPS[i],
    step(dt, m) {
      const base = mixNum(mixNum(0.02, open, m.up), m.contact, m.down);
      // It dips a little towards a cursor that comes close.
      knock.to = m.near * 0.14 * m.up * (1 - m.down);
      lean.to = -m.side * 0.05 * m.near * m.up; nod.to = m.near * 0.035 * m.up;
      all.forEach((s) => s.step(dt));
      let y = base - knock.x;
      if (y < m.contact) { y = m.contact; if (knock.v > 2.5) landed(knock.v); knock.x = base - y; if (knock.v > 0) knock.v *= -0.28; }
      if (dt) pace = mixNum(pace, clamp((y - before) / dt, -9, 9), 1 - Math.exp(-dt * 18)); before = y;
      const doze = m.calm ? 0 : Math.sin(m.time * 1.3 + i) * 0.012 * (1 - m.up), tall = clamp(Math.abs(pace) * 0.013, 0, 0.09) - fat.x + doze;
      const sunk = 1 - 0.16 * (1 - m.up); head.position.y = y; head.scale.set((1 - tall * 0.42) * (1 + 0.05 * (1 - m.up)), (1 + tall) * sunk, 1 - tall * 0.42); head.rotation.set(nod.x * (1 - m.down), 0, lean.x * (1 - m.down));
      eyes.step(dt, m, clamp(1 - m.up * 1.25)); also?.(m, y, dt);
    },
    thump() { knock.v = Math.max(knock.v, 17); },
    feel(force) { fat.v += force * 1.9; eyes.squeeze(0.16 + force * 0.16); },
    settle() { knock.to = 0; all.forEach((s) => s.set(s.to)); pace = 0; eyes.settle(); },
    busy: () => all.some((s) => s.busy) || eyes.busy(),
  };
  function landed(v: number) { hit(i, clamp(v / 15, 0.2, 1)); }
}
/** Who wants to know when a machine is banged down by hand. */
let hit: (machine: number, force: number) => void = () => {};
export const onHit = (tell: typeof hit) => { hit = tell; };

/* ---------- The compressor: a heavy press on two sprung legs ---------- */

export function makePress(): Machine {
  return headed(0, 1.37, (head, root) => {
    const painted = clay({ painted: true, tint, rough: 0.5 });
    const parts = [
      paint(cushion(roundedRect(4.0, 0.36, 0.15, 7, 2), 2.9, 0.13, 0, 1, 5).translate(0, 0.18, 0), INK.cream),
      paint(cushion(roundedRect(4.36, 1.1, 0.44, 10, 1), 3.6, 0.36, 0, 2, 7).translate(0, 0.86, -0.3), INK.coral),
      ...[-0.75, -0.25, 0.25].map((z) => paint(cushion(roundedRect(2.0, 0.17, 0.08, 6, 2), 0.1, 0.045, 0, 1, 3).rotateX(-Math.PI / 2).translate(-0.35, 1.405, z - 0.35), "#e2481f")),
      // Bolts, a pressure valve on top, and a grim little mouth.
      ...[-1.72, 1.72].flatMap((x) => [coin(0.17, 0.12, x, 0.86, 1.5, INK.sun), paint(cushion(roundedRect(0.2, 0.05, 0.02, 3, 1), 0.05, 0.015).rotateZ(0.5).translate(x, 0.86, 1.565), "#b26a10")]),
      pillar(0.2, 0.26, 1.35, 1.46, -0.9, INK.cream, 0.17), paint(ball(0.1, 16).scale(2.3, 0.8, 2.3).translate(1.35, 1.59, -0.9), INK.sun),
      paint(cushion(roundedRect(0.46, 0.09, 0.043, 6, 1), 0.06, 0.028).translate(0, 0.55, 1.515), "#6e1c08"),
      ...[-1.62, 1.62].map((x) => pillar(0.19, 2.6, x, -0.5, -1.86, INK.paper)),
    ];
    head.add(mesh(join(parts), painted));
    const eyes = makeEyes([-0.46, 0.46], 0.98, 1.36, 0.31, "#d8431c", -0.1); head.add(eyes.root);
    root.add(mesh(join([-1.62, 1.62].flatMap((x) => [pillar(0.34, 1.6, x, FLOOR + 0.9, -2.12, INK.sun), paint(ball(0.13, 18).scale(2.9, 1, 2.9).translate(x, 0.34, -2.12), INK.sun)])), painted));
    // Springs, squashed between the legs and the head.
    const N = 5, ring = rim(polar(() => 0.31, 28), 0.13, 0.13, 0.062, 4).rotateX(Math.PI / 2), coil = new THREE.InstancedMesh(ring, clay({ color: INK.coral, tint, rough: 0.5 }), N * 2), o = new THREE.Object3D();
    coil.castShadow = coil.receiveShadow = true; coil.frustumCulled = false; root.add(coil);
    return { eyes, also(_m, y) {
      const room = Math.max(0.1, y - 0.42); let k = 0;
      for (const x of [-1.62, 1.62]) for (let i = 0; i < N; i++) { o.position.set(x, 0.44 + ((i + 0.5) / N) * room, -2.12); o.rotation.set(0.12 * Math.min(1, room), 0, 0); o.scale.set(1 + 0.16 * (1 - Math.min(1, room)), Math.min(1, (room / N) * 6.4), 1 + 0.16 * (1 - Math.min(1, room))); o.updateMatrix(); coil.setMatrixAt(k++, o.matrix); }
      coil.instanceMatrix.needsUpdate = true;
    } };
  });
}

/* ---------- The converter: a reel of formats, an arm to pull, and a stamp ---------- */

const FORMATS = ["JPG", "PNG", "GIF", "WebP", "TIFF", "SVG"];

export function makeReel(): Machine & { spin(ride: number, pull: number): void; aim(kind: string): void } {
  let reel!: THREE.Mesh, arm!: THREE.Group, stop = FORMATS.indexOf("WebP");
  const yank = new Spring(0, 160, 9);
  const machine = headed(1, 1.22, (head) => {
    const painted = clay({ painted: true, tint, rough: 0.5 });
    const roof = 1.31, face = new THREE.Shape(roundedRect(3.7, 1.04, 0.42, 10, 9).p), hole = new THREE.Path(roundedRect(2.0, 0.6, 0.17, 8, 9).p); face.holes.push(hole);
    head.add(mesh(join([
      paint(cushion(roundedRect(2.9, 0.24, 0.11, 6, 2), 2.0, 0.1, 0, 1, 4).translate(0, 0.12, 0), INK.coral), pillar(0.62, 0.2, 0, 0.3, 0, INK.cream),
      paint(slab(face, 0.42, 0.11, 10).translate(0, 0.88, 1.02), INK.sun),
      paint(cushion(roundedRect(3.2, 0.18, 0.08, 5, 2), 1.2, 0.05, 0, 1, 3).translate(0, roof, 0.42), INK.sun), ...[-1.42, 1.42].map((x) => paint(cushion(roundedRect(0.74, 0.96, 0.2, 6, 2), 1.1, 0.08, 0, 1, 3).translate(x, 0.88, 0.45), INK.sun)),
      // A slot on top, for no reason.
      paint(cushion(roundedRect(0.7, 0.13, 0.06, 6, 2), 0.05, 0.02, 0, 1, 3).rotateX(-Math.PI / 2).translate(0, 1.405, -0.7), "#8a5208"),
      paint(cushion(roundedRect(3.7, 1.04, 0.42, 10, 1), 2.5, 0.3, 0, 1, 6).translate(0, 0.88, -0.86), INK.sun),
      paint(rim(roundedRect(2.02, 0.62, 0.18, 8, 9), 0.1, 0.12, 0.045, 4).translate(0, 0.88, 1.24), INK.cream),
      // The line the names stop at.
      ...[-1, 1].map((s) => { const t = new THREE.Shape(); t.moveTo(s * 1.0, 0.09); t.lineTo(s * 0.84, 0); t.lineTo(s * 1.0, -0.09); t.closePath(); return paint(slab(t, 0.08, 0.02, 4).translate(0, 0.88, 1.3), INK.coral); }),
      paint(ball(0.2, 20).translate(1.84, 0.74, 0.2), INK.cream),
    ]), painted));
    const c = document.createElement("canvas"); c.width = 1200; c.height = 760; const x = c.getContext("2d")!; const font = family();
    x.fillStyle = "#fff6e6"; x.fillRect(0, 0, 1200, 760); x.textAlign = "center"; x.textBaseline = "middle";
    FORMATS.forEach((word, i) => [0, 1200].forEach((off) => { x.save(); x.translate(i * 200 + off, 380); x.rotate(Math.PI / 2); x.font = `500 172px ${font}`; x.fillStyle = "#1b120e"; x.fillText(word, 0, 8); x.fillStyle = "#e8cfa6"; x.fillRect(-380, -103, 760, 5); x.restore(); }));
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8; map.wrapS = THREE.RepeatWrapping;
    const g = new THREE.CylinderGeometry(0.4, 0.4, 2.05, 56, 1, true).rotateZ(Math.PI / 2);
    reel = mesh(g, clay({ map, tint, rough: 0.6, emit: 0.12 }), false); reel.position.set(0, 0.86, 0.82); head.add(reel);
    arm = new THREE.Group(); arm.position.set(1.93, 0.74, 0.2); arm.add(mesh(join([pillar(0.065, 0.86, 0, 0.43, 0, INK.paper), paint(ball(0.2, 22).translate(0, 0.92, 0), INK.coral)]), painted)); head.add(arm);
    const eyes = makeEyes([-1.4, 1.4], 0.96, 1.18, 0.23, "#dd9a18", -0.22); head.add(eyes.root);
    return { eyes, also(m, _y, dt) { yank.step(dt); arm.rotation.set(mixNum(-0.95, 0.35, m.up) + clamp(yank.x, -0.3, 1.2) * 1.25, 0, 0); } };
  });
  return {
    ...machine,
    // Geared to the belt: it comes to rest as the picture does.
    spin(ride, pull) { reel.rotation.x = (stop / FORMATS.length) * Math.PI * 2 + (STOPS[1] - ride) * 1.12; yank.to = pull; },
    aim(kind) { stop = Math.max(0, FORMATS.indexOf(kind)); },
    thump() { yank.v += 14; machine.thump(); },
    settle() { yank.set(yank.to); machine.settle(); },
    busy: () => yank.busy || machine.busy(),
  };
}

/* ---------- Resize and crop: a square cutter under a rolling pin of a body ---------- */

/** The middle of the square, measured from the middle of the picture. */
export const CUT_X = (CUT.x + CUT.w / 2 - PICTURE.w / 2) * PX, CUT_Z = (CUT.y + CUT.h / 2 - PICTURE.h / 2) * PX, CUT_S = CUT.w * PX;

export function makeCutter(): Machine {
  return headed(2, 1.16, (head) => {
    const painted = clay({ painted: true, tint, rough: 0.5 }), s = CUT_S + 0.1;
    head.add(mesh(join([
      paint(rim(roundedRect(s, s, 0.09, 6, 9), 0.1, 0.42, 0.04, 4).rotateX(-Math.PI / 2).translate(CUT_X, 0.21, CUT_Z), INK.paper),
      paint(rim(roundedRect(s + 0.06, s + 0.06, 0.12, 6, 9), 0.24, 0.14, 0.06, 4).rotateX(-Math.PI / 2).translate(CUT_X, 0.44, CUT_Z), INK.coral),
      paint(cushion(roundedRect(3.0, 0.92, 0.45, 12, 1), 3.2, 0.38, 0, 2, 8).translate(0, 0.94, -0.52), INK.moss),
      // A handle on each side, like a rolling pin.
      ...[-1, 1].flatMap((k) => { const g = new THREE.CylinderGeometry(0.15, 0.2, 0.52, 20); g.deleteAttribute("uv"); return [paint(g.rotateZ((-k * Math.PI) / 2).translate(k * 1.7, 0.94, 0.2), INK.cream), paint(ball(0.24, 22).translate(k * 2.0, 0.94, 0.2), INK.sun)]; }),
      ...[-0.62, 0.62].map((x) => paint(ball(0.1, 14).scale(1.5, 0.9, 0.4).translate(x, 0.76, 1.05), "#f58b6a")),
      paint(cushion(roundedRect(0.2, 0.2, 0.095, 8, 1), 0.06, 0.028).translate(0, 0.72, 1.075), INK.deep),
    ]), painted));
    const eyes = makeEyes([-0.28, 0.28], 1.03, 0.96, 0.24, "#35785a", -0.17); head.add(eyes.root);
    return { eyes };
  });
}

/* ---------- Image to PDF: a big soft mouth with a clip in it ---------- */

/** Where the clip sits on the page once it has been bitten on. */
export const CLIP = new THREE.Vector3(0, 0.3, -1.42);
export const clipShape = () => join([
  paint(cushion(roundedRect(1.36, 0.42, 0.13, 7, 1), 0.4, 0.11, 0, 1, 5), INK.pine),
  ...[-0.42, 0.42].map((x) => paint(rim(roundedRect(0.4, 0.42, 0.17, 7, 9), 0.055, 0.055, 0.026, 3).rotateX(-0.5).translate(x, 0.3, -0.02), INK.sun)),
]);

export function makeBinder(): Machine & { loaded(on: boolean): void } {
  const root = new THREE.Group(), jaw = new THREE.Group(); root.position.x = STOPS[3];
  const pivot = new THREE.Vector3(0, 0.62, -3.1); jaw.position.copy(pivot); root.add(jaw);
  const painted = clay({ painted: true, tint, rough: 0.52 }), skin = "#f4a992";
  jaw.add(mesh(join([
    paint(cushion(roundedRect(2.9, 0.86, 0.4, 10, 1), 2.25, 0.34, 0, 2, 7).translate(0, 0.2, 1.12), skin),
    paint(cushion(roundedRect(2.3, 0.2, 0.09, 6, 2), 1.7, 0.08, 0, 1, 4).translate(0, -0.24, 1.2), "#c94a28"),
    ...[-0.62, 0.62].map((x) => paint(ball(0.38, 26).translate(x, 0.8, 1.6), skin)),
    ...[-0.16, 0.16].map((x) => paint(ball(0.06, 12).scale(1, 0.7, 0.4).translate(x, 0.28, 2.245), "#9c3a20")),
  ]), painted));
  // However far the mouth opens, the eyes keep looking at you.
  const eyes = makeEyes([-0.62, 0.62], 0.05, 0.22, 0.3, "#ee9478", -0.12); eyes.root.position.set(0, 0.82, 1.62); jaw.add(eyes.root);
  root.add(mesh(join([
    paint(cushion(roundedRect(3.1, 1.1, 0.4, 8, 1), 1.4, 0.3, 0, 1, 6).translate(0, -0.42, -2.55), skin),
    ...[-1.5, 1.5].map((x) => coin(0.44, 0.34, 0, 0, 0, INK.sun, 0.12).rotateY(Math.PI / 2).translate(x, pivot.y, pivot.z + 0.05)),
    paint(cushion(roundedRect(2.4, 2.6, 0.4, 8, 1), 0.9, 0.3, 0, 1, 5).translate(0, -0.3, -3.35), "#ee9478"),
  ]), painted));
  const clip = mesh(clipShape(), painted); clip.position.copy(CLIP).sub(pivot); jaw.add(clip);
  const knock = new Spring(0, 130, 10), fat = new Spring(0, 330, 12), lean = new Spring(0, 70, 9), all = [knock, fat, lean];
  return {
    root, x: STOPS[3],
    step(dt, m) {
      const base = mixNum(0.02, 0.52, m.up) * (1 - m.down);
      knock.to = -m.near * 0.09 * m.up * (1 - m.down); lean.to = -m.side * 0.035 * m.near * m.up;
      all.forEach((s) => s.step(dt));
      let a = base - knock.x;
      if (a < 0) { a = 0; if (knock.v > 1.6) hit(3, clamp(knock.v / 8, 0.2, 1)); knock.x = base; if (knock.v > 0) knock.v *= -0.25; }
      const doze = m.calm ? 0 : Math.sin(m.time * 1.3 + 3) * 0.012 * (1 - m.up);
      jaw.rotation.set(-a - doze, 0, lean.x * (1 - m.down)); jaw.scale.set(1 + fat.x * 0.35, 1 - fat.x, 1); eyes.root.rotation.x = a * 0.95; eyes.root.position.y = 0.82 + a * 0.3;
      eyes.step(dt, m, clamp(1 - m.up * 1.25));
    },
    loaded(on) { clip.visible = on; },
    thump() { knock.v = Math.max(knock.v, 8.5); },
    feel(force) { fat.v += force * 1.7; eyes.squeeze(0.16 + force * 0.16); },
    settle() { knock.to = 0; all.forEach((s) => s.set(s.to)); eyes.settle(); },
    busy: () => all.some((s) => s.busy) || eyes.busy(),
  };
}
