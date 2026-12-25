/** The picture that rides the belt: a block as big as its file, the four strips cut off it, and the document it ends up in. */
import * as THREE from "three";
import { INK, clamp, clay, cushion, faceUV, join, mixNum, paint, polar, roundedPoly, roundedRect, Spring } from "@/components/clay/kit";
import { LEAN, RAMP } from "./belt";
import { CLIP, clipShape, CUT_S, CUT_X, CUT_Z, family, FLOOR, mesh, PX, tint } from "./machines";
import { CUT, END, PICTURE, STOPS, TRAY } from "./track";

const W = PICTURE.w * PX, D = PICTURE.h * PX;
/** The first block, before anything has touched it. */
export const FULL = 1.18;
const THIN = 0.13, CAP = 0.085;
/** Paper, two pictures, and room for ours on top. */
const STACK = 0.34;

type Corners = [number, number, number, number];
interface Piece { root: THREE.Group; body: THREE.Mesh; cap: THREE.Mesh; x: number; z: number }

function makePiece(map: THREE.Texture, x: number, z: number, w: number, d: number, round: Corners, body: THREE.BufferGeometry[], colours: string[]): Piece {
  const outline = () => roundedPoly([[-w / 2, -d / 2, round[0]], [w / 2, -d / 2, round[1]], [w / 2, d / 2, round[2]], [-w / 2, d / 2, round[3]]], 6, 9);
  const edge = Math.min(0.045, w / 5, d / 5);
  const g = cushion(outline(), CAP, Math.min(edge, CAP / 2 - 0.004), 0, 1, 4); faceUV(g, W, D);
  const uv = g.getAttribute("uv"); for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) + x / W, uv.getY(i) - z / D);
  g.rotateX(-Math.PI / 2).translate(0, -CAP / 2, 0);
  const cap = mesh(g, clay({ map, tint, rough: 0.5, emit: 0.14 }));
  // The weight under the picture: five soft layers in one metre, squashed to whatever the file weighs.
  const layers = join(colours.map((c, i) => paint(cushion(outline(), 1 / colours.length, Math.min(edge, 0.05), 0, 1, 3).rotateX(-Math.PI / 2).translate(0, (i + 0.5) / colours.length, 0), c)));
  body.push(layers);
  const b = mesh(layers, clay({ painted: true, tint, rough: 0.58 }));
  const root = new THREE.Group(); root.position.set(x, 0, z); root.add(b, cap);
  return { root, body: b, cap, x, z };
}
const fit = (p: Piece, thick: number) => { p.body.scale.y = Math.max(0.02, thick - CAP * 0.72); p.cap.position.y = thick; };

const KIND: Record<string, [string, string]> = { JPG: [INK.coral, "#fff6ea"], WebP: [INK.sun, "#1b120e"], PNG: [INK.moss, "#fff6ea"], PDF: [INK.coral, "#fff6ea"] };
/** A little disc that says what kind of file this is. */
function makeSeal(word: string, wide = 1) {
  const c = document.createElement("canvas"); c.width = Math.round(256 * wide); c.height = 256; const x = c.getContext("2d")!, [back, ink] = KIND[word] ?? KIND.PNG;
  x.fillStyle = back; x.fillRect(0, 0, c.width, 256); x.fillStyle = ink; x.textAlign = "center"; x.textBaseline = "middle"; x.font = `600 ${wide > 1 ? 128 : word.length > 3 ? 76 : 92}px ${family()}`; x.fillText(word, c.width / 2, 138);
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const r = 0.3, g = wide > 1 ? cushion(roundedRect(0.42 * wide, 0.42, 0.2, 9, 9), 0.1, 0.045, 0, 1, 4) : cushion(polar(() => r, 40), 0.1, 0.045, 0, 1, 4);
  faceUV(g, wide > 1 ? 0.42 * wide : r * 2, wide > 1 ? 0.42 : r * 2); g.rotateX(-Math.PI / 2).translate(0, 0.02, 0);
  return mesh(g, clay({ map, tint, rough: 0.45, emit: 0.06 }), false);
}

export interface State {
  /** Along the belt, how thick, and what has been done to it. */
  x: number; thick: number; converted: boolean; cut: boolean; tumble: number; bound: boolean; drop: number;
  /** How hard it is being squeezed right now, 0 to 1. */
  squeeze: number;
}

export function makeParcel(maps: THREE.Texture[]) {
  const root = new THREE.Group();
  /* The block, whole. */
  const ours = new THREE.Group(); ours.matrixAutoUpdate = false; root.add(ours);
  const keep: THREE.BufferGeometry[] = [];
  const A = [INK.coral, INK.paper, INK.coral, INK.paper, INK.coral], B = [INK.sun, INK.paper, INK.sun, INK.paper, INK.sun];
  const whole = makePiece(maps[0], 0, 0, W, D, [0.17, 0.17, 0.17, 0.17], keep, A); ours.add(whole.root);
  const asJpg = keep[0].getAttribute("color"), asNext = asJpg.clone() as THREE.BufferAttribute;
  { const from = A.map((c) => new THREE.Color(c)), to = B.map((c) => new THREE.Color(c)), c = new THREE.Color(); for (let i = 0; i < asNext.count; i++) { c.fromBufferAttribute(asNext, i); const k = from.findIndex((f) => Math.abs(f.r - c.r) + Math.abs(f.g - c.g) + Math.abs(f.b - c.b) < 0.01); asNext.setXYZ(i, to[k].r, to[k].g, to[k].b); } }

  /* The same block in five pieces, once the blade has been through it. */
  const l = CUT.x * PX, r = (PICTURE.w - CUT.x - CUT.w) * PX, t = CUT.y * PX, b = (PICTURE.h - CUT.y - CUT.h) * PX, n = 0.03;
  const middle = makePiece(maps[0], CUT_X, CUT_Z, CUT_S, CUT_S, [0.05, 0.05, 0.05, 0.05], keep, B); ours.add(middle.root);
  const strips = [
    { p: makePiece(maps[0], -W / 2 + l / 2, 0, l, D, [0.17, n, n, 0.17], keep, B), to: [-2.0, 1.98, 0.08], spin: 2, axis: new THREE.Vector3(1, 0, 0.35), up: 2.6 },
    { p: makePiece(maps[0], W / 2 - r / 2, 0, r, D, [n, 0.17, 0.17, n], keep, B), to: [2.1, 1.96, -0.1], spin: -2, axis: new THREE.Vector3(1, 0.1, -0.5), up: 3.3 },
    { p: makePiece(maps[0], CUT_X, -D / 2 + t / 2, CUT_S, t, [n, n, n, n], keep, B), to: [0.12, 2.02, 0.1], spin: 3, axis: new THREE.Vector3(1, 0.2, 0.2), up: 4.2 },
    { p: makePiece(maps[0], CUT_X, D / 2 - b / 2, CUT_S, b, [n, n, n, n], keep, B), to: [0.3, 2.2, -0.05], spin: 2, axis: new THREE.Vector3(1, 0, -0.2), up: 1.8 },
  ];
  // Where each strip comes to rest: the two big ones lean on the belt, the slivers lie in front of it.
  const ends = strips.map((s, i) => ({ q: new THREE.Quaternion().setFromEuler(new THREE.Euler(i < 2 ? 1.12 : 0.04, (i < 2 ? (Math.PI / 2) * (i ? -1 : 1) : 0) + s.to[2], 0, "XYZ")), y: i < 2 ? FLOOR + (i ? 0.27 : 0.41) : FLOOR + 0.02 }));
  strips.forEach((s) => root.add(s.p.root));

  const seals = { JPG: makeSeal("JPG"), next: makeSeal("WebP") }; const sealAt = [CUT_X - CUT_S / 2 + 0.4, CUT_Z + CUT_S / 2 - 0.36] as const;
  ours.add(seals.JPG, seals.next);

  /* The document. */
  const doc = new THREE.Group(); root.add(doc);
  const pw = 2.62, pd = 3.02, cut = 0.46, flat = clay({ painted: true, tint, rough: 0.7 });
  const page = roundedPoly([[-pw / 2, -pd / 2, 0.16], [pw / 2, -pd / 2, 0.16], [pw / 2, pd / 2 - cut, 0.07], [pw / 2 - cut, pd / 2, 0.07], [-pw / 2, pd / 2, 0.16]], 6, 9);
  const flap = roundedPoly([[pw / 2 - cut + 0.02, pd / 2 - cut + 0.02, 0.08], [pw / 2 - 0.03, pd / 2 - cut + 0.02, 0.03], [pw / 2 - cut + 0.02, pd / 2 - 0.03, 0.03]], 4, 9);
  doc.add(mesh(join([paint(cushion(page, 0.1, 0.04, 0, 1, 4), INK.paper), paint(cushion(flap, 0.08, 0.034, 0, 1, 3).translate(0, 0, 0.06), INK.blush)]).rotateX(-Math.PI / 2).translate(0, 0.05, 0), flat));
  const SHEET = -0.22;
  [1, 2].forEach((i) => {
    const g = cushion(roundedRect(CUT_S, CUT_S, 0.06, 6, 9), 0.11, 0.04, 0, 1, 4); faceUV(g, CUT_S, CUT_S);
    const m = mesh(g.rotateX(-Math.PI / 2), clay({ map: maps[i], tint, rough: 0.5, emit: 0.12 })); m.position.set(i === 1 ? -0.14 : 0.17, 0.045 + i * 0.112, SHEET + (i === 1 ? 0.03 : 0.0)); m.rotation.y = i === 1 ? -0.12 : 0.1; doc.add(m);
  });
  const label = makeSeal("PDF", 2), pop = new Spring(0, 190, 10); label.position.set(-pw / 2 + 0.62, 0.12, pd / 2 - 0.32); doc.add(label);
  const clip = mesh(clipShape(), flat); clip.position.copy(CLIP); doc.add(clip);

  /* Weight. */
  const thick = new Spring(FULL, 420, 20), jelly = new Spring(0, 260, 7.5), hop = new Spring(0, 0, 0), sway = new Spring(0, 240, 9), seal = new Spring(1, 260, 13), jolt = new Spring(0, 200, 9);
  const springs = [thick, jelly, sway, seal, pop, jolt];
  const shear = new THREE.Matrix4(), put = new THREE.Matrix4(), q0 = new THREE.Quaternion(), q1 = new THREE.Quaternion(), e0 = new THREE.Euler(), v0 = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), local = new THREE.Matrix4();
  const tray = new THREE.Quaternion().setFromEuler(new THREE.Euler(LEAN, 0, 0)), roll = new THREE.Quaternion(), Z = new THREE.Vector3(0, 0, 1);
  let before = 0, speed = 0, kind = "WebP", top = 0;
  const climb = (x: number) => clamp((x - STOPS[3] - RAMP.from) / (RAMP.to - RAMP.from)) * RAMP.high;

  return {
    root,
    /** How high its top is right now. */
    top: () => top,
    name(next: string) { if (next === kind) return; kind = next; const s = makeSeal(next); ours.remove(seals.next); (seals.next.material as THREE.MeshStandardMaterial).map?.dispose(); (seals.next.material as THREE.Material).dispose(); seals.next.geometry.dispose(); seals.next = s; ours.add(s); },
    /** Something heavy has come down: on it, or next to it. */
    bump(force: number, on: boolean) { jelly.v += on ? force * 5.5 : force * 2; if (!on && hop.x <= 0.001) hop.v = force * 2.6; },
    stamped() { seal.x = 0.55; seal.v = 4; }, bitten() { pop.v += 5; }, /** It bounces in the tray. */ landed(force = 1) { jolt.v += 1.2 * force; },
    step(dt: number, s: State) {
      thick.to = s.thick; pop.to = s.bound ? 1 : 0; seal.to = s.bound ? 0 : 1;
      if (dt) { const v = clamp((s.x - before) / dt, -40, 40), turn = (v - speed) * Math.min(1, dt * 14); speed += turn; sway.v -= turn * 0.32; } before = s.x;
      springs.forEach((k) => k.step(dt));
      if (hop.x > 0 || hop.v > 0) { hop.v -= 13 * dt; hop.x += hop.v * dt; if (hop.x <= 0) { if (hop.v < -0.7) jelly.v += -hop.v * 0.9; hop.x = 0; hop.v = 0; } }
      const h = Math.max(THIN * 0.6, thick.x), soft = clamp(h / FULL), squash = clamp(jelly.x, -0.25, 0.25) * mixNum(0.35, 1, soft), bulge = 1 + s.squeeze * 0.07 + squash * 0.35;
      const high = h * (1 - squash);
      const isWhole = !s.cut; whole.root.visible = isWhole; middle.root.visible = !isWhole; strips.forEach((k) => (k.p.root.visible = !isWhole));
      keep[0].setAttribute("color", s.converted ? asNext : asJpg);
      if (isWhole) fit(whole, high); else fit(middle, high);
      seals.JPG.visible = !s.converted; seals.next.visible = s.converted && seal.x > 0.02;
      for (const k of [seals.JPG, seals.next]) { k.position.set(sealAt[0], high, sealAt[1]); k.scale.set(seal.x, s.bound ? Math.max(0.01, seal.x) : 1 + (1 - seal.x) * 0.6, seal.x); }

      /* The document waits at the last stop, then goes along with ours on top. */
      const at = STOPS[3], home = s.x >= at - 0.0005;
      const dx = home ? s.x : at;
      if (s.drop <= 0) { doc.position.set(dx, 0, 0); doc.quaternion.identity(); }
      else {
        // Over the end, nose down, then flat into the tray.
        const d = s.drop, a = clamp(d / 0.45), fall = d * d * (3 - 2 * d);
        doc.position.set(mixNum(END + 0.35, TRAY, 1 - (1 - d) ** 1.6), mixNum(0, FLOOR + 1.16, fall) + Math.sin(d * Math.PI) * 0.34, mixNum(0, 0.02, d));
        roll.setFromAxisAngle(Z, -Math.sin(clamp(a) * Math.PI * 0.5) * (1 - fall) * 0.72); doc.quaternion.identity().slerp(tray, fall).multiply(roll);
      }
      v0.set(0, 0, 1).applyQuaternion(doc.quaternion); doc.position.addScaledVector(v0, Math.abs(jolt.x) * 0.4);
      doc.updateMatrix();
      label.scale.setScalar(Math.max(0.001, pop.x)); label.visible = pop.x > 0.01; clip.visible = s.bound;

      /* Ours: sheared by its own weight when the belt starts and stops. */
      const lean = clamp(sway.x, -0.35, 0.35) * soft;
      shear.makeShear(0, 0, lean, 0, 0, 0);
      if (home) { local.makeTranslation(-CUT_X, STACK + hop.x, SHEET - CUT_Z); ours.matrix.multiplyMatrices(doc.matrix, local); }
      else {
        const u = s.x - at, half = CUT_S / 2, front = climb(s.x + half), rear = climb(s.x - half), near = clamp((u + 3.6) / 3.2), drop = clamp((u + 0.55) / 0.5);
        const y = Math.max((front + rear) / 2, 0); e0.set(0, 0, Math.atan2(front - rear, CUT_S) * (1 - drop)); q0.setFromEuler(e0);
        v0.set(s.x - CUT_X * near, mixNum(y, STACK, drop) + hop.x, (SHEET - CUT_Z) * near * near * (3 - 2 * near));
        ours.matrix.compose(v0, q0, one);
      }
      put.makeScale(bulge, 1, bulge); ours.matrix.multiply(shear).multiply(put); ours.matrixWorldNeedsUpdate = true;
      top = (home ? STACK : 0) + high + hop.x;

      if (!isWhole) strips.forEach((k, i) => {
        const o = k.p.root, d = clamp((s.tumble - i * 0.05) / 0.85), e = ends[i], y0 = 0, y1 = e.y, g = y0 + k.up - y1;
        fit(k.p, h);
        o.position.set(STOPS[2] + mixNum(k.p.x, k.to[0], d), y0 + k.up * d - g * d * d, mixNum(k.p.z, k.to[1], Math.pow(d, 0.72)));
        q1.setFromAxisAngle(v0.copy(k.axis).normalize(), k.spin * Math.PI * 2 * d); o.quaternion.identity().slerp(e.q, d * d * (3 - 2 * d)).multiply(q1);
      });
    },
    settle() { springs.forEach((k) => k.set(k.to)); hop.set(0); speed = 0; },
    busy: () => springs.some((k) => k.busy) || hop.x > 0,
  };
}
export const THINNEST = THIN;
