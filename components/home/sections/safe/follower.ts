/** One small canvas that keeps the cursor company down the list, carrying the object of whichever tool it is on. */
import * as THREE from "three";
import { clamp, frameIn, Spring } from "@/components/clay/kit";
import type { Feel, Toy } from "../../objects/toys";
import { makeBit } from "./bits";
import { openRoom, pause } from "./room";

export interface FollowerOptions {
  canvas: HTMLCanvasElement;
  /** The canvas moves inside this. */
  list: HTMLElement;
  paths: string[];
  calm: boolean;
  /** Free space on a row, in the list's own pixels: where the words end, where the price starts, and the row's middle. */
  gap(index: number): { from: number; to: number; mid: number };
}
export interface FollowerHandle { show(index: number, point?: { x: number; y: number }): void; hide(): void; move(x: number, y: number): void; free(): void }

interface Held { toy: Toy; hang: THREE.Group; /** Its shaders are made: until then it is not shown, or the page would stand still for them. */ ready: boolean; pop: Spring; spin: Spring; drop: Spring }
const SIDE = 400;

export async function createFollower(o: FollowerOptions): Promise<FollowerHandle> {
  const { canvas, list, calm } = o;
  // The painting for the tools that work on a picture.
  const image = await fetch("/showcase/ai-upscale.jpg").then((r) => r.blob()).then((b) => createImageBitmap(b));
  const cv = document.createElement("canvas"); cv.width = 900; cv.height = 600; cv.getContext("2d")!.drawImage(image, 0, 0, 900, 600); image.close();
  const picture = new THREE.CanvasTexture(cv); picture.colorSpace = THREE.SRGBColorSpace; picture.anisotropy = 4;
  const made: (Held | null)[] = o.paths.map(() => null);
  const x = new Spring(0, 85, 13), y = new Spring(0, 95, 14), sway = new Spring(0, 60, 6.5), nod = new Spring(0, 60, 6.5), size = new Spring(1, 120, 16);
  let at = -1, time = 0, on = false, mouse: { x: number; y: number } | null = null, zone = { from: 0, to: 0, mid: 0 };
  const feel: Feel = { px: 0, py: 0, near: 1, time: 0, scroll: 0, calm };
  const spot = { x: 0, y: 0 };

  const aim = () => {
    // It stays in the empty part of the row, but leans to the side the cursor is on.
    const w = zone.to - zone.from, half = Math.min(w / 2, 150), left = zone.from + half, right = zone.to - half, r = list.getBoundingClientRect();
    if (mouse) { const mx = mouse.x - r.left, my = mouse.y - r.top; x.to = left + (right - left) * clamp((mx - zone.from + 240) / (w + 480)); y.to = zone.mid * 0.45 + my * 0.55; spot.x = mx; spot.y = my; }
    else { x.to = (left + right) / 2; y.to = zone.mid; spot.x = x.to; spot.y = y.to; }
    size.to = clamp(w / 300, 0.5, 1);
  };
  const step = (dt: number) => {
    time += dt; if (at >= 0) aim();
    [x, y, size].forEach((s) => s.step(dt));
    sway.to = clamp(-x.v * 0.0016 - y.v * 0.0003, -0.5, 0.5); nod.to = clamp(y.v * 0.0011, -0.5, 0.5); sway.step(dt); nod.step(dt);
    feel.time = time; feel.px = calm || !mouse ? 0 : clamp((spot.x - x.x) / 90, -2.2, 2.2); feel.py = calm || !mouse ? 0 : clamp(-(spot.y - y.x) / 90, -1.5, 1.5);
    made.forEach((h, i) => {
      if (!h?.ready) return;
      const here = i === at && on; h.pop.to = here ? 1 : 0; h.spin.to = 0; h.drop.to = here ? 0 : h.drop.to;
      [h.pop, h.spin, h.drop].forEach((s) => s.step(dt));
      h.hang.visible = h.pop.x > 0.02; if (!h.hang.visible) return;
      h.toy.step(dt, feel); h.hang.scale.setScalar(Math.max(0.001, h.pop.x)); h.hang.position.y = h.drop.x;
      h.hang.rotation.set(nod.x + 0.08, h.spin.x, sway.x);
    });
    canvas.style.transform = `translate3d(${(x.x - SIDE / 2).toFixed(1)}px, ${(y.x - SIDE / 2).toFixed(1)}px, 0) scale(${size.x.toFixed(3)})`;
    frameIn(room.camera, room.W, room.H, { top: 0, base: 0, tall: 4.1, across: 4.1, mid: 0, pitch: 0.1, turn: 0 });
  };
  const springs = () => [x, y, size, sway, nod, ...made.flatMap((h) => (h?.ready ? [h.pop, h.spin, h.drop] : []))];
  const room = openRoom({ canvas, ratio: Math.min(window.devicePixelRatio || 1, 1.5), bounce: "#fff1dc", reach: [2.6, 2.6], calm, step, settle: () => { springs().forEach((s) => s.set(s.to)); made.forEach((h) => h?.toy.settle()); }, busy: () => springs().some((s) => s.busy) || (at >= 0 && Boolean(made[at]?.ready && made[at]?.toy.busy())), breathe: 12000, roams: true });
  room.key.position.set(-2.7, 4.4, 10); room.key.target.position.set(0, 0, 0); room.key.shadow.mapSize.setScalar(384); room.key.shadow.radius = 5; room.key.shadow.normalBias = 0.05;
  // It hangs a little way in front of the page and throws its shadow on it.
  const wall = new THREE.Mesh(new THREE.PlaneGeometry(9, 9), new THREE.ShadowMaterial({ color: "#3a1c08", opacity: 0.15, depthWrite: false })); wall.position.z = -0.95; wall.receiveShadow = true; room.scene.add(wall);

  const build = async (i: number) => {
    if (made[i] || room.dead) return;
    const toy = makeBit(o.paths[i], picture), hang = new THREE.Group(), fit = Math.min(1.16, 2.45 / toy.size.y, 2.9 / (toy.size.x * 0.92 + toy.size.z * 0.35));
    toy.root.rotation.y = toy.yaw; toy.root.scale.setScalar(fit); toy.root.position.y = (-toy.size.y / 2) * fit; hang.add(toy.root); hang.visible = false; room.scene.add(hang);
    toy.step(0.001, feel); toy.settle(); toy.step(0, feel);
    const h: Held = made[i] = { toy, hang, ready: false, pop: new Spring(0, 190, 15), spin: new Spring(0, 70, 9), drop: new Spring(0, 120, 14) };
    await room.prepare(hang); h.ready = true;
    if (on && at === i) room.wake(1200);
  };
  await room.start();
  // The rest are made one at a time while nothing else is going on.
  void (async () => { for (let i = 0; i < o.paths.length && !room.dead; i++) { await pause(); if (room.dead) return; await build(i); } })();

  const scrolled = () => { if (on) room.wake(200); };
  window.addEventListener("scroll", scrolled, { passive: true });
  return {
    show(i, point) {
      mouse = point ?? null; zone = o.gap(i);
      if (i === at && on) return;
      const down = i > at ? 1 : -1, fresh = !on, before = made[at];
      void build(i); const h = made[i]; if (!h) return;
      at = i; on = true; aim();
      if (fresh) { x.set(x.to); y.set(y.to); size.set(size.to); } else if (before) before.drop.to = down * 1.1;
      if (h.pop.x < 0.3) { h.pop.set(0.12); h.drop.set(calm ? 0 : -down * 0.9); h.spin.set(calm ? 0 : down * -1.5); }
      canvas.style.opacity = "1"; room.wake(1200);
    },
    move(px, py) { if (!mouse) mouse = { x: px, y: py }; else { mouse.x = px; mouse.y = py; } if (on) room.wake(400); },
    hide() { on = false; mouse = null; room.wake(700); },
    free() { window.removeEventListener("scroll", scrolled); picture.dispose(); room.free(); },
  };
}
