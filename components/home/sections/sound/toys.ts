/** The five toys on the audio cards: a singer with a small band, a tune to cut, four format keys, a microphone with its page, and a line of bars to type on. */
import * as THREE from "three";
import { ball, clamp, clay, cushion, INK, join, mixNum, newTint, paint, rim, roundedPoly, roundedRect, Spring, type Outline } from "@/components/clay/kit";

export interface Feel { px: number; py: number; near: number; down: boolean; time: number; calm: boolean; /** Seconds into the tune, -1 when silent. */ at: number; voice: number; bands: number[] }
export interface Toy {
  root: THREE.Group;
  size: THREE.Vector3;
  step(dt: number, f: Feel): void;
  settle(): void;
  busy(): boolean;
  press?(x: number, y: number): void;
  free?(): void;
}

const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };
const family = () => getComputedStyle(document.querySelector(".ld-h2") ?? document.body).fontFamily;
const RAMP = ["#ef4a22", "#f56a37", "#f88a3f", "#f8a531", "#f8b62d", "#fac95f", "#fddc9c", "#fbcdb8", "#f6a58e"].map((c) => new THREE.Color(c));
const rampAt = (t: number, out: THREE.Color) => { const x = clamp(t) * (RAMP.length - 1), i = Math.min(RAMP.length - 2, Math.floor(x)); return out.copy(RAMP[i]).lerp(RAMP[i + 1], x - i); };

/** Letters lying on a solid. */
function label(word: string, wide: number, tall: number, color: string, px = 120, weight = 500) {
  const c = document.createElement("canvas"); c.width = Math.round((wide / tall) * 192); c.height = 192; const x = c.getContext("2d")!;
  x.font = `${weight} ${px}px ${family()}`; x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = "#fff"; x.fillText(word, c.width / 2, 102);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  const m = new THREE.MeshBasicMaterial({ map: t, color, transparent: true, depthWrite: false, toneMapped: false });
  return new THREE.Mesh(new THREE.PlaneGeometry(wide, tall), m);
}

/** Many pills of any height in one draw. Only the straight middle stretches, so the round tops stay round. */
export function pills(count: number, thick: number, deep: number, rough = 0.48) {
  const r = thick / 2 - 0.002, foot = Math.min(r, thick * 0.32), tint = newTint();
  const g = cushion(roundedPoly([[-thick / 2, 0, foot], [thick / 2, 0, foot], [thick / 2, 2, r], [-thick / 2, 2, r]], 7, 9), deep, Math.min(thick, deep) * 0.38, 0, 1, 5);
  const tall = new THREE.InstancedBufferAttribute(new Float32Array(count).fill(1), 1); tall.setUsage(THREE.DynamicDrawUsage); g.setAttribute("aTall", tall);
  const grow = (m: THREE.Material, name: string) => {
    const base = m.onBeforeCompile;
    m.onBeforeCompile = (s, x) => { base.call(m, s, x); s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute float aTall;").replace("#include <begin_vertex>", `vec3 transformed = position; transformed.y += clamp((position.y - ${foot.toFixed(3)}) / ${(2 - r - foot).toFixed(3)}, 0.0, 1.0) * (aTall - 2.0);`); };
    m.customProgramCacheKey = () => `sn-pill-${name}-${thick}`; return m;
  };
  const m = new THREE.InstancedMesh(g, grow(clay({ tint, rough }), "lit"), count); m.customDepthMaterial = grow(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), "depth");
  m.castShadow = m.receiveShadow = true; m.frustumCulled = false; m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  const white = new THREE.Color("#fff"); for (let i = 0; i < count; i++) m.setColorAt(i, white); m.instanceColor!.setUsage(THREE.DynamicDrawUsage);
  const o = new THREE.Object3D();
  return {
    mesh: m, low: thick * 0.84,
    put(i: number, x: number, y: number, z: number, high: number, size = 1, lean = 0, back = 0) {
      const s = Math.max(0.0001, size); o.position.set(x, y, z); o.rotation.set(back, 0, -lean); o.scale.setScalar(s); o.updateMatrix(); m.setMatrixAt(i, o.matrix); tall.setX(i, Math.max(thick * 0.84, high / s));
    },
    color(i: number, c: THREE.Color) { m.setColorAt(i, c); },
    done() { m.instanceMatrix.needsUpdate = tall.needsUpdate = m.instanceColor!.needsUpdate = true; },
    free() { m.customDepthMaterial?.dispose(); m.dispose(); },
  };
}

/** The striped ball from the long row. It runs along whatever is playing. */
function marble(r: number, m: THREE.Material) {
  const g = new THREE.SphereGeometry(r, 32, 24); g.deleteAttribute("uv"); paint(g, INK.paper);
  const p = g.getAttribute("position"), c = g.getAttribute("color"), band = new THREE.Color(INK.coral); for (let i = 0; i < p.count; i++) if (Math.abs(p.getY(i)) < r * 0.2) c.setXYZ(i, band.r, band.g, band.b);
  return mesh(g, m);
}

/* ================= Vocal Remover: one sings, five play, and two faders decide who is heard ================= */

export interface Band extends Toy { mix(voice: number, backing: number): void; /** Where the ends of the two slots are. */ slots: [THREE.Vector3, THREE.Vector3][] }

export function makeBand(): Band {
  const root = new THREE.Group(), tint = newTint(), painted = clay({ painted: true, tint, rough: 0.5 });
  /* The desk, tipped towards whoever stands in front of it. */
  const desk = new THREE.Group(); desk.position.set(0, 0.62, 1.05); desk.rotation.x = -0.72; root.add(desk);
  const DW = 3.5, DH = 1.62, SLOT = 1.86, SX = 0.5, rows = [0.36, -0.36];
  const slot = (y: number, c: string) => paint(cushion(roundedRect(SLOT + 0.2, 0.15, 0.074, 8, 0.6), 0.05, 0.02, 0, 1, 3).translate(SX, y, 0.17), c);
  desk.add(mesh(join([paint(cushion(roundedRect(DW, DH, 0.3, 9, 0.5), 0.34, 0.13, 0, 3, 6), INK.cream), slot(rows[0], "#8f3416"), slot(rows[1], "#8a5a0c")]), painted));
  const names = ["Voice", "Backing"].map((w, i) => { const m = label(w, 1.0, 0.3, "#3a1a10", 118); m.position.set(-1.13, rows[i], 0.176); desk.add(m); return m; }); void names;
  const caps = [INK.coral, INK.sun].map((c, i) => {
    const g = join([paint(cushion(roundedRect(0.36, 0.56, 0.16, 8, 0.6), 0.34, 0.13, 0.01, 2, 6), c), paint(cushion(roundedRect(0.055, 0.34, 0.026, 5, 0.6), 0.06, 0.024, 0, 1, 3).translate(0, 0, 0.175), INK.paper)]);
    const m = mesh(g, painted); m.position.set(SX, rows[i], 0.36); desk.add(m); return { m, x: new Spring(1, 260, 17), pop: new Spring(1, 280, 12) };
  });

  /* The voice: a round singer in headphones. */
  const singer = new THREE.Group(); singer.position.set(-0.86, 1.42, -0.72); root.add(singer);
  const voiceTint = newTint(); voiceTint.color.value.set("#b9c9b6"); const skin = clay({ painted: true, tint: voiceTint, rough: 0.5 });
  const head = new THREE.Group(); head.position.y = 0.62; singer.add(head);
  const arc = (radius: number, from: number, to: number, count = 26): Outline => ({ p: Array.from({ length: count }, (_, i) => { const a = from + ((to - from) * i) / (count - 1); return new THREE.Vector2(Math.cos(a) * radius, Math.sin(a) * radius); }), n: [] });
  const rope = (o: Outline, r: number, z = 0) => { const g = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(o.p.map((v) => new THREE.Vector3(v.x, v.y, z))), 40, r, 10); g.deleteAttribute("uv"); return g; };
  head.add(mesh(join([
    paint(ball(0.72, 44).scale(1, 0.98, 0.94), INK.coral),
    ...[-1, 1].map((s) => paint(ball(0.13, 18).scale(1, 0.72, 0.34).translate(s * 0.4, -0.1, 0.545), "#ff9a74")),
  ]), skin));
  head.add(mesh(join([
    paint(rope(arc(0.79, 0.12, Math.PI - 0.12), 0.075), INK.pine),
    ...[-1, 1].map((s) => paint(cushion(roundedRect(0.5, 0.56, 0.23, 9, 0.6), 0.26, 0.11, 0.02, 2, 6).rotateY((s * Math.PI) / 2).translate(s * 0.77, 0.0, 0), INK.pine)),
    ...[-1, 1].map((s) => paint(cushion(roundedRect(0.24, 0.28, 0.11, 7, 0.6), 0.1, 0.04, 0, 1, 4).rotateY((s * Math.PI) / 2).translate(s * 0.91, 0.0, 0), INK.cream)),
  ]), painted));
  const eyes = [-1, 1].map((s) => { const g = new THREE.Group(); g.position.set(s * 0.25, 0.14, 0.62); g.rotation.y = s * 0.36; const open = mesh(join([paint(ball(0.07, 18).scale(1, 1.32, 0.55), "#3a1a12"), paint(ball(0.021, 10).translate(0.02, 0.035, 0.036), INK.paper)]), painted), shut = mesh(paint(rope(arc(0.085, Math.PI * 1.08, Math.PI * 1.92, 12), 0.021), "#3a1a12"), painted); shut.position.y = 0.045; open.castShadow = shut.castShadow = false; g.add(open, shut); head.add(g); return { g, open, shut }; });
  const lips = new THREE.Group(); lips.position.set(0, -0.2, 0.645); lips.rotation.x = 0.28; head.add(lips);
  const round = roundedRect(0.4, 0.4, 0.19, 9, 0.6), throat = mesh(paint(cushion(round, 0.1, 0.045, 0.03, 2, 5), "#5c1508"), painted), tongue = mesh(paint(ball(0.115, 18).scale(1, 0.62, 0.5), "#f7a08a"), painted); throat.castShadow = tongue.castShadow = false; lips.add(throat, tongue);
  const smile = mesh(paint(rope(arc(0.17, Math.PI * 1.15, Math.PI * 1.85, 14), 0.026), "#5c1508"), painted); smile.position.y = 0.1; smile.castShadow = false; lips.add(smile);
  root.add(mesh(paint(cushion(roundedRect(1.0, 1.44, 0.34, 9, 0.6), 0.7, 0.26, 0, 2, 6).translate(-0.86, 0.72, -0.76), INK.pine), painted));

  /* The backing: five bars on a step. */
  root.add(mesh(paint(cushion(roundedRect(1.94, 1.06, 0.2, 8, 0.6), 0.86, 0.16, 0, 2, 6).translate(0.86, 0.53, -0.76), INK.moss), painted));
  const bars = pills(5, 0.29, 0.36), rest = [1.0, 0.72, 0.92, 0.6, 0.8], high = rest.map((h) => new Spring(h, 240, 14)), lean = rest.map(() => new Spring(0, 160, 10)), shade = new THREE.Color(), quiet = new THREE.Color("#b9c9b6");
  root.add(bars.mesh);

  const jaw = new Spring(0, 420, 24), sway = new Spring(0, 60, 9), nod = new Spring(0, 90, 10), look = new Spring(0, 70, 11), up = new Spring(0, 70, 11), hush = new Spring(0, 60, 14), low = new Spring(0, 60, 14), pulse = new Spring(0, 300, 13);
  const all = [jaw, sway, nod, look, up, hush, low, pulse, ...high, ...lean, ...caps.flatMap((c) => [c.x, c.pop])];
  let voice = 1, backing = 1, blink = 2.4, shut = 0;
  const v = new THREE.Vector3(), slots = rows.map((y) => [-1, 1].map((s) => new THREE.Vector3(SX + (s * SLOT) / 2, y, 0.42)) as [THREE.Vector3, THREE.Vector3]);
  desk.updateMatrixWorld(true); slots.forEach((s) => s.forEach((p) => p.applyMatrix4(desk.matrixWorld)));
  return {
    root, size: new THREE.Vector3(3.5, 3, 1.6), slots,
    mix(a, b) { if (a !== voice) caps[0].pop.v += 1.6; if (b !== backing) caps[1].pop.v += 1.6; voice = a; backing = b; },
    step(dt, f) {
      const playing = f.at >= 0, beat = playing ? (f.at / 0.5) % 1 : 0;
      jaw.to = playing ? clamp(f.voice * 1.25) : 0; sway.to = playing && !f.calm ? Math.sin((f.at / 0.5) * Math.PI) * 0.09 * voice : 0; nod.to = (playing ? 0 : 0) + (voice < 0.04 ? 0.24 : -jaw.x * 0.14);
      look.to = f.near ? clamp((f.px + 0.86) * 0.2, -0.34, 0.5) : 0.16; up.to = f.near ? clamp(-(f.py - 0.4) * 0.16, -0.2, 0.2) : 0; hush.to = 1 - Math.min(1, voice * 3); low.to = 1 - Math.min(1, backing * 3);
      if (playing && beat < 0.12) pulse.v += dt * 9;
      all.forEach((s) => s.step(dt));
      const j = clamp(jaw.x, 0, 1.1);
      head.rotation.set(nod.x + up.x, look.x, sway.x); singer.position.y = 1.42 + Math.max(-0.05, pulse.x * 0.08 * voice) + (f.calm ? 0 : Math.sin(f.time * 1.3) * 0.012); head.scale.set(1 - j * 0.03, 1 + j * 0.05, 1);
      throat.visible = tongue.visible = j > 0.05; smile.visible = !throat.visible; throat.scale.set(0.62 + j * 0.42, 0.16 + j * 0.92, 1); tongue.position.set(0, -0.09 * j - 0.02, 0.035); tongue.scale.setScalar(0.4 + j * 0.6);
      if ((blink -= dt) < 0) { shut = 0.13; blink = 2.6 + Math.random() * 2.4; } shut = Math.max(0, shut - dt);
      const closed = voice < 0.04 || j > 0.62 || (shut > 0 && !f.calm); eyes.forEach((e) => { e.open.visible = !closed; e.shut.visible = closed; });
      voiceTint.mix.value = clamp(hush.x) * 0.72;
      high.forEach((h, i) => {
        const d = f.near ? f.px - (0.86 + (i - 2) * 0.345) : 9, pull = f.py > 0 ? Math.exp(-(d * d) / 0.06) : 0;
        h.to = playing ? 0.34 + f.bands[i] * 1.15 * Math.max(0.12, Math.sqrt(backing)) : rest[i] * mixNum(1, 0.62, clamp(low.x)) - pull * 0.16 + (f.calm ? 0 : Math.sin(f.time * 1.2 - i * 0.7) * 0.02); lean[i].to = clamp(-d * 0.4, -0.12, 0.12) * pull;
        bars.put(i, 0.86 + (i - 2) * 0.345, 1.05, -0.72, Math.max(0.3, h.x), 1, lean[i].x); bars.color(i, rampAt(0.4 + i * 0.09, shade).lerp(quiet, clamp(low.x) * 0.72));
      });
      bars.done();
      caps.forEach((c, i) => { c.x.to = i ? backing : voice; const s = 1 + (c.pop.x - 1) * 0.12; c.m.position.x = SX - SLOT / 2 + clamp(c.x.x, -0.02, 1.02) * SLOT; c.m.scale.set(s, s, 2 - s); c.m.rotation.z = clamp(-c.x.v * 0.03, -0.14, 0.14); });
      void v;
    },
    settle() { all.forEach((s) => s.set(s.to)); pulse.set(0); caps.forEach((c) => c.pop.set(1)); },
    busy: () => all.some((s) => s.busy),
    press(x, y) { if (y > 0.1 && x < 0) { jaw.v += 9; nod.v -= 1.6; } else if (y > 0) high.forEach((h, i) => (h.v -= 5 * Math.exp(-Math.abs(x - 0.86 - (i - 2) * 0.345) * 3))); },
    free: () => bars.free(),
  };
}

/* ================= Audio Trimmer: the tune as a row of bars, and two handles ================= */

export interface Cut extends Toy { shape(levels: Float32Array): void; range(from: number, to: number): void; ends: [THREE.Vector3, THREE.Vector3] }
export const CUT_BARS = 46;

export function makeCut(): Cut {
  const root = new THREE.Group(), painted = clay({ painted: true, tint: newTint(), rough: 0.46 });
  const STEP = 0.166, W = CUT_BARS * STEP, set = pills(CUT_BARS, 0.12, 0.42), levels = new Float32Array(CUT_BARS).fill(0.4); root.add(set.mesh);
  const xOf = (i: number) => (i - (CUT_BARS - 1) / 2) * STEP;
  const feel = Array.from({ length: CUT_BARS }, () => ({ h: new Spring(0.8, 170, 13), lean: new Spring(0, 130, 11), on: new Spring(1, 60, 13) }));
  const post = () => mesh(join([
    paint(cushion(roundedRect(0.24, 2.3, 0.118, 9, 0.8), 0.74, 0.11, 0, 2, 7).translate(0, 1.15, 0), INK.coral),
    paint(cushion(roundedRect(0.5, 0.5, 0.248, 10, 9), 0.2, 0.08, 0.012, 3, 6).translate(0, 1.15, 0.44), INK.cream),
    ...[-0.06, 0.06].map((x) => paint(cushion(roundedRect(0.042, 0.21, 0.02, 5, 9), 0.05, 0.02, 0, 1, 3).translate(x, 1.15, 0.545), INK.coral)),
  ]), painted);
  const hands = [0, 1].map((k) => { const m = post(); root.add(m); return { m, x: new Spring(k ? W / 2 : -W / 2, 260, 21), sq: new Spring(1, 280, 12) }; });
  const bead = new THREE.Group(), ball0 = marble(0.15, painted); bead.add(ball0); root.add(bead); const show = new Spring(0, 160, 16);
  const all = [show, ...hands.flatMap((h) => [h.x, h.sq]), ...feel.flatMap((f) => [f.h, f.lean, f.on])];
  let from = 0, to = 1, was = -1, c = new THREE.Color(); const grey = new THREE.Color("#ddd6cb");
  return {
    root, size: new THREE.Vector3(W + 0.6, 2.3, 0.8), ends: [new THREE.Vector3(-W / 2, 1.15, 0.4), new THREE.Vector3(W / 2, 1.15, 0.4)],
    shape(l) { levels.set(l.subarray(0, CUT_BARS)); feel.forEach((f, i) => { f.h.v += 1.5 * Math.sin(i * 0.4); }); },
    range(a, b) { if (a !== from) hands[0].sq.v += 1.1; if (b !== to) hands[1].sq.v += 1.1; from = a; to = b; },
    step(dt, f) {
      hands[0].x.to = (from - 0.5) * W - 0.05; hands[1].x.to = (to - 0.5) * W + 0.05; hands.forEach((h) => { h.x.step(dt); h.sq.step(dt); h.m.position.x = h.x.x; h.m.rotation.z = clamp(-h.x.v * 0.022, -0.16, 0.16); const q = h.sq.x; h.m.scale.set(1 + (1 - q) * 0.4, 1 + (q - 1) * 0.08, 1); });
      const now = f.at >= 0 ? f.at / 8 : -1, a = hands[0].x.x, b = hands[1].x.x; show.to = now >= 0 ? 1 : 0; show.step(dt);
      feel.forEach((q, i) => {
        const x = xOf(i), inside = x > a && x < b, d = f.near ? f.px - x : 9, pull = Math.exp(-(d * d) / 0.05), hit = now >= 0 ? Math.exp(-(((x / W + 0.5 - now) * 46) ** 2) / 3.4) : 0;
        q.on.to = inside ? 1 : 0; q.h.to = (inside ? 0.3 + levels[i] * 1.55 : 0.2 + levels[i] * 0.42) + hit * 0.22 - pull * 0.14 + (f.calm ? 0 : Math.sin(f.time * 1.1 - i * 0.4) * 0.012);
        // Outside the handles they lie back, out of the way.
        const near = Math.min(Math.abs(x - a), Math.abs(x - b)); q.lean.to = clamp(-d * 0.5, -0.1, 0.1) * pull + (near < 0.2 ? Math.sign(x - (Math.abs(x - a) < Math.abs(x - b) ? a : b)) * 0.02 : 0);
        [q.h, q.lean, q.on].forEach((s) => s.step(dt));
        set.put(i, x, 0, (1 - clamp(q.on.x)) * -0.06, Math.max(0.14, q.h.x), 1, q.lean.x); set.color(i, rampAt(i / (CUT_BARS - 1), c).lerp(grey, 1 - clamp(q.on.x)));
      });
      set.done();
      // The ball runs over the part that is playing.
      const s = clamp(show.x); bead.visible = s > 0.02; if (bead.visible) {
        if (now >= 0) was = now; const i = clamp(Math.round(was * CUT_BARS - 0.5), 0, CUT_BARS - 1), beat = f.at >= 0 ? (f.at / 0.25) % 1 : 0, top = Math.max(feel[i].h.x, feel[Math.max(0, i - 1)].h.x, feel[Math.min(CUT_BARS - 1, i + 1)].h.x);
        bead.position.set((was - 0.5) * W, top + 0.15 + beat * (1 - beat) * 1.3, 0); ball0.rotation.set(0.4, 0, -was * 34); bead.scale.setScalar(s);
      }
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press(x) { feel.forEach((f, i) => (f.h.v -= 5 * Math.exp(-((x - xOf(i)) ** 2) / 0.12))); },
    free: () => set.free(),
  };
}

/* ================= Audio Converter: four keys, one stays down ================= */

export interface Keys extends Toy { pick(i: number): void; spots: THREE.Vector3[]; side: number }
export const FORMATS = ["MP3", "WAV", "M4A", "OGG"];

export function makeKeys(): Keys {
  const root = new THREE.Group(), painted = clay({ painted: true, tint: newTint(), rough: 0.55 }), S = 1.02, GAP = 1.16;
  const flat = (o: Outline, d: number, e: number, y: number, c: string) => paint(cushion(o, d, e, 0, 3, 6).rotateX(-Math.PI / 2).translate(0, y, 0), c);
  root.add(mesh(join([flat(roundedRect(2.6, 2.6, 0.42, 9, 0.5), 0.36, 0.14, 0.18, INK.pine)]), painted));
  const at = [0, 1, 2, 3].map((i) => new THREE.Vector3(((i % 2) - 0.5) * GAP, 0.36, (Math.floor(i / 2) - 0.5) * GAP));
  const paper = new THREE.Color(INK.cream), coral = new THREE.Color(INK.coral), dark = new THREE.Color("#3a1a10"), light = new THREE.Color("#240c06");
  const keys = FORMATS.map((word, i) => {
    const m = clay({ color: "#fff", tint: newTint(), rough: 0.5 }), g = cushion(roundedRect(S, S, 0.27, 9, 0.5), 0.62, 0.2, 0.012, 4, 7).rotateX(-Math.PI / 2), k = new THREE.Group(), l = label(word, 0.94, 0.44, "#fff", 104, 600); g.deleteAttribute("uv");
    l.rotation.x = -Math.PI / 2; l.position.y = 0.325; k.add(mesh(g, m), l); k.position.copy(at[i]); root.add(k);
    return { k, m, l: l.material as THREE.MeshBasicMaterial, y: new Spring(0.36, 320, 15), on: new Spring(0, 90, 15), tx: new Spring(0, 160, 12), tz: new Spring(0, 160, 12) };
  });
  const all = keys.flatMap((k) => [k.y, k.on, k.tx, k.tz]); let active = 0;
  return {
    root, size: new THREE.Vector3(2.8, 2, 2.6), spots: at.map((p) => p.clone().setY(0.95)), side: S,
    pick(i) { active = i; keys[i].y.v -= 6; keys.forEach((k, j) => { if (j !== i) k.y.v += 0.8; }); },
    step(dt, f) {
      keys.forEach((k, i) => {
        const p = at[i], dx = f.near ? f.px - p.x : 9, dz = f.near ? f.py - p.z : 9, d2 = dx * dx + dz * dz, pull = Math.exp(-d2 / 0.35);
        k.y.to = (i === active ? 0.12 : 0.36) - pull * (f.down ? 0.16 : 0.05); k.on.to = i === active ? 1 : 0; k.tz.to = clamp(-dx * 0.2, -0.1, 0.1) * pull; k.tx.to = clamp(dz * 0.2, -0.1, 0.1) * pull;
        [k.y, k.on, k.tx, k.tz].forEach((s) => s.step(dt)); k.k.position.y = 0.3 + Math.max(0.02, k.y.x); k.k.rotation.set(k.tx.x, 0, k.tz.x); const q = clamp(-k.y.v * 0.02, -0.05, 0.08); k.k.scale.set(1 + q * 0.5, 1 - q, 1 + q * 0.5);
        k.m.color.copy(paper).lerp(coral, clamp(k.on.x)); k.l.color.copy(dark).lerp(light, clamp(k.on.x));
      });
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
  };
}

/* ================= Speech to Text: what goes into the microphone comes out as lines ================= */

export interface Note extends Toy { write(on: boolean): void }

export function makeNote(): Note {
  const root = new THREE.Group(), painted = clay({ painted: true, tint: newTint(), rough: 0.55 }), page = new THREE.Group(); root.add(page);
  const W = 2.16, H = 2.3, cut = 0.4; page.position.set(0.42, H / 2 + 0.02, -0.35);
  page.add(mesh(join([
    paint(cushion(roundedPoly([[-W / 2, -H / 2, 0.16], [W / 2, -H / 2, 0.16], [W / 2, H / 2 - cut, 0.07], [W / 2 - cut, H / 2, 0.07], [-W / 2, H / 2, 0.16]], 7, 0.6), 0.2, 0.08, 0, 4, 6), INK.paper),
    paint(cushion(roundedPoly([[W / 2 - cut + 0.015, H / 2 - cut + 0.015, 0.08], [W / 2 - 0.02, H / 2 - cut + 0.015, 0.03], [W / 2 - cut + 0.015, H / 2 - 0.02, 0.03]], 5, 0.3), 0.08, 0.035, 0, 2, 3).translate(0, 0, 0.11), INK.sun),
  ]), painted));
  // The microphone stands in front, and nods when it is spoken to.
  const mic = new THREE.Group(); mic.position.set(-1.16, 0, 0.52); root.add(mic);
  const foot = new THREE.LatheGeometry([[0, 0], [0.44, 0], [0.5, 0.03], [0.51, 0.09], [0.44, 0.15], [0.12, 0.19], [0, 0.19]].map(([x, y]) => new THREE.Vector2(x, y)), 40), pole = new THREE.CylinderGeometry(0.06, 0.07, 0.7, 16).translate(0, 0.5, 0); foot.deleteAttribute("uv"); pole.deleteAttribute("uv");
  mic.add(mesh(join([paint(foot.toNonIndexed(), INK.pine), paint(pole.toNonIndexed(), INK.pine)].map((g) => { g.computeVertexNormals(); return g; })), painted));
  const top = new THREE.Group(); top.position.y = 0.86; mic.add(top);
  const grip = new THREE.CylinderGeometry(0.2, 0.13, 0.74, 28).translate(0, 0.02, 0), collar = new THREE.TorusGeometry(0.225, 0.07, 14, 36).rotateX(Math.PI / 2).translate(0, 0.4, 0); grip.deleteAttribute("uv"); collar.deleteAttribute("uv");
  const mesh0 = ball(0.36, 34).scale(1, 1.06, 1).translate(0, 0.72, 0);
  const dots: THREE.BufferGeometry[] = []; for (let i = 0; i < 74; i++) { const y = 1 - ((i + 0.5) / 74) * 1.55, a = i * 2.39996, r = Math.sqrt(Math.max(0, 1 - y * y)); dots.push(paint(ball(0.031, 7).translate(Math.cos(a) * r * 0.355, 0.72 + y * 0.375, Math.sin(a) * r * 0.355), "#c9380f")); }
  top.add(mesh(join([paint(grip, INK.pine), paint(collar, INK.sun), paint(mesh0, INK.coral), ...dots]), painted)); top.rotation.set(0.12, 0, -0.26);
  /* Twelve pills: standing they are a sound, lying down they are three lines from two people. */
  const N = 12, set = pills(N, 0.115, 0.12, 0.5); page.add(set.mesh); const one = new THREE.Color(INK.coral), two = new THREE.Color("#1f7a61"), c = new THREE.Color();
  const wave = [0.42, 0.8, 1.12, 0.72, 0.5, 0.95, 1.3, 0.9, 0.55, 0.82, 0.5, 0.34];
  const lines: { x: number; y: number; w: number; who: number }[] = [];
  [[0.5, 0.62, 0.34], [0.7, 0.3, 0.44], [0.38, 0.66, 0.46], [0.6, 0.42, 0]].forEach((r, row) => { let x = -0.84; r.forEach((w) => { if (w) lines.push({ x, y: 0.5 - row * 0.38, w, who: row === 1 || row === 3 ? 1 : 0 }); x += w + 0.09; }); }); lines.push({ x: 0.36, y: 0.5 - 3 * 0.38, w: 0.3, who: 1 });
  const go = Array.from({ length: N }, () => new Spring(0, 95, 13)), hop = Array.from({ length: N }, () => new Spring(0, 200, 9)), nod = new Spring(0, 110, 7), yaw = new Spring(0, 80, 11), tilt = new Spring(0, 80, 11); const all = [...go, ...hop, nod, yaw, tilt];
  let on = false, clock = 9; const o = new THREE.Object3D(); void o;
  return {
    root, size: new THREE.Vector3(3.4, 2.3, 1.3),
    write(v) { on = v; clock = 0; nod.v += 2.2; },
    step(dt, f) {
      clock += dt; yaw.to = -0.2 + clamp(f.px * 0.05, -0.12, 0.12) * f.near; tilt.to = clamp(-(f.py - 1) * 0.04, -0.06, 0.06) * f.near - 0.05; nod.to = clamp((f.px + 1.1) * 0.08, -0.14, 0.14) * f.near;
      go.forEach((g, i) => { const turn = on ? i : N - 1 - i; g.to = on === clock > turn * 0.055 ? 1 : 0; if (f.calm) g.to = on ? 1 : 0; });
      all.forEach((s) => s.step(dt)); page.rotation.set(tilt.x, yaw.x, 0); top.rotation.set(0.12, nod.x, -0.26 + nod.x * 0.4);
      go.forEach((g, i) => {
        const l = lines[i], k = g.x, t = clamp(k), x0 = (i - (N - 1) / 2) * 0.158, d = f.near ? f.px - 0.42 - x0 : 9; hop[i].to = !on ? -0.22 * Math.exp(-(d * d) / 0.05) * f.near : 0;
        const h = wave[i] * (1 + (f.calm || on ? 0 : Math.sin(f.time * 1.6 - i * 0.6) * 0.05)) + hop[i].x, a = (Math.PI / 2) * k;
        // Each one tips over about its foot and stretches to the length of its word.
        const x = mixNum(x0, l.x, t), y = mixNum(-h / 2 - 0.06, l.y, t); set.put(i, x, y, 0.15 + Math.sin(t * Math.PI) * 0.24, mixNum(Math.max(0.2, h), l.w, t), 1, a); set.color(i, c.copy(rampAt(i / N, c)).lerp(l.who ? two : one, t));
      });
      set.done();
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy) || clock < 1,
    press() { nod.v += 3; hop.forEach((h) => (h.v -= 3)); },
    free: () => set.free(),
  };
}

/* ================= Text to Speech: every letter is one bar ================= */

export interface Line extends Toy { say(bars: { x: number; high: number; word: number }[], wide: number): void; kick(i: number): void }
export const MOST = 64;

export function makeLine(): Line {
  const root = new THREE.Group(), set = pills(MOST, 0.15, 0.4); root.add(set.mesh);
  const feel = Array.from({ length: MOST }, () => ({ x: new Spring(0, 150, 18), h: new Spring(0.1, 190, 11), size: new Spring(0, 160, 13), lean: new Spring(0, 130, 10) })), all = feel.flatMap((f) => [f.x, f.h, f.size, f.lean]);
  const inks = [INK.coral, INK.sun, INK.moss, "#f6a58e", "#f88a3f", INK.pine].map((c) => new THREE.Color(c));
  let bars: { x: number; high: number; word: number }[] = []; const size = new THREE.Vector3(8, 1.6, 0.6), c = new THREE.Color();
  return {
    root, size,
    say(next, wide) { size.x = wide; next.forEach((b, i) => { if (i >= bars.length && i < MOST) { feel[i].x.set(b.x); feel[i].h.set(0.12); feel[i].size.v += 3; } }); bars = next; },
    kick(i) { feel.forEach((f, k) => (f.h.v += 5.5 * Math.exp(-Math.abs(k - i) * 0.5))); },
    step(dt, f) {
      feel.forEach((q, i) => {
        const b = bars[i], d = f.near ? f.px - q.x.x : 9, pull = Math.exp(-(d * d) / 0.07); q.size.to = b ? 1 : 0; if (b) { q.x.to = b.x; q.h.to = b.high * (1 + (f.calm ? 0 : Math.sin(f.time * 1.3 - i * 0.5) * 0.035)) - pull * 0.16; } q.lean.to = clamp(-d * 0.6, -0.14, 0.14) * pull;
        [q.x, q.h, q.size, q.lean].forEach((s) => s.step(dt)); const s = Math.max(0, q.size.x); set.put(i, q.x.x, 0, 0, Math.max(0.1, q.h.x) * Math.min(1, s), Math.min(1.1, s), q.lean.x); if (b) set.color(i, c.copy(inks[b.word % inks.length]));
      });
      set.done();
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    press(x) { feel.forEach((f) => (f.h.v -= 5 * Math.exp(-((x - f.x.x) ** 2) / 0.1))); },
    free: () => set.free(),
  };
}
void rim;
