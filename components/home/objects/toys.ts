/** The five things in the Images section, in the same clay as the stage. */
import * as THREE from "three";
import { clamp, clay, cushion, faceUV, join, mixNum, newTint, paint, roundedPoly, roundedRect, Spring, type Tint } from "@/components/clay/kit";
import { INK } from "./things";

/** How the cards were left, so they can be built again the same. The toys read it when they are made and write to it as they are used. */
export interface Kept { face: number; shape: number; cx: number; cy: number; bound: boolean; sharp: boolean; ratio: number }
export const FRESH: Kept = { face: 0, shape: 0, cx: 4.4, cy: 3.4, bound: false, sharp: false, ratio: 1 };

export interface Feel { px: number; py: number; near: number; time: number; scroll: number; calm: boolean }
export interface Toy {
  root: THREE.Group;
  tint: Tint;
  size: THREE.Vector3;
  yaw: number;
  step(dt: number, f: Feel): void;
  settle(): void;
  busy(): boolean;
  press(x: number, y: number): void;
  drag(x: number, y: number, dx: number): void;
  release(): void;
  act(): boolean;
}

const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };
const family = () => getComputedStyle(document.querySelector(".ld-h2") ?? document.body).fontFamily;

/* ---------- Compressor: the picture as a block exactly as thick as its file is big ---------- */

export function makeBlock(texture: THREE.Texture, onSqueeze: (delta: number) => void, kept: Kept): Toy & { thick(ratio: number, kick?: boolean): void } {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 3.3, H = 2.2, D = 1.7;
  // The picture on the front, and behind it the layers that make up its weight.
  const outline = roundedRect(W, H, 0.16, 8, 0.6), layers = [INK.cream, INK.coral, INK.cream, INK.sun, INK.cream, INK.pine, INK.cream], T = D / (layers.length + 1);
  const g = cushion(outline, T, 0.05, 0, 1, 4).translate(0, 0, D / 2 - T / 2);
  faceUV(g, W * 1.025, H * 1.035);
  body.add(mesh(g, clay({ map: texture, tint, rough: 0.5, emit: 0.16 })));
  body.add(mesh(join(layers.map((c, i) => paint(cushion(outline, T, 0.07, 0, 1, 4).translate(0, 0, D / 2 - T * (i + 1.5)), c))), clay({ painted: true, tint, rough: 0.6 })));
  const z = new Spring(1, 210, 11), yaw = new Spring(0, 80, 11), tilt = new Spring(0, 90, 10), lift = new Spring(0, 50, 6), roll = new Spring(0, 80, 7);
  const all = [z, yaw, tilt, lift, roll];
  let target = kept.ratio, held = false, acc = 0, moved = 0;
  return {
    root, tint, size: new THREE.Vector3(W, H, D), yaw: -0.56,
    step(dt, f) {
      z.to = Math.max(0.045, target) * (held ? 0.93 : 1);
      yaw.to = clamp(f.px * 0.07, -0.2, 0.2) * f.near - (1 - target) * 0.1 - f.scroll * 0.16; tilt.to = clamp(-f.py * 0.06, -0.1, 0.1) * f.near - 0.03;
      // The lighter the file, the less it wants to stay on the ground.
      const light = Math.pow(1 - clamp(target), 2);
      lift.to = light * (0.12 + (f.calm ? 0 : Math.sin(f.time * 1.1) * 0.05)); roll.to = f.calm ? 0 : light * Math.sin(f.time * 0.8) * 0.02;
      all.forEach((s) => s.step(dt));
      const t = Math.max(0.03, z.x), wide = 1 + Math.max(0, z.to - z.x) * 0.12;
      body.scale.set(wide, wide, t); body.position.set(0, (H / 2) * wide + Math.max(0, lift.x), (t - 1) * D * 0.3); body.rotation.set(tilt.x, yaw.x, roll.x);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press() { held = true; moved = 0; acc = 0; z.v -= 1.5; },
    drag(_x, _y, dx) { acc += dx; moved += Math.abs(dx); while (Math.abs(acc) > 0.2) { onSqueeze(Math.sign(acc)); acc -= Math.sign(acc) * 0.2; } },
    release() { held = false; if (moved < 0.08) onSqueeze(-3); },
    act() { onSqueeze(-3); return false; },
    thick(ratio, kick) { target = kept.ratio = ratio; if (kick) { z.v -= 1.2; tilt.v += 0.5; } },
  };
}

/* ---------- Converter: a die with a format on every face ---------- */

/** Six of the formats the converter can save. */
const FORMATS = ["JPG", "PNG", "WebP", "SVG", "TIFF", "GIF"];

export function makeDie(onFace: (i: number) => void, kept: Kept): Toy {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const S = 1.62;
  // Three crossed cushions would show seams, so the cube is one ball pushed out to its walls.
  const g = new THREE.BoxGeometry(S, S, S, 14, 14, 14);
  const p = g.getAttribute("position"), v = new THREE.Vector3(), c = new THREE.Vector3(), r = 0.3, inner = S / 2 - r;
  const n = g.getAttribute("normal");
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); c.set(clamp(v.x, -inner, inner), clamp(v.y, -inner, inner), clamp(v.z, -inner, inner));
    v.sub(c).normalize(); n.setXYZ(i, v.x, v.y, v.z); v.multiplyScalar(r).add(c); p.setXYZ(i, v.x, v.y, v.z);
  }
  g.deleteAttribute("uv");
  const cube = new THREE.Group(); body.add(cube); cube.add(mesh(g, clay({ color: INK.coral, tint, rough: 0.5 })));
  const font = family();
  const turns: [number, number, number][] = [[0, 0, 1], [1, 0, 0], [0, 1, 0], [-1, 0, 0], [0, -1, 0], [0, 0, -1]];
  FORMATS.forEach((word, i) => {
    const cv = document.createElement("canvas"); cv.width = cv.height = 256; const x = cv.getContext("2d")!;
    x.textAlign = "center"; x.textBaseline = "middle"; let size = 96; do { x.font = `600 ${size}px ${font}`; size -= 4; } while (x.measureText(word).width > 190);
    x.fillStyle = "#fff6ea"; x.fillText(word, 128, 134);
    const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    const m = new THREE.MeshBasicMaterial({ map: t, transparent: true, depthWrite: false, toneMapped: false });
    const q = new THREE.Mesh(new THREE.PlaneGeometry(1.35, 1.35), m); const d = new THREE.Vector3(...turns[i]);
    q.position.copy(d).multiplyScalar(S / 2 + 0.004); q.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), d); if (i === 5) q.rotation.set(0, Math.PI, 0);
    cube.add(q);
  });
  // Rolls that bring each face round to the front, one after another.
  const to = new THREE.Quaternion(), from = new THREE.Quaternion();
  const go = new Spring(1, 70, 9.5), hop = new Spring(0, 160, 10), yaw = new Spring(0, 80, 10), tilt = new Spring(0, 80, 10), sq = new Spring(1, 260, 13);
  const all = [go, hop, yaw, tilt, sq];
  let face = kept.face, moved = 0, turn = 0, applied = 1;
  cube.quaternion.copy(cube.children[1 + face].quaternion).invert(); from.copy(cube.quaternion); to.copy(cube.quaternion);
  const show = (i: number) => {
    face = kept.face = i; from.copy(cube.quaternion);
    const f = new THREE.Quaternion(); const q = cube.children[1 + i].quaternion.clone().invert(); f.copy(q);
    to.copy(f); if (from.dot(to) < 0) to.set(-to.x, -to.y, -to.z, -to.w);
    go.x = 0; go.v = 0; go.to = 1; applied = 0; hop.v += 3.6; onFace(i);
  };
  return {
    root, tint, size: new THREE.Vector3(1.8, 1.7, 1.7), yaw: -0.5,
    step(dt, f) {
      yaw.to = clamp(f.px * 0.16, -0.32, 0.32) * f.near + turn - f.scroll * 0.3; tilt.to = clamp(-f.py * 0.14, -0.16, 0.16) * f.near;
      all.forEach((s) => s.step(dt));
      if (hop.x < 0) { if (hop.v < -0.6) sq.v -= 1.6; hop.x = 0; hop.v = Math.max(0, -hop.v * 0.25); }
      if (go.x !== applied) { cube.quaternion.slerpQuaternions(from, to, go.x); applied = go.x; }
      const k = sq.x; body.scale.set(2 - k > 1.2 ? 1.2 : 1 + (1 - k) * 0.5, k, 1 + (1 - k) * 0.5);
      body.position.y = (S / 2) * k + Math.max(0, hop.x); body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { all.forEach((s) => s.set(s.to)); hop.set(0); },
    busy: () => all.some((s) => s.busy),
    press() { moved = 0; sq.v -= 1.8; },
    drag(_x, _y, dx) { moved += Math.abs(dx); turn = clamp(turn + dx * 0.7, -1.2, 1.2); },
    release() { if (moved < 0.1 || Math.abs(turn) > 0.6) show((face + 1) % 6); turn = 0; },
    act() { show((face + 1) % 6); return false; },
  };
}

/* ---------- A picture cut into tiles, for Crop and Upscale ---------- */

function tiles(texture: THREE.Texture, cols: number, rows: number, w: number, depth: number, tint: Tint, round = 0.04, soft = 0.014) {
  const s = w / cols, count = cols * rows;
  const g = cushion(roundedRect(s * 0.995, s * 0.995, s * round, 2, 5), depth, s * soft, 0, 1, 2);
  const cell = new Float32Array(count * 2), fade = new Float32Array(count);
  for (let i = 0; i < count; i++) { cell[i * 2] = i % cols; cell[i * 2 + 1] = Math.floor(i / cols); }
  g.setAttribute("aCell", new THREE.InstancedBufferAttribute(cell, 2));
  const fadeAttr = new THREE.InstancedBufferAttribute(fade, 1); fadeAttr.setUsage(THREE.DynamicDrawUsage); g.setAttribute("aFade", fadeAttr);
  const m = clay({ tint, rough: 0.55, emit: 0.1 });
  const base = m.onBeforeCompile;
  m.onBeforeCompile = (shader, r) => {
    base.call(m, shader, r);
    shader.uniforms.uPicture = { value: texture }; shader.uniforms.uGrid = { value: new THREE.Vector3(cols, rows, s) };
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute vec2 aCell; attribute float aFade; uniform vec3 uGrid; varying vec2 vAt; varying vec2 vMid; varying float vFade; varying float vFront;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nfloat turned = normal.z < -0.2 ? -1.0 : 1.0; vec2 span = uGrid.xy; vMid = (aCell + 0.5) / span; vAt = (aCell + 0.5 + vec2(position.x * turned, position.y) / uGrid.z) / span; vFade = aFade; vFront = normal.z;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nuniform sampler2D uPicture; varying vec2 vAt; varying vec2 vMid; varying float vFade; varying float vFront;")
      .replace("diffuseColor.rgb = mix(diffuseColor.rgb, uTint, uMix);", "vec3 fine = texture2D(uPicture, vAt).rgb, rough1 = textureLod(uPicture, vMid, 6.2).rgb;\ndiffuseColor.rgb = mix(mix(rough1, fine, smoothstep(-0.1, 0.05, vFront)), uTint, vFade);");
  };
  m.customProgramCacheKey = () => "clay-tiles";
  const o = new THREE.InstancedMesh(g, m, count); o.castShadow = o.receiveShadow = true; o.frustumCulled = false;
  return { mesh: o, s, fade, fadeAttr, x: (i: number) => ((i % cols) - (cols - 1) / 2) * s, y: (i: number) => (Math.floor(i / cols) - (rows - 1) / 2) * s };
}

/* ---------- Resize and crop: the part inside the frame comes forward ---------- */

export function makeCrop(texture: THREE.Texture, whole: { w: number; h: number }, onSize: (w: number, h: number) => void, kept: Kept): Toy {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const C = 12, R = 8, W = 2.9, H = (W * R) / C;
  const t = tiles(texture, C, R, W, 0.24, tint, 0.1, 0.055); body.add(t.mesh);
  const lifts = Array.from({ length: C * R }, () => new Spring(0, 150, 10));
  const place = new THREE.Object3D();
  // Four chunky corners.
  const L = roundedPoly([[0, 0, 0.05], [0.42, 0, 0.05], [0.42, 0.13, 0.05], [0.13, 0.13, 0.03], [0.13, 0.42, 0.05], [0, 0.42, 0.05]], 5, 0.6);
  const horn = () => { const g = join([paint(rimless(L), INK.coral)]); return mesh(g, corner); };
  const corner = clay({ painted: true, tint: { color: tint.color, mix: { value: 0 } }, rough: 0.45 });
  const horns = [0, 1, 2, 3].map((q) => { const m = horn(); m.rotation.z = (q * Math.PI) / 2; body.add(m); return m; });
  const x0 = new Spring(-1, 110, 11), x1 = new Spring(1, 110, 11), y0 = new Spring(-0.5, 110, 11), y1 = new Spring(0.5, 110, 11), yaw = new Spring(0, 80, 11), tilt = new Spring(0, 80, 11);
  const all = [x0, x1, y0, y1, yaw, tilt];
  const SHAPES: [number, number][] = [[6, 4], [4, 4], [8, 4], [3, 5]];
  let { shape, cx, cy } = kept, held = false, lastSize = "";
  const aim = () => {
    const [w, h] = SHAPES[shape];
    const a = clamp(Math.round(cx - w / 2), 0, C - w), b = clamp(Math.round(cy - h / 2), 0, R - h);
    x0.to = (a - C / 2) * t.s; x1.to = (a + w - C / 2) * t.s; y0.to = (b - R / 2) * t.s; y1.to = (b + h - R / 2) * t.s;
    const key = `${w}x${h}`; if (key !== lastSize) { lastSize = key; onSize(Math.round((w / C) * whole.w), Math.round((h / R) * whole.h)); }
    kept.shape = shape; kept.cx = cx; kept.cy = cy;
  };
  aim();
  return {
    root, tint, size: new THREE.Vector3(W, H, 0.6), yaw: -0.36,
    step(dt, f) {
      if (f.near > 0.75 && !f.calm) { cx = f.px / t.s + C / 2; cy = f.py / t.s + R / 2; }
      aim();
      yaw.to = clamp(f.px * 0.05, -0.12, 0.12) * f.near - f.scroll * 0.2; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near - 0.04;
      all.forEach((s) => s.step(dt));
      lifts.forEach((s, i) => {
        const x = t.x(i), y = t.y(i), inside = x > x0.x && x < x1.x && y > y0.x && y < y1.x;
        s.to = inside ? (held ? 0.2 : 0.34) : 0; s.step(dt);
        place.position.set(x, y, s.x); place.scale.setScalar(1 + clamp(s.x) * 0.045); place.updateMatrix(); t.mesh.setMatrixAt(i, place.matrix);
        t.fade[i] = clamp(1 - s.x * 3.6) * 0.66;
      });
      t.mesh.instanceMatrix.needsUpdate = true; t.fadeAttr.needsUpdate = true;
      const o = 0.07, zz = held ? 0.36 : 0.44;
      horns[0].position.set(x0.x - o, y0.x - o, zz); horns[1].position.set(x1.x + o, y0.x - o, zz); horns[2].position.set(x1.x + o, y1.x + o, zz); horns[3].position.set(x0.x - o, y1.x + o, zz);
      body.position.y = H / 2 + 0.02; body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { all.forEach((s) => s.set(s.to)); lifts.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy) || lifts.some((s) => s.busy),
    press() { held = true; },
    drag(x, y) { cx = x / t.s + C / 2; cy = y / t.s + R / 2; },
    release() { held = false; shape = (shape + 1) % SHAPES.length; },
    act() { shape = (shape + 1) % SHAPES.length; return false; },
  };
}
/** Corners are not star shaped, so they are built as a flat shape with a bevel. */
function rimless(o: { p: THREE.Vector2[] }) {
  const g = new THREE.ExtrudeGeometry(new THREE.Shape(o.p), { depth: 0.09, bevelEnabled: true, bevelSize: 0.03, bevelThickness: 0.03, bevelOffset: -0.03, bevelSegments: 3 });
  g.translate(0, 0, -0.045); return g;
}

/* ---------- Upscaler: every block turns over to show the detail on its other side ---------- */

export function makeSharp(texture: THREE.Texture, kept: Kept): Toy {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const C = 15, R = 10, W = 3.6, H = (W * R) / C;
  const t = tiles(texture, C, R, W, 0.16, tint); body.add(t.mesh);
  const flips = Array.from({ length: C * R }, () => new Spring(Math.PI, 75, 9));
  const yaw = new Spring(0, 80, 11), tilt = new Spring(0, 80, 11), line = new Spring(-0.1, 60, 12);
  const place = new THREE.Object3D();
  let on = kept.sharp;
  return {
    root, tint, size: new THREE.Vector3(W, H, 0.5), yaw: 0.3,
    step(dt, f) {
      line.to = f.near > 0.6 && !f.calm ? f.px / W + 0.5 : on ? 1.15 : 0.42;
      yaw.to = clamp(f.px * 0.04, -0.12, 0.12) * f.near + f.scroll * 0.2; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near - 0.04;
      [yaw, tilt, line].forEach((s) => s.step(dt));
      flips.forEach((s, i) => {
        const u = (i % C) / (C - 1), wave = Math.sin(Math.floor(i / C) * 1.7) * 0.025;
        s.to = u + wave < line.x ? 0 : Math.PI; s.step(dt);
        const up = Math.abs(Math.sin(s.x));
        place.position.set(t.x(i), t.y(i), up * 0.16); place.rotation.set(0, s.x, 0); place.scale.setScalar(1.012 - up * 0.1); place.updateMatrix(); t.mesh.setMatrixAt(i, place.matrix); t.fade[i] = 0;
      });
      t.mesh.instanceMatrix.needsUpdate = true; t.fadeAttr.needsUpdate = true;
      body.position.y = H / 2 + 0.02; body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { [yaw, tilt, line, ...flips].forEach((s) => s.set(s.to)); },
    busy: () => [yaw, tilt, line].some((s) => s.busy) || flips.some((s) => s.busy),
    press() { flips.forEach((s) => (s.v += (Math.random() - 0.5) * 3)); },
    drag() {}, release() {},
    act() { on = kept.sharp = !on; return on; },
  };
}

/* ---------- Image to PDF: three pictures drop into one page ---------- */

/** Width by height of the three pictures that go into the page. */
export const LEAVES: [number, number][] = [[1.18, 0.62], [0.56, 0.66], [0.52, 0.66]];

export function makeBinder(textures: THREE.Texture[], onTurn: (on: boolean) => void, kept: Kept): Toy {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 1.62, H = 2.1, cut = 0.36;
  const painted = clay({ painted: true, tint, rough: 0.7 });
  const outline = roundedPoly([[-W / 2, -H / 2, 0.13], [W / 2, -H / 2, 0.13], [W / 2, H / 2 - cut, 0.06], [W / 2 - cut, H / 2, 0.06], [-W / 2, H / 2, 0.13]], 6, 0.6);
  const flap = roundedPoly([[W / 2 - cut + 0.015, H / 2 - cut + 0.015, 0.07], [W / 2 - 0.02, H / 2 - cut + 0.015, 0.03], [W / 2 - cut + 0.015, H / 2 - 0.02, 0.03]], 4, 0.3);
  const spots = ([[-0.02, 0.36], [-0.32, -0.45], [0.32, -0.45]] as [number, number][]).map(([x, y], i): [number, number, number, number] => [x, y, ...LEAVES[i]]);
  const page = mesh(join([paint(cushion(outline, 0.2, 0.07, 0, 5, 5), INK.paper), paint(cushion(flap, 0.08, 0.035, 0, 2, 3).translate(0, 0, 0.11), INK.coral),
    ...spots.map(([x, y, w, h]) => paint(cushion(roundedRect(w - 0.02, h - 0.02, 0.07, 5, 5), 0.03, 0.012, 0, 1, 2, false).translate(x, y, 0.094), "#ecd3b2"))]), painted);
  body.add(page);
  const away: [number, number, number, number][] = [[-1.44, 0.52, 0.02, 0.15], [-1.24, -0.42, 0.06, -0.13], [1.24, -0.2, 0.5, -0.12]];
  const cards = spots.map(([, , w, h], i) => {
    const g = cushion(roundedRect(w, h, 0.07, 6, 5), 0.13, 0.045); faceUV(g, w, h);
    const m = mesh(g, clay({ map: textures[i], tint: newTint(), rough: 0.55, emit: 0.1 })); body.add(m);
    return { m, k: new Spring(0, 85 - i * 14, 10.5), wob: new Spring(0, 60, 6) };
  });
  const yaw = new Spring(0, 80, 11), tilt = new Spring(0, 80, 11), knock = new Spring(0, 220, 11);
  const all = [yaw, tilt, knock, ...cards.flatMap((c) => [c.k, c.wob])];
  let on = kept.bound;
  const flip = () => { on = kept.bound = !on; if (on) knock.v += 1.4; onTurn(on); return on; };
  return {
    root, tint, size: new THREE.Vector3(3.6, H, 0.7), yaw: -0.3,
    step(dt, f) {
      yaw.to = clamp(f.px * 0.05, -0.14, 0.14) * f.near - f.scroll * 0.2; tilt.to = clamp(-f.py * 0.05, -0.08, 0.08) * f.near - 0.04;
      cards.forEach((c, i) => {
        c.k.to = on ? 1 : f.near * 0.22; c.wob.to = f.calm || on ? 0 : Math.sin(f.time * 0.9 + i * 2) * 0.05;
        c.k.step(dt); c.wob.step(dt);
        const k = c.k.x, [ax, ay, az, ar] = away[i], [bx, by] = spots[i], arc = Math.sin(clamp(k) * Math.PI) * 0.35;
        c.m.position.set(mixNum(ax, bx, k), mixNum(ay, by, k) + c.wob.x, mixNum(az, 0.13, clamp(k, -0.2, 1)) + arc); c.m.rotation.set(0, (1 - k) * -ar * 1.6, ar * (1 - k) + c.wob.x * 0.6);
      });
      [yaw, tilt, knock].forEach((s) => s.step(dt));
      body.position.set(0, H / 2, -Math.abs(knock.x)); body.rotation.set(tilt.x - knock.x * 0.4, yaw.x, 0);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press() { knock.v += 0.5; }, drag() {}, release() { flip(); },
    act: flip,
  };
}
