/** A day of credits: ten coins in a tray, the things they can buy, and the tower a job takes. */
import * as THREE from "three";
import { INK, clamp, clay, contact, cushion, dropHush, frameIn, freeAll, mixNum, newTint, paint, roundedRect, slab, softFloor, Spring, sharedStudio, turn } from "@/components/clay/kit";
import { COIN, coinShape, makeMini, mesh, type Look, type MiniKind } from "./minis";
import { breath, compiled, letGo, seated } from "../../objects/kept";

export const ROOM = { lit: "#fff5e1", floor: "#fbe7c6", deep: "#f4d9ab", clay: "#f1d8ac", shade: "#8a5a1c" };
const DAY = 10, SPARE = 8, T = COIN.t, R = COIN.r, PITCH = 1.17, TOP = 0.42, WELL = 0.24;

export interface PurseOptions {
  canvas: HTMLCanvasElement; area: HTMLElement; calm: boolean; things: MiniKind[];
  onReady(): void;
  /** Somebody pressed one of the things. */
  onPick(job: number): void;
  /** Coins lying in the tray right now. */
  onLeft(count: number): void;
}
export interface PurseHandle {
  /** 0 to 1: how far the panel has come up the window. The coins fall in one by one, and go back up. */
  arrive(p: number): void;
  spend(job: number, cost: number): void;
  free(): void;
}

type Mode = "hidden" | "drop" | "up" | "rest" | "hop" | "free" | "held";
interface Coin { p: THREE.Vector3; v: THREE.Vector3; home: THREE.Vector3; level: number; next: { to: THREE.Vector3; level: number } | null; mode: Mode; wait: number; u: number; from: THREE.Vector3; high: number; a: number; a0: number; a1: number; av: number; axis: number; face: number; age: number; inTray: boolean; sq: Spring; lift: Spring; wx: Spring; wz: Spring }
interface Plan { tray: [number, number]; tower: [number, number]; front: [number, number, number]; back: [number, number, number][]; row: [number, number, number][]; tall: number; across: number; mid: number; pitch: number; left: number; right: number }

const WIDE: Plan = { tray: [-3.05, 0.6], tower: [0.92, 1.6], front: [3.35, 0.3, 2.4], back: [[5.95, -1.9, 1.55], [7.05, 0.5, 1.45]], row: [[1.55, -0.4, 1.75], [3.95, -0.4, 1.75], [6.25, -0.4, 1.75]], tall: 3.6, across: 13.9, mid: 0.9, pitch: 0.58, left: -6.8, right: 7 };
const NARROW: Plan = { tray: [0, 1.75], tower: [2.6, -0.75], front: [0.4, -1.4, 1.75], back: [[-2.0, -1.9, 1.2], [-1.4, -3.2, 0.01]], row: [[-2.1, -1.7, 1.25], [0, -1.7, 1.25], [2.1, -1.7, 1.25]], tall: 6, across: 7, mid: 0.55, pitch: 0.6, left: -3.1, right: 3.1 };

/** Built one piece at a time, with the page getting its turn in between. Null if nobody wants it any more by then. */
export async function createPurse(o: PurseOptions, over: () => boolean): Promise<PurseHandle | null> {
  const { canvas, area, calm } = o;
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }), canvas, Math.min(window.devicePixelRatio || 1, area.clientWidth > 700 ? 1.2 : 1.5));
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  let ratio = Math.min(window.devicePixelRatio || 1, area.clientWidth > 700 ? 1.2 : 1.5);
  const scene = new THREE.Scene(), env = sharedStudio(renderer); scene.environment = env.texture; scene.environmentIntensity = 0.5;
  const camera = new THREE.PerspectiveCamera(21, 2, 1, 80);
  const key = new THREE.DirectionalLight("#fff3e2", 2.35); key.position.set(-5.4, 8.4, 7.4); key.target.position.set(0.3, 0, -0.3); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -8.2, right: 8.2, top: 5.4, bottom: -5, near: 1, far: 26 }); key.shadow.bias = -0.0006; key.shadow.normalBias = 0.035; key.shadow.radius = 2.4;
  scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", ROOM.floor, 0.85));
  const floor = softFloor(26, 0.14), fm = floor.material as THREE.ShadowMaterial; fm.color.set(ROOM.shade); fm.opacity = 0.5; scene.add(floor);
  const rug = (w: number, d: number, dark = 0.42) => { const m = contact(w, d), b = m.material as THREE.MeshBasicMaterial; b.color.set(ROOM.shade); b.opacity = dark; m.position.y = 0.004; scene.add(m); return m; };

  const quit = () => { freeAll(scene); dropHush(); key.dispose(); env.dispose(); letGo(renderer); return null; };
  await breath(); if (over()) return quit();

  /* ---------- The tray: ten round wells ---------- */
  const plain = newTint(), painted = clay({ painted: true, tint: plain, rough: 0.66 }), tray = new THREE.Group(); scene.add(tray);
  const TW = PITCH * 5 + 0.42, TD = PITCH * 2 + 0.42, wellAt = (i: number): [number, number] => [((i % 5) - 2) * PITCH, (Math.floor(i / 5) - 0.5) * PITCH];
  {
    const outline = roundedRect(TW, TD, 0.62, 12, 9).p, s = new THREE.Shape(outline);
    for (let i = 0; i < DAY; i++) { const [x, z] = wellAt(i), h = new THREE.Path(); h.absarc(x, -z, R + 0.045, 0, Math.PI * 2, true); s.holes.push(h); }
    const top = mesh(paint(slab(s, TOP, 0.07, 30).rotateX(-Math.PI / 2).translate(0, TOP / 2, 0), INK.pine), painted);
    const base = mesh(paint(cushion(roundedRect(TW - 0.14, TD - 0.14, 0.56, 8, 2), 0.16, 0.05, 0, 1, 3).rotateX(-Math.PI / 2).translate(0, WELL - 0.08, 0), INK.deep), painted); base.castShadow = false;
    tray.add(top, base);
  }
  const trayRug = rug(TW * 1.22, TD * 1.5), towerRug = rug(2, 1.7, 0);

  await breath(); if (over()) return quit();

  /* ---------- Coins ---------- */
  const shape = coinShape(), coins = new THREE.InstancedMesh(shape, clay({ painted: true, tint: plain, rough: 0.46 }), DAY);
  const ghost = coinShape("#f4dfb8", ROOM.clay, "#e2c18a"), spare = new THREE.InstancedMesh(ghost, clay({ painted: true, tint: plain, rough: 0.7 }), SPARE);
  for (const m of [coins, spare]) { m.castShadow = m.receiveShadow = true; m.frustumCulled = false; scene.add(m); }
  const list: Coin[] = Array.from({ length: DAY }, (_, i) => ({
    p: new THREE.Vector3(0, 9, 0), v: new THREE.Vector3(), home: new THREE.Vector3(), level: -1, next: null, mode: "hidden", wait: 0, u: 0, from: new THREE.Vector3(), high: 1, a: 0, a0: 0, a1: 0, av: 0, axis: 0, face: Math.sin(i * 7.7) * 0.35, age: 0, inTray: false,
    sq: new Spring(1, 320, 13), lift: new Spring(0, 200, 13), wx: new Spring(0, 260, 9), wz: new Spring(0, 260, 9),
  }));
  const spares = Array.from({ length: SPARE }, (_, i) => ({ s: new Spring(0, 190, 12), wait: 0, on: false, face: Math.cos(i * 5.1) * 0.4 }));
  const bend = { x: new Spring(0, 70, 4.6), z: new Spring(0, 70, 4.6) }, dip = new Spring(0, 240, 14), tip = new Spring(0, 120, 9);

  /* ---------- What they buy ---------- */
  await breath(); if (over()) return quit();
  const minis: ReturnType<typeof makeMini>[] = [];
  for (const kind of o.things) { const mini = makeMini(kind); mini.tint.color.value.set(ROOM.clay); scene.add(mini.root); minis.push(mini); await breath(); if (over()) return quit(); }
  const things = minis.map((mini) => {
    return { mini, rug: rug(1.9, 1.1, 0.4), x: new Spring(0, 70, 12), z: new Spring(0, 70, 13), s: new Spring(1, 90, 12), f: new Spring(0, 90, 15), look: new Spring(0, 90, 13), eye: { px: 0, py: 0, near: 0, rush: 0 } as Look };
  });

  let W = 1, H = 1, plan = WIDE, job = -1, cost = 0, arrived = 0, lastDrop = 0, left = -1, clearTop = 40, clearBase = 130;
  const seat = (i: number): { to: THREE.Vector3; level: number } => {
    const taken = Math.min(cost, DAY), level = DAY - 1 - i;
    if (level < taken) return { to: new THREE.Vector3(plan.tower[0] + Math.sin(i * 4.3) * 0.035, T / 2 + level * T, plan.tower[1] + Math.cos(i * 3.1) * 0.03), level };
    const [x, z] = wellAt(i); return { to: new THREE.Vector3(plan.tray[0] + x, WELL + T / 2, plan.tray[1] + z), level: -1 };
  };
  const hop = (c: Coin, seatTo: { to: THREE.Vector3; level: number }, wait = 0, flips = 1, high = 1.1) => {
    c.next = null; c.from.copy(c.p); c.home.copy(seatTo.to); c.level = seatTo.level; c.mode = "hop"; c.wait = wait; c.u = 0; c.v.set(0, 0, 0);
    c.high = high + Math.abs(c.home.y - c.p.y) * 0.5; c.axis = Math.atan2(c.home.z - c.p.z, c.home.x - c.p.x) + Math.PI / 2; c.a0 = c.a % Math.PI; c.a1 = Math.PI * (Math.round(c.a0 / Math.PI) + 2 * flips);
  };
  const place = (snap = false) => {
    const all = list.map((c, i) => ({ c, i, s: seat(i) }));
    // Coins leave for the tower from the bottom up, and come home from the top down.
    const going = all.filter(({ c, s }) => s.level !== (c.next?.level ?? c.level) || snap).sort((a, b) => (a.s.level >= 0 ? a.s.level - b.s.level : b.c.level - a.c.level));
    going.forEach(({ c, s }, k) => {
      if (snap || calm || c.mode === "hidden" || c.mode === "up") { c.home.copy(s.to); c.level = s.level; c.next = null; if (snap || calm) { if (c.mode !== "hidden" && c.mode !== "up") { c.mode = "rest"; c.p.copy(c.home); c.a = 0; c.inTray = c.level < 0; } } }
      else if (c.mode === "drop") c.next = s;
      else hop(c, s, k * 0.075);
    });
    const short = Math.max(0, cost - DAY), from = going.length ? going.length * 0.075 + 0.55 : 0.05;
    spares.forEach((q, k) => { const on = k < short; if (on !== q.on) { q.on = on; q.wait = on ? from + k * 0.07 : 0; } if (calm) { q.wait = 0; q.s.set(on ? 1 : 0); } });
  };
  const arrange = (snap = false) => {
    let b = 0;
    things.forEach((t, i) => {
      const [x, z, s] = job < 0 ? plan.row[i] : i === job ? plan.front : plan.back[b++];
      t.x.to = x; t.z.to = z; t.s.to = s; t.f.to = i === job ? 1 : 0; if (snap) [t.x, t.z, t.s, t.f].forEach((q) => q.set(q.to));
    });
    tray.position.set(plan.tray[0], 0, plan.tray[1]); trayRug.position.x = plan.tray[0]; trayRug.position.z = plan.tray[1] + 0.1; towerRug.position.x = plan.tower[0]; towerRug.position.z = plan.tower[1];
  };

  /* ---------- Size ---------- */
  const eye = { pitch: new Spring(0, 40, 12), turn: new Spring(0, 40, 11) };
  const size = () => {
    W = Math.max(1, canvas.clientWidth); H = Math.max(1, canvas.clientHeight);
    const style = getComputedStyle(area); clearTop = parseFloat(style.getPropertyValue("--top")) || 40; clearBase = parseFloat(style.getPropertyValue("--base")) || 130;
    const next = W / H > 1.15 ? WIDE : NARROW, changed = next !== plan || !started; plan = next;
    renderer.setPixelRatio(ratio); renderer.setSize(W, H, false);
    if (changed) { place(true); arrange(true); }
    wake(300);
  };
  const setCamera = () => frameIn(camera, W, H, { top: clearTop, base: clearBase, tall: plan.tall, across: plan.across, mid: plan.mid, pitch: plan.pitch + eye.pitch.x, turn: eye.turn.x });

  /* ---------- Pointer ---------- */
  const pointer = { x: 0, y: 0, inside: false, down: false, id: -1, moved: 0 }, ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), flat = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), upright = new THREE.Plane(), ground = new THREE.Vector3(), hit = new THREE.Vector3(), mid = new THREE.Vector3(), nrm = new THREE.Vector3(), grip = new THREE.Vector3();
  let held: Coin | null = null, hoverCoin = -1, hoverThing = -1, pressed = -1;
  const aim = () => { ndc.set((pointer.x / W) * 2 - 1, -(pointer.y / H) * 2 + 1); ray.setFromCamera(ndc, camera); flat.constant = -TOP; if (!ray.ray.intersectPlane(flat, ground)) ground.set(99, 0, 99); };
  const under = () => {
    aim(); hoverCoin = -1; hoverThing = -1; let depth = 1e9;
    list.forEach((c, i) => { if (c.mode !== "rest") return; const d = ray.ray.distanceToPoint(c.p); if (d < R * 0.86) { const f = c.p.distanceTo(camera.position); if (f < depth) { depth = f; hoverCoin = i; } } });
    if (hoverCoin < 0) things.forEach((t, i) => { const l = onThing(i); if (l && Math.abs(l.x) < t.mini.w / 2 + 0.05 && Math.abs(l.y) < t.mini.h / 2 + 0.05) { const f = hit.distanceTo(camera.position); if (f < depth) { depth = f; hoverThing = i; } } });
  };
  const onThing = (i: number) => {
    const t = things[i]; mid.set(0, t.mini.h / 2, 0).applyMatrix4(t.mini.root.matrixWorld); camera.getWorldDirection(nrm).negate(); nrm.y = 0; nrm.normalize();
    upright.setFromNormalAndCoplanarPoint(nrm, mid); if (!ray.ray.intersectPlane(upright, hit)) return null;
    const l = t.mini.root.worldToLocal(hit.clone()); l.y -= t.mini.h / 2; return l;
  };
  const at = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top; };
  const control = (e: Event) => (e.target as HTMLElement).closest("a,button,input,label") !== null;
  const reach = () => { flat.constant = -1.15; if (ray.ray.intersectPlane(flat, grip)) grip.set(clamp(grip.x, plan.left, plan.right), 1.15, clamp(grip.z, -2.6, 2.9)); };
  const move = (e: PointerEvent) => {
    at(e); pointer.inside = true; pointer.moved += Math.hypot(e.movementX, e.movementY); wake(700);
    if (held) { aim(); reach(); if (held.mode === "rest" && pointer.moved > 6) { held.mode = "held"; held.inTray = false; } return; }
    if (e.pointerType === "touch") return;
    if (control(e)) { hoverCoin = hoverThing = -1; } else under();
    area.style.cursor = hoverCoin >= 0 ? "grab" : hoverThing >= 0 ? "pointer" : "";
  };
  const down = (e: PointerEvent) => {
    if (e.button || control(e)) return;
    at(e); pointer.inside = true; pointer.moved = 0; under(); wake(1200);
    if (hoverCoin >= 0) { held = list[hoverCoin]; held.sq.v -= 6; pointer.id = e.pointerId; reach(); area.style.cursor = "grabbing"; }
    else if (hoverThing >= 0) { pressed = hoverThing; things[pressed].mini.poke(0.8); }
    if (e.pointerType === "mouse" && (held || pressed >= 0)) { area.setPointerCapture(e.pointerId); e.preventDefault(); }
  };
  const up = (e: PointerEvent) => {
    if (held) {
      const c = held; held = null;
      if (c.mode === "held") {
        // Let go: it keeps the speed of the hand.
        c.v.multiplyScalar(0.92); const fast = Math.hypot(c.v.x, c.v.z); if (fast > 13) { c.v.x *= 13 / fast; c.v.z *= 13 / fast; } c.v.y = clamp(fast * 0.32 + 1, 1, 5);
        c.axis = Math.atan2(c.v.z, c.v.x) + Math.PI / 2; c.av = clamp(fast * 1.5, 2, 15); c.age = 0; c.mode = "free";
      } else if (e.type === "pointerup" && c.mode === "rest") { const i = list.indexOf(c); hop(c, seat(i), 0, 1, 1.9); }
    } else if (pressed >= 0) { if (e.type === "pointerup" && pointer.moved < 14) o.onPick(pressed); }
    pressed = -1; if (e.pointerType === "touch") pointer.inside = false; area.style.cursor = ""; wake(2200);
  };
  const leave = () => { if (!held) { pointer.inside = false; hoverCoin = hoverThing = -1; area.style.cursor = ""; wake(900); } };
  area.addEventListener("pointermove", move); area.addEventListener("pointerdown", down); area.addEventListener("pointerup", up); area.addEventListener("pointercancel", up); area.addEventListener("pointerleave", leave);

  /* ---------- Movement ---------- */
  const landed = (c: Coin, force: number) => {
    c.p.copy(c.home); c.v.set(0, 0, 0); c.a = 0; c.mode = "rest"; c.sq.v -= 5 * force; c.wx.v += (Math.random() - 0.5) * 5 * force; c.wz.v += (Math.random() - 0.5) * 5 * force;
    if (c.level >= 0) {
      list.forEach((q) => { if (q.level >= 0 && q.level < c.level && q.mode === "rest") q.sq.v -= (3.4 * force) / (c.level - q.level); });
      bend.x.v += (Math.random() - 0.35) * 0.8 * force; bend.z.v += (Math.random() - 0.5) * 0.6 * force; if (job >= 0) things[job].mini.shove(0.16 * force);
    } else { dip.v -= 0.5 * force; tip.v += (c.home.x - plan.tray[0]) * -0.05 * force; c.inTray = true; }
    if (c.next) hop(c, c.next);
  };
  const height = (x: number, z: number) => (Math.abs(x - plan.tray[0]) < TW / 2 && Math.abs(z - plan.tray[1]) < TD / 2 ? TOP : 0) + T / 2;
  const stepCoin = (c: Coin, i: number, dt: number) => {
    if (c.mode === "drop") {
      if ((c.wait -= dt) > 0) return;
      c.v.y -= 30 * dt; c.p.y += c.v.y * dt;
      if (c.p.y <= c.home.y) { c.p.y = c.home.y; if (c.v.y < -1.7) { c.v.y *= -0.3; c.sq.v -= 5; c.wx.v += (Math.random() - 0.5) * 6; c.wz.v += (Math.random() - 0.5) * 6; dip.v -= 0.9; tip.v += (c.home.x - plan.tray[0]) * -0.07; } else landed(c, 0.3); }
    } else if (c.mode === "up") { c.v.y += 26 * dt; c.p.y += c.v.y * dt; c.inTray = false; if (c.p.y > 8) c.mode = "hidden"; }
    else if (c.mode === "hop") {
      if ((c.wait -= dt) > 0) return; if (c.level >= 0) c.inTray = false;
      c.u = Math.min(1, c.u + dt / 0.54); const u = c.u; c.p.lerpVectors(c.from, c.home, u); c.p.y += 4 * c.high * u * (1 - u); c.a = mixNum(c.a0, c.a1, u * u * (3 - 2 * u));
      if (u >= 1) landed(c, 1);
    } else if (c.mode === "held") {
      const k = 230, d = 20; c.v.x += ((grip.x - c.p.x) * k - c.v.x * d) * dt; c.v.y += ((grip.y - c.p.y) * k - c.v.y * d) * dt; c.v.z += ((grip.z - c.p.z) * k - c.v.z * d) * dt; c.p.addScaledVector(c.v, dt);
      c.wx.to = clamp(c.v.z * 0.05, -0.6, 0.6); c.wz.to = clamp(-c.v.x * 0.05, -0.6, 0.6);
    } else if (c.mode === "free") {
      c.age += dt; c.v.y -= 26 * dt; c.p.addScaledVector(c.v, dt); c.a += c.av * dt;
      if (c.p.x < plan.left || c.p.x > plan.right) { c.p.x = clamp(c.p.x, plan.left, plan.right); c.v.x *= -0.6; } if (c.p.z < -2.7 || c.p.z > 2.8) { c.p.z = clamp(c.p.z, -2.7, 2.8); c.v.z *= -0.6; }
      for (const t of things) {
        const dx = c.p.x - t.x.x, dz = c.p.z - t.z.x, r = t.s.x * 0.5 + 0.25, far = Math.hypot(dx, dz) || 1;
        if (far < r && c.p.y < t.s.x) { const n = (c.v.x * dx + c.v.z * dz) / far; if (n < 0) { c.v.x -= (1.6 * n * dx) / far; c.v.z -= (1.6 * n * dz) / far; t.mini.poke(clamp(-n * 0.12, 0.2, 0.69)); t.mini.shove(clamp(dx * 0.7, -1, 1)); } }
      }
      const y = height(c.p.x, c.p.z);
      if (c.p.y < y) { c.p.y = y; if (c.v.y < -1.2) { c.v.y *= -0.42; c.sq.v -= 3; } else c.v.y = 0; c.v.x *= 0.78; c.v.z *= 0.78; c.av *= 0.55; }
      if (c.v.y === 0) { const slow = Math.exp(-dt * 5); c.v.x *= slow; c.v.z *= slow; c.a += (Math.round(c.a / Math.PI) * Math.PI - c.a) * (1 - Math.exp(-dt * 16)); }
      if (c.age > 2.4 || (c.age > 0.5 && c.v.y === 0 && Math.hypot(c.v.x, c.v.z) < 0.35)) hop(c, seat(i), 0.18);
    }
    const near = c.mode === "rest" && pointer.inside && !calm && c.level < 0 ? Math.exp(-((ground.x - c.home.x) ** 2 + (ground.z - c.home.z) ** 2) / 0.42) : 0;
    c.lift.to = held === c ? 0.05 : near * 0.17;
    if (c.mode !== "held") { c.wx.to = near * clamp((ground.z - c.home.z) * 0.6, -0.3, 0.3); c.wz.to = near * clamp((c.home.x - ground.x) * 0.6, -0.3, 0.3); }
    c.sq.step(dt); c.lift.step(dt); c.wx.step(dt); c.wz.step(dt);
  };
  const spot = new THREE.Object3D(), qa = new THREE.Quaternion(), qb = new THREE.Quaternion(), ax = new THREE.Vector3(), up3 = new THREE.Vector3(0, 1, 0);
  const pose = (m: THREE.InstancedMesh, i: number, x: number, y: number, z: number, face: number, flip: number, axis: number, wx: number, wz: number, thick: number, grow: number) => {
    spot.position.set(x, y, z); qa.setFromAxisAngle(up3, face); qb.setFromAxisAngle(ax.set(Math.cos(axis), 0, Math.sin(axis)), flip); spot.quaternion.copy(qb).multiply(qa);
    const len = Math.hypot(wx, wz); if (len > 1e-4) spot.quaternion.premultiply(qa.setFromAxisAngle(ax.set(wx / len, 0, wz / len), len));
    const side = 1 / Math.sqrt(thick); spot.scale.set(side * grow, thick * grow, side * grow); spot.updateMatrix(); m.setMatrixAt(i, spot.matrix);
  };
  const lean = (level: number) => { const y = level * T; return y * y * 0.09 + y * 0.05; };

  const update = (dt: number) => {
    const live = pointer.inside && !calm, nx = live ? (pointer.x / W) * 2 - 1 : 0, ny = live ? (pointer.y / H) * 2 - 1 : 0;
    eye.pitch.to = -ny * 0.035 + (calm ? 0 : (arrived - 0.5) * 0.1); eye.turn.to = nx * 0.045; eye.pitch.step(dt); eye.turn.step(dt); setCamera();
    if (live || held) { aim(); if (held) reach(); } else ground.set(99, 0, 99);
    list.forEach((c, i) => stepCoin(c, i, dt));
    // The tower leans away from a cursor that comes close.
    const tall = Math.min(cost, DAY) * T, near = live ? Math.exp(-((ground.x - plan.tower[0]) ** 2) / 1.4) * (cost > 0 ? 1 : 0) : 0;
    bend.x.to = near * clamp((plan.tower[0] - ground.x) * 0.5, -0.25, 0.25); bend.z.to = 0; [bend.x, bend.z, dip, tip].forEach((s) => s.step(dt));
    let count = 0;
    list.forEach((c, i) => {
      const tower = c.level >= 0 && c.mode === "rest", k = tower ? lean(c.level) : 0, inWell = !tower && c.mode === "rest";
      pose(coins, i, c.p.x + bend.x.x * k * 4, c.p.y + (inWell ? dip.x + (c.p.x - plan.tray[0]) * tip.x : 0) + Math.max(-0.02, c.lift.x) - (1 - c.sq.x) * T * 0.4, c.p.z + bend.z.x * k * 4, c.face, c.a, c.axis, c.wx.x + (tower ? bend.z.x * c.level * 0.06 : 0), c.wz.x - (tower ? bend.x.x * c.level * 0.06 : 0) + (inWell ? tip.x : 0), clamp(c.sq.x, 0.6, 1.5), c.mode === "hidden" ? 0.0001 : 1);
      if (c.inTray) count++;
    });
    coins.instanceMatrix.needsUpdate = true;
    spares.forEach((q, i) => {
      if (q.wait > 0) q.wait -= dt; else q.s.to = q.on ? 1 : 0; q.s.step(dt);
      const level = DAY + i, k = lean(level); pose(spare, i, plan.tower[0] + bend.x.x * k * 4 + Math.sin(i * 2.7) * 0.035, T / 2 + level * T, plan.tower[1] + bend.z.x * k * 4, q.face, 0, 0, bend.z.x * level * 0.06, -bend.x.x * level * 0.06, 1, Math.max(0.0001, q.s.x));
    });
    spare.instanceMatrix.needsUpdate = true; spare.visible = spares.some((q) => q.s.x > 0.01);
    tray.position.y = dip.x; tray.rotation.z = tip.x;
    (towerRug.material as THREE.MeshBasicMaterial).opacity = 0.42 * clamp(tall * 2);
    things.forEach((t, i) => {
      const over = hoverThing === i && !calm; t.look.to = over ? 1 : 0; [t.x, t.z, t.s, t.f, t.look].forEach((s) => s.step(dt));
      const focus = clamp(t.f.x), root = t.mini.root; root.position.set(t.x.x, 0, t.z.x); root.scale.setScalar(Math.max(0.01, t.s.x)); root.rotation.y = 0.12 - t.x.x * 0.035; root.updateMatrixWorld();
      if (live) { const l = onThing(i); if (l) { const d = Math.hypot(Math.max(0, Math.abs(l.x) - t.mini.w / 2), Math.max(0, Math.abs(l.y) - t.mini.h / 2)); t.eye.near = clamp(1 - d / 0.9) * mixNum(over ? 0.9 : 0.35, 1, focus); t.eye.px = clamp(l.x, -2, 2); t.eye.py = clamp(l.y, -2, 2); } } else t.eye.near = 0;
      t.mini.tint.mix.value = clamp(1 - focus) * (1 - clamp(t.look.x) * 0.55); t.mini.step(dt, t.eye);
      t.rug.position.set(t.x.x + 0.05, 0.004 + i * 0.001, t.z.x); t.rug.scale.setScalar(Math.max(0.01, t.s.x)); t.mini.root.visible = t.s.x > 0.05;
    });
    if (count !== left) { left = count; o.onLeft(count); }
  };
  const settle = () => { [eye.pitch, eye.turn, bend.x, bend.z, dip, tip].forEach((s) => s.set(s.to)); spares.forEach((q) => q.s.set(q.on ? 1 : 0)); list.forEach((c) => [c.sq, c.lift, c.wx, c.wz].forEach((s) => s.set(s.to))); things.forEach((t) => { [t.x, t.z, t.s, t.f, t.look].forEach((s) => s.set(s.to)); t.mini.settle(); }); };
  const busy = () => held !== null || list.some((c) => (c.mode !== "rest" && c.mode !== "hidden") || c.sq.busy || c.lift.busy || c.wx.busy || c.wz.busy) || spares.some((q) => q.wait > 0 || q.s.busy || (q.on ? q.s.to !== 1 : q.s.to !== 0)) || [eye.pitch, eye.turn, bend.x, bend.z, dip, tip].some((s) => s.busy) || things.some((t) => t.mini.busy() || [t.x, t.z, t.s, t.f, t.look].some((s) => s.busy));

  /* ---------- Frame ---------- */
  let raf = 0, last = 0, awake = 0, seen = false, dead = false, started = false, slow = 0, dirty = true;
  const wake = (ms: number) => { awake = Math.max(awake, performance.now() + ms); if (!raf && seen && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const frame = (now: number) => {
    raf = 0; if (dead || !seen) return; const gap = now - last; last = now; turn(now);
    if (!dirty && now >= awake && !busy()) return;
    raf = requestAnimationFrame(frame); dirty = false;
    if (gap > 24 && gap < 90) { if (++slow > 50 && ratio > 0.8) { slow = 0; ratio = Math.max(0.8, ratio - 0.25); size(); } } else slow = Math.max(0, slow - 0.5);
    if (calm) { update(0.001); settle(); update(0); } else { let t = Math.min(gap / 1000, 0.05); while (t > 0) { const s = Math.min(t, 1 / 100); update(s); t -= s; } }
    renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera);
  };
  const eyes = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) { dirty = true; wake(100); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } }, { rootMargin: "40px" });
  const sizes = new ResizeObserver(size);
  size(); update(0.001); settle(); update(0);
  let ready: Promise<unknown> | null = compiled(renderer, scene, camera);
  void ready.then(() => {
    ready = null; if (dead) return; started = true; eyes.observe(canvas); sizes.observe(canvas); renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera); o.onReady();
  });

  return {
    arrive(p) {
      if (calm) p = 1; if (p === arrived && started) return; arrived = p;
      const now = performance.now();
      for (let i = 0; i < DAY; i++) {
        // Not in reading order: every third well, round and round.
        const q = list[(i * 3) % DAY], want = p > 0.05 + (i / DAY) * 0.85;
        if (want && (q.mode === "hidden" || q.mode === "up")) {
          if (calm) { q.mode = "rest"; q.p.copy(q.home); q.inTray = q.level < 0; continue; }
          lastDrop = Math.max(now, lastDrop + 55); q.mode = "drop"; q.wait = (lastDrop - now) / 1000; q.v.set(0, -2, 0); q.p.set(q.home.x, 6.4, q.home.z); q.a = 0; q.wx.x = (Math.random() - 0.5) * 1.1; q.wz.x = (Math.random() - 0.5) * 1.1;
        } else if (!want && q.mode !== "hidden" && q.mode !== "up" && q !== held) { q.mode = "up"; q.v.set(0, 1, 0); q.a = 0; if (q.next) { q.home.copy(q.next.to); q.level = q.next.level; q.next = null; } }
      }
      wake(400);
    },
    spend(j, c) { const same = j === job; job = j; cost = c; place(); arrange(); if (!same && j >= 0) things[j].mini.poke(0.7); wake(1200); },
    free() {
      dead = true; if (raf) cancelAnimationFrame(raf); eyes.disconnect(); sizes.disconnect(); area.style.cursor = "";
      area.removeEventListener("pointermove", move); area.removeEventListener("pointerdown", down); area.removeEventListener("pointerup", up); area.removeEventListener("pointercancel", up); area.removeEventListener("pointerleave", leave);
      // The materials may still be on their way to the graphics chip; pulling them away then would throw.
      const drop = () => { coins.dispose(); spare.dispose(); freeAll(scene); dropHush(); key.dispose(); env.dispose(); letGo(renderer); };
      if (ready) void ready.then(drop, drop); else drop();
    },
  };
}
