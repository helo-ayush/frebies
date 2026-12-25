/** The person on the clay screen: the hero's own character, given a real mouth, eyebrows and two hands so it can greet in any language. */
import * as THREE from "three";
import { INK, ball, clamp, clay, cushion, join, newTint, paint, rim, roundedRect, slab, Spring } from "@/components/clay/kit";
import type { Gesture, Language } from "./languages";

export interface Look { x: number; y: number; near: number; swing: number; time: number; calm: boolean }

const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };
export const SCREEN = { w: 2.5, h: 1.72, d: 0.82, foot: 0.98 };
/** Half width, how far the top lip and the bottom lip are from the middle, and how much the corners turn up. */
const LIPS: Record<string, [number, number, number, number]> = {
  a: [0.086, 0.036, 0.108, 0.1], e: [0.108, 0.026, 0.066, 0.35], i: [0.118, 0.016, 0.034, 0.5], o: [0.06, 0.056, 0.082, 0], u: [0.04, 0.038, 0.05, 0], m: [0.082, 0.004, 0.009, 0.3], rest: [0.108, -0.012, 0.07, 1],
};

export function makeSpeaker() {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(), head = new THREE.Group();
  root.add(body); body.add(head);
  const { w: W, h: H, d: D, foot } = SCREEN;
  const painted = clay({ painted: true, tint, rough: 0.55 });
  const turned = (pts: [number, number][], n = 48) => { const g = new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), n); g.deleteAttribute("uv"); return g; };
  body.add(mesh(paint(turned([[0, 0], [0.7, 0], [0.79, 0.025], [0.825, 0.08], [0.8, 0.135], [0.71, 0.175], [0.5, 0.205], [0.34, 0.26], [0.25, 0.36], [0.215, 0.5], [0.215, 0.78], [0.25, 0.92], [0.33, 1.04], [0.36, 1.12], [0, 1.12]], 56).scale(1, 1, 0.74), INK.coral), painted));
  head.position.y = foot + H / 2;
  const iw = W - 0.46, ih = H - 0.46;
  head.add(mesh(join([
    paint(cushion(roundedRect(W - 0.08, H - 0.08, 0.36, 9, 0.5), D - 0.2, 0.2, 0.05, 3, 6).translate(0, 0, -0.12), INK.pine),
    paint(rim(roundedRect(W - 0.25, H - 0.25, 0.27, 9, 0.5), 0.25, 0.46, 0.11, 5).translate(0, 0, D / 2 - 0.23), INK.pine),
  ]), painted));
  const glass = mesh(paint(cushion(roundedRect(iw + 0.06, ih + 0.06, 0.16, 7, 0.5), 0.12, 0.03, 0.03), INK.sun), painted); glass.position.z = D / 2 - 0.2;
  const halo = new THREE.Shape(); halo.absarc(0, 0, 0.62, 0, Math.PI * 2);
  const ring = mesh(paint(slab(halo, 0.05, 0.02, 40), "#fbcf72"), painted); ring.position.set(0, 0.06, D / 2 - 0.135); ring.castShadow = false;
  head.add(glass, ring);

  const person = new THREE.Group(); person.position.set(0, -0.03, D / 2 - 0.02); person.scale.setScalar(1.1); head.add(person);
  const low = -ih / 2 + 0.075, sh = new THREE.Shape(); sh.moveTo(-0.62, low); sh.lineTo(0.62, low); sh.bezierCurveTo(0.62, -0.3, 0.42, -0.26, 0.14, -0.23); sh.lineTo(-0.14, -0.23); sh.bezierCurveTo(-0.42, -0.26, -0.62, -0.3, -0.62, low);
  const neck = new THREE.CylinderGeometry(0.11, 0.13, 0.24, 20); neck.deleteAttribute("uv");
  const circle = (r: number) => { const n = Array.from({ length: 28 }, (_, i) => new THREE.Vector2(Math.cos((i / 28) * 6.2832), Math.sin((i / 28) * 6.2832))); return { n, p: n.map((v) => v.clone().multiplyScalar(r)) }; };
  const skin = "#fbdcbc", hair = "#6b2413";
  person.add(mesh(join([paint(slab(sh, 0.3, 0.11, 26), INK.coral), paint(neck.translate(0, -0.2, 0.02), "#f3cfae"), paint(rim(circle(0.14), 0.09, 0.09, 0.044, 3).rotateX(-Math.PI / 2 + 0.25).translate(0, -0.225, 0.03), INK.paper)]), painted));
  const face = new THREE.Group(); face.position.set(0, 0.14, 0.12); person.add(face);
  face.add(mesh(join([
    paint(ball(0.33, 34).scale(0.97, 1.05, 0.86), skin),
    paint(ball(0.07, 16).scale(0.6, 1, 0.8).translate(-0.325, -0.02, 0), skin), paint(ball(0.07, 16).scale(0.6, 1, 0.8).translate(0.325, -0.02, 0), skin),
    paint(ball(0.046, 14).scale(1, 0.9, 0.9).translate(0, -0.012, 0.29), "#f4c09a"),
    paint(ball(0.06, 14).scale(1, 0.72, 0.3).translate(-0.205, -0.075, 0.204), "#f5ab8d"), paint(ball(0.06, 14).scale(1, 0.72, 0.3).translate(0.205, -0.075, 0.204), "#f5ab8d"),
    paint(ball(0.345, 30).scale(1.02, 0.98, 0.9).translate(0, 0.075, -0.075), hair),
    paint(ball(0.17, 22).scale(1.15, 0.74, 0.8).translate(-0.14, 0.285, 0.12), hair), paint(ball(0.16, 22).scale(1.1, 0.74, 0.8).translate(0.1, 0.31, 0.11), hair), paint(ball(0.11, 18).translate(0.255, 0.215, 0.08), hair),
    paint(ball(0.1, 18).translate(0.02, 0.41, -0.02), hair),
  ]), painted));
  const eyes = mesh(join([-0.115, 0.115].flatMap((x) => [paint(ball(0.036, 14).scale(1, 1.3, 0.6).translate(x, 0, 0), "#3a1a12"), paint(ball(0.011, 8).translate(x + 0.012, 0.018, 0.02), "#fffaf1")])), painted); eyes.castShadow = false;
  const brows = [-1, 1].map((s) => { const g = new THREE.CapsuleGeometry(0.0135, 0.062, 4, 10); g.deleteAttribute("uv"); const m = mesh(paint(g.rotateZ(Math.PI / 2 - s * 0.1), hair), painted); m.castShadow = false; m.position.set(s * 0.118, 0.142, 0.245); face.add(m); return m; });
  face.add(eyes);

  /* The mouth is painted onto the round of the face, so it can take any shape: dark inside, a row of teeth, a tongue. */
  const M = 30, mouthGeo = new THREE.BufferGeometry(), mp = new Float32Array((M + 1) * 9), mn = new Float32Array((M + 1) * 9), idx: number[] = [];
  const cols = new Float32Array((M + 1) * 9), dark = new THREE.Color("#7a2513"), tooth = new THREE.Color(INK.paper), tongue = new THREE.Color("#ea6a4b");
  [dark, tooth, tongue].forEach((c, l) => { for (let i = 0; i <= M; i++) cols.set([c.r, c.g, c.b], (l * (M + 1) + i) * 3); for (let i = 0; i < M; i++) idx.push(l * (M + 1), l * (M + 1) + 1 + i, l * (M + 1) + 1 + ((i + 1) % M)); });
  mouthGeo.setAttribute("position", new THREE.BufferAttribute(mp, 3)); mouthGeo.setAttribute("normal", new THREE.BufferAttribute(mn, 3)); mouthGeo.setAttribute("color", new THREE.BufferAttribute(cols, 3)); mouthGeo.setIndex(idx);
  const mouth = new THREE.Mesh(mouthGeo, painted); mouth.receiveShadow = true; mouth.frustumCulled = false; face.add(mouth);
  const RX = 0.32, RY = 0.3465, RZ = 0.2838, MY = -0.135, edge = Array.from({ length: M }, () => [0, 0]);
  const shapeMouth = (w: number, up: number, lo: number, smile: number) => {
    let top = -9, bottom = 9;
    for (let i = 0; i < M; i++) {
      const a = (i / M) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
      const x = w * Math.sign(c) * Math.pow(Math.abs(c), 0.82), y = (s > 0 ? up : lo) * Math.sign(s) * Math.pow(Math.abs(s), 0.9) + smile * 0.034 * c * c + Math.abs(up) * 0.2 * (s > 0 ? -1 : 0) * (1 - c * c);
      edge[i][0] = x; edge[i][1] = y; top = Math.max(top, y); bottom = Math.min(bottom, y);
    }
    const open = clamp((lo + up - 0.03) / 0.08), teeth = top - 0.034 * open - smile * 0.02, licks = bottom + (lo + Math.max(0, up)) * 0.42 * open;
    // How low the mouth reaches at this width, so that the tongue never leaves it.
    const sill = (x: number) => { const c = Math.min(1, Math.pow(Math.abs(x) / w, 1 / 0.82)); return -lo * Math.pow(Math.sqrt(1 - c * c), 0.9) + smile * 0.034 * c * c; };
    for (let l = 0; l < 3; l++) {
      let sx = 0, sy = 0;
      const put = (i: number, x: number, y: number) => {
        const Y = MY + y, k = 1 - (x / RX) ** 2 - (Y / RY) ** 2, z = RZ * Math.sqrt(Math.max(0.05, k)), o = (l * (M + 1) + i) * 3;
        mp[o] = x; mp[o + 1] = Y; mp[o + 2] = z + 0.004 + (l ? 0.0035 : 0);
        const nx = x / (RX * RX), ny = Y / (RY * RY), nz = z / (RZ * RZ), n = Math.hypot(nx, ny, nz); mn[o] = nx / n; mn[o + 1] = ny / n; mn[o + 2] = nz / n;
      };
      for (let i = 0; i < M; i++) {
        let [x, y] = edge[i];
        if (l === 1) { y = Math.max(y, teeth) - 0.002; x *= 0.93; if (open < 0.05) y = top - 0.002; }
        if (l === 2) { x *= 0.8; y = Math.max(sill(x), Math.min(y, licks - (x / w) ** 2 * 0.03)) + 0.002; if (open < 0.05) y = sill(x); }
        put(i + 1, x, y); sx += x; sy += y;
      }
      put(0, sx / M, sy / M);
    }
    mouthGeo.attributes.position.needsUpdate = mouthGeo.attributes.normal.needsUpdate = true;
  };

  /* Two hands. Each arm turns at its elbow, which sinks out of sight behind the chest when it has nothing to say. */
  const capsule = (r: number, l: number) => { const g = new THREE.CapsuleGeometry(r, l, 4, 12); g.deleteAttribute("uv"); return g; };
  const sleeve = new THREE.CylinderGeometry(0.088, 0.118, 0.36, 18); sleeve.deleteAttribute("uv");
  const makeSleeve = () => mesh(join([paint(sleeve.clone().translate(0, 0.18, 0), INK.coral), paint(ball(0.118, 16), INK.coral)]), painted);
  const makeHand = (s: number) => mesh(join([
    paint(rim(circle(0.082), 0.05, 0.07, 0.024, 3).rotateX(Math.PI / 2), INK.paper),
    paint(ball(0.125, 20).scale(0.96, 1.02, 0.56).translate(0, 0.145, 0), skin),
    ...[-0.066, 0, 0.066].map((x, i) => paint(capsule(0.039, 0.1).rotateZ(-x * 2.2).translate(x * 1.16, 0.275 + (i === 1 ? 0.018 : 0), 0), skin)),
    paint(capsule(0.037, 0.07).rotateZ(s * 0.85).translate(-s * 0.128, 0.145, 0.012), skin),
  ]), painted);
  type Pose = [number, number, number, number, number, number, number];
  const away: [Pose, Pose] = [[-0.42, -0.52, -0.06, 0.1, 0, 0, 0.01], [0.42, -0.52, -0.06, -0.1, 0, 0, 0.01]];
  const pose: Record<Gesture | "none", [Pose, Pose]> = {
    // For the left and the right arm: elbow x, y, z, lean of the forearm, bend of the wrist, turn of the palm, size.
    none: away, bow: away,
    wave: [away[0], [0.66, -0.5, 0.15, -0.16, 0, 0, 1]],
    open: [[-0.62, -0.5, 0.15, 0.36, 0.12, 0.2, 1], [0.62, -0.5, 0.15, -0.36, -0.12, -0.2, 1]],
    join: [[-0.345, -0.6, 0.21, -1.08, 1.08, 1.3, 0.88], [0.345, -0.6, 0.21, 1.08, -1.08, -1.3, 0.88]],
    heart: [away[0], [0.53, -0.47, 0.17, 1.36, 0.12, 0.15, 0.95]],
  };
  const arms = [-1, 1].map((s, i) => { const g = new THREE.Group(), hand = makeHand(s); hand.position.y = 0.36; hand.rotation.order = "ZXY"; g.add(makeSleeve(), hand); person.add(g); return { g, hand, s: pose.none[i].map((x, k) => new Spring(x, k === 6 ? 150 : 105, k === 6 ? 15 : 12.5)) }; });
  sleeve.dispose();

  const yaw = new Spring(0, 70, 8), tilt = new Spring(0, 90, 10), hop = new Spring(0, 200, 11), nod = new Spring(0, 120, 9), bowed = new Spring(0, 80, 11), squash = new Spring(0, 240, 11), brow = new Spring(0, 160, 12), lx = new Spring(0, 60, 11), ly = new Spring(0, 60, 11);
  const lips = LIPS.rest.map((x) => new Spring(x, 420, 31));
  const all = [yaw, tilt, hop, nod, bowed, squash, brow, lx, ly, ...lips, ...arms.flatMap((a) => a.s)];
  let now: Language | null = null, t = 9, blink = 2.4;
  const STEP = 0.165, at = new THREE.Vector3();
  const spoken = () => (now ? now.mouth.length * STEP + 0.12 : 0);
  return {
    root, tint,
    /** Greet. `quiet` strikes the pose without the talking, for people who asked for less movement. */
    say(l: Language, quiet = false) {
      now = l; t = quiet ? 9 : -0.05;
      pose[l.gesture].forEach((p, i) => p.forEach((x, k) => (arms[i].s[k].to = x)));
      if (!quiet) { hop.v += 0.7; squash.v -= 1.1; brow.v += 4; }
    },
    poke() { squash.v -= 2.6; tilt.v += 0.9; hop.v += 1.2; },
    step(dt: number, m: Look) {
      t += dt;
      const talking = now && t >= 0 && t < spoken(), g = now?.gesture, shape = LIPS[talking ? now!.mouth[Math.min(now!.mouth.length - 1, Math.floor(t / STEP))] : "rest"];
      shape.forEach((x, i) => (lips[i].to = x));
      yaw.to = clamp(m.x * 0.07, -0.2, 0.2) + m.swing * 0.05; tilt.to = clamp(-m.y * 0.05, -0.1, 0.1) - 0.02;
      bowed.to = g === "bow" ? (t > 0.15 && t < 1.05 ? 0.42 : 0.1) : g === "join" ? (t > 0.1 && t < 0.9 ? 0.3 : 0.12) : g === "heart" ? 0.1 : 0;
      nod.to = talking ? Math.sin(t * 9) * 0.07 + (g === "open" ? 0.1 : 0) : g === "open" ? 0.1 : g === "wave" ? -0.06 : g === "heart" ? 0.07 : 0;
      brow.to = talking ? 1 : 0.15; hop.to = 0; squash.to = 0;
      lx.to = clamp(m.x * 0.22, -0.5, 0.5) * m.near + clamp(m.swing * 0.12, -0.3, 0.3); ly.to = clamp(-m.y * 0.16, -0.26, 0.26) * m.near;
      all.forEach((s) => s.step(dt));
      if (!m.calm && (blink -= dt) < -0.14) blink = 2.2 + Math.random() * 3;
      head.rotation.set(tilt.x, yaw.x, 0); body.position.y = Math.max(0, hop.x);
      body.scale.set(1 - squash.x * 0.22, 1 + squash.x * 0.4, 1 - squash.x * 0.22);
      face.rotation.set(ly.x + bowed.x * 0.9, lx.x * 0.85, nod.x); face.position.set(0, 0.14 - bowed.x * 0.1, 0.12 + bowed.x * 0.16);
      person.rotation.set(bowed.x * 0.16, 0, nod.x * 0.25);
      person.position.x = clamp(m.x * 0.025, -0.05, 0.05);
      eyes.position.set(lx.x * 0.03, 0.055 - ly.x * 0.03, 0.262); eyes.scale.y = blink < 0 || bowed.x > 0.3 ? 0.14 : 1;
      brows.forEach((b, i) => { b.position.y = 0.142 + brow.x * 0.018; b.rotation.z = (i ? 1 : -1) * (0.06 - brow.x * 0.09); });
      shapeMouth(Math.max(0.03, lips[0].x), lips[1].x, Math.max(0.006, lips[2].x), lips[3].x);
      const swing = g === "wave" ? Math.sin(Math.max(0, t) * 11) * 0.34 * clamp(1.7 - t) * clamp(t * 5) : g === "open" ? Math.sin(Math.max(0, t) * 8) * 0.12 * clamp(1.5 - t) : 0;
      arms.forEach(({ g: arm, hand, s }, i) => {
        const w = swing * (i ? 1 : -1); arm.position.set(s[0].x, s[1].x, s[2].x); arm.rotation.z = s[3].x + w * 0.7; hand.rotation.z = s[4].x + w * 0.6; hand.rotation.y = s[5].x;
        arm.scale.setScalar(Math.max(0.01, s[6].x)); arm.visible = s[6].x > 0.03;
      });
    },
    /** Where the voice comes from, for the bubbles' tails. */
    mouthAt() { return face.localToWorld(at.set(0, MY, RZ)); },
    settle() { t = 9; all.forEach((s) => s.set(s.to)); },
    busy: () => t < 2.2 || all.some((s) => s.busy),
  };
}
export type Speaker = ReturnType<typeof makeSpeaker>;
