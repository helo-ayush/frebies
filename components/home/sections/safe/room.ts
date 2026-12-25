/** What the scenes of these sections share: one renderer, the studio light, and a clock that only runs while something moves. */
import * as THREE from "three";
import { dropHush, freeAll, sharedStudio } from "@/components/clay/kit";
import { breath, compiled, drawn, letGo, seated } from "../../objects/kept";

export interface RoomOptions {
  canvas: HTMLCanvasElement;
  /** Drawing pixels per page pixel. It goes down by itself on a slow computer. */
  ratio: number;
  /** Colour the floor throws back onto the clay. */
  bounce: string;
  /** Half width and half height, in metres, of what can throw a shadow. */
  reach: [number, number];
  calm: boolean;
  /** Move everything by a moment. Called up to six times a picture. */
  step(dt: number): void;
  settle(): void;
  busy(): boolean;
  sized?(): void;
  /** Keeps breathing at half speed for a while after everything has come to rest. */
  breathe?: number;
  /** The caller says when it is on screen: for a canvas that moves about. */
  roams?: boolean;
}

export interface Room { scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer; key: THREE.DirectionalLight; bounce: THREE.HemisphereLight; W: number; H: number; dead: boolean; wake(ms: number): void; start(): Promise<void>; /** Gets something that was added later ready to be drawn. */ prepare(part: THREE.Object3D): Promise<void>; free(): void }

export function openRoom(o: RoomOptions): Room {
  const { canvas, calm } = o;
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }), canvas, o.ratio);
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  const scene = new THREE.Scene(), env = sharedStudio(renderer);
  scene.environment = env.texture; scene.environmentIntensity = 0.5;
  const key = new THREE.DirectionalLight("#fff3e2", 2.35); key.position.set(-4.8, 6.6, 8.6); key.target.position.set(0.2, 0, -0.8); key.castShadow = true;
  key.shadow.mapSize.setScalar(1024); Object.assign(key.shadow.camera, { left: -o.reach[0], right: o.reach[0], top: o.reach[1], bottom: -o.reach[1], near: 1, far: 24 });
  key.shadow.bias = -0.0006; key.shadow.normalBias = 0.032; key.shadow.radius = 2.2;
  const bounce = new THREE.HemisphereLight("#ffffff", o.bounce, 0.85);
  scene.add(key, key.target, bounce);

  let ratio = o.ratio, raf = 0, last = 0, awake = 0, owed = 0, slow = 0, seen = Boolean(o.roams), started = false, compiling = false, line = Promise.resolve();
  const size = () => { room.W = Math.max(1, canvas.clientWidth); room.H = Math.max(1, canvas.clientHeight); renderer.setPixelRatio(ratio); renderer.setSize(room.W, room.H, false); o.sized?.(); };
  const draw = () => { renderer.shadowMap.needsUpdate = true; renderer.render(scene, room.camera); };
  const frame = (now: number) => {
    raf = 0; if (room.dead || !seen) return;
    const gap = now - last; last = now;
    const moving = now < awake || o.busy();
    if (!moving && (calm || now > awake + (o.breathe ?? 0))) return;
    raf = requestAnimationFrame(frame);
    // Breathing is slow, and it waits while the page is being scrolled: nobody would see it, and scrolling needs the time.
    if (!moving && (gap + owed < 31 || now - rolled < 160)) { owed = Math.min(owed + gap, 34); return; }
    // Too slow for this computer: draw a little less finely.
    if (moving && gap > 24 && gap < 90) { if (++slow > 40 && ratio > 0.8) { slow = 0; ratio = Math.max(0.8, ratio - 0.2); size(); } } else slow = Math.max(0, slow - 0.4);
    let t = Math.min((gap + owed) / 1000, 0.05); owed = 0;
    if (calm) { o.step(t); o.settle(); o.step(0); } else while (t > 0) { const s = Math.min(t, 1 / 100); o.step(s); t -= s; }
    draw();
  };
  const eye = new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; if (seen) room.wake(200); else if (raf) { cancelAnimationFrame(raf); raf = 0; } }, { rootMargin: "40px" });
  const box = new ResizeObserver(() => { size(); if (started) { o.step(0); draw(); room.wake(300); } });

  let rolled = 0; const rolling = () => { rolled = performance.now(); };
  window.addEventListener("scroll", rolling, { passive: true });

  const clear = () => { freeAll(scene); dropHush(); key.dispose(); env.dispose(); letGo(renderer); };
  const room: Room = {
    scene, renderer, key, bounce, camera: new THREE.PerspectiveCamera(21, 1, 1, 70), W: 1, H: 1, dead: false,
    wake(ms) { awake = Math.max(awake, performance.now() + ms); if (!raf && seen && started && !room.dead) { last = performance.now(); raf = requestAnimationFrame(frame); } },
    async start() {
      size(); o.step(0.001); o.settle(); o.step(0); o.settle(); o.step(0);
      compiling = true; await compiled(renderer, scene, room.camera); compiling = false;
      if (room.dead) { clear(); return; }
      draw(); await drawn(renderer.getContext()); if (room.dead) return;
      started = true; if (!o.roams) eye.observe(canvas); box.observe(canvas);
    },
    prepare: (part) => (line = line.then(async () => {
      if (room.dead) return;
      compiling = true; await compiled(renderer, scene, room.camera, part); compiling = false;
      if (room.dead) clear();
    })),
    free() {
      if (room.dead) return;
      room.dead = true; cancelAnimationFrame(raf); eye.disconnect(); box.disconnect(); window.removeEventListener("scroll", rolling);
      // Never pull the clay out from under a shader that is still being built.
      if (!compiling) clear();
    },
  };
  return room;
}

/** Lets the page breathe between two heavy pieces of work. */
export { breath as pause };

/** Words drawn on a clear picture, to lay on the clay. */
export function lettering(w: number, h: number, paint: (g: CanvasRenderingContext2D, family: string) => void) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  paint(c.getContext("2d")!, getComputedStyle(document.querySelector(".ld-h2") ?? document.body).fontFamily);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export const solid = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };
