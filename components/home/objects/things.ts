/** The four objects on the stage. Each one stands on y = 0, faces +z, and does its own job when pressed or dragged. */
import * as THREE from "three";
import { INK, ball, clamp, clay, cushion, faceUV, join, mixNum, newTint, paint, polar, rim, roundedPoly, roundedRect, slab, Spring, type Tint } from "@/components/clay/kit";

export { INK } from "@/components/clay/kit";

export interface Mood {
  /** Cursor in the object's own space, metres from its middle. */
  px: number; py: number;
  /** 0 to 1: how close the cursor is. */
  near: number;
  /** 0 to 1: how much this is the centre object. */
  focus: number;
  /** -1 to 1 as the panel passes up the screen. */
  scroll: number;
  /** Seconds, for slow idle movement. */
  time: number;
  calm: boolean;
}

export interface Thing {
  root: THREE.Group;
  tint: Tint;
  /** Middle of the object, and how big a target it is. */
  size: THREE.Vector3;
  step(dt: number, mood: Mood): void;
  settle(): void;
  busy(): boolean;
  /** x and y are in metres on the object's own front face. */
  press(x: number, y: number): void;
  drag(x: number, y: number, dx: number, dy: number): void;
  release(): void;
  /** The same job from a button. Returns true while it is "on". */
  act(): boolean;
  /** Back to how it was found, when another object takes the centre. */
  rest(): void;
  /** Show the visitor's own file on the object. */
  hold(content: { image?: TexImageSource & { width: number; height: number }; name?: string; levels?: number[] } | null): void;
  /** Weight of the file landing. */
  thump(): void;
  free(): void;
}

const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };

function photoTexture(image: TexImageSource & { width: number; height: number }, aspect: number) {
  const c = document.createElement("canvas"); c.width = 1024; c.height = Math.round(1024 / aspect);
  const s = Math.max(c.width / image.width, c.height / image.height);
  const w = image.width * s, h = image.height * s;
  c.getContext("2d")!.drawImage(image as CanvasImageSource, (c.width - w) / 2, (c.height - h) / 2, w, h);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

/* ================= Picture: a little theatre on bellows that you can squash flat ================= */

export function makePicture(): Thing {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const W = 2.9, H = 2.12, FRONT = 0.3, BACK = 0.16, FOLDS = 5, PLEAT = 0.17, DEEP = FOLDS * PLEAT, D = FRONT + BACK + DEEP;
  body.position.y = H / 2;
  const painted = clay({ painted: true, tint }), glow = clay({ painted: true, tint, emit: 0.3 });
  const iw = W - 0.42, ih = H - 0.42;
  // Three parts: the frame, the folds that give way, and the back.
  const front = mesh(paint(rim(roundedRect(W - 0.27, H - 0.27, 0.3, 9), 0.27, FRONT, 0.12, 6), INK.cream), painted);
  const back = mesh(paint(cushion(roundedRect(W - 0.06, H - 0.06, 0.36, 9, 0.5), BACK, 0.07, 0, 1, 4), INK.cream), painted);
  const folds = mesh(join([
    ...Array.from({ length: FOLDS }, (_, i) => paint(rim(roundedRect(W - 0.29, H - 0.29, 0.32, 7, 5), i % 2 ? 0.12 : 0.2, PLEAT * 1.04, PLEAT * 0.5, 4).translate(0, 0, (i + 0.5) * PLEAT), i % 2 ? INK.cream : INK.sun)),
    // The sky goes all the way round the inside.
    paint(rim(roundedRect(iw - 0.07, ih - 0.07, 0.19, 7), 0.06, DEEP + 0.16, 0.01, 1).translate(0, 0, DEEP / 2 + 0.08), "#f9c3a7"),
  ]), painted);
  body.add(front, back, folds);

  const scene = new THREE.Group(); body.add(scene);
  const disc = (r: number, z: number, color: string) => { const s = new THREE.Shape(); s.absarc(0, 0, r, 0, Math.PI * 2); return paint(slab(s, 0.05, 0.02, 40).translate(0, 0, z), color); };
  const sky = mesh(paint(cushion(roundedRect(iw, ih, 0.2), 0.08, 0.02), "#fbcdb4"), glow);
  const sun = mesh(join([disc(0.76, -0.1, "#fcdac3"), disc(0.55, -0.05, "#fee7cf"), paint(ball(0.36, 32).scale(1, 1, 0.62), INK.sun)]), glow);
  const hill = (pts: [number, number][], depth: number, color: string) => {
    const s = new THREE.Shape(); s.moveTo(-iw / 2, -ih / 2); s.lineTo(iw / 2, -ih / 2); s.lineTo(iw / 2, pts[pts.length - 1][1]);
    s.splineThru(pts.slice(0, -1).reverse().map(([x, y]) => new THREE.Vector2(x, y)));
    s.closePath();
    return paint(slab(s, depth, 0.075, 26), color);
  };
  const edge = iw / 2;
  const far = mesh(hill([[-edge, 0.1], [-0.78, 0.34], [-0.14, -0.04], [0.5, 0.16], [edge, 0.44]], 0.3, INK.leaf), painted);
  const roof = new THREE.Shape(); roof.moveTo(-0.17, 0); roof.lineTo(0.17, 0); roof.lineTo(0, 0.15); roof.closePath();
  const mid = mesh(join([
    hill([[-edge, -0.3], [-0.6, -0.24], [0.1, -0.12], [0.62, 0.04], [edge, -0.04]], 0.44, INK.moss),
    // Somebody lives here.
    paint(cushion(roundedRect(0.24, 0.24, 0.03, 3, 1), 0.2, 0.025).translate(0.36, 0.03, -0.01), INK.paper),
    paint(slab(roof, 0.25, 0.022, 4).translate(0.36, 0.135, -0.01), INK.coral),
    paint(cushion(roundedRect(0.066, 0.12, 0.03, 4, 1), 0.03, 0.012).translate(0.36, -0.012, 0.1), "#7c3a22"),
  ]), painted);
  const near = mesh(hill([[-edge, -0.2], [-0.85, -0.24], [-0.2, -0.52], [0.5, -0.58], [edge, -0.42]], 0.34, INK.pine), painted);
  const puff = (r: number) => mesh(join([
    paint(ball(r).translate(-r * 1.1, 0, 0), INK.paper), paint(ball(r * 1.4, 24).translate(r * 0.25, r * 0.4, 0), INK.paper), paint(ball(r * 0.95).translate(r * 1.6, 0, 0), INK.paper),
    paint(ball(r * 0.8).scale(2.4, 0.8, 0.9).translate(r * 0.2, -r * 0.35, 0), INK.paper),
  ]), glow);
  const cloud = puff(0.11), nearCloud = puff(0.165);
  sky.receiveShadow = sun.receiveShadow = cloud.receiveShadow = false;
  scene.add(sky, sun, far, mid, near, cloud); body.add(nearCloud);

  // Trees: all one draw each so they can sway. The biggest one has walked out of the frame.
  const tree = (h: number, r: number, top: string, tall = 1.16) => {
    const trunk = new THREE.CylinderGeometry(r * 0.16, r * 0.22, h, 12); trunk.deleteAttribute("uv"); trunk.translate(0, h / 2, 0);
    return mesh(join([paint(trunk, "#7c3a22"), paint(ball(r, 24).scale(1, tall, 1).translate(0, h + r * tall * 0.75, 0), top)]), painted);
  };
  /** How far forward each one stands: 0 on the sky, 1 level with the frame. */
  const trees = ([[tree(0.26, 0.15, INK.coral), 0.76, 0, 0.52], [tree(0.2, 0.1, INK.sun), 1.02, -0.06, 0.54], [tree(0.14, 0.11, INK.pine, 2), -0.36, -0.26, 0.56], [tree(0.12, 0.085, INK.pine, 2.1), -0.56, -0.29, 0.58], [tree(0.66, 0.3, INK.moss), -1.16, -H / 2, 1.19]] as [THREE.Mesh, number, number, number][])
    .map(([m, x, y, f]) => { m.position.set(x, y, 0); (f > 1 ? body : scene).add(m); return { m, x, f, s: new Spring(0, 90, 5.5) }; });

  let photo: THREE.Mesh | null = null;
  const flat = new Spring(1, 210, 11);          // how open the folds are
  const tilt = new Spring(0, 120, 11), yaw = new Spring(0, 90, 11), dawn = new Spring(0, 60, 11), show = new Spring(1, 120, 13), float = new Spring(0, 55, 6), drift = new Spring(0, 50, 7);
  const springs = [flat, tilt, yaw, dawn, show, float, drift, ...trees.map((t) => t.s)];
  let held = false, on = false, turn = 0;
  const shake = (by: number) => { trees.forEach((t, i) => (t.s.v += by * (i % 2 ? 1 : -1))); drift.v += by * 0.35; };
  return {
    root, tint, size: new THREE.Vector3(W, H, D),
    step(dt, m) {
      const thin = held || on;
      flat.to = thin ? 0.06 : 1 + m.near * m.focus * 0.06;
      // Squashed flat it turns to show its edge, and weighs so little that it leaves the floor.
      float.to = thin ? 0.05 : 0;
      yaw.to = clamp(m.px * 0.11, -0.22, 0.22) * m.focus + turn - (thin ? 0.24 : 0);
      tilt.to = clamp(-m.py * 0.09, -0.12, 0.12) * m.focus - 0.03 + (held ? 0.05 : 0);
      dawn.to = clamp(m.px / 2.4, -1, 1) * m.focus; drift.to = clamp(m.px * 0.09, -0.2, 0.2) * m.focus;
      for (const t of trees) t.s.to = clamp(-m.px * 0.06, -0.18, 0.18) * m.focus + yaw.v * 0.1 + (m.calm ? 0 : Math.sin(m.time * 0.9 + t.x * 4) * 0.025);
      springs.forEach((s) => s.step(dt));
      const q = clamp(flat.x, 0.03, 1.35), k = mixNum(0.62, 1, Math.min(1, q)), wide = 1 + (1 - q) * 0.035;
      const f = FRONT * k, b = BACK * k, d = DEEP * q, whole = f + b + d, tail = -whole / 2;
      back.scale.z = front.scale.z = k; back.position.z = tail + b / 2; front.position.z = whole / 2 - f / 2;
      folds.scale.set(wide, wide, q); folds.position.z = tail + b;
      // The folds bulge as they close.
      folds.scale.x *= 1 + (1 - clamp(q)) * 0.03; folds.scale.y *= 1 + (1 - clamp(q)) * 0.04;
      body.position.set(0, H / 2 + Math.max(0, float.x), (whole - D) * 0.22);
      body.rotation.set(tilt.x, yaw.x, 0);
      const inside = tail + b, reach = d + f, at = (n: number) => inside + 0.03 + reach * n * (n < 1 ? mixNum(0.5, 1, clamp(q)) : 1);
      const slim = mixNum(0.3, 1, clamp(q));
      sky.position.z = inside; sky.scale.z = slim;
      sun.position.set(-0.12 - dawn.x * 0.34, 0.24 - Math.abs(dawn.x) * 0.06, at(0.16)); sun.scale.z = slim;
      cloud.position.set(0.34 + drift.x * 0.6 + (m.calm ? 0 : Math.sin(m.time * 0.35) * 0.04), 0.5, at(0.24)); cloud.scale.z = slim;
      nearCloud.position.set(1.13 + drift.x * 1.5 + (m.calm ? 0 : Math.sin(m.time * 0.45 + 2) * 0.04), 0.78 + (m.calm ? 0 : Math.sin(m.time * 0.6) * 0.02), at(1) + 0.17);
      far.position.z = at(0.27); mid.position.z = at(0.5); near.position.z = at(0.745);
      far.scale.z = mid.scale.z = near.scale.z = slim;
      for (const t of trees) { t.m.position.z = t.f > 1 ? at(1) + 0.24 : at(t.f); t.m.rotation.z = t.s.x; t.m.scale.z = t.f > 1 ? 1 : mixNum(0.5, 1, clamp(q)); }
      if (photo) { photo.position.z = mixNum(inside, whole / 2 - f * 0.55, clamp(show.x, 0, 1.1)); scene.visible = false; }
      else scene.visible = true;
    },
    settle() { springs.forEach((s) => s.set(s.to)); },
    busy: () => springs.some((s) => s.busy),
    press() { held = true; flat.v -= 5; shake(1.6); },
    drag(_x, _y, dx) { turn = clamp(turn + dx * 0.28, -0.7, 0.7); },
    release() { held = false; turn = 0; on = false; shake(-1.2); },
    act() { on = !on; if (on) flat.v -= 5; shake(on ? 1.6 : -1.2); return on; },
    rest() { held = on = false; turn = 0; },
    hold(c) {
      if (photo) { body.remove(photo); (photo.material as THREE.MeshStandardMaterial).map?.dispose(); (photo.material as THREE.Material).dispose(); photo.geometry.dispose(); photo = null; }
      if (!c?.image) return;
      const g = faceUV(cushion(roundedRect(iw + 0.04, ih + 0.04, 0.2, 7, 5), 0.12, 0.05), iw, ih);
      photo = mesh(g, clay({ map: photoTexture(c.image, iw / ih), tint, rough: 0.7, emit: 0.08 }));
      show.x = 0; show.to = 1; body.add(photo);
    },
    thump() { flat.v -= 9; tilt.v -= 1.2; shake(3); },
    free() {},
  };
}

/* ================= Pages: a thick deck of paper you can fan, pull and let snap ================= */

export function makePages(): Thing {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const W = 1.62, H = 2.1, T = 0.105, N = 9, GAP = 0.112;
  const cut = 0.36;
  const outline = roundedPoly([[-W / 2, -H / 2, 0.13], [W / 2, -H / 2, 0.13], [W / 2, H / 2 - cut, 0.06], [W / 2 - cut, H / 2, 0.06], [-W / 2, H / 2, 0.13]], 4, 0.36);
  const colors = [INK.paper, INK.coral, INK.paper, INK.pine, INK.paper, INK.blush, INK.paper, INK.coral, INK.paper];
  const pill = (x: number, y: number, w: number, h: number, color: string | THREE.Color) => paint(cushion(roundedRect(w, h, Math.min(w, h) / 2 - 0.001, 3, 5), 0.06, 0.026, 0, 1, 2, false).translate(x + w / 2, y, T / 2), color);
  // The eight sheets behind are one draw: white here, dyed one by one below. The front one is drawn in full.
  const makeSheet = (i: number) => {
    const base = i === N - 1 ? INK.paper : "#ffffff", light = i === N - 1;
    const parts = [paint(cushion(outline, T, 0.045, 0.004, 4, 3), base)];
    // The turned-down corner.
    const flap = roundedPoly([[W / 2 - cut + 0.015, H / 2 - cut + 0.015, 0.07], [W / 2 - 0.02, H / 2 - cut + 0.015, 0.03], [W / 2 - cut + 0.015, H / 2 - 0.02, 0.03]], 4, 0.3);
    parts.push(paint(cushion(flap, 0.07, 0.03, 0, 1, 3, false).translate(0, 0, T / 2 + 0.012), light ? "#f3d9b8" : new THREE.Color(0.86, 0.74, 0.6)));
    const x = -W / 2 + 0.22, line = new THREE.Color(0.8, 0.62, 0.44);
    if (i === N - 1) {
      parts.push(pill(x, 0.68, 0.62, 0.17, INK.coral));
      [0.36, 0.17, -0.02].forEach((y, k) => parts.push(pill(x, y, [1.18, 1.18, 0.86][k], 0.085, "#dcbf9a") as THREE.BufferGeometry));
      parts.push(paint(cushion(roundedRect(1.18, 0.6, 0.1, 5, 0.4), 0.07, 0.03, 0, 1, 3, false).translate(0, -0.55, T / 2), INK.sun));
      parts.push(paint(ball(0.13, 18).scale(1, 1, 0.4).translate(-0.3, -0.47, T / 2 + 0.035), INK.paper));
      const mound = new THREE.Shape(); mound.moveTo(-0.47, -0.825); mound.lineTo(0.47, -0.825); mound.quadraticCurveTo(0.565, -0.825, 0.565, -0.73); mound.lineTo(0.565, -0.5); mound.splineThru([new THREE.Vector2(0.32, -0.42), new THREE.Vector2(0.02, -0.6), new THREE.Vector2(-0.26, -0.62), new THREE.Vector2(-0.565, -0.7)]); mound.quadraticCurveTo(-0.565, -0.825, -0.47, -0.825);
      parts.push(paint(slab(mound, 0.08, 0.02, 16).translate(0, 0, T / 2 + 0.03), INK.pine));
    } else [0.62, 0.42, 0.22, 0.02, -0.18, -0.38, -0.58].forEach((y, k) => parts.push(pill(x, y, k === 0 ? 0.7 : k === 6 ? 0.5 : 1.18, k === 0 ? 0.13 : 0.075, line)));
    return join(parts);
  };
  interface Sheet { m: THREE.Object3D; x: Spring; y: Spring; z: Spring; rz: Spring; bend: { value: number }; b: Spring }
  const sheets: Sheet[] = Array.from({ length: N }, (_, i) => {
    const bend = { value: 0 };
    const m = i === N - 1 ? mesh(makeSheet(i), clay({ painted: true, tint, bend, rough: 0.74 })) : new THREE.Object3D();
    if (i === N - 1) body.add(m);
    return { m, bend, x: new Spring(0, 190 - i * 5, 15), y: new Spring(0, 190 - i * 5, 15), z: new Spring(0, 190, 17), rz: new Spring(0, 150 - i * 5, 12), b: new Spring(0, 120, 7) };
  });
  // Paper lies against paper: every sheet is held a hair away from where it would go alone.
  sheets.forEach((q) => { q.b.slack = 12; });
  const backGeo = makeSheet(0), bends = new THREE.InstancedBufferAttribute(new Float32Array(N - 1), 1);
  backGeo.setAttribute("aBend", bends);
  const back = new THREE.InstancedMesh(backGeo, clay({ painted: true, tint, bendEach: true, rough: 0.74 }), N - 1);
  back.castShadow = back.receiveShadow = true; back.frustumCulled = false; body.add(back);
  for (let i = 0; i < N - 1; i++) back.setColorAt(i, new THREE.Color(colors[i]));
  // A pulled sheet slides out sideways: any higher and it would cross the tabs.
  const open = new Spring(0.34, 70, 11), yaw = new Spring(0, 80, 12), hop = new Spring(0, 200, 11), tilt = new Spring(0, 90, 11);
  const all = [open, yaw, hop, tilt, ...sheets.flatMap((s) => [s.x, s.y, s.z, s.rz, s.b])];
  let grabbed = -1, gx = 0, gy = 0, on = false, label: THREE.Mesh | null = null, coming = -1;
  const pick = (x: number, y: number) => {
    // Which sheet of the fan is under this angle, counted from the foot of the deck.
    const a = Math.atan2(x, y + 1.6), spread = open.x * 0.19 || 0.001;
    return clamp(Math.round(-a / spread + (N - 1) / 2), 0, N - 1);
  };
  return {
    root, tint, size: new THREE.Vector3(2.5, H + 0.15, 1.1),
    step(dt, m) {
      open.to = on ? 1.02 : 0.36 + m.near * m.focus * 0.16 + (m.calm ? 0 : Math.sin(m.time * 0.6) * 0.025);
      yaw.to = clamp(m.px * 0.07, -0.18, 0.18) * m.focus;
      tilt.to = clamp(-m.py * 0.05, -0.1, 0.1) * m.focus - 0.05;
      [open, yaw, hop, tilt].forEach((s) => s.step(dt));
      const foot = -H / 2;
      sheets.forEach((s, i) => {
        const u = i - (N - 1) / 2, a = -u * open.x * 0.19 * -1;
        const ang = -a;                                   // front sheets lean right
        s.rz.to = ang; s.x.to = 0; s.y.to = 0; s.z.to = u * GAP * (1 + open.x * 0.12);
        if (i === grabbed) { s.x.to = gx; s.y.to = gy; // Slides out between its neighbours first, and only then comes forward.
          s.z.to = u * GAP + 0.42 * clamp((Math.hypot(s.x.x, s.y.x) - 1.1) / 0.6); s.rz.to = ang * 0.25 - s.x.v * 0.035; }
        else if (grabbed >= 0) s.rz.to = ang * 0.82;
        // On its way home a sheet first finds its own gap in the deck, then slides into it.
        if (i === coming) { s.rz.to = ang * 0.82; if (Math.abs(s.x.x) < 0.3) coming = -1; else if (Math.abs(s.z.x - s.z.to) > 0.02 && Math.abs(s.x.x) > 1.1) { s.x.to = Math.sign(s.x.x) * 1.5; s.y.to = s.y.x; } }
        s.b.to = clamp(-s.rz.v * 0.02 - s.z.v * 0.02 + (i === grabbed ? s.y.v * 0.02 : 0), -0.22, 0.22) + ang * 0.02;
        [s.x, s.y, s.z, s.rz, s.b].forEach((q) => q.step(dt));
      });
      // Paper cannot pass through paper: each sheet pushes its neighbour along instead.
      for (let pass = 0; pass < 3; pass++) for (let i = 1; i < N; i++) {
        const a = sheets[i - 1], b = sheets[i];
        if (Math.abs(a.x.x - b.x.x) > 1.75) continue;
        if (b.b.x < a.b.x) { const mid = (a.b.x + b.b.x) / 2, v = (a.b.v + b.b.v) / 2; a.b.x = b.b.x = mid; a.b.v = b.b.v = v; }
        const gap = b.z.x - a.z.x, least = T + 0.004;
        if (gap < least) { const push = (least - gap) / 2; a.z.x -= push; b.z.x += push; }
      }
      sheets.forEach((s, i) => {
        const r = s.rz.x;
        // Turn round a point below the sheet's foot, like cards in a hand.
        const py = foot - 0.55;
        s.m.position.set(s.x.x + Math.sin(-r) * (0 - py), py + Math.cos(r) * (0 - py) + s.y.x, s.z.x);
        s.m.rotation.set(0, 0, r);
        s.bend.value = s.b.x;
        if (i < N - 1) { s.m.updateMatrix(); back.setMatrixAt(i, s.m.matrix); bends.setX(i, s.b.x); }
      });
      back.instanceMatrix.needsUpdate = bends.needsUpdate = true;
      // Rest the lowest corner on the floor however wide the fan is.
      const lean = Math.abs(sheets[0].rz.x), low = foot - 0.55 + 0.55 * Math.cos(lean) - (W / 2) * Math.sin(lean) + 0.02;
      const fit = 1 - Math.max(0, open.x - 0.35) * 0.17;
      body.scale.setScalar(fit); body.position.y = -low * fit + Math.max(0, hop.x);
      body.rotation.set(tilt.x, yaw.x, 0);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press(x, y) { grabbed = pick(x, y); coming = -1; gx = 0; gy = 0.08; sheets[grabbed].b.v += 2; },
    drag(_x, _y, dx, dy) { gx = clamp(gx + dx, -3.4, 3.4); gy = clamp(gy + dy, -0.4, 0.08); },
    release() {
      if (grabbed < 0) return;
      const i = grabbed; grabbed = -1; on = false; coming = Math.abs(sheets[i].x.x) > 0.3 ? i : -1;
      // The sheet slaps back in and the rest feel it.
      sheets.forEach((s, j) => { const d = Math.abs(j - i); if (d) { s.rz.v += (Math.sign(gx) || 1) * -2.2 / d; s.b.v += 3 / d; } });
      if (Math.hypot(gx, gy) > 0.5) hop.v += 1.1;
      open.v -= 3;
    },
    act() { on = !on; open.v += on ? 3 : -5; if (!on) hop.v += 1.2; return on; },
    rest() { if (grabbed >= 0) this.release(); on = false; },
    hold(c) {
      if (label) { sheets[N - 1].m.remove(label); (label.material as THREE.MeshStandardMaterial).map?.dispose(); (label.material as THREE.Material).dispose(); label.geometry.dispose(); label = null; }
      if (!c?.name) return;
      const cv = document.createElement("canvas"); cv.width = 640; cv.height = 460;
      const g = cv.getContext("2d")!; g.fillStyle = INK.paper; g.fillRect(0, 0, 640, 460); g.fillStyle = "#1a1512"; g.textBaseline = "top";
      const font = getComputedStyle(document.querySelector(".ld-h1") ?? document.body).fontFamily;
      g.font = `400 62px ${font}`;
      g.font = `500 66px ${font}`;
      // Break after spaces, dashes and dots; a very long word is cut where it has to be.
      let line = "", y = 40;
      for (let word of c.name.split(/(?<=[\s_\-.])/)) {
        if (line && g.measureText(line + word).width > 600) { g.fillText(line, 10, y); y += 80; line = ""; }
        while (g.measureText(word).width > 600) { let k = word.length; while (g.measureText(word.slice(0, k)).width > 600) k--; g.fillText(word.slice(0, k), 10, y); y += 80; word = word.slice(k); }
        if (y > 340) { line = ""; break; }
        line += word;
      }
      g.fillText(line, 10, y);
      const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
      label = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.934, 1, 8).translate(-0.02, 0.33, T / 2 + 0.041), clay({ map: t, tint, rough: 0.74, bend: sheets[N - 1].bend }));
      label.receiveShadow = true;
      sheets[N - 1].m.add(label);
    },
    thump() { hop.v -= 0.5; open.v += 6; sheets.forEach((s, i) => { s.b.v += (i - 4) * 0.8; s.rz.v += (i - 4) * 0.3; }); },
    free() { back.dispose(); },
  };
}

/* ================= Sound: a toy row of bars and the mallet that plays them ================= */

export const BARS = 9;
export function makeSound(strike: (bar: number, force: number) => void): Thing {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  const GAPX = 0.375, wide = 0.325, D = 0.4;
  const painted = clay({ painted: true, tint, rough: 0.5 });
  const ramp = ["#ef4a22", "#f56a37", "#f88a3f", "#f8a531", "#f8b62d", "#fac95f", "#fddc9c", "#fbcdb8", "#f6a58e"];
  const rest = [0.82, 1.22, 1.62, 1.34, 1.86, 1.5, 1.7, 1.16, 0.88];
  const L = BARS * GAPX + 0.34;
  const foot = mesh(join([
    paint(cushion(roundedRect(L, 0.36, 0.175, 9, 0.6), 0.86, 0.14, 0, 3, 6), INK.cream),
    paint(cushion(roundedRect(L - 0.3, 0.1, 0.048, 5, 0.6), 0.9, 0.04, 0, 1, 4), INK.sun),
  ]), painted);
  foot.position.y = 0.18;
  body.add(foot);
  // A cap, a shaft and a peg, one draw for each kind. Only the shaft stretches, so the round tops stay round.
  const barClay = clay({ tint, rough: 0.46 });
  const many = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.InstancedMesh(g, m, BARS); o.castShadow = o.receiveShadow = true; o.frustumCulled = false; body.add(o); return o; };
  const caps = many(cushion(roundedRect(wide, 0.7, wide / 2 - 0.002, 8, 5), D, 0.135, 0, 1, 6).translate(0, -0.35, 0), barClay);
  const shafts = many(cushion(roundedRect(wide, 2, wide / 2 - 0.002, 4, 5), D, 0.135, 0, 1, 6), barClay);
  const pegs = many(ball(0.058, 12), clay({ color: INK.cream, tint, rough: 0.5 }));
  ramp.forEach((c, i) => { caps.setColorAt(i, new THREE.Color(c)); shafts.setColorAt(i, new THREE.Color(c)); });
  const place = new THREE.Object3D();
  // The mallet: its round head is where the cursor is.
  const stick = new THREE.CylinderGeometry(0.036, 0.05, 1.35, 12); stick.deleteAttribute("uv"); stick.translate(0, -0.72, 0);
  const mallet = mesh(join([paint(ball(0.19, 28), INK.paper), paint(stick, "#c98a54"), paint(ball(0.05, 12).translate(0, -1.4, 0), "#c98a54")]), painted);
  body.add(mallet);
  const bars = ramp.map((_, i) => ({ dip: new Spring(0, 260, 8), lean: new Spring(0, 160, 9), size: new Spring(rest[i], 70, 9) }));
  bars.forEach((b) => { b.dip.slack = 20; });
  const yaw = new Spring(0, 80, 12), tilt = new Spring(0, 90, 11), hop = new Spring(0, 200, 11);
  const mx = new Spring(1.5, 150, 17), my = new Spring(1.9, 150, 17), mz = new Spring(0.9, 320, 17), swing = new Spring(0, 120, 9);
  const all = [yaw, tilt, hop, mx, my, mz, swing, ...bars.flatMap((b) => [b.dip, b.lean, b.size])];
  const levels = [...rest];
  let last = -1, down = false, run = -1, clock = 0, lastPx = 0;
  const xOf = (i: number) => (i - (BARS - 1) / 2) * GAPX, at = (x: number) => Math.round(x / GAPX + (BARS - 1) / 2);
  const hit = (i: number, force: number, ring: boolean) => {
    if (i < 0 || i >= BARS) return;
    bars[i].dip.v -= 5.5 * force; mz.v -= 5 * force; swing.v += 1.6 * force;
    if (ring) strike(i, force);
  };
  return {
    root, tint, size: new THREE.Vector3(L, 2.4, 0.9),
    step(dt, m) {
      yaw.to = clamp(m.px * 0.05, -0.14, 0.14) * m.focus; tilt.to = clamp(-m.py * 0.04, -0.08, 0.08) * m.focus;
      const live = m.focus > 0.6 && m.near > 0.2 && Math.abs(m.px) < L / 2;
      const i = live ? at(m.px) : -1;
      if (i !== last) { if (i >= 0 && last >= 0 && !down) { const n = Math.min(4, Math.abs(i - last)); for (let k = 0; k < n; k++) hit(i - Math.sign(i - last) * k, 0.5, false); } last = i; }
      const vx = clamp((m.px - lastPx) / Math.max(dt, 0.004), -8, 8); lastPx = m.px;
      if (run >= 0) { clock += dt; while (run >= 0 && clock > 0.095) { clock -= 0.095; hit(run, 0.95, true); run = run + 1 >= BARS ? -1 : run + 1; } }
      yaw.step(dt); tilt.step(dt); hop.step(dt);
      bars.forEach((b, j) => {
        // Neighbours pull on each other, so a touch travels along the row.
        const l = bars[j - 1]?.dip.x ?? b.dip.x * 0.6, r = bars[j + 1]?.dip.x ?? b.dip.x * 0.6;
        b.dip.v += (l + r - 2 * b.dip.x) * 80 * dt;
        const d = live ? m.px - xOf(j) : 9;
        b.dip.to = live ? -0.2 * Math.exp(-(d * d) / 0.1) * (down ? 1.6 : 1) : m.calm ? 0 : Math.sin(m.time * 1.1 - j * 0.55) * 0.03;
        b.lean.to = live ? clamp(vx * 0.02, -0.1, 0.1) * Math.exp(-(d * d) / 0.5) : 0;
        b.size.to = levels[j] * (1 + m.scroll * 0.12 * Math.sin(j * 1.3));
        b.dip.step(dt); b.lean.step(dt); b.size.step(dt);
        // Struck from the front, a bar rocks back on its foot and sinks a little.
        const top = 0.36 + b.size.x + clamp(b.dip.x * 0.55, -0.45, 0.3), back = clamp(b.dip.x * 0.34, -0.26, 0.16);
        const x = xOf(j), foot = 0.24, len = top - 0.18 - foot;
        place.rotation.set(back, 0, -b.lean.x);
        const sx = Math.sin(b.lean.x), cx = Math.cos(b.lean.x), sy = Math.sin(back), cy = Math.cos(back);
        const up = (d: number, o: THREE.InstancedMesh, z = 0) => { place.position.set(x + sx * d, foot + cx * (d * cy - z * sy), d * sy + z * cy); place.updateMatrix(); o.setMatrixAt(j, place.matrix); };
        up(top - foot, caps);
        up(top - foot - 0.2, pegs, D / 2 + 0.008);
        place.scale.set(1, Math.max(0.02, len / 2), 1); up(len / 2, shafts); place.scale.set(1, 1, 1);
      });
      caps.instanceMatrix.needsUpdate = shafts.instanceMatrix.needsUpdate = pegs.instanceMatrix.needsUpdate = true;
      // It hangs beside the last bar until the cursor picks it up, or the button makes it run.
      const j = run >= 0 ? run : i, tall = j >= 0 ? 0.36 + levels[j] - 0.3 : 0;
      mx.to = run >= 0 ? xOf(run) : live ? m.px : 1.42; my.to = run >= 0 ? tall : live ? clamp(m.py + 1.2, 0.55, tall) : 1.72 + (m.calm ? 0 : Math.sin(m.time * 0.9) * 0.04);
      mz.to = run >= 0 || live ? (down ? 0.44 : 0.62) : 0.78; swing.to = clamp(mx.v * -0.05, -0.4, 0.4);
      [mx, my, mz, swing].forEach((s) => s.step(dt));
      const show = clamp(m.focus * 1.8 - 0.8);
      mallet.visible = show > 0.02; mallet.scale.setScalar(Math.max(0.01, show));
      mallet.position.set(mx.x, my.x, Math.max(0.4, mz.x)); mallet.rotation.set(-0.62 + swing.x * 0.35, 0, 0.6 + swing.x * 0.5);
      body.rotation.set(tilt.x, yaw.x, 0); body.position.y = Math.max(0, hop.x);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => run >= 0 || all.some((s) => s.busy),
    press(x) { down = true; hit(at(x), 1.3, true); last = at(x); },
    drag(x) { const i = at(x); if (i !== last) { const n = Math.min(5, Math.abs(i - last)); for (let k = n - 1; k >= 0; k--) hit(i - Math.sign(i - last) * k, 1, k === 0); last = i; } },
    release() { down = false; },
    act() { run = 0; clock = 0; return false; },
    rest() { run = -1; down = false; },
    hold(c) { for (let i = 0; i < BARS; i++) levels[i] = c?.levels ? 0.35 + c.levels[i] * 1.5 : rest[i]; bars.forEach((b) => (b.size.v += 1)); },
    thump() { bars.forEach((b, i) => (b.dip.v -= 7 * Math.exp(-Math.abs(i - 4) * 0.25))); },
    free() { caps.dispose(); shafts.dispose(); pegs.dispose(); },
  };
}

/* ================= Film: a chunky screen whose bubble turns to the next language ================= */

export const WORDS: [string, string, string][] = [["Hello", "en", "English"], ["नमस्ते", "hi", "Hindi"], ["Hola", "es", "Spanish"], ["こんにちは", "ja", "Japanese"], ["வணக்கம்", "ta", "Tamil"], ["مرحبا", "ar", "Arabic"], ["안녕하세요", "ko", "Korean"]];

export function makeFilm(spoke: (index: number) => void, start = 0): Thing {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(), head = new THREE.Group();
  root.add(body); body.add(head);
  const W = 2.5, H = 1.72, D = 0.82;
  const painted = clay({ painted: true, tint, rough: 0.55 });
  const plate = new THREE.LatheGeometry([[0, 0], [0.62, 0], [0.7, 0.02], [0.735, 0.07], [0.72, 0.12], [0.66, 0.155], [0.4, 0.17], [0, 0.175]].map(([x, y]) => new THREE.Vector2(x, y)), 56); plate.deleteAttribute("uv"); plate.scale(1, 1, 0.72);
  const stand = mesh(join([paint(plate, INK.coral), paint(cushion(roundedRect(0.44, 0.5, 0.12, 6, 0.4), 0.34, 0.1, 0, 2, 4).translate(0, 0.32, -0.02), INK.coral)]), painted);
  body.add(stand);
  head.position.y = 0.44 + H / 2;
  const iw = W - 0.46, ih = H - 0.46;
  const shell = mesh(join([
    paint(cushion(roundedRect(W - 0.08, H - 0.08, 0.36, 9, 0.5), D - 0.2, 0.2, 0.05, 3, 6).translate(0, 0, -0.12), INK.pine),
    paint(rim(roundedRect(W - 0.25, H - 0.25, 0.27, 9, 0.5), 0.25, 0.46, 0.11, 5).translate(0, 0, D / 2 - 0.23), INK.pine),
  ]), painted);
  const glass = mesh(paint(cushion(roundedRect(iw + 0.06, ih + 0.06, 0.16, 7, 0.5), 0.12, 0.03, 0.03), INK.sun), painted);
  glass.position.z = D / 2 - 0.2;
  head.add(shell, glass);
  const halo = new THREE.Shape(); halo.absarc(0, 0, 0.62, 0, Math.PI * 2);
  const ring = mesh(paint(slab(halo, 0.05, 0.02, 40), "#fbcf72"), painted); ring.position.set(0, 0.06, D / 2 - 0.135); ring.castShadow = false; head.add(ring);
  // Somebody talking, leaning a little way out of the screen.
  const person = new THREE.Group(); person.position.set(0, 0, D / 2 - 0.02); head.add(person);
  const low = -ih / 2 - 0.05, sh = new THREE.Shape(); sh.moveTo(-0.62, low); sh.lineTo(0.62, low); sh.bezierCurveTo(0.62, -0.3, 0.42, -0.26, 0.14, -0.23); sh.lineTo(-0.14, -0.23); sh.bezierCurveTo(-0.42, -0.26, -0.62, -0.3, -0.62, low);
  const neck = new THREE.CylinderGeometry(0.11, 0.13, 0.24, 20); neck.deleteAttribute("uv");
  const chest = mesh(join([paint(slab(sh, 0.3, 0.11, 26), INK.coral), paint(neck.translate(0, -0.2, 0.02), "#f3cfae"), paint(rim({ p: Array.from({ length: 28 }, (_, i) => new THREE.Vector2(Math.cos((i / 28) * 6.2832) * 0.14, Math.sin((i / 28) * 6.2832) * 0.14)), n: Array.from({ length: 28 }, (_, i) => new THREE.Vector2(Math.cos((i / 28) * 6.2832), Math.sin((i / 28) * 6.2832))) }, 0.09, 0.09, 0.044, 3).rotateX(-Math.PI / 2 + 0.25).translate(0, -0.225, 0.03), INK.paper)]), painted);
  const skin = "#fbdcbc", hairInk = "#6b2413";
  const face = new THREE.Group(); face.position.set(0, 0.14, 0.12);
  const skull = mesh(join([
    paint(ball(0.33, 34).scale(0.97, 1.05, 0.86), skin),
    paint(ball(0.07, 16).scale(0.6, 1, 0.8).translate(-0.325, -0.02, 0), skin), paint(ball(0.07, 16).scale(0.6, 1, 0.8).translate(0.325, -0.02, 0), skin),
    paint(ball(0.046, 14).scale(1, 0.9, 0.9).translate(0, -0.012, 0.29), "#f4c09a"),
    paint(ball(0.06, 14).scale(1, 0.72, 0.3).translate(-0.2, -0.085, 0.206), "#f5ab8d"), paint(ball(0.06, 14).scale(1, 0.72, 0.3).translate(0.2, -0.085, 0.206), "#f5ab8d"),
    // Hair in big soft lumps.
    paint(ball(0.345, 30).scale(1.02, 0.98, 0.9).translate(0, 0.075, -0.075), hairInk),
    paint(ball(0.17, 22).scale(1.15, 0.74, 0.8).translate(-0.14, 0.275, 0.13), hairInk), paint(ball(0.16, 22).scale(1.1, 0.74, 0.8).translate(0.1, 0.3, 0.12), hairInk), paint(ball(0.11, 18).translate(0.255, 0.215, 0.09), hairInk),
    paint(ball(0.1, 18).translate(0.02, 0.41, -0.02), hairInk),
  ]), painted);
  const grin = new THREE.Shape(); grin.moveTo(-0.1, 0.03); grin.bezierCurveTo(-0.1, -0.13, 0.1, -0.13, 0.1, 0.03); grin.bezierCurveTo(0.05, 0.014, -0.05, 0.014, -0.1, 0.03);
  const mouth = mesh(paint(slab(grin, 0.05, 0.014, 14), "#7a2513"), painted); mouth.castShadow = false;
  const eyes = mesh(join([-0.115, 0.115].flatMap((x) => [paint(ball(0.036, 14).scale(1, 1.3, 0.6).translate(x, 0, 0), "#3a1a12"), paint(ball(0.011, 8).translate(x + 0.012, 0.018, 0.02), "#fffaf1")])), painted); eyes.castShadow = false;
  face.add(skull, mouth, eyes); person.add(chest, face);
  let photo: THREE.Mesh | null = null;

  // The bubble, one word on each side.
  const bubble = new THREE.Group(); head.add(bubble);
  const bw = 0.86, bh = 0.46;
  const shape = polar((a) => { const c = Math.abs(Math.cos(a)), q = Math.abs(Math.sin(a)); return Math.pow(Math.pow(c / bw, 3.4) + Math.pow(q / bh, 3.4), -1 / 3.4); }, 96);
  // The tail: a smooth horn whose thin end points at the mouth.
  const horn = new THREE.LatheGeometry(Array.from({ length: 17 }, (_, i) => { const t = i / 16; return new THREE.Vector2(i === 16 ? 0 : 0.028 + 0.2 * Math.pow(1 - t, 1.7) - 0.028 * Math.pow(t, 9), t * 0.56); }), 28);
  horn.deleteAttribute("uv"); horn.scale(1, 1, 0.62); horn.rotateZ(2.33); horn.translate(-0.46, -0.24, 0);
  bubble.add(mesh(join([paint(cushion(shape, 0.32, 0.15, 0, 1, 7), INK.paper), paint(horn, INK.paper)]), painted));
  const canvases = [0, 1].map(() => { const c = document.createElement("canvas"); c.width = 768; c.height = 384; return c; });
  const family = typeof document === "undefined" ? "sans-serif" : getComputedStyle(document.querySelector(".ld-h1") ?? document.body).fontFamily;
  const faces = canvases.map((c, i) => {
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    const mat = clay({ map: t, tint, rough: 0.62 }); mat.transparent = true; mat.depthWrite = false;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.75), mat);
    m.receiveShadow = true; m.position.z = i ? -0.163 : 0.163; m.rotation.y = i ? Math.PI : 0; bubble.add(m);
    return t;
  });
  const write = (side: number, word: string) => {
    const g = canvases[side].getContext("2d")!; g.clearRect(0, 0, 768, 384); g.fillStyle = "#c23a14"; g.textAlign = "center"; g.textBaseline = "middle";
    let size = 176; do { g.font = `500 ${size}px ${family}`; size -= 6; } while (g.measureText(word).width > 660);
    g.fillText(word, 384, 200); faces[side].needsUpdate = true;
  };
  let index = start % WORDS.length, talk = 0, shown = index, blink = 2.5;
  write(0, WORDS[index][0]); write(1, WORDS[(index + 1) % WORDS.length][0]);
  const spin = new Spring(0, 62, 10.5), yaw = new Spring(0, 70, 8), tilt = new Spring(0, 90, 10), bx = new Spring(0, 60, 6), by = new Spring(0, 70, 6), jaw = new Spring(0.2, 260, 16), hop = new Spring(0, 200, 11), nod = new Spring(0, 120, 9);
  const all = [spin, yaw, tilt, bx, by, jaw, hop, nod];
  let turn = 0, moved = 0;
  /** Once round. The new word is on the back while it turns, and on the front before the front comes back. */
  const next = (dir = 1) => {
    write(0, WORDS[index][0]); index = (index + 1) % WORDS.length; shown = index - 1;
    write(1, WORDS[index][0]); spin.x -= spin.to; spin.to = 0; if (Math.abs(spin.x) > 3) spin.x = 0;
    spin.to = Math.PI * 2 * dir; spin.v = Math.max(spin.v, 3); by.v += 1.4; talk = 1.2; spoke(index);
  };
  return {
    root, tint, size: new THREE.Vector3(W + 0.9, 2.5, D),
    step(dt, m) {
      yaw.to = clamp(m.px * 0.08, -0.2, 0.2) * m.focus + turn; tilt.to = clamp(-m.py * 0.07, -0.12, 0.12) * m.focus - 0.02;
      bx.to = clamp(m.px * 0.05, -0.12, 0.12) * m.focus - yaw.v * 0.12; by.to = (m.calm ? 0 : Math.sin(m.time * 0.8) * 0.03) + m.scroll * 0.12;
      talk = Math.max(0, talk - dt);
      jaw.to = talk > 0 ? 0.35 + 0.65 * Math.abs(Math.sin(talk * 11)) : 0.18;
      nod.to = talk > 0 ? Math.sin(talk * 7) * 0.09 : clamp(-m.px * 0.05, -0.12, 0.12) * m.focus;
      all.forEach((s) => s.step(dt));
      if (shown !== index && Math.abs(spin.x) > Math.PI * 0.5) { shown = index; write(0, WORDS[index][0]); }
      if (!m.calm && (blink -= dt) < -0.14) blink = 2.2 + Math.random() * 3;
      head.rotation.set(tilt.x, yaw.x, 0); body.position.y = Math.max(0, hop.x);
      // It swings out towards you as it turns, clear of the screen.
      const side = Math.abs(Math.sin(spin.x));
      bubble.position.set(mixNum(0.98, 1.3, m.focus) + bx.x, 0.82 + by.x, 0.9 + side * 0.68); bubble.rotation.set(0, spin.x, -0.05 + bx.x * 0.5);
      // The face turns to the cursor, and the eyes get there first.
      const lookX = clamp(m.px * 0.3, -0.5, 0.5) * m.focus, lookY = clamp(-m.py * 0.2, -0.28, 0.28) * m.focus;
      face.rotation.set(lookY + jaw.x * 0.04, lookX * 0.8 + 0.1, nod.x);
      mouth.position.set(0, -0.145, 0.248); mouth.rotation.x = 0.36; mouth.scale.set(1.16 - jaw.x * 0.24, Math.max(0.24, 0.4 + jaw.x), 1);
      eyes.position.set(lookX * 0.03, 0.055 - lookY * 0.03, 0.262); eyes.scale.y = blink < 0 ? 0.12 : 1;
      person.rotation.z = nod.x * 0.3; person.position.x = clamp(m.px * 0.03, -0.05, 0.05) * m.focus;
      person.visible = ring.visible = !photo;
    },
    settle() { all.forEach((s) => s.set(s.to)); talk = 0; jaw.set(0.18); },
    busy: () => talk > 0 || all.some((s) => s.busy),
    press() { moved = 0; tilt.v += 0.8; },
    drag(_x, _y, dx) { moved += Math.abs(dx); turn = clamp(turn + dx * 0.3, -0.85, 0.85); },
    release() { if (moved < 0.12) next(); turn = 0; },
    act() { next(); return false; },
    rest() { turn = 0; },
    hold(c) {
      if (photo) { head.remove(photo); (photo.material as THREE.MeshStandardMaterial).map?.dispose(); (photo.material as THREE.Material).dispose(); photo.geometry.dispose(); photo = null; }
      if (!c?.image) return;
      photo = mesh(faceUV(cushion(roundedRect(iw + 0.05, ih + 0.05, 0.15, 7, 5), 0.1, 0.02), iw, ih), clay({ map: photoTexture(c.image, iw / ih), tint, rough: 0.5, emit: 0.18 }));
      photo.position.z = D / 2 - 0.12; head.add(photo);
    },
    thump() { hop.v -= 1; tilt.v += 1.6; by.v -= 3; talk = 0.8; },
    free() {},
  };
}
