/** Four holes in a white wall, something alive in each, and one eye that the cursor moves. */
import * as THREE from "three";
import { ball, clamp, clay, freeAll, join, mixNum, newTint, paint, sharedStudio, Spring, turn } from "@/components/clay/kit";
import { loadPiece } from "@/components/clay/objects";
import type { PieceFeel } from "@/components/clay/piece";
import { breath, compiled, drawn, letGo, seated } from "@/components/home/objects/kept";
import { makePicture, type Mood, type Thing } from "@/components/home/objects/things";
import { makeRoom, makeWhite, type Cut } from "./cuts";
import type { Layout, View } from "./fold";
import { makeShade } from "./shade";
import { SPOTS, type SpotKey } from "./spots";

export type Content = Parameters<Thing["hold"]>[0];
export interface RoomOptions {
  canvas: HTMLCanvasElement;
  /** Listens for the pointer; the canvas lies over it. */
  area: HTMLElement;
  calm: boolean;
  over(): boolean;
  /** Where the holes are, how many pixels make one metre, and how far the page has been scrolled into the box. */
  layout(): Layout;
  view(): View;
}
export interface RoomHandle {
  /** The things come up out of their holes, or are simply there already. */
  start(pop: boolean): void;
  measure(): void; expect(on: boolean): void; hold(key: SpotKey | null, content: Content): void; look(key: SpotKey | null): void; free(): void;
}

/** One thing in a hole, whichever family it comes from. */
interface Player { root: THREE.Group; size: THREE.Vector3; step(dt: number, f: PieceFeel): void; settle(): void; busy(): boolean; job(on: boolean): void; hold?(c: Content): void; press(x: number, y: number): void; release(): void; free(): void }

async function piece(name: string): Promise<Player> {
  const p = (await loadPiece(name))(); let job = 0;
  return { root: p.root, size: p.size, step(dt, f) { f.job = job; p.step(dt, f); }, settle: () => p.settle(), busy: () => p.busy(), job(on) { job = on ? 1 : 0; }, press: (x, y) => p.press?.(x, y), release: () => p.release?.(), free() {} };
}
function picture(): Player {
  const t = makePicture(), mood: Mood = { px: 0, py: 0, near: 0, focus: 1, scroll: 0, time: 0, calm: false }; let back = 0, on = false;
  return {
    root: t.root, size: t.size,
    step(dt, f) { Object.assign(mood, { px: f.px, py: f.py, near: f.near, time: f.time, calm: f.calm }); if (on && (back -= dt) < 0) { on = false; t.act(); } t.step(dt, mood); },
    settle: () => t.settle(), busy: () => on || t.busy(),
    // Pressed flat and let go again: it springs back by itself.
    job(want) { if (want && !on) { on = true; back = 0.5; t.act(); } },
    hold: (c) => t.hold(c), press: (x, y) => t.press(x, y), release: () => t.release(), free: () => t.free(),
  };
}

/** Clouds on threads from the ceiling of the door, as in a toy theatre. Where they are seen (in parts of the door), how far back, how big, what colour. */
const CLOUDS: [number, number, number, number, string][] = [[-0.19, 0.28, -0.8, 0.3, "#fff3e6"], [0.2, 0.2, -0.5, 0.22, "#ffc9b3"], [0.06, 0.33, -2.1, 0.17, "#ffa488"]];
function clouds() {
  const root = new THREE.Group(), m = clay({ painted: true, tint: newTint(), rough: 0.75, emit: 0.3 }), line = paint(new THREE.CylinderGeometry(0.011, 0.011, 1, 6).translate(0, -0.5, 0), "#ffe2d2");
  const puffs: [number, number, number][] = [[-0.52, -0.02, 0.27], [-0.14, 0.12, 0.38], [0.3, 0.06, 0.32], [0.62, -0.05, 0.22], [0.05, -0.12, 0.3], [-0.3, -0.12, 0.24], [0.4, -0.13, 0.22]];
  const all = CLOUDS.map(([x, y, z, size, color], i) => {
    const nail = new THREE.Group(), o = new THREE.Mesh(join(puffs.map(([a, b, r]) => paint(ball(r, 20).scale(1, 0.95, 0.8).translate(i % 2 ? -a : a, b, 0), color))), m), thread = new THREE.Mesh(line, m);
    o.receiveShadow = true; nail.add(o, thread); root.add(nail); return { nail, o, thread, x, y, z, size, swing: new Spring(0, 26, 1.7) };
  });
  return { root, all };
}

/** How each thing stands in its hole: size against the hole, a step aside and up, how far it stands forward, its turn, how far it leans out, and how deep the room is. In parts of the hole's height, the depth in metres. */
interface Pose { tall: number; wide: number; x: number; y: number; z: number; yaw: number; lean: number; depth: number }
const POSE: Record<SpotKey, Pose> = {
  pages: { tall: 1.12, wide: 0.86, x: 0, y: -0.06, z: 0.04, yaw: -0.3, lean: 0.12, depth: 2 },
  sound: { tall: 1, wide: 0.76, x: 0, y: -0.02, z: 0.06, yaw: -0.44, lean: 0.12, depth: 2 },
  film: { tall: 0.96, wide: 0.96, x: 0.1, y: 0.1, z: 0.04, yaw: -0.3, lean: 0.08, depth: 1.8 },
  picture: { tall: 0.8, wide: 0.76, x: -0.058, y: 0.03, z: 0.06, yaw: -0.44, lean: 0.07, depth: 3 },
};
const EYE = 15, FRONT = 2.6, FIRST: SpotKey[] = ["picture", "pages", "sound", "film"];

/** Built one piece at a time with a breath in between, so the page never stops for it. Null when it was not wanted any more. */
export async function createRoom(o: RoomOptions): Promise<RoomHandle | null> {
  const { canvas, area, calm } = o, dots = () => Math.min(window.devicePixelRatio || 1, area.clientWidth > 700 ? 1.25 : 1.5);
  let best = dots(), ratio = best;
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }), canvas, ratio);
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false; renderer.debug.checkShaderErrors = false;

  const scene = new THREE.Scene(), env = sharedStudio(renderer); scene.environment = env.texture; scene.environmentIntensity = 0.5;
  const camera = new THREE.PerspectiveCamera(30, 1, 1, 80), key = new THREE.DirectionalLight("#fff3e2", 2.35), shine = new THREE.Vector3(-0.42, 0.6, 1).normalize(), boxShine = new THREE.Vector3(-5, 6.6, 10).normalize();
  key.castShadow = true; key.shadow.mapSize.set(1536, 1536); key.shadow.bias = -0.0008; key.shadow.normalBias = 0.03; key.shadow.radius = 2.4;
  const bounce = new THREE.HemisphereLight("#ffffff", "#ffe7d6", 0.95), under = new THREE.Color("#ffe7d6"), boxUnder = new THREE.Color("#f2552c"); scene.add(key, key.target, bounce);
  const shade = makeShade(renderer), white = makeWhite(SPOTS.map((s) => s.wall), shade.hush); scene.add(white.mask, white.over);

  const players: Player[] = [], rooms: ReturnType<typeof makeRoom>[] = [];
  const quit = () => { players.forEach((p) => p.free()); shade.free(); freeAll(scene); scene.clear(); key.dispose(); env.dispose(); letGo(renderer); return null; };
  for (const k of FIRST) {
    await breath(); if (o.over()) return quit();
    const i = SPOTS.findIndex((s) => s.key === k), p = k === "picture" ? picture() : await piece(SPOTS[i].path).catch((e) => { quit(); throw e; }); players[i] = p; scene.add(p.root); if (o.over()) return quit();
    rooms[i] = makeRoom(POSE[k].depth, SPOTS[i], newTint()); scene.add(rooms[i].mesh);
  }
  const sky = clouds(); scene.add(sky.root);
  await breath(); if (o.over()) return quit();

  const spots = SPOTS.map((s, i) => ({
    ...POSE[s.key], key: s.key, reach: s.reach, player: players[i], room: rooms[i], place: { x: 0, y: 0, w: 1, h: 1, r: [0.1, 0.1, 0.1, 0.1] } as Cut, order: FIRST.indexOf(s.key), scale: 1, lift: 0, shape: "",
    grow: new Spring(0, 160, 13), out: new Spring(0, 110, 11), pop: new Spring(1, 105, 10.5), spin: new Spring(0, 70, 9), open: new Spring(0, 120, 13),
    feel: { px: 0, py: 0, near: 0, job: 0, open: 0, held: false, time: 0, calm } as PieceFeel, wait: 0, hot: false,
  }));
  type One = (typeof spots)[number];
  const springsOf = (s: One) => [s.grow, s.out, s.pop, s.spin, s.open], doorOf = spots.find((s) => s.key === "picture")!;

  /* ---------- Size ---------- */
  let W = 1, H = 1, unit = 100, high = 2;
  const eye = { x: new Spring(0, 42, 12), y: new Spring(0, 42, 12) }, sun = { x: new Spring(0, 30, 11), y: new Spring(0, 30, 11) };
  /** How the box's own drawing looks at the picture: this is where ours has to end up. See frameIn and components/home/objects/room.ts. */
  const end = { x: 0, y: 0, scale: 1, yaw: -0.52, eyeX: 0, eyeY: 0, eyeZ: EYE };
  let view = o.view();
  const across = (px: number) => (px - W / 2) / unit, upward = (px: number) => (H / 2 - px) / unit;
  const measure = () => {
    const now = o.layout(); unit = Math.max(8, now.unit); W = Math.max(1, canvas.clientWidth); H = Math.max(1, canvas.clientHeight);
    if (dots() !== best) ratio = best = dots();
    renderer.setPixelRatio(ratio); renderer.setSize(W, H, false); white.fill(W / unit, H / unit);
    let left = 1e3, right = -1e3, top = -1e3, foot = 1e3;
    for (const s of spots) {
      const p = now.places.find((q) => q.key === s.key); if (!p) continue;
      s.place = { x: across(p.x + p.w / 2), y: upward(p.y + p.h / 2), w: p.w / unit, h: p.h / unit, r: p.r.map((n) => n / unit) as Cut["r"] };
      const c = s.place, size = s.player.size; s.shape = "";
      // Little room left under the door: what stands in it comes up, or the window would cut it off.
      s.lift = s === doorOf ? clamp(0.17 - now.under / p.h, 0, 0.125) : 0;
      // A long low hole gets a taller thing, a narrow door a wider one.
      const tall = s.tall * (c.w > c.h * 2.4 ? 1.14 : s === doorOf ? mixNum(0.8, 1, clamp((c.h / c.w - 0.75) / 0.35)) : 1), wide = s.wide * (s === doorOf ? mixNum(1, 1.13, clamp((c.h / c.w - 1.2) / 0.4)) : 1);
      s.scale = Math.min((tall * c.h) / size.y, (wide * c.w) / (size.x * Math.cos(s.yaw) + size.z * Math.abs(Math.sin(s.yaw)) * 0.6));
      left = Math.min(left, c.x - c.w / 2); right = Math.max(right, c.x + c.w / 2); top = Math.max(top, c.y + c.h / 2); foot = Math.min(foot, c.y - c.h / 2);
    }
    // In a tall window the eye comes down a little, or it would look at the door from far above.
    high = Math.min(top - 0.2, foot + 9); view = o.view();
    const b = view.box;
    if (b.w > 2) {
      const clear = b.h - now.top - now.base, sunk = clamp((innerHeight * 0.45 - b.y) / (b.h + innerHeight * 0.3)), pitch = 0.125 + sunk * 0.2, metre = b.h / Math.max((2.72 * b.h) / clear, (4.25 * b.h) / b.w) / (1 + sunk * 0.12);
      const mid = upward(b.y + now.top + clear / 2), far = b.h / 2 / Math.tan((21 * Math.PI) / 360) / unit;
      Object.assign(end, { x: across(b.x + b.w / 2), y: mid - (1.12 * Math.cos(pitch) * metre) / unit, scale: (1.11 * metre) / unit, yaw: -0.52 - sunk * 0.28, eyeX: across(b.x + b.w / 2), eyeY: mid + Math.sin(pitch) * far, eyeZ: Math.cos(pitch) * far });
      left = Math.min(left, across(b.x)); right = Math.max(right, across(b.x + b.w)); top = Math.max(top, upward(b.y));
    }
    // The light looks at just the part of the wall that has holes.
    const mid = new THREE.Vector3((left + right) / 2, (top + foot) / 2, 0); key.target.position.copy(mid); aimLamp();
    const cam = key.shadow.camera, at = new THREE.Vector3(); cam.position.copy(key.position); cam.lookAt(mid); cam.updateMatrixWorld(); const inv = cam.matrixWorld.clone().invert(); let x = 0, y = 0;
    for (const a of [left - 0.5, right + 0.9]) for (const b of [foot - 0.9, top + 0.7]) for (const c of [-2.2, FRONT]) { at.set(a, b, c).applyMatrix4(inv); x = Math.max(x, Math.abs(at.x)); y = Math.max(y, Math.abs(at.y)); }
    x += 0.3; y += 0.3; Object.assign(cam, { left: -x, right: x, top: y, bottom: -y, near: 1, far: 25 }); cam.updateProjectionMatrix();
    wake(400);
  };
  const dir = new THREE.Vector3();
  const aimLamp = () => { dir.set(shine.x - sun.x.x, shine.y + sun.y.x, shine.z).lerp(boxShine, view.k).normalize(); bounce.groundColor.copy(under).lerp(boxUnder, view.k); key.position.copy(key.target.position).addScaledVector(dir, 13); white.light.value.copy(dir); };
  /** The eye moves behind the window, the window stays where it is: so the holes keep their place in the words, and only what is deeper or nearer slides. */
  const look = () => {
    const k = view.k, z = mixNum(EYE, end.eyeZ, k), n = camera.near / z, w = W / unit / 2, h = H / unit / 2, x = mixNum(eye.x.x, end.eyeX, k), y = mixNum(eye.y.x, end.eyeY, k);
    camera.position.set(x, y, z); camera.projectionMatrix.makePerspective((-w - x) * n, (w - x) * n, (h - y) * n, (-h - y) * n, camera.near, camera.far); camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert(); camera.updateMatrixWorld();
  };

  /* ---------- Pointer ---------- */
  const at = new THREE.Vector3(), pointer = { x: 0, y: 0, vx: 0, inside: false, on: null as string | null }, ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), nrm = new THREE.Vector3(), mid = new THREE.Vector3(), front = new THREE.Vector3(0, 0, 1);
  let chosen: SpotKey | null = null, expecting = false, idle = 0, turnOf = 3;
  const onFace = (p: Player) => {
    mid.set(0, p.size.y / 2, 0).applyMatrix4(p.root.matrixWorld); nrm.set(0, 0, 1).transformDirection(p.root.matrixWorld).lerp(front, 0.5).normalize(); plane.setFromNormalAndCoplanarPoint(nrm, mid);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    const l = p.root.worldToLocal(hit); l.y -= p.size.y / 2; return l;
  };
  const spotOf = (e: Event) => (e.target as HTMLElement).closest<HTMLElement>("[data-spot]")?.dataset.spot ?? null;
  const move = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const b = canvas.getBoundingClientRect(), x = e.clientX - b.left; if (pointer.inside) pointer.vx = clamp(pointer.vx + (x - pointer.x) * 0.02, -2, 2);
    pointer.x = x; pointer.y = e.clientY - b.top; pointer.inside = true; pointer.on = spotOf(e); idle = 0; wake(900);
  };
  const leave = () => { pointer.inside = false; pointer.on = null; wake(1500); };
  const down = (e: PointerEvent) => { const on = e.button ? null : spotOf(e), s = spots.find((q) => q.key === on); if (s) { s.pop.v -= 2.2; s.out.v -= 2; wake(1200); } };
  area.addEventListener("pointermove", move, { passive: true }); area.addEventListener("pointerleave", leave); area.addEventListener("pointerdown", down, { passive: true });

  /* ---------- Scroll ---------- */
  let past = 0, coast = 0;
  const scrolled = () => { if (o.over()) return; past = clamp(-area.getBoundingClientRect().top / Math.max(1, H)); coast = performance.now() + 500; wake(o.view().e > 0 ? 90 : 1); };
  window.addEventListener("scroll", scrolled, { passive: true });

  /* ---------- Frame ---------- */
  let raf = 0, last = 0, awake = 0, seen = true, dead = false, started = false, time = 0, slow = 0, quick = 0, fell = false, share = 1, owed = 0, clock = 9, stale = 0, fresh = false;
  const wake = (ms: number) => { awake = Math.max(awake, performance.now() + ms); if (!raf && seen && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); } };

  const update = (dt: number) => {
    time += dt; clock += dt; idle += dt; view = o.view(); const { k, e } = view;
    const live = pointer.inside && !calm, roam = calm || live ? 0 : 1, nx = live ? (pointer.x / W) * 2 - 1 : 0, ny = live ? (pointer.y / H) * 2 - 1 : 0;
    eye.x.to = nx * 1.7 + roam * Math.sin(time * 0.42) * 0.7; eye.y.to = high - ny * 1.1 + roam * Math.sin(time * 0.31) * 0.3 - (calm ? 0 : past * 5); sun.x.to = nx * 0.16; sun.y.to = -ny * 0.1;
    [eye.x, eye.y, sun.x, sun.y].forEach((q) => q.step(dt));
    look(); aimLamp(); ndc.set((pointer.x / W) * 2 - 1, 1 - (pointer.y / H) * 2); ray.setFromCamera(ndc, camera);
    // Nobody there: now and then one of them does its trick by itself.
    if (!calm && !expecting && !chosen && performance.now() < awake + 25000 && idle > 2.4 && clock > 3 && !e) { idle = 0; const s = spots[(turnOf = (turnOf + 1) % spots.length)]; if (!s.hot) { s.player.job(true); s.wait = 1.5; s.pop.v += 0.9; } }
    const wx = across(pointer.x), wy = upward(pointer.y);
    spots.forEach((s, i) => {
      const c = s.place, p = s.player, f = s.feel, door = s === doorOf && e > 0 ? view.door : null, [sx, sy] = door ? [0, 0] : view.shift(s.key), dx = sx / unit, dy = -sy / unit;
      const [up, side, low, back] = s.reach, far = live && !e ? Math.hypot(Math.max(0, wx - c.x - c.w / 2 - side * c.h, c.x - c.w / 2 - back * c.h - wx), Math.max(0, wy - c.y - c.h / 2 - up * c.h, c.y - c.h / 2 - low * c.h - wy)) : 9, hot = (live && !e && pointer.on === s.key) || chosen === s.key;
      if (hot !== s.hot) { s.hot = hot; if (hot) { s.pop.v += 1.2; p.job(true); } else p.job(false); }
      if (s.wait > 0 && (s.wait -= dt) <= 0 && !hot) p.job(false);
      const on = clock > 0.02 + s.order * 0.11; s.pop.to = on ? 1 : 0; s.spin.to = on ? 0 : 1;
      s.grow.to = hot ? 1 : expecting ? 0.8 : 0; s.out.to = (hot ? 1 : clamp(1 - far / 1.6) * 0.45) + (expecting && !calm ? 0.7 : 0); s.open.to = expecting ? 1 : 0;
      springsOf(s).forEach((q) => q.step(dt));
      // The hole.
      const more = s.grow.x * 0.055 * (1 - k), w = (door ? door.w / unit : c.w) + more, h = (door ? door.h / unit : c.h) + more, cap = Math.min(w, h) / 2 - 0.001;
      const cut: Cut = { x: door ? across(door.x + door.w / 2) : c.x + dx, y: door ? upward(door.y + door.h / 2) : c.y + dy, w, h, r: (door ? door.r.map((r) => r / unit) : c.r).map((r) => clamp(r + more / 2, 0.004, Math.max(0.005, cap))) as Cut["r"] };
      // Its white edge is gone before the box shows through, the soft lip goes with the last of the way.
      const thick = door ? 1 - clamp(k * 1.25 - 0.25) : 1, lip = door ? 1 - clamp((e - 0.6) / 0.38) : 1, shape = `${cut.x.toFixed(4)} ${cut.y.toFixed(4)} ${w.toFixed(4)} ${h.toFixed(4)} ${thick.toFixed(3)} ${lip.toFixed(3)}`;
      if (shape !== s.shape) { s.shape = shape; s.room.shape(cut, thick); white.set(i, cut, lip); }
      // Behind the box's own picture nobody sees this one any more.
      const shown = !door || view.show < 1; s.room.mesh.visible = shown;
      // What lives in it.
      f.near = 0;
      if (live) { const l = onFace(p); if (l) { f.near = clamp(1 - Math.hypot(Math.max(0, Math.abs(l.x) - p.size.x / 2), Math.max(0, Math.abs(l.y) - p.size.y / 2)) / 1.4); f.px = clamp(l.x, -3.4, 3.4); f.py = clamp(l.y, -2.6, 2.6); } } else { f.px *= Math.exp(-dt * 6); f.py *= Math.exp(-dt * 6); }
      // On its way into the box it stands as the box's own does, whatever the cursor says.
      if (door) { f.near *= 1 - k; f.px *= 1 - k; f.py *= 1 - k; }
      f.open = clamp(s.open.x, 0, 1.2); f.time = time; p.step(dt, f);
      const pop = Math.max(0, s.pop.x), size = s.scale * Math.max(0.001, mixNum(0.35, 1, pop)) * (1 + s.out.x * 0.045), foot = c.y - c.h / 2;
      p.root.visible = pop > 0.02 && shown; p.root.scale.setScalar(Math.max(0.001, size));
      p.root.position.set(c.x + dx + s.x * Math.min(c.h, c.w * 1.24), dy + foot + (s.y + s.lift) * c.h + s.out.x * 0.04 * c.h, s.z * c.h + mixNum(-s.depth * 0.75, 0, pop) + s.out.x * 0.32);
      p.root.rotation.set(s.lean + s.out.x * 0.05, s.yaw * (1 - s.out.x * 0.35) + s.spin.x * 1.5, 0);
      if (door) { p.root.position.lerp(at.set(end.x, end.y, 0), k); p.root.scale.setScalar(mixNum(p.root.scale.x, end.scale, k)); p.root.rotation.set(p.root.rotation.x * (1 - k), mixNum(p.root.rotation.y, end.yaw, k), 0); }
    });
    pointer.vx *= Math.exp(-dt * 5);
    // The clouds are pulled up on their threads when the door goes.
    const d = view.door, dw = d.w / unit, dh = d.h / unit, cx = across(d.x + d.w / 2), cy = upward(d.y + d.h / 2), span = Math.min(doorOf.place.w, doorOf.place.h * 0.9), gone = 1 - clamp(doorOf.pop.x) * (1 - clamp(k * 1.5));
    sky.root.visible = gone < 0.98;
    sky.all.forEach((q, i) => {
      q.swing.to = calm ? 0 : Math.sin(time * 0.7 + i * 2.1) * 0.035; if (live) q.swing.v += pointer.vx * dt * (1.4 + i * 0.5); q.swing.step(dt);
      // Deeper things are seen nearer to the middle of the eye: hung a little aside, they look as if they were where they should be.
      const back = 1 - q.z / EYE, x = (cx + q.x * dw) * back, r = Math.min(dw / 2 - 0.01, d.r[0] / unit), roof = cy + dh / 2 - r + Math.sqrt(Math.max(0, r * r - Math.max(0, Math.abs(x - cx) - dw / 2 + r) ** 2)), long = Math.max(0.05, roof - high - (cy + q.y * dh - high) * back);
      q.nail.position.set(x, roof + 0.5, q.z); q.nail.rotation.z = q.swing.x;
      q.o.position.y = -0.5 - long * (1 - gone * 0.8); q.o.scale.setScalar(q.size * span * 0.62 * (1 - gone * gone)); q.thread.scale.y = 0.5 + long * (1 - gone * 0.8);
    });
  };
  const settle = () => { [eye.x, eye.y, sun.x, sun.y, ...sky.all.map((q) => q.swing)].forEach((q) => q.set(q.to)); spots.forEach((s) => { springsOf(s).forEach((q) => q.set(q.to)); s.player.settle(); }); };
  /** The soft shadows come from the last shadow map, one picture late: nobody sees that while it moves, and `twice` is for when nothing will follow. */
  const paint = (shadows: boolean, twice = false) => {
    for (let i = twice ? 1 : 0; i >= 0; i--) { if (fresh) { fresh = false; shade.run(key); } if (shadows) renderer.shadowMap.needsUpdate = fresh = true; renderer.render(scene, camera); }
  };

  const frame = (now: number) => {
    raf = 0; if (dead || !seen) return;
    const gap = now - last; last = now; const beat = turn(now), whole = view.e >= 1 && o.view().e >= 1, coasting = now < coast && now >= awake && (!o.view().e || whole);
    // The box has taken over: nothing of this can be seen.
    if (whole && now > coast) return;
    if (coasting) { raf = requestAnimationFrame(frame); if (share < 0.12 || beat % 2) { owed += gap; return; } }
    const moving = now < awake || clock < 1.6 || spots.some((s) => s.wait > 0 || s.player.busy() || springsOf(s).some((q) => q.busy)) || eye.x.busy || eye.y.busy;
    if (!moving && (calm || now > awake + 25000)) { paint(false); return; }
    if (!raf) raf = requestAnimationFrame(frame);
    if (!moving && (share < 0.12 || gap + owed < 31)) { owed = Math.min(owed + gap, 50); return; }
    // Too slow for this computer: a little coarser. Back up when it has been easy for a while, but only once.
    if (moving && gap > 24 && gap < 90) { quick = Math.min(quick, 0); if (++slow > 50 && ratio > 0.85) { slow = 0; fell = true; ratio = Math.max(0.85, ratio - 0.2); measure(); } }
    else { slow = Math.max(0, slow - 0.5); if (moving && gap < 18 && ratio < best && ++quick > 900 && fell) { quick = -1e9; ratio = best; measure(); } }
    let t = Math.min((gap + owed) / 1000, 0.05); owed = 0;
    if (calm) { clock = 9; update(t); settle(); update(0); } else while (t > 0) { const s = Math.min(t, 0.01); update(s); t -= s; }
    if (!coasting || ++stale > 2) { stale = 0; paint(true, calm); } else paint(false);
  };

  const eyes = new IntersectionObserver(([e]) => { seen = e.isIntersecting; share = e.intersectionRatio; if (seen) wake(0); else if (raf) { cancelAnimationFrame(raf); raf = 0; } }, { threshold: [0, 0.12, 0.4] });
  const handle: RoomHandle = {
    start(pop) {
      if (pop && !calm && !view.e) { clock = 0; spots.forEach((s) => { s.pop.set(0); s.spin.set(1); s.player.root.visible = false; }); }
      update(0); paint(true, true); started = true; eyes.observe(canvas); last = performance.now(); wake(2600);
    },
    measure, expect(on) { expecting = on; wake(1500); },
    hold(k, c) { spots.forEach((s) => s.player.hold?.(s.key === k ? c : null)); const s = spots.find((q) => q.key === k); if (s) { s.pop.v += 3; s.player.job(true); s.wait = 1; } wake(2500); },
    look(k) { chosen = k; wake(1500); },
    free() {
      dead = true; cancelAnimationFrame(raf); eyes.disconnect(); window.removeEventListener("scroll", scrolled);
      area.removeEventListener("pointermove", move); area.removeEventListener("pointerleave", leave); area.removeEventListener("pointerdown", down); quit();
    },
  };
  // Everything in its place once, so that the first picture is the real one.
  measure(); for (let i = 0; i < 3; i++) { update(i ? 0 : 0.001); settle(); } update(0); shade.warm();
  await compiled(renderer, scene, camera); await breath();
  if (o.over()) { handle.free(); return null; }
  // The card gets one thing at a time, and also what is still hidden in it: seen for the first time later on, it would make the page wait.
  for (const s of spots) {
    const tucked: THREE.Object3D[] = []; s.player.root.traverse((q) => { if (!q.visible) { tucked.push(q); q.visible = true; } });
    spots.forEach((q) => (q.player.root.visible = q === s)); renderer.setScissorTest(true); renderer.setScissor(0, 0, 2, 2); paint(true); renderer.setScissorTest(false);
    tucked.forEach((q) => (q.visible = false)); await drawn(renderer.getContext()); if (o.over()) { handle.free(); return null; }
  }
  return handle;
}
