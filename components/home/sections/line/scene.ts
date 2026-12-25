/** The room: camera, light, the loop, the cursor, and the scroll that moves all of it. */
import * as THREE from "three";
import { clamp, clay, ball, contact, dropHush, freeAll, mixNum, softFloor, Spring } from "@/components/clay/kit";
import { makeBelt, makeRamp, makeTray } from "./belt";
import { PICTURES, thickness, type Facts } from "./files";
import { studioGlow } from "./light";
import { FLOOR, makeBinder, makeCutter, makePress, makeReel, onHit, tint, type Machine, type Moment } from "./machines";
import { FULL, makeParcel, THINNEST } from "./parcel";
import { awake, beatAt, doneAt, down, drop, HIT, look, passing, pull, ride, squash, STOPS, TRAY, tumble } from "./track";
import { compiled, letGo, seated } from "../../objects/kept";

export interface SceneOptions {
  canvas: HTMLCanvasElement;
  /** The pinned section, and the part of it that stays in the window and listens for the cursor. */
  pin: HTMLElement; area: HTMLElement;
  calm: boolean; q: number;
  onReady(): void;
  /** Which words, how many jobs are done, and how far the pressing is. Only when one of them changes. */
  onMove(beat: number, done: number, pressed: number, passing: boolean): void;
  onFar(q: number): void;
}
export interface SceneHandle { facts(f: Facts): void; go(q: number): void; thump(machine: number): void; free(): void }

const rest = () => new Promise<void>((done) => setTimeout(done, 0));

export async function createScene(o: SceneOptions, gone: () => boolean): Promise<SceneHandle | null> {
  const { canvas, pin, area, calm } = o;
  const images = await Promise.all(PICTURES.map((src) => fetch(src).then((r) => r.blob()).then((b) => createImageBitmap(b, { imageOrientation: "flipY" }))));
  if (gone()) { images.forEach((i) => i.close()); return null; }
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }), canvas, Math.min(window.devicePixelRatio || 1, area.clientWidth > 860 ? 1.2 : 1.5));
  renderer.setClearColor(0, 0);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  let ratio = Math.min(window.devicePixelRatio || 1, area.clientWidth > 860 ? 1.2 : 1.5), dead = false;

  const scene = new THREE.Scene(); scene.add(studioGlow(0.5));
  const camera = new THREE.PerspectiveCamera(15, 2, 4, 90);
  const key = new THREE.DirectionalLight("#fff3e2", 2.35); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -8.4, right: 8.4, top: 5, bottom: -5, near: 1, far: 26 });
  key.shadow.bias = -0.0006; key.shadow.normalBias = 0.035; key.shadow.radius = 2.4;
  scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", "#f3cfa4", 0.9));
  const floor = softFloor(34, 0.3), fm = floor.material as THREE.ShadowMaterial; fm.color.set("#8a5524"); fm.opacity = 0.5; floor.position.set(0, FLOOR, -2.6); floor.scale.y = 0.5; scene.add(floor);
  const hush = contact(64, 7.4), hm = hush.material as THREE.MeshBasicMaterial; hm.color.set("#8a5524"); hm.opacity = 0.62; hush.position.set(-4, FLOOR + 0.004, 0.3); scene.add(hush);
  const pad = contact(5.6, 5.4), pm = pad.material as THREE.MeshBasicMaterial; pm.color.set("#8a5524"); pm.opacity = 0.5; pad.position.set(TRAY, FLOOR + 0.005, 0.1); scene.add(pad);

  const maps = images.map((image) => { const t = new THREE.Texture(image); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.needsUpdate = true; return t; });
  const bail = () => { dead = true; freeAll(scene); maps.forEach((m) => m.dispose()); images.forEach((i) => i.close()); dropHush(); key.dispose(); letGo(renderer); };

  // Built a piece at a time, so the page keeps scrolling meanwhile.
  const line = new THREE.Group(); scene.add(line);
  const belt = makeBelt(); line.add(belt.root); await rest();
  const parcel = makeParcel(maps); line.add(parcel.root); await rest();
  const press = makePress(); scene.add(press.root); await rest();
  const reel = makeReel(); scene.add(reel.root); await rest();
  const cutter = makeCutter(); scene.add(cutter.root); await rest();
  const binder = makeBinder(); scene.add(binder.root, makeRamp());
  const tray = makeTray(); tray.position.set(TRAY, FLOOR + 1.12, 0); scene.add(tray);
  const machines: Machine[] = [press, reel, cutter, binder];
  if (gone()) { bail(); return null; }
  for (const m of maps) { renderer.initTexture(m); await rest(); }

  // Breath of dust when something lands.
  const DUST = 14, dust = new THREE.InstancedMesh(ball(0.15, 14), clay({ color: "#fffaf1", tint, rough: 0.7, emit: 0.2 }), DUST), motes = Array.from({ length: DUST }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), t: 9, s: 1 })), place = new THREE.Object3D();
  dust.frustumCulled = false; dust.castShadow = false; scene.add(dust); let moteAt = 0;
  const puff = (x: number, y: number, z: number, side: number, force: number) => {
    if (calm) return;
    const m = motes[moteAt++ % DUST]; m.p.set(x, y, z); m.v.set(side * (1.6 + Math.random() * 1.6) * force, 0.5 + Math.random() * 1.1, 0.5 + Math.random() * 0.8); m.t = 0; m.s = 0.6 + Math.random() * 0.7;
  };

  /* ---------- What the files say ---------- */
  let sizes = { pressed: [1, 0.72, 0.52, 0.4, 0.32, 0.25, 0.18], converted: 0.13, cropped: 0.13 };
  const metres = (share: number) => Math.max(THINNEST, FULL * share);

  /* ---------- Size and camera ---------- */
  let W = 1, H = 1, unit = 100, fx = 0, fy = 0;
  const size = () => {
    W = Math.max(1, canvas.clientWidth); H = Math.max(1, canvas.clientHeight);
    renderer.setPixelRatio(ratio); renderer.setSize(W, H, false);
    const phone = W < 861, base = parseFloat(getComputedStyle(area).getPropertyValue("--base")) || 60;
    // Pixels to a metre: as large as fits, with room for the tallest machine above the belt and the floor below it.
    // On a phone the words stand above the machines instead of beside them, so their height comes off first.
    const words = phone ? Math.max(0, ...[...area.querySelectorAll<HTMLElement>(".ln-sub > a")].map((e) => e.getBoundingClientRect().bottom - canvas.getBoundingClientRect().top)) : 0;
    unit = phone ? Math.min(W / 4.75, (H - base - words) / 5.4) : Math.min(W / 12, (H - base) / 5.72);
    fx = W * (phone ? 0.5 : 0.352); fy = H - base - unit * 2.16;
    wake(400);
  };
  const eye = { turn: new Spring(0, 40, 11), pitch: new Spring(0, 40, 12), shake: new Spring(0, 260, 9) };
  let near = 1;
  const setCamera = (x: number) => {
    const dist = H / (2 * unit * near * Math.tan((camera.fov * Math.PI) / 360)), pitch = 0.375 + eye.pitch.x, turn = eye.turn.x;
    // It stands opposite the middle of the window, so nothing at either edge is seen too much from the side.
    const c = x + (W / 2 - fx) / unit / near;
    camera.position.set(c + Math.sin(turn) * Math.cos(pitch) * dist, Math.sin(pitch) * dist, Math.cos(turn) * Math.cos(pitch) * dist);
    camera.lookAt(c, 0, 0); camera.aspect = W / H; camera.setViewOffset(W, H, 0, H / 2 - fy + eye.shake.x * 14 + Math.max(0, near - 1) * unit * 1.9, W, H); camera.updateMatrixWorld();
  };

  /* ---------- Scroll ---------- */
  let want = o.q; const q = new Spring(o.q, 150, 21);
  const read = () => { if (calm) return; const r = pin.getBoundingClientRect(); want = clamp(-r.top / Math.max(1, r.height - innerHeight), -0.45, 1.4); };
  const scrolled = () => { read(); wake(500); };

  /* ---------- Cursor ---------- */
  const pointer = { x: 0, y: 0, inside: false }, ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(new THREE.Vector3(0, 0, 1), -1.3), spot = new THREE.Vector3();
  const aim = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top; };
  const control = (e: Event) => (e.target as HTMLElement).closest("a,button") !== null;
  const cast = () => { ndc.set((pointer.x / W) * 2 - 1, 1 - (pointer.y / H) * 2); ray.setFromCamera(ndc, camera); return ray.ray.intersectPlane(plane, spot) !== null; };
  /** The finished document is in the tray and the cursor is on it. */
  const onTray = () => q.x > 0.94 && Math.abs(spot.x - TRAY) < 2.2;
  const nearest = () => { cast(); let best = 0; STOPS.forEach((s, i) => { if (Math.abs(s - spot.x) < Math.abs(STOPS[best] - spot.x)) best = i; }); return best; };
  const move = (e: PointerEvent) => { if (e.pointerType === "touch") return; aim(e); pointer.inside = true; wake(900); const on = !control(e) && cast() && (onTray() || (spot.y > -0.4 && spot.y < 3.4 && machines.some((m) => Math.abs(m.x - spot.x) < 2.1))); if (on !== over) { over = on; area.style.cursor = on ? "pointer" : ""; } };
  let over = false; const leave = () => { pointer.inside = false; wake(1200); };
  let downAt = [0, 0, 0];
  const press_ = (e: PointerEvent) => { if (e.button || control(e)) return; aim(e); downAt = [e.clientX, e.clientY, performance.now()]; if (e.pointerType === "mouse") poke(); };
  // A finger may be about to scroll, so its machine waits until it lifts.
  const lift = (e: PointerEvent) => { if (e.pointerType === "mouse" || control(e) || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 9 || performance.now() - downAt[2] > 500) return; aim(e); poke(); };
  const poke = () => { const i = nearest(); if (!onTray()) { thump(i); return; } if (calm) return; parcel.landed(4); parcel.bump(0.95, false); eye.shake.v += 2; wake(1800); };
  const thump = (i: number) => { machines[i].thump(); wake(1800); };
  area.addEventListener("pointermove", move, { passive: true }); area.addEventListener("pointerleave", leave); area.addEventListener("pointerdown", press_); area.addEventListener("pointerup", lift);

  /** Something heavy has come down at a machine: everything on the belt feels it. */
  const quake = new Spring(0, 320, 13);
  const hit = (i: number, force: number) => {
    const x = STOPS[i], away = Math.abs(ride(q.x) - x), on = away < 1.2;
    machines[i].feel(force); quake.v -= force * 1.5; eye.shake.v += force * 6;
    parcel.bump(force / (1 + Math.max(0, away - 1) * 0.35), on);
    for (let k = 0; k < 4; k++) puff(x + (k % 2 ? 1 : -1) * (i === 3 ? 1.2 : 2), 0.1, i === 3 ? -0.9 : 1.1, k % 2 ? 1 : -1, 0.4 + force * 0.8);
    if (i === 0) for (let k = 0; k < 2; k++) puff(x + 1.35, 1.75 + parcel.top(), -0.9, k ? 0.3 : -0.2, 1);
  };
  onHit(hit);

  /* ---------- Frame ---------- */
  let raf = 0, last = 0, until = 0, seen = true, started = false, time = 0, slow = 0, owed = 0, told = "", was = o.q;
  function wake(ms: number) { until = Math.max(until, performance.now() + ms); if (!raf && seen && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  const mood: Moment = { up: 0, down: 0, contact: 0, eyes: new THREE.Vector3(), near: 0, side: 0, time: 0, calm };
  const state = { x: 0, thick: FULL, converted: false, cut: false, tumble: 0, bound: false, drop: 0, squeeze: 0 };

  const update = (dt: number) => {
    time += dt; q.to = want; q.step(dt); const at = q.x;
    // The four moments: forwards it lands with a thud, backwards it lets go gently.
    if (dt && !calm && Math.abs(at - was) < 0.2) HIT.forEach((h, i) => { if (was < h && at >= h) { hit(i, clamp(0.35 + q.v * 0.7, 0.4, 0.95)); if (i === 1) parcel.stamped(); if (i === 3) parcel.bitten(); } else if (was >= h && at < h) parcel.bump(0.25, true); });
    if (dt && was < 0.952 && at >= 0.952) { parcel.landed(); eye.shake.v += 3; }
    was = at;

    const live = pointer.inside && !calm, eyeX = look(at);
    eye.turn.to = (live ? ((pointer.x / W) * 2 - 1) * 0.055 : 0) + (calm ? 0 : clamp((look(at + 0.012) - look(at - 0.012)) * 0.024, -0.05, 0.05)); eye.pitch.to = live ? ((pointer.y / H) * 2 - 1) * -0.028 : 0;
    Object.values(eye).forEach((s) => s.step(dt)); quake.step(dt);
    const end = clamp((at - 0.9) / 0.1), close = end * end * (3 - 2 * end); near = 1 + close * (W < 861 ? 0.12 : 0.3) + down.reduce((n, d) => n + d(at), 0) * 0.035; setCamera(eyeX);
    const pointing = live && cast();

    // The picture.
    const s = squash(at), steps = sizes.pressed.length - 1, step = s * steps, i0 = Math.min(steps - 1, Math.floor(step)), done = doneAt(at);
    const pressed = mixNum(metres(sizes.pressed[i0]), metres(sizes.pressed[i0 + 1]), step - i0);
    state.x = ride(at); state.thick = done < 2 ? pressed : metres(done < 3 ? sizes.converted : sizes.cropped); state.converted = done >= 2; state.cut = done >= 3; state.tumble = tumble(at); state.bound = done >= 4; state.drop = drop(at); state.squeeze = Math.sin(s * Math.PI);
    parcel.step(dt, state); belt.step(state.x, eyeX); line.position.y = quake.x * 0.12;

    // The machines.
    const top = parcel.top();
    machines.forEach((m, i) => {
      const off = m.x - eyeX; m.root.visible = off > -9 && off < 10; if (!m.root.visible) return;
      mood.up = awake[i](at); mood.down = down[i](at); mood.time = time;
      const under = Math.abs(state.x - m.x) < 2.6;
      mood.contact = under && i !== 2 ? top : 0.015;
      const d = pointing ? Math.hypot(Math.max(0, Math.abs(spot.x - m.x) - 1.8), Math.max(0, Math.abs(spot.y - 1.4) - 1.2)) : 9;
      mood.near = clamp(1 - d / 1.8); mood.side = pointing ? clamp((spot.x - m.x) / 2, -1, 1) : 0;
      if (pointing && Math.abs(spot.x - m.x) < 6) mood.eyes.copy(spot); else mood.eyes.set(state.x, 0.4, 0);
      if (i === 1) reel.spin(state.x, pull(at)); if (i === 3) binder.loaded(!state.bound);
      m.step(dt, mood);
    });

    motes.forEach((m, i) => { m.t += dt; m.v.multiplyScalar(Math.exp(-dt * 3.4)); m.p.addScaledVector(m.v, dt); const k = m.t < 0.7 ? Math.sin(Math.min(1, m.t / 0.7) * Math.PI) * m.s : 0; place.position.copy(m.p); place.scale.setScalar(Math.max(0.0001, k)); place.updateMatrix(); dust.setMatrixAt(i, place.matrix); });
    dust.instanceMatrix.needsUpdate = true; dust.visible = motes.some((m) => m.t < 0.7);

    const lx = Math.round(eyeX * 16) / 16 + (W < 861 ? 0 : 2.2); key.position.set(lx - 4.8, 7.4, 8.4); key.target.position.set(lx + 0.2, 0, -0.6); key.target.updateMatrixWorld(); floor.position.x = lx;
    const by = passing(at), news = `${beatAt(at)}|${done}|${Math.round(step)}|${by}`; if (news !== told) { told = news; o.onMove(beatAt(at), done, Math.round(step), by); }
    o.onFar(at);
  };
  const settle = () => { q.set(want); was = want; [...Object.values(eye), quake].forEach((s) => s.set(s.to)); parcel.settle(); machines.forEach((m) => m.settle()); motes.forEach((m) => (m.t = 9)); };
  // (three sends changed shapes along with the shadows, so without them it has to be told that a new picture has begun.)
  // On a fast screen the shadows are drawn every second time; nobody can see a hundredth of a second.
  let odd = false;
  const draw = (gap = 99) => { odd = !odd && gap < 15.5; renderer.shadowMap.needsUpdate = !odd; if (odd) renderer.info.render.frame++; renderer.render(scene, camera); };
  const frame = (now: number) => {
    raf = 0; if (dead || !seen) return;
    const gap = now - last; last = now;
    const moving = now < until || q.busy || quake.busy || eye.turn.busy || eye.pitch.busy || eye.shake.busy || parcel.busy() || machines.some((m) => m.root.visible && m.busy());
    if (!moving && (calm || now > until + 25000)) return;
    raf = requestAnimationFrame(frame);
    // Nobody is touching anything: blink and breathe at thirty pictures a second.
    if (!moving && gap + owed < 31) { owed = Math.min(owed + gap, 50); return; }
    if (moving && gap > 24 && gap < 90) { if (++slow > 45 && ratio > 0.8) { slow = 0; ratio = Math.max(0.8, ratio - 0.2); size(); } } else slow = Math.max(0, slow - 0.5);
    let t = Math.min((gap + owed) / 1000, 0.05); owed = 0;
    if (calm) { update(t); settle(); update(0); } else while (t > 0) { const s = Math.min(t, 1 / 90); update(s); t -= s; }
    draw(gap);
  };

  const watch = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) { read(); wake(300); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } });
  const measure = new ResizeObserver(() => { size(); read(); });
  size(); read(); q.set(want); was = want; update(0); settle(); update(0); settle(); update(0);
  // Every machine is shown to the graphics chip once, or the first look at each would stutter.
  machines.forEach((m) => (m.root.visible = true));
  await compiled(renderer, scene, camera);
  if (gone()) { bail(); return null; }
  update(0); draw(); started = true;
  window.addEventListener("scroll", scrolled, { passive: true }); watch.observe(canvas); measure.observe(canvas); wake(900); o.onReady();

  return {
    facts(f) { sizes = thickness(f); reel.aim(f.kind); parcel.name(f.kind); wake(800); },
    go(next) { want = next; if (started) { wake(200); } },
    thump,
    free() {
      if (raf) cancelAnimationFrame(raf); watch.disconnect(); measure.disconnect(); window.removeEventListener("scroll", scrolled);
      area.removeEventListener("pointermove", move); area.removeEventListener("pointerleave", leave); area.removeEventListener("pointerdown", press_); area.removeEventListener("pointerup", lift);
      onHit(() => {}); bail();
    },
  };
}

