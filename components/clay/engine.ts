/**
 * One hidden renderer for the whole app. Every <Clay> on the page is drawn by it into its own small canvas, and only
 * when that object moves, so a dashboard with eighteen objects costs one drawing context and nothing while it rests.
 */
import * as THREE from "three";
import { clamp, contact, dropHush, frameIn, freeAll, softFloor, Spring, studio } from "./kit";
import type { Piece, PieceFeel } from "./piece";
import { loadPiece } from "./objects";

export interface ClayFit {
  /** Pixels kept free for words. */
  top?: number; base?: number; left?: number;
  /** 1 is the usual size; 1.15 is a little larger. */
  grow?: number;
}
export interface ClaySpec {
  name: string;
  canvas: HTMLCanvasElement;
  /** The element whose cursor the object watches. */
  area: HTMLElement;
  fit: ClayFit;
  /** Breathes slowly while nobody touches it. For the one big object of a page. */
  lively: boolean;
  /** Can be pressed and dragged. */
  playable: boolean;
  onReady(): void;
  /** The browser took the graphics card away: the object is gone and its picture has to stand in again. */
  onLost?(): void;
}
export interface ClayHandle {
  /** How much of the job is done, 0 to 1. */
  job(value: number): void;
  /** A file is held over the page. */
  open(on: boolean): void;
  fit(next: ClayFit): void;
  repaint(): void;
  free(): void;
}

interface Item {
  spec: ClaySpec; piece: Piece | null; scene: THREE.Scene; camera: THREE.PerspectiveCamera; key: THREE.DirectionalLight; sky: THREE.HemisphereLight; floor: THREE.Mesh; rug: THREE.Mesh | null; out: CanvasRenderingContext2D;
  w: number; h: number; seen: boolean; dirty: boolean; dead: boolean; awake: number; owed: number; shown: boolean;
  /** Its shaders are ready to draw with. */
  made: boolean;
  pitch: Spring; turn: Spring; open: Spring; job: number;
  /** Seconds this object has been awake. It starts at zero, the pose of its still picture, and stands still while the object rests. */
  clock: number;
  pt: { x: number; y: number; inside: boolean; down: boolean; id: number; sx: number; sy: number; moved: boolean };
  feel: PieceFeel; off(): void;
}

/** Waits while the page is being scrolled. The still picture stands in, so a new object can wait for the hand to rest. */
let lastScroll = -1000;
if (typeof window !== "undefined") window.addEventListener("scroll", () => { lastScroll = performance.now(); }, { capture: true, passive: true });
const scrolled = async () => { while (performance.now() - lastScroll < 140) await new Promise((ok) => setTimeout(ok, 60)); };

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

class Engine {
  private gl = document.createElement("canvas");
  private renderer: THREE.WebGLRenderer;
  private env: THREE.WebGLRenderTarget;
  private items = new Set<Item>();
  private raf = 0; private last = 0; private dead = false; private turnNow = 0;
  private ratio = Math.min(window.devicePixelRatio || 1, 1.5);
  private ray = new THREE.Raycaster(); private ndc = new THREE.Vector2(); private plane = new THREE.Plane(); private hit = new THREE.Vector3(); private nrm = new THREE.Vector3(); private mid = new THREE.Vector3(); private dir = new THREE.Vector3();
  private io: IntersectionObserver; private ro: ResizeObserver; private theme: MutationObserver;
  private building: Promise<void> = Promise.resolve();

  constructor() {
    const r = (this.renderer = new THREE.WebGLRenderer({ canvas: this.gl, antialias: true, alpha: true }));
    r.setClearColor(0, 0); r.toneMapping = THREE.NeutralToneMapping; r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap; r.shadowMap.autoUpdate = false;
    // Asking every new shader for its error log makes the page wait for the graphics chip.
    r.debug.checkShaderErrors = false;
    // A phone that slept or a driver that started again takes the drawing away. Nobody draws on without it.
    this.gl.addEventListener("webglcontextlost", () => {
      if (this.dead) return;
      const all = [...this.items].map((i) => i.spec);
      this.free();
      if (shared === this) shared = null;
      all.forEach((spec) => spec.onLost?.());
    });
    this.env = studio(r);
    this.io = new IntersectionObserver((entries) => { for (const e of entries) { const i = this.find(e.target); if (i) { if (e.isIntersecting && !i.seen) { i.dirty = true; i.awake = Math.max(i.awake, performance.now()); } i.seen = e.isIntersecting; } } this.wake(); }, { rootMargin: "80px" });
    this.ro = new ResizeObserver((entries) => { for (const e of entries) { const i = this.find(e.target); if (i) this.measure(i); } });
    // The rooms change colour with the theme.
    this.theme = new MutationObserver(() => window.setTimeout(() => this.items.forEach((i) => this.colours(i)), 30));
    this.theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-app"] });
  }

  private find(node: Element) { for (const i of this.items) if (i.spec.canvas === node) return i; return null; }

  add(spec: ClaySpec): ClayHandle {
    const scene = new THREE.Scene(); scene.environment = this.env.texture; scene.environmentIntensity = 0.5;
    const key = new THREE.DirectionalLight("#fff3e2", 2.35); key.position.set(-4.8, 6.6, 8.6); key.target.position.set(0.2, 0, -0.6); key.castShadow = true;
    key.shadow.mapSize.setScalar(spec.lively ? 1024 : 512); Object.assign(key.shadow.camera, { left: -4, right: 4, top: 3.4, bottom: -2.6, near: 1, far: 20 });
    key.shadow.bias = -0.0006; key.shadow.normalBias = 0.03; key.shadow.radius = 2;
    const sky = new THREE.HemisphereLight("#ffffff", "#ffffff", 0.85), floor = softFloor(24, 0.42);
    scene.add(key, key.target, sky, floor);
    const item: Item = {
      spec, piece: null, scene, camera: new THREE.PerspectiveCamera(21, 1, 1, 60), key, sky, floor, rug: null, out: spec.canvas.getContext("2d")!,
      w: 1, h: 1, seen: false, dirty: true, dead: false, awake: 0, owed: 0, shown: false, made: false,
      pitch: new Spring(0.13, 40, 12), turn: new Spring(0, 40, 12), open: new Spring(0, 120, 13), job: 0, clock: 0,
      pt: { x: 0, y: 0, inside: false, down: false, id: -1, sx: 0, sy: 0, moved: false },
      feel: { px: 0, py: 0, near: 0, job: 0, open: 0, held: false, time: 0, calm: calm() }, off: () => {},
    };
    this.items.add(item);
    item.off = this.listen(item);
    this.io.observe(spec.canvas); this.ro.observe(spec.canvas);
    // One object is built at a time, between frames, so a page full of them never freezes.
    this.building = this.building.then(async () => {
      await scrolled();
      if (item.dead) return;
      const make = await loadPiece(spec.name);
      await new Promise((r) => setTimeout(r, 0));
      if (item.dead) return;
      const piece = (item.piece = make());
      piece.root.rotation.y = piece.yaw;
      item.rug = contact(piece.size.x * 1.4, piece.size.z * 2.6); item.rug.position.y = 0.004; item.rug.rotation.z = piece.yaw;
      scene.add(piece.root, item.rug);
      this.colours(item); this.measure(item);
      this.rest(item);
      await this.compiled(item);
      await scrolled();
      if (item.dead) return;
      item.made = true; item.dirty = true; item.awake = Math.max(item.awake, performance.now()); this.wake();
    }).catch((error) => { if (!item.dead) console.warn("clay:", error); });
    return {
      job: (v) => { if (item.job !== v) { item.job = v; this.stir(item, 1600); } },
      open: (on) => { item.open.to = on ? 1 : 0; this.stir(item, 1600); },
      fit: (next) => { item.spec.fit = next; this.stir(item, 100); item.dirty = true; },
      repaint: () => this.colours(item),
      free: () => this.drop(item),
    };
  }

  /** Has the shaders made in the background. Unlike three's own waiting it simply ends when the object leaves the page on the way. */
  private async compiled(item: Item) {
    const waiting = this.renderer.compile(item.scene, item.camera);
    for (let i = 0; i < 900 && waiting.size && !item.dead && !this.dead; i++) {
      waiting.forEach((m) => { const { currentProgram: made } = this.renderer.properties.get(m) as { currentProgram?: { isReady(): boolean } }; if (!made || made.isReady()) waiting.delete(m); });
      await new Promise((ok) => setTimeout(ok, waiting.size ? 12 : 0));
    }
  }

  private drop(item: Item) {
    if (item.dead) return;
    item.dead = true; item.off(); this.io.unobserve(item.spec.canvas); this.ro.unobserve(item.spec.canvas); this.items.delete(item);
    freeAll(item.scene); item.key.dispose();
  }
  get idle() { return this.items.size === 0; }
  free() {
    this.dead = true; cancelAnimationFrame(this.raf); this.io.disconnect(); this.ro.disconnect(); this.theme.disconnect();
    [...this.items].forEach((i) => this.drop(i)); dropHush(); this.env.dispose(); this.renderer.dispose(); this.renderer.forceContextLoss();
  }

  /** The shadow and the light bouncing off the floor take the colours of the surface the object stands on. */
  private colours(item: Item) {
    const css = getComputedStyle(item.spec.canvas), shade = css.getPropertyValue("--clay-shade").trim() || "#5c5650", floor = css.getPropertyValue("--clay-floor").trim() || "#f1efec";
    const m = item.floor.material as THREE.ShadowMaterial; m.color.set(shade); m.opacity = Number(css.getPropertyValue("--clay-depth")) || 0.5;
    if (item.rug) { const r = item.rug.material as THREE.MeshBasicMaterial; r.color.set(shade); r.opacity = m.opacity; }
    item.sky.groundColor.set(floor);
    // An object may answer to the colour of its room.
    item.piece?.tint.color.value.set(floor);
    item.dirty = true; this.wake();
  }

  private measure(item: Item) {
    const c = item.spec.canvas; item.w = Math.max(1, c.clientWidth); item.h = Math.max(1, c.clientHeight);
    const w = Math.round(item.w * this.ratio), h = Math.round(item.h * this.ratio);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; if (item.shown) { item.dirty = true; } }
    if (this.gl.width < w || this.gl.height < h) { this.renderer.setPixelRatio(1); this.renderer.setSize(Math.max(this.gl.width, w), Math.max(this.gl.height, h), false); }
    item.dirty = true;
    // Resizing cleared the canvas: put the picture back in the same frame.
    if (item.shown && item.piece) this.draw(item);
    this.wake();
  }

  private stir(item: Item, ms: number) { item.awake = Math.max(item.awake, performance.now() + ms); this.wake(); }
  private wake() { if (!this.raf && !this.dead) { this.last = performance.now(); this.raf = requestAnimationFrame(this.frame); } }

  private face(item: Item) {
    const p = item.piece!;
    this.ndc.set((item.pt.x / item.w) * 2 - 1, -(item.pt.y / item.h) * 2 + 1); this.ray.setFromCamera(this.ndc, item.camera);
    this.mid.set(0, p.size.y / 2, 0).applyMatrix4(p.root.matrixWorld);
    this.nrm.set(0, 0, 1).transformDirection(p.root.matrixWorld).lerp(item.camera.getWorldDirection(this.dir).negate(), 0.35).normalize();
    this.plane.setFromNormalAndCoplanarPoint(this.nrm, this.mid);
    if (!this.ray.ray.intersectPlane(this.plane, this.hit)) return null;
    const l = p.root.worldToLocal(this.hit.clone()); l.y -= p.size.y / 2; return l;
  }

  private listen(item: Item) {
    const { area, canvas, playable } = item.spec, pt = item.pt;
    const place = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pt.x = e.clientX - r.left; pt.y = e.clientY - r.top; };
    const move = (e: PointerEvent) => {
      if (e.pointerType === "touch" && !pt.down) return;
      place(e); pt.inside = true;
      if (pt.down && Math.hypot(e.clientX - pt.sx, e.clientY - pt.sy) > 6) pt.moved = true;
      this.stir(item, 900);
    };
    const down = (e: PointerEvent) => {
      // A swipe that became scrolling never ends in a click: it must not swallow the next one.
      pt.moved = false;
      if (e.button || !item.piece || (e.target as HTMLElement).closest("button,input,label,select,textarea")) return;
      place(e); const l = this.face(item); if (!l || Math.abs(l.x) > item.piece.size.x / 2 + 0.25 || Math.abs(l.y) > item.piece.size.y / 2 + 0.25) return;
      pt.inside = pt.down = true; pt.id = e.pointerId; pt.sx = e.clientX; pt.sy = e.clientY;
      item.piece.press?.(l.x, l.y); this.stir(item, 1500);
    };
    const up = (e: PointerEvent) => {
      if (!pt.down || e.pointerId !== pt.id) return;
      pt.down = false; if (e.type === "pointercancel") pt.moved = false; item.piece?.release?.(); if (e.pointerType === "touch") pt.inside = false; this.stir(item, 1800);
    };
    const leave = () => { if (!pt.down) { pt.inside = false; this.stir(item, 1500); } };
    // Playing with the object is not a click on the card or the drop area under it.
    const click = (e: MouseEvent) => { if (pt.moved) { pt.moved = false; e.stopPropagation(); e.preventDefault(); } };
    area.addEventListener("pointermove", move, { passive: true }); area.addEventListener("pointerleave", leave);
    if (playable) { area.addEventListener("pointerdown", down); window.addEventListener("pointerup", up); window.addEventListener("pointercancel", up); area.addEventListener("click", click, true); }
    return () => {
      area.removeEventListener("pointermove", move); area.removeEventListener("pointerleave", leave);
      area.removeEventListener("pointerdown", down); window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); area.removeEventListener("click", click, true);
    };
  }

  private step(item: Item, dt: number) {
    const p = item.piece!, f = item.feel, live = (item.pt.inside && !f.calm) || item.pt.down, fit = item.spec.fit;
    item.pitch.to = 0.13; item.turn.to = live && !f.calm ? ((item.pt.x / item.w) * 2 - 1) * 0.06 : 0;
    item.pitch.step(dt); item.turn.step(dt); item.open.step(dt);
    const grow = fit.grow ?? 1;
    frameIn(item.camera, item.w, item.h, { top: fit.top ?? 0, base: fit.base ?? 0, left: fit.left ?? 0, tall: p.tall / grow, across: p.across / grow, mid: p.size.y / 2, pitch: item.pitch.x, turn: item.turn.x });
    let near = 0;
    if (live) { const l = this.face(item); if (l) { near = clamp(1 - Math.hypot(Math.max(0, Math.abs(l.x) - p.size.x / 2), Math.max(0, Math.abs(l.y) - p.size.y / 2)) / 1.2); f.px = clamp(l.x, -3, 3); f.py = clamp(l.y, -2.4, 2.4); } }
    f.near = near; f.job = item.job; f.open = clamp(item.open.x, 0, 1.2); f.held = item.pt.down; f.time = item.clock;
    p.step(dt, f);
  }
  private settle(item: Item) { [item.pitch, item.turn, item.open].forEach((s) => s.set(s.to)); item.piece!.settle(); }

  /** Straight to where everything ends. Springs that follow other springs need a few turns. */
  private rest(item: Item) { this.step(item, 0.001); for (let i = 0; i < 3; i++) { this.settle(item); this.step(item, 0); } }

  private draw(item: Item) {
    const { canvas } = item.spec, w = canvas.width, h = canvas.height, r = this.renderer;
    r.setViewport(0, 0, w, h); r.setScissor(0, 0, w, h); r.setScissorTest(true);
    r.shadowMap.needsUpdate = true; r.render(item.scene, item.camera);
    item.out.globalCompositeOperation = "copy"; item.out.drawImage(this.gl, 0, this.gl.height - h, w, h, 0, 0, w, h);
    item.dirty = false;
    if (!item.shown) { item.shown = true; item.spec.onReady(); }
  }

  private frame = (now: number) => {
    this.raf = 0; if (this.dead) return;
    const gap = Math.min(now - this.last, 50); this.last = now;
    let any = false, budget = 5; const list = [...this.items], from = this.turnNow++ % Math.max(1, list.length);
    for (let n = 0; n < list.length; n++) {
      const item = list[(from + n) % list.length];
      // Not before its shaders are made: drawing it earlier would make the whole page wait for them.
      if (!item.piece || !item.made || !item.seen) continue;
      const moving = item.dirty || now < item.awake || item.piece.busy() || item.pitch.busy || item.turn.busy || item.open.busy;
      // It breathes for a while after somebody was there, not for as long as the page stays open.
      const breathing = !moving && item.spec.lively && !item.feel.calm && now < item.awake + 25000;
      if (!moving && !breathing) { item.owed = 0; continue; }
      any = true; item.owed = Math.min(item.owed + gap, 60);
      if ((breathing && item.owed < 31) || budget <= 0) continue;
      budget--;
      let t = item.owed / 1000; item.owed = 0;
      const ticking = item.spec.lively || now < item.awake;
      if (item.feel.calm) this.rest(item);
      else while (t > 0) { const s = Math.min(t, 0.01); if (ticking) item.clock += s; this.step(item, s); t -= s; }
      this.draw(item);
    }
    if (any) this.raf = requestAnimationFrame(this.frame);
  };
}

let shared: Engine | null = null, leaving = 0;
/** Put an object on the page. Throws when the browser has no WebGL; the still picture then stays. */
export function mountClay(spec: ClaySpec): ClayHandle {
  window.clearTimeout(leaving);
  shared ??= new Engine();
  const engine = shared, handle = engine.add(spec);
  return {
    ...handle,
    free() {
      handle.free();
      window.clearTimeout(leaving);
      // Moving between pages keeps the engine; leaving the objects behind for good closes it.
      leaving = window.setTimeout(() => { if (shared?.idle) { shared.free(); shared = null; } }, 4000);
    },
  };
}
