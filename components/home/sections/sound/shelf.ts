/** One hidden renderer that draws every audio card into its own canvas, and only the cards that move. */
import * as THREE from "three";
import { clamp, contact, dropHush, frameIn, freeAll, softFloor, sharedStudio, turn } from "@/components/clay/kit";
import { breath, allCompiled, drawn, letGo, seated } from "../../objects/kept";
import type { Feel, Toy } from "./toys";

export interface Spot { x: number; y: number }
export interface CardSpec {
  make(): Toy;
  canvas: HTMLCanvasElement;
  area: HTMLElement;
  /** Pixels kept free above and below, metres of toy that must fit in the rest, and how steeply we look down. */
  frame(w: number, h: number): { top: number; base: number; tall: number; across: number; mid: number; pitch: number; turn?: number; fov?: number; left?: number };
  /** The colour bounced up from the floor, and the shadow. */
  floor: string; shade: string;
  /** No soft shadow under the whole width, for things that do not always fill it. */
  loose?: boolean;
  /** Cursor on a level plane this high instead of an upright one: for things that lie flat. */
  level?: number;
  /** Told whenever the picture is measured again: puts real controls exactly on top of the toy. */
  onPlace?(at: (p: THREE.Vector3) => Spot, metre: number): void;
}
export interface Shelf { wake(ms?: number, toy?: Toy): void; free(): void }

/** Built one card at a time, with a breath in between. Null when the page has gone on without it. */
export async function createShelf(specs: CardSpec[], calm: boolean, sound: () => { at: number; voice: number; bands: number[] }, over: () => boolean): Promise<Shelf | null> {
  const gl = document.createElement("canvas"), renderer = seated(() => new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: true, powerPreference: "high-performance" }));
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  const env = sharedStudio(renderer), ratio = Math.min(window.devicePixelRatio || 1, innerWidth > 860 ? 1.2 : 1.5);
  let dead = false, started = false, raf = 0, last = 0, time = 0;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), v = new THREE.Vector3();

  const build = (spec: CardSpec) => {
    const toy = spec.make(), scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(21, 1, 1, 80), across = Math.max(4, toy.size.x * 0.62);
    scene.environment = env.texture; scene.environmentIntensity = 0.5;
    const key = new THREE.DirectionalLight("#fff3e2", 2.35); key.position.set(-4.8, 6.6, 8.6); key.target.position.set(0.2, 0, -0.4); key.castShadow = true; key.shadow.mapSize.setScalar(toy.size.x > 5 ? 1024 : 768);
    Object.assign(key.shadow.camera, { left: -across, right: across, top: 3.2, bottom: -2.6, near: 1, far: 22 }); key.shadow.bias = -0.0006; key.shadow.normalBias = 0.025; key.shadow.radius = 2;
    const floor = softFloor(Math.max(20, toy.size.x * 2.6), 0.4), fm = floor.material as THREE.ShadowMaterial; fm.color.set(spec.shade); fm.opacity = 0.5;
    const rug = contact(toy.size.x * 1.2, toy.size.z * 2), rm = rug.material as THREE.MeshBasicMaterial; rm.color.set(spec.shade); rm.opacity = 0.32; rug.position.y = 0.004; rug.visible = !spec.loose;
    scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", spec.floor, 0.85), floor, rug, toy.root);
    const c = { spec, toy, scene, camera, key, out: spec.canvas.getContext("2d")!, w: 1, h: 1, seen: false, dirty: true, awake: 0, rested: 0, owed: 0, pt: { x: 0, y: 0, inside: false, down: false }, feel: { px: 0, py: 0, near: 0, down: false, time: 0, calm, at: -1, voice: 0, bands: [0, 0, 0, 0, 0] } as Feel, off: () => {} };
    return c;
  };
  type Card = ReturnType<typeof build>;
  const cards: Card[] = [];

  const wake = (ms = 600, toy?: Toy) => {
    const until = performance.now() + ms; cards.forEach((c) => { if (!toy || c.toy === toy) { c.awake = Math.max(c.awake, until); c.dirty = true; } });
    if (!raf && started && !dead) { last = performance.now(); raf = requestAnimationFrame(frame); }
  };
  const reach = (c: Card) => {
    ndc.set((c.pt.x / c.w) * 2 - 1, -(c.pt.y / c.h) * 2 + 1); ray.setFromCamera(ndc, c.camera);
    if (c.spec.level !== undefined) plane.set(v.set(0, 1, 0), -c.spec.level); else plane.set(v.set(0, 0, 1), 0);
    return ray.ray.intersectPlane(plane, hit);
  };
  const listen = (c: Card) => {
    const { toy } = c, { area, canvas } = c.spec, abort = new AbortController(), on = { signal: abort.signal };
    const place = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); c.pt.x = e.clientX - r.left; c.pt.y = e.clientY - r.top; };
    const move = (e: PointerEvent) => { if (e.pointerType === "touch" && !c.pt.down) return; place(e); c.pt.inside = true; wake(700, toy); };
    area.addEventListener("pointermove", move, on);
    area.addEventListener("pointerdown", (e) => { if (e.button) return; place(e); c.pt.inside = c.pt.down = true; if (!(e.target as HTMLElement).closest("a,button,input,label")) { const p = reach(c); if (p) toy.press?.(p.x, c.spec.level !== undefined ? p.z : p.y); } wake(1500, toy); }, on);
    window.addEventListener("pointerup", (e) => { if (!c.pt.down) return; c.pt.down = false; if (e.pointerType === "touch") c.pt.inside = false; wake(1200, toy); }, on);
    area.addEventListener("pointercancel", () => { c.pt.down = c.pt.inside = false; }, on);
    area.addEventListener("pointerleave", () => { c.pt.inside = false; wake(1200, toy); }, on);
    c.off = () => abort.abort();
  };

  const measure = () => {
    let W = 1, H = 1;
    cards.forEach((c) => {
      c.w = Math.max(1, c.spec.canvas.clientWidth); c.h = Math.max(1, c.spec.canvas.clientHeight); const w = Math.round(c.w * ratio), h = Math.round(c.h * ratio);
      if (c.spec.canvas.width !== w || c.spec.canvas.height !== h) { c.spec.canvas.width = w; c.spec.canvas.height = h; }
      W = Math.max(W, w); H = Math.max(H, h); c.dirty = true;
      const f = c.spec.frame(c.w, c.h); c.camera.fov = f.fov ?? 21; frameIn(c.camera, c.w, c.h, { ...f, turn: f.turn ?? 0 });
      const at = (p: THREE.Vector3) => { v.copy(p).project(c.camera); return { x: ((v.x + 1) / 2) * c.w, y: ((1 - v.y) / 2) * c.h }; };
      if (c.spec.onPlace) { const a = at(new THREE.Vector3(0, f.mid, 0)), b = at(new THREE.Vector3(1, f.mid, 0)); c.spec.onPlace(at, Math.hypot(b.x - a.x, b.y - a.y)); }
    });
    if (gl.width !== W || gl.height !== H) { renderer.setPixelRatio(1); renderer.setSize(W, H, false); }
    wake(200);
  };
  const update = (c: Card, dt: number) => {
    const f = c.feel, now = sound(); f.near = 0; f.down = c.pt.down; f.time = time; f.at = now.at; f.voice = now.voice; f.bands = now.bands;
    if ((c.pt.inside && !calm) || c.pt.down) { const p = reach(c); if (p) { f.px = clamp(p.x, -9, 9); f.py = c.spec.level !== undefined ? p.z : p.y; f.near = 1; } }
    c.toy.step(dt, f);
  };
  const draw = (c: Card) => {
    const w = c.spec.canvas.width, h = c.spec.canvas.height; renderer.setViewport(0, 0, w, h); renderer.setScissor(0, 0, w, h); renderer.setScissorTest(true); renderer.shadowMap.needsUpdate = true; renderer.render(c.scene, c.camera);
    c.out.globalCompositeOperation = "copy"; c.out.drawImage(gl, 0, gl.height - h, w, h, 0, 0, w, h);
  };
  const frame = (now: number) => {
    raf = 0; if (dead) return;
    const gap = Math.min(now - last, 50); last = now; time += gap / 1000; const beat = turn(now), playing = sound().at >= 0; let any = false;
    cards.forEach((c, i) => {
      if (!c.seen) return;
      const moving = c.dirty || now < c.awake || c.toy.busy() || playing;
      if (moving) c.rested = now; else if (calm || now - c.rested > 20000) return;
      any = true; c.owed = Math.min(60, c.owed + gap);
      // A card nobody touches breathes at thirty pictures a second, and the cards take turns.
      if (!moving && (c.owed < 31 || (beat + i) % 2)) return;
      let t = c.owed / 1000; c.owed = 0;
      if (calm && !playing) { update(c, t); c.toy.settle(); update(c, 0); } else while (t > 0) { const s = Math.min(t, 1 / 90); update(c, s); t -= s; }
      draw(c); c.dirty = false;
    });
    if (any) raf = requestAnimationFrame(frame);
  };
  const io = new IntersectionObserver((es) => { es.forEach((e) => { const c = cards.find((k) => k.spec.canvas === e.target); if (c) { c.seen = e.isIntersecting; c.dirty = true; } }); wake(200); }, { rootMargin: "40px" }), ro = new ResizeObserver(measure);
  const free = () => {
    if (dead) return; dead = true; if (raf) cancelAnimationFrame(raf); io.disconnect(); ro.disconnect();
    cards.forEach((c) => { c.off(); c.toy.free?.(); freeAll(c.scene); c.key.dispose(); }); dropHush(); env.dispose(); letGo(renderer);
  };
  try {
    for (const spec of specs) { await breath(); if (over()) { free(); return null; } cards.push(build(spec)); }
    await breath(); if (over()) { free(); return null; }
    measure();
    for (const c of cards) { update(c, 0.001); c.toy.settle(); update(c, 0); c.toy.settle(); update(c, 0); }
    await allCompiled(renderer, cards);
    // Each card shows itself as soon as it has its picture.
    for (const c of cards) { await breath(); if (over()) { free(); return null; } draw(c); await drawn(renderer.getContext()); if (over()) { free(); return null; } c.spec.canvas.dataset.drawn = ""; }
  } catch (e) { free(); throw e; }
  started = true; cards.forEach((c) => { listen(c); io.observe(c.spec.canvas); ro.observe(c.spec.canvas); });
  return { wake, free };
}
