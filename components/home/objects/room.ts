/** The room the four objects stand in: camera, light, floor, who is in front, and what the cursor is doing. */
import * as THREE from "three";
import { clamp, contact, cushion, clay, dropHush, frameIn, freeAll, mixNum, newTint, roundedRect, softFloor, Spring, sharedStudio, turn } from "@/components/clay/kit";
import { breath, compiled, drawn, letGo, seated } from "./kept";
import { makeFilm, makePages, makePicture, makeSound, type Mood, type Thing } from "./things";
import { WORLDS } from "./worlds";

export interface StageOptions {
  canvas: HTMLCanvasElement;
  /** Listens for the pointer; the canvas sits inside it. */
  area: HTMLElement;
  active: number;
  calm: boolean;
  /** How it was left: the job that was on, the language, and the visitor's file on its object. */
  on: boolean;
  language: number;
  held: { index: number; content: Content } | null;
  /** The four objects outlive the drawing: far away they give back the graphics card and wait here, so coming back costs next to nothing. */
  bag: Bag;
  /** True once the page has gone on without it. */
  over(): boolean;
  onReady(): void;
  onPick(index: number): void;
  onSpoke(index: number): void;
  onStrike(bar: number, force: number): void;
  /** Set to false when a job that stays on is let go by hand. */
  onHeld(on: boolean): void;
}
export type Content = Parameters<Thing["hold"]>[0];
export interface Bag { things: Thing[]; active: number; on: boolean; holds: Content | null }
export interface StageHandle { readonly on: boolean; show(index: number): void; act(): boolean; expect(on: boolean): void; take(index: number, content: Content): void; clear(): void; free(): void }

interface Slot { x: number; z: number; yaw: number; gone?: number }
const REST = [-0.52, -0.34, -0.34, -0.34];
/** Tall things are made a little smaller, so all four fill the same space. */
const FIT = [1.11, 0.99, 0.95, 0.96];
/** How far each one reaches to its left and right in metres: standing in front, and turned away behind. */
const FRONT = [[1.95, 1.8], [1.3, 1.3], [1.8, 1.8], [1.35, 1.75]];
const ASIDE = [[1.66, 1.55], [1.36, 0.95], [1.46, 1.46], [1.1, 1.52]];

/** Built one piece at a time with a breath in between, so the page never stops for it. Null when it was not wanted any more. */
export async function createStage(o: StageOptions): Promise<StageHandle | null> {
  const { canvas, area, calm } = o;
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }), canvas, Math.min(window.devicePixelRatio || 1, area.clientWidth > 700 ? 1.2 : 1.5));
  renderer.setClearColor(0, 0);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  // Asking the graphics card for its notes on every shader would make the page wait for it.
  renderer.debug.checkShaderErrors = false;
  // Wide panels hold many more pixels, so they are drawn a little less finely than phones.
  let ratio = Math.min(window.devicePixelRatio || 1, area.clientWidth > 700 ? 1.2 : 1.5);

  const scene = new THREE.Scene();
  const env = sharedStudio(renderer);
  scene.environment = env.texture;
  scene.environmentIntensity = 0.5;
  const camera = new THREE.PerspectiveCamera(21, 2, 1, 60);
  const key = new THREE.DirectionalLight("#fff3e2", 2.35);
  key.position.set(-4.8, 6.6, 8.6); key.target.position.set(0.2, 0, -1.4);
  key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -7.2, right: 7.2, top: 4.8, bottom: -4.8, near: 1, far: 22 });
  key.shadow.bias = -0.0006; key.shadow.normalBias = 0.035; key.shadow.radius = 2.4;
  const bounce = new THREE.HemisphereLight("#ffffff", "#f2552c", 0.85);
  scene.add(key, key.target, bounce);
  const floor = softFloor(34, 0.3); scene.add(floor);
  const floorClay = floor.material as THREE.ShadowMaterial;

  const things = o.bag.things, again = things.length === 4;
  const quit = () => { things.forEach((t) => { t.free(); freeAll(t.root); }); freeAll(scene); dropHush(); key.dispose(); env.dispose(); letGo(renderer); return null; };
  const make = [makePicture, makePages, () => makeSound(o.onStrike), () => makeFilm(o.onSpoke, o.language)];
  while (things.length < 4) { await breath(); if (o.over()) return quit(); things.push(make[things.length]()); }
  await breath(); if (o.over()) return quit();
  const rugs = things.map((t) => { const m = contact(t.size.x * 1.55, t.size.z * 2.9); scene.add(m, t.root); return m; });
  const moves = things.map(() => ({ x: new Spring(0, 62, 12.5), z: new Spring(0, 62, 13), yaw: new Spring(0, 56, 11), focus: new Spring(0, 60, 14), look: new Spring(0, 80, 12), lift: new Spring(0, 130, 11), gone: new Spring(0, 90, 14) }));

  // The file as it falls in.
  const parcelTint = newTint();
  const parcel = new THREE.Mesh(cushion(roundedRect(0.62, 0.78, 0.12), 0.16, 0.07, 0.02), clay({ color: "#fffaf1", tint: parcelTint }));
  parcel.castShadow = true; parcel.visible = false; scene.add(parcel);
  let fall: { v: number; to: number; content: Content; wait: number } | null = null;

  let active = o.active, wide = 1, W = 1, H = 1, expecting = false;
  const shadeNow = new THREE.Color(WORLDS[active].shade), shadeTo = shadeNow.clone(), roomNow = new THREE.Color(WORLDS[active].floor), roomTo = roomNow.clone(), clayNow = new THREE.Color(WORLDS[active].clay), clayTo = clayNow.clone();
  /** Half of what the panel shows, in metres, at a distance behind the middle object. */
  const half = (z: number) => Math.tan((camera.fov * Math.PI) / 360) * (camera.position.length() - z) * wide;
  /** Places seen from the front: what stands further back looks closer to the middle. */
  const flat = (z: number) => half(0) / half(z);
  const slots = (): Slot[] => {
    // Wide panels: neighbours either side, and the last one whole in the wider gap behind them. Phones: two peek in from the edges and the last one waits.
    const s = clamp((wide - 0.75) / 1.35), right = (active + 1) % 4, far = (active + 2) % 4, left = (active + 3) % 4, z = mixNum(-3.6, -2, s), back = mixNum(-7, -5.4, s);
    const xr = mixNum(2.35, Math.min(4.7, half(z) - 0.46 - ASIDE[right][1]), s), xl = mixNum(-2.3, -Math.min(4.5, half(z) - 0.46 - ASIDE[left][0]), s);
    const gapR = [FRONT[active][1], (xr - ASIDE[right][0]) * flat(z)], gapL = [(xl + ASIDE[left][1]) * flat(z), -FRONT[active][0]], onRight = gapR[1] - gapR[0] >= gapL[1] - gapL[0], gap = onRight ? gapR : gapL;
    const out: Slot[] = [];
    out[active] = { x: 0, z: 0, yaw: REST[active] }; out[right] = { x: xr, z, yaw: -0.68 }; out[left] = { x: xl, z, yaw: 0.72 };
    out[far] = { x: (gap[0] + gap[1]) / 2 / flat(back), z: back, yaw: onRight ? -0.62 : 0.62, gone: s < 0.45 ? 1 : 0 };
    return out;
  };
  const aim = (snap = false) => {
    setCamera(); const all = slots();
    things.forEach((_, i) => {
      const s = all[i], m = moves[i], f = i === active ? 1 : 0;
      m.x.to = s.x; m.z.to = s.z; m.yaw.to = s.yaw; m.focus.to = f; m.gone.to = s.gone ?? 0;
      if (snap) Object.values(m).forEach((q) => q.set(q.to));
    });
  };

  /* ---------- Size ---------- */
  const eye = { pitch: new Spring(0.125, 40, 12), turn: new Spring(0, 40, 11), far: new Spring(1, 60, 13) };
  const size = () => {
    W = Math.max(1, canvas.clientWidth); H = Math.max(1, canvas.clientHeight); wide = W / H;
    renderer.setPixelRatio(ratio); renderer.setSize(W, H, false);
    aim(!started);
    wake(400);
  };
  const frameCamera = () => {
    const style = getComputedStyle(area);
    const top = parseFloat(style.getPropertyValue("--top")) || 56, base = parseFloat(style.getPropertyValue("--base")) || 140;
    clearTop = top; clearBase = base;
  };
  let clearTop = 56, clearBase = 140;
  const setCamera = () => {
    // One object plus air fills the space between the tabs and the words; narrow panels fit the width instead.
    frameIn(camera, W, H, { top: clearTop, base: clearBase, tall: 2.72, across: 4.25, mid: 1.12, pitch: eye.pitch.x, turn: eye.turn.x, far: eye.far.x });
  };

  /* ---------- Pointer ---------- */
  const pointer = { x: 0, y: 0, inside: false, down: false, id: -1, lx: 0, ly: 0, target: -1 };
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), nrm = new THREE.Vector3(), mid = new THREE.Vector3();
  /** Where the cursor lands on an object's own front face, in metres from its middle. */
  const onFace = (i: number): THREE.Vector3 | null => {
    const t = things[i];
    mid.set(0, t.size.y / 2, 0).applyMatrix4(t.root.matrixWorld);
    nrm.set(0, 0, 1).transformDirection(t.root.matrixWorld).lerp(camera.getWorldDirection(new THREE.Vector3()).negate(), 0.5).normalize();
    plane.setFromNormalAndCoplanarPoint(nrm, mid);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    const local = t.root.worldToLocal(hit.clone()); local.y -= t.size.y / 2;
    return local;
  };
  const aimRay = () => { ndc.set((pointer.x / W) * 2 - 1, -(pointer.y / H) * 2 + 1); ray.setFromCamera(ndc, camera); };
  const under = () => {
    aimRay();
    let best = -1, depth = 1e9;
    things.forEach((t, i) => {
      const l = onFace(i); if (!l) return;
      if (Math.abs(l.x) < t.size.x / 2 + 0.12 && Math.abs(l.y) < t.size.y / 2 + 0.12) { const d = hit.distanceTo(camera.position); if (d < depth) { depth = d; best = i; } }
    });
    return best;
  };
  const place = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top; };
  const onControl = (e: Event) => (e.target as HTMLElement).closest("a,button,input,.lda-keep") !== null;
  const move = (e: PointerEvent) => {
    place(e); pointer.inside = true; wake(900);
    if (pointer.down && e.pointerId === pointer.id && pointer.target === active) {
      aimRay(); const l = onFace(active);
      if (l) { things[active].drag(l.x, l.y, l.x - pointer.lx, l.y - pointer.ly); pointer.lx = l.x; pointer.ly = l.y; }
      return;
    }
    if (e.pointerType === "touch") return;
    const on = onControl(e) ? -1 : under();
    if (on !== hover) { hover = on; area.style.cursor = on === active ? "grab" : on >= 0 ? "pointer" : ""; }
  };
  let hover = -1, downAt = [0, 0];
  const down = (e: PointerEvent) => {
    if (e.button || onControl(e)) return;
    place(e); pointer.inside = true; const on = under(); if (on < 0) return;
    pointer.down = true; pointer.id = e.pointerId; pointer.target = on; downAt = [e.clientX, e.clientY];
    if (on === active) {
      const l = onFace(active)!; pointer.lx = l.x; pointer.ly = l.y; things[active].press(l.x, l.y);
      if (e.pointerType === "mouse") { area.setPointerCapture(e.pointerId); e.preventDefault(); }
      area.style.cursor = "grabbing"; isOn = false; o.onHeld(false);
    }
    wake(1500);
  };
  const up = (e: PointerEvent) => {
    if (!pointer.down || e.pointerId !== pointer.id) return;
    pointer.down = false;
    if (pointer.target === active) things[active].release();
    else if (e.type === "pointerup" && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) < 8) o.onPick(pointer.target);
    if (e.pointerType === "touch") pointer.inside = false;
    area.style.cursor = ""; hover = -2; wake(1800);
  };
  const leave = () => { if (!pointer.down) { pointer.inside = false; hover = -1; area.style.cursor = ""; wake(1500); } };
  area.addEventListener("pointermove", move); area.addEventListener("pointerdown", down); area.addEventListener("pointerup", up); area.addEventListener("pointercancel", up); area.addEventListener("pointerleave", leave);

  /* ---------- Scroll ---------- */
  let scroll = 0, rush = 0, lastY = window.scrollY;
  const scrolled = () => {
    const r = area.getBoundingClientRect();
    scroll = clamp((window.scrollY - Math.max(0, r.top + window.scrollY - innerHeight * 0.45)) / (r.height + innerHeight * 0.3));
    rush = clamp((window.scrollY - lastY) / 60, -1, 1); lastY = window.scrollY; coast = performance.now() + 500; wake(1);
  };
  window.addEventListener("scroll", scrolled, { passive: true });

  /* ---------- Frame ---------- */
  let raf = 0, last = 0, awake = 0, stale = 0, seen = true, dead = false, started = false, time = 0, slow = 0, coast = 0, share = 1, owed = 0;
  const wake = (ms: number) => { awake = Math.max(awake, performance.now() + ms); if (!raf && seen && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const mood: Mood = { px: 0, py: 0, near: 0, focus: 0, scroll: 0, time: 0, calm };
  const settleAll = () => { things.forEach((t) => t.settle()); moves.forEach((m) => Object.values(m).forEach((q) => q.set(q.to))); Object.values(eye).forEach((q) => q.set(q.to)); shadeNow.copy(shadeTo); roomNow.copy(roomTo); clayNow.copy(clayTo); };

  const update = (dt: number) => {
    time += dt;
    const quick = 1 - Math.exp(-dt * 6);
    shadeNow.lerp(shadeTo, quick); roomNow.lerp(roomTo, quick); clayNow.lerp(clayTo, quick);
    floorClay.color.copy(shadeNow); floorClay.opacity = 0.62; bounce.groundColor.copy(roomNow);
    const nx = pointer.inside && !calm ? (pointer.x / W) * 2 - 1 : 0, ny = pointer.inside && !calm ? (pointer.y / H) * 2 - 1 : 0;
    eye.pitch.to = 0.125 - ny * 0.03 + (calm ? 0 : scroll * 0.2); eye.turn.to = nx * 0.05; eye.far.to = (expecting ? 1.05 : 1) + (calm ? 0 : scroll * 0.12);
    Object.values(eye).forEach((q) => q.step(dt));
    setCamera(); aimRay();
    const live = pointer.inside && !calm;
    things.forEach((t, i) => {
      const m = moves[i];
      let near = 0, px = 0, py = 0;
      if (live || (pointer.down && pointer.target === i)) {
        const l = onFace(i);
        if (l) { const d = Math.hypot(Math.max(0, Math.abs(l.x) - t.size.x / 2), Math.max(0, Math.abs(l.y) - t.size.y / 2)); near = clamp(1 - d / 1.4); px = clamp(l.x, -4, 4); py = clamp(l.y, -3, 3); }
      }
      // A neighbour turns its head when the cursor comes over.
      m.look.to = i !== active && hover === i ? 1 : 0;
      m.lift.to = expecting && !calm ? (i === active ? 0.16 : 0.08) : 0;
      Object.values(m).forEach((q) => q.step(dt));
      Object.assign(mood, { px, py, near, focus: clamp(m.focus.x), scroll: calm ? 0 : scroll, time });
      t.step(dt, mood);
      const lift = Math.max(0, m.lift.x) + m.look.x * 0.05;
      // Turning towards the cursor makes it wider: a small step inwards keeps it off the panel's edge.
      const x = m.x.x * (1 - m.look.x * 0.08);
      t.root.position.set(x, lift, m.z.x);
      t.root.rotation.set(rush * (calm ? 0 : 0.03) * m.focus.x, m.yaw.x * (1 - m.look.x * 0.45) - (calm ? 0 : scroll * 0.28 * m.focus.x), clamp(-m.x.v * 0.018, -0.16, 0.16));
      t.tint.mix.value = clamp(1 - m.focus.x) * (1 - m.look.x * 0.45); t.tint.color.value.copy(clayNow);
      const here = clamp(1 - m.gone.x), grow = FIT[i] * mixNum(0.86, 1, clamp(m.focus.x)) * Math.max(0.001, here); t.root.scale.setScalar(grow); t.root.visible = here > 0.01;
      const rug = rugs[i]; rug.position.set(x, 0.004 + i * 0.001, m.z.x + 0.05); rug.rotation.z = m.yaw.x * 0.9; rug.scale.setScalar(grow); rug.visible = here > 0.01;
      const rm = rug.material as THREE.MeshBasicMaterial; rm.color.copy(shadeNow); rm.opacity = 0.62 * (1 - clamp(lift * 1.6));
    });
    rush *= Math.exp(-dt * 5);
    if (fall) {
      if ((fall.wait -= dt) < 0) {
        fall.v += 24 * dt; parcel.visible = true; parcel.position.y -= fall.v * dt; parcel.rotation.x += dt * 1.4; parcel.rotation.z = Math.sin(parcel.position.y) * 0.25;
        if (parcel.position.y < fall.to) { parcel.visible = false; things[active].hold(fall.content); things[active].thump(); fall = null; }
      }
    }
  };
  const frame = (now: number) => {
    raf = 0; if (dead || !seen) return;
    const gap = now - last; last = now;
    const beat = turn(now);
    // Only the scroll is moving it: draw every other frame, and not at all once it has nearly left.
    const coasting = now < coast && now >= awake && !fall;
    if (coasting) { raf = requestAnimationFrame(frame); if (share < 0.15 || beat % 2) { owed += gap; return; } }
    const moving = now < awake || fall !== null || things.some((t) => t.busy()) || moves.some((m) => Object.values(m).some((q) => q.busy));
    // Nothing going on: breathe slowly, thirty pictures a second, and after a while rest. Told to keep still: stop.
    if (!moving && (calm || now > awake + 25000)) return;
    if (!raf) raf = requestAnimationFrame(frame);
    if (!moving && (share < 0.15 || gap + owed < 31)) { owed = Math.min(owed + gap, 50); return; }
    if (moving && gap > 24 && gap < 90) { if (++slow > 50 && ratio > 0.8) { slow = 0; ratio = Math.max(0.8, ratio - 0.25); size(); } } else slow = Math.max(0, slow - 0.5);
    let t = Math.min((gap + owed) / 1000, 0.05); owed = 0;
    if (calm) { update(t); settleAll(); update(0); }
    else while (t > 0) { const s = Math.min(t, 1 / 100); update(s); t -= s; }
    // The scroll barely moves a shadow, so while that is all that happens they are redrawn every third time.
    if (!coasting || ++stale > 2) { stale = 0; renderer.shadowMap.needsUpdate = true; }
    renderer.render(scene, camera);
  };

  const eyeObserver = new IntersectionObserver(([e]) => { seen = e.isIntersecting; share = e.intersectionRatio; if (seen) wake(0); else if (raf) { cancelAnimationFrame(raf); raf = 0; } }, { threshold: [0, 0.15, 0.4] });
  const sizeObserver = new ResizeObserver(() => { frameCamera(); size(); });
  frameCamera(); size();
  let holding = o.held?.content ?? null;
  if (holding !== o.bag.holds) { things.forEach((t) => t.hold(null)); if (o.held) things[o.held.index].hold(o.held.content); }
  if (again && o.bag.active !== active) things[o.bag.active].rest();
  let isOn = again && o.bag.active === active && o.bag.on;
  if (o.on !== isOn) isOn = things[active].act();
  for (let i = 0; i < 3; i++) { update(i ? 0 : 0.001); settleAll(); } update(0);

  const handle: StageHandle = {
    get on() { return isOn; },
    show(i) {
      if (i === active) return;
      pointer.down = false; isOn = false; things[active].rest();
      active = i; aim(); shadeTo.set(WORLDS[i].shade); roomTo.set(WORLDS[i].floor); clayTo.set(WORLDS[i].clay); hover = -2; wake(2500);
    },
    act() { wake(2500); return (isOn = things[active].act()); },
    expect(on) { expecting = on; wake(1200); },
    take(i, content) {
      holding = content;
      things.forEach((t) => t.hold(null));
      if (i !== active) { handle.show(i); o.onPick(i); }
      const t = things[i];
      if (calm) { t.hold(content); wake(300); return; }
      parcel.position.set(0, t.size.y + 3.4, 0.25); parcel.rotation.set(-0.3, 0.4, 0); parcel.visible = false;
      fall = { v: 1.5, to: t.size.y - 0.25, content, wait: 0.45 };
      wake(3000);
    },
    clear() { holding = null; fall = null; parcel.visible = false; things.forEach((t) => t.hold(null)); wake(1500); },
    free() {
      dead = true; if (raf) cancelAnimationFrame(raf);
      if (fall) things[active].hold(fall.content);
      if (pointer.down) things[active].release();
      o.bag.active = active; o.bag.on = isOn; o.bag.holds = holding;
      eyeObserver.disconnect(); sizeObserver.disconnect(); window.removeEventListener("scroll", scrolled);
      area.removeEventListener("pointermove", move); area.removeEventListener("pointerdown", down); area.removeEventListener("pointerup", up); area.removeEventListener("pointercancel", up); area.removeEventListener("pointerleave", leave);
      area.style.cursor = "";
      things.forEach((t) => t.free()); freeAll(scene); scene.clear(); dropHush(); key.dispose(); env.dispose(); letGo(renderer);
    },
  };
  await compiled(renderer, scene, camera); await breath();
  if (o.over()) { handle.free(); return null; }
  // The pictures and the shadows go to the graphics card one object at a time.
  for (const t of things) { things.forEach((q) => (q.root.visible = q === t)); renderer.shadowMap.needsUpdate = true; renderer.setScissorTest(true); renderer.setScissor(0, 0, 2, 2); renderer.render(scene, camera); renderer.setScissorTest(false); await drawn(renderer.getContext()); if (o.over()) { handle.free(); return null; } }
  update(0); renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera); started = true;
  eyeObserver.observe(canvas); sizeObserver.observe(canvas);
  last = performance.now(); wake(1200); o.onReady();
  return handle;
}
