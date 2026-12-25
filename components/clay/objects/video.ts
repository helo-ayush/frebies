/** The clay objects of the video tools. */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { ball, clamp, clay, cushion, INK, mixNum, newTint, paint, polar, rim, roundedRect, Spring } from "../kit";
import type { MakePiece, Piece, PieceFeel } from "../piece";

const ease = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const bone = (parent: THREE.Object3D, x = 0, y = 0, z = 0) => { const b = new THREE.Bone(); b.position.set(x, y, z); parent.add(b); return b; };

/** Many moving parts in one draw: every solid follows its own bone. */
function rig(parts: [THREE.BufferGeometry, THREE.Object3D][], material: THREE.Material) {
  const bones = [...new Set(parts.map((p) => p[1]))];
  parts.forEach(([g, on]) => {
    const n = g.getAttribute("position").count, at = new Uint16Array(n * 4), much = new Float32Array(n * 4), k = bones.indexOf(on);
    for (let i = 0; i < n; i++) { at[i * 4] = k; much[i * 4] = 1; }
    g.setAttribute("skinIndex", new THREE.BufferAttribute(at, 4)); g.setAttribute("skinWeight", new THREE.BufferAttribute(much, 4));
  });
  const m = new THREE.SkinnedMesh(mergeGeometries(parts.map((p) => p[0]))!, material), s = new THREE.Skeleton(bones as THREE.Bone[], bones.map(() => new THREE.Matrix4()));
  parts.forEach(([g]) => g.dispose());
  m.bind(s, new THREE.Matrix4()); m.castShadow = m.receiveShadow = true; m.frustumCulled = false;
  m.geometry.addEventListener("dispose", () => s.dispose());
  return m;
}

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

/** A rolled string of clay along a path of [x, y, radius], with round ends. `wide` is its thickness across the path. */
function roll(points: [number, number, number][], wide = 1, around = 14, steps = 4) {
  const line = new THREE.CatmullRomCurve3(points.map(([x, y, r]) => new THREE.Vector3(x, y, r))), p = line.getPoints((points.length - 1) * steps), last = p.length - 1, rings: [number, number, number, number, number][] = [], pos: number[] = [], idx: number[] = [];
  const way = (i: number) => { const a = p[Math.max(0, i - 1)], b = p[Math.min(last, i + 1)], l = Math.hypot(b.x - a.x, b.y - a.y) || 1; return [(b.x - a.x) / l, (b.y - a.y) / l]; };
  const cap = (i: number, s: number, k: number) => { const a = (k / 5) * (Math.PI / 2), [tx, ty] = way(i), r = p[i].z; rings.push([p[i].x + tx * s * r * Math.cos(a), p[i].y + ty * s * r * Math.cos(a), tx, ty, r * Math.sin(a)]); };
  for (let k = 0; k < 5; k++) cap(0, -1, k);
  p.forEach((c, i) => { const [tx, ty] = way(i); rings.push([c.x, c.y, tx, ty, c.z]); });
  for (let k = 4; k >= 0; k--) cap(last, 1, k);
  for (const [x, y, tx, ty, r] of rings) for (let k = 0; k < around; k++) { const a = (k / around) * Math.PI * 2, u = Math.cos(a) * r; pos.push(x - ty * u, y + tx * u, Math.sin(a) * r * wide); }
  for (let i = 0; i < rings.length - 1; i++) for (let k = 0; k < around; k++) { const k2 = (k + 1) % around, a = i * around, b = a + around; idx.push(a + k, a + k2, b + k, a + k2, b + k2, b + k); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}

/* ---------- Dubbing: a parrot in a television, saying it again in the next language ---------- */

const SAYS: [string, string, string][] = [["A", INK.paper, "#c23a14"], ["अ", INK.sun, "#5a2408"], ["あ", INK.coral, "#fff6ea"]];

const dub: MakePiece = () => {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 2.36, H = 1.74, D = 0.78, LEG = 0.26, CX = -0.46, iw = W - 0.52, ih = H - 0.52;
  const set = bone(body, CX, LEG + H / 2), bird = bone(set, -0.06, -ih / 2 + 0.02, D / 2 - 0.05), head = bone(bird, 0, 0.72, 0.1), top = bone(head, 0, 0.0, 0.29), beak = bone(head, 0, -0.1, 0.27), crest = bone(head, 0, 0.33, -0.04), wings = [-1, 1].map((s) => bone(bird, s * 0.36, 0.48, 0));
  const eyes = [-1, 1].map((s) => bone(head, s * 0.175, 0.07, 0.31));
  const dot = (r: number, x: number, y: number, z: number, sx: number, sy: number, sz: number, c: string, n = 18) => paint(ball(r, n).scale(sx, sy, sz).translate(x, y, z), c);
  const out = (g: THREE.BufferGeometry) => g.rotateY(-Math.PI / 2);
  const parts: [THREE.BufferGeometry, THREE.Object3D][] = [
    [paint(cushion(roundedRect(W - 0.06, H - 0.06, 0.4, 9, 0.5), D - 0.3, 0.2, 0.03, 2, 6).translate(0, 0, -0.19), INK.pine), set],
    [paint(rim(roundedRect(W - 0.27, H - 0.27, 0.3, 9, 0.5), 0.27, 0.44, 0.12, 5).translate(0, 0, D / 2 - 0.22), INK.pine), set],
    [paint(cushion(roundedRect(iw + 0.06, ih + 0.06, 0.18, 7, 0.5), 0.1, 0.03, 0.02, 1, 2).translate(0, 0, D / 2 - 0.25), "#fbcf72"), set],
    // Stubby legs.
    [paint(roll([[-0.62, -H / 2 + 0.06, 0.12], [-0.72, -H / 2 - 0.08, 0.11], [-0.8, -H / 2 - LEG + 0.09, 0.09]]), INK.sun), set], [paint(roll([[0.62, -H / 2 + 0.06, 0.12], [0.72, -H / 2 - 0.08, 0.11], [0.8, -H / 2 - LEG + 0.09, 0.09]]), INK.sun), set],
    // The bird.
    [dot(0.4, 0, 0.36, 0, 0.95, 1.12, 0.82, INK.coral, 22), bird], [dot(0.3, 0, 0.32, 0.13, 0.92, 1.16, 0.78, "#fbd9b4", 20), bird],
    ...[-0.2, 0.2].flatMap((x) => [-0.075, 0, 0.075].map((d) => [out(paint(roll([[0, 0.03, 0.045], [0.1, 0.03, 0.05], [0.16, -0.05, 0.042]], 1, 10, 2), INK.sun)).translate(x + d, 0, 0.08), bird] as [THREE.BufferGeometry, THREE.Object3D])),
    ...wings.flatMap((w, i) => { const s = i ? 1 : -1; return [[dot(0.3, s * 0.05, -0.17, 0, 0.42, 1.05, 0.74, INK.moss, 18), w], [dot(0.17, s * 0.09, -0.36, 0.0, 0.5, 1.05, 0.8, INK.sun, 16), w]] as [THREE.BufferGeometry, THREE.Object3D][]; }),
    [dot(0.38, 0, 0, 0, 1.02, 0.98, 0.94, INK.coral, 28), head],
    ...[-1, 1].map((s) => [dot(0.18, s * 0.175, 0.05, 0.225, 0.95, 1.08, 0.62, INK.paper, 22), head] as [THREE.BufferGeometry, THREE.Object3D]),
    ...eyes.flatMap((e) => [[dot(0.068, 0, 0, 0, 0.95, 1.2, 0.55, INK.deep, 16), e], [dot(0.02, 0.02, 0.03, 0.03, 1, 1, 1, INK.paper, 8), e]] as [THREE.BufferGeometry, THREE.Object3D][]),
    [out(paint(roll([[-0.04, -0.02, 0.13], [0.1, 0.025, 0.145], [0.235, -0.005, 0.115], [0.305, -0.1, 0.07], [0.295, -0.19, 0.03]], 1.1, 20), INK.sun)), top],
    [out(paint(roll([[-0.02, -0.02, 0.1], [0.1, -0.045, 0.11], [0.2, -0.025, 0.085], [0.27, 0.02, 0.045]], 1.15, 18), "#e59d17")), beak], [dot(0.1, 0, 0.03, 0.11, 0.98, 0.4, 1.3, "#7a2513", 18), beak], [dot(0.062, 0, 0.062, 0.13, 0.9, 0.4, 1.4, "#f58f78", 14), beak], [dot(0.13, 0, -0.07, 0.255, 0.95, 0.8, 0.5, "#7a2513", 18), head],
    [out(paint(roll([[-0.02, -0.06, 0.09], [-0.02, 0.1, 0.095], [-0.12, 0.26, 0.055]], 0.9, 14), INK.sun)), crest], [out(paint(roll([[0.08, -0.06, 0.08], [0.12, 0.07, 0.08], [0.06, 0.19, 0.045]], 0.9, 14), INK.moss)), crest],
  ];
  // Three bubbles that take turns in front.
  const shape = polar((a) => { const c = Math.abs(Math.cos(a)) / 0.58, q = Math.abs(Math.sin(a)) / 0.47; return Math.pow(Math.pow(c, 3) + Math.pow(q, 3), -1 / 3); }, 60);
  const bubbles = SAYS.map(([, c]) => { const b = bone(body); parts.push([paint(cushion(shape, 0.3, 0.13, 0.02, 2, 6), c), b], [paint(roll([[-0.22, -0.22, 0.15], [-0.42, -0.42, 0.1], [-0.6, -0.54, 0.035]], 0.8), c), b]); return { b, wob: new Spring(0, 110, 6) }; });
  parts.forEach(([g]) => g.deleteAttribute("uv"));
  body.add(rig(parts, clay({ painted: true, tint, rough: 0.54 })));

  const S = 256, cv = document.createElement("canvas"); cv.width = S * 3; cv.height = S;
  const g = cv.getContext("2d")!, family = getComputedStyle(document.body).fontFamily; g.textAlign = "center"; g.textBaseline = "alphabetic";
  SAYS.forEach(([word, , ink], i) => { g.fillStyle = ink; g.font = `600 ${i ? 176 : 208}px ${family}`; const m = g.measureText(word), y = S / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2; g.fillText(word, S * (i + 0.5) + (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2, y); });
  const map = new THREE.CanvasTexture(cv); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
  const print = clay({ map, tint, rough: 0.6 }); print.transparent = true; print.depthWrite = false;
  const words = rig(bubbles.map(({ b }, i) => { const q = new THREE.PlaneGeometry(0.8, 0.8).translate(0, 0, 0.174), uv = q.getAttribute("uv"); for (let k = 0; k < 4; k++) uv.setX(k, (uv.getX(k) + i) / 3); return [q, b]; }), print);
  words.castShadow = false; body.add(words);

  const go = new Spring(0, 62, 15), jaw = new Spring(0.2, 300, 16), nod = new Spring(0, 130, 8), lean = new Spring(0, 110, 10), flap = new Spring(0, 160, 8), lookX = new Spring(0, 120, 13), lookY = new Spring(0, 120, 13), tuft = new Spring(0, 140, 6), yaw = new Spring(0, 70, 9), tilt = new Spring(0, 90, 10), hop = new Spring(0, 220, 11);
  const all = [go, jaw, nod, lean, flap, lookX, lookY, tuft, yaw, tilt, hop, ...bubbles.map((b) => b.wob)];
  return sprung({
    root, tint, size: new THREE.Vector3(3.0, 2.5, D), tall: 3.18, across: 4.6, yaw: -0.3,
    step(dt, f) {
      go.to = clamp(f.job);
      const t = go.x, turn = t * 2, going = clamp(Math.abs(go.v) * 1.2) , mid = Math.abs(Math.sin(turn * Math.PI));
      // One squawk for every language.
      jaw.to = 0.12 + 0.6 * mid + (0.3 * Math.abs(Math.sin(t * 34))) * going + f.open * 0.55 + (f.held ? 0.7 : 0) + 0.5 * ease(t * 5 - 4);
      nod.to = Math.sin(turn * Math.PI * 2) * 0.12; lean.to = 0.1 + f.open * 0.16 + mid * 0.08;
      flap.to = f.open * 0.9 + mid * 0.5 + (f.held ? 0.8 : 0) + (f.calm ? 0 : Math.sin(f.time * 1.4) * 0.02);
      lookX.to = clamp(f.px * 0.28, -0.5, 0.5) * f.near + 0.34; lookY.to = clamp(-f.py * 0.22, -0.3, 0.3) * f.near - 0.06; tuft.to = clamp(-nod.v * 0.12 - lean.v * 0.2, -0.5, 0.5);
      yaw.to = clamp(f.px * 0.05, -0.14, 0.14) * f.near; tilt.to = clamp(-f.py * 0.04, -0.07, 0.07) * f.near - f.open * 0.05;
      bubbles.forEach((b) => (b.wob.to = clamp(f.px * 0.06, -0.1, 0.1) * f.near));
      all.forEach((s) => s.step(dt));
      bubbles.forEach(({ b, wob }, i) => {
        const a = ((i - go.x * 2) * Math.PI * 2) / 3, front = (1 + Math.cos(a)) / 2, k = mixNum(0.6, 1, front) * (1 + f.open * 0.05);
        b.position.set(1.14 + Math.sin(a) * 0.5, 1.77 + (1 - front) * 0.42 + (f.calm ? 0 : Math.sin(f.time * 1.2 + i * 2) * 0.012), 0.74 + front * 0.62);
        b.scale.setScalar(k); b.rotation.set(0, Math.sin(a) * 0.35 + 0.1, -Math.sin(a) * 0.24 + wob.x - clamp(go.v * 0.05, -0.2, 0.2));
      });
      set.rotation.set(tilt.x, yaw.x, 0); bird.rotation.set(lean.x, 0.12, nod.x * 0.4); bird.position.y = -ih / 2 + 0.02 + Math.max(0, hop.x);
      head.rotation.set(lookY.x - lean.x * 0.6 - jaw.x * 0.12, lookX.x, nod.x); beak.rotation.x = 0.04 + clamp(jaw.x, 0, 1.3) * 1.0; top.rotation.x = -clamp(jaw.x, 0, 1.3) * 0.5; crest.rotation.x = tuft.x - jaw.x * 0.16;
      wings.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * (0.12 + Math.max(-0.1, flap.x)); });
      const shut = !f.calm && f.near < 0.5 && Math.sin(f.time * 1.3) > 0.992 ? 0.15 : 1; eyes.forEach((e) => { e.scale.y = shut; });
    },
    press() { jaw.v += 9; flap.v += 7; hop.v += 1.6; tuft.v += 4; bubbles.forEach((b, i) => (b.wob.v += 1.6 + i * 0.4)); },
    release() { bubbles.forEach((b) => (b.wob.v -= 1)); },
  }, all);
};

export const pieces: Record<string, MakePiece> = { "/video/dubbing": dub };
