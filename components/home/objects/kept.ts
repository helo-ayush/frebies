"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Camera, Material, Mesh, Object3D, Points, Scene, WebGLRenderer } from "three";
import { useNear } from "../scroll";

/* ---------- Seats: only three drawings hold the graphics card at once ---------- */

const SEATS = 3;
interface Seat { el: Element; close: boolean; around: boolean; on: boolean; tell(on: boolean): void }
const seats = new Set<Seat>(), open = new Set<WebGLRenderer>(), leaving = new Set<() => void>();
/** The one that has been let in and has not opened its drawing yet. Nobody else starts meanwhile, so two parts are never begun at once. */
let turn: Seat | null = null, begun = false, since = 0, later: number | undefined;
let moved = -1e4, down = true;
/** Something on screen is waiting for a seat. */
let hurry = false;
if (typeof window !== "undefined") { let y = 0; window.addEventListener("scroll", () => { moved = performance.now(); if (scrollY !== y) down = scrollY > y; y = scrollY; }, { passive: true }); }

/** How far out of the window it is. What the page is moving towards counts as nearer than what it leaves behind. */
function away(el: Element) {
  const box = el.getBoundingClientRect(), below = box.top - innerHeight, above = -box.bottom;
  return below > 0 ? below * (down ? 0.6 : 1) : above > 0 ? above * (down ? 1 : 0.6) : 0;
}
function off(seat: Seat) { seat.on = false; if (turn === seat) turn = null; seat.tell(false); }
function look() {
  window.clearTimeout(later);
  if (turn && performance.now() - since > 2500) turn = null;
  seats.forEach((s) => { if (s.on && !s.around) off(s); });
  const far = new Map([...seats].map((s) => [s, away(s.el)])), next = [...seats].filter((s) => s.close && !s.on).sort((a, b) => far.get(a)! - far.get(b)!)[0];
  hurry = Boolean(next) && !far.get(next);
  if (!next) return;
  if (performance.now() < pause) { if (losses < 5) later = window.setTimeout(look, 300); return; }
  const on = [...seats].filter((s) => s.on).sort((a, b) => far.get(b)! - far.get(a)!), here = far.get(next)!;
  // What is on screen never waits for something that is not, as long as that one has not opened its drawing yet.
  if (turn && !here && far.get(turn)! > 0) { if (begun) turn = null; else off(turn); }
  // A very tall window can show more than three at once: those are all let in.
  if (!turn && (open.size < SEATS || (!here && on.length >= SEATS && !far.get(on[0])))) { turn = next; begun = false; since = performance.now(); next.on = true; next.tell(true); }
  else if (open.size >= SEATS) { leaving.forEach((go) => go()); if (on.length >= SEATS && far.get(on[0])! > here + innerHeight * 0.1) off(on[0]); }
  later = window.setTimeout(look, 120);
}
/** Drawings the page itself has given back: their end is no surprise. */
const returned = new WeakSet<WebGLRenderer>();
let losses = 0, pause = 0;
/** The browser took the graphics card away: a phone that slept, a driver that started again. Every part goes back to its still picture and is built again a moment later, unless it keeps happening. */
function taken() {
  if (performance.now() < pause) return;
  losses++; pause = performance.now() + (losses < 5 ? 1500 : 1e9);
  seats.forEach((s) => { if (s.on) off(s); });
  look();
}
/**
 * Opens a drawing. Every renderer on the page is made through this, and given back with letGo. The canvas gets its real
 * size first: changing it once the card is at work makes the page wait for all of that work.
 */
export function seated<T extends WebGLRenderer>(make: () => T, canvas?: HTMLCanvasElement, ratio = 1): T {
  try {
    if (canvas?.clientWidth) { canvas.width = Math.floor(canvas.clientWidth * ratio); canvas.height = Math.floor(canvas.clientHeight * ratio); }
    const renderer = make(); open.add(renderer);
    renderer.domElement.addEventListener("webglcontextlost", () => { if (!returned.has(renderer)) taken(); });
    // Asking the card for its notes on every shader makes the page wait for it, up to a tenth of a second at a time.
    renderer.debug.checkShaderErrors = false;
    // On screen it has the computer to itself until its shaders are made. Out of sight the next one may follow at once.
    if (turn && !away(turn.el)) begun = true; else passed();
    return renderer;
  } catch (e) { passed(); throw e; }
}
/** For a part that was let in and will not draw after all: the next one may start. */
export function passed() { turn = null; window.clearTimeout(later); later = window.setTimeout(look, 0); }

/**
 * True from just before a 3D part comes into view until it is well out of the way again. Building starts closer in
 * than freeing does, so resting near an edge never builds the same thing twice, and a page flicked past in a hurry
 * does not start building everything it passes. When three parts are built already, the one farthest away makes room.
 */
export function useKept(ref: RefObject<Element | null>, near = 0.9, far = 1.7, wait = 130) {
  const close = useNear(ref, near), around = useNear(ref, Math.max(far, near));
  const [kept, setKept] = useState(false);
  const seat = useRef<Seat | null>(null);
  useEffect(() => {
    if (!ref.current) return;
    const mine: Seat = { el: ref.current, close: false, around: false, on: false, tell: setKept }; seat.current = mine; seats.add(mine);
    return () => { seats.delete(mine); if (turn === mine) turn = null; seat.current = null; setKept(false); };
  }, [ref]);
  useEffect(() => {
    const mine = seat.current; if (!mine) return;
    mine.around = around || close;
    if (!close) { mine.close = false; look(); return; }
    // A moment later, so parts that came near together are all known before one is chosen.
    const id = window.setTimeout(() => { mine.close = true; window.clearTimeout(later); later = window.setTimeout(look, 30); }, wait);
    return () => window.clearTimeout(id);
  }, [close, around, wait]);
  return kept;
}

/**
 * Hands the page back between two pieces of building work: the next piece starts after the next picture is on screen.
 * While the page is being scrolled the pieces keep more distance, and a pause in the scrolling is used first.
 */
export async function breath() {
  await frame();
  for (const from = performance.now(); performance.now() - moved < 90 && performance.now() - from < 160;) await new Promise((ok) => setTimeout(ok, 24));
}
const frame = () => new Promise<void>((done) => {
  const after = () => { window.clearTimeout(late); cancelAnimationFrame(raf); setTimeout(done, 0); };
  const late = window.setTimeout(after, 120), raf = requestAnimationFrame(after);
});

/**
 * Has the shaders made in the background, a few at a time, and waits for them. Free nothing before this is done: a
 * shader taken away while it is still being linked leaves the browser asking for it, and complaining in the console.
 * `part`: only this much of the scene, for something that was added to it later.
 */
export async function compiled(renderer: WebGLRenderer, scene: Object3D, camera: Camera, part = scene) {
  linking++;
  try { await link(renderer, scene, camera, part); } finally { linking--; if (begun && !linking) { begun = false; passed(); } }
}
let linking = 0;
/** Materials that only hold on to a shadow shader until its renderer goes. */
const spare = new WeakMap<WebGLRenderer, Material[]>();
async function link(renderer: WebGLRenderer, scene: Object3D, camera: Camera, part: Object3D) {
  const meshes: Object3D[] = [], waiting = new Set<Material>(), lost = () => renderer.getContext().isContextLost();
  part.traverse((o) => { if ((o as Mesh).isMesh || (o as Points).isPoints) meshes.push(o); });
  let from = performance.now();
  for (const mesh of meshes) {
    if (lost()) return;
    renderer.compile(mesh, camera, scene as Scene).forEach((m) => waiting.add(m));
    if (performance.now() - from > 5) { await frame(); from = performance.now(); }
  }
  // The shaders that throw the shadows too: left alone, three asks for them at the first picture and the page stands still until they are there.
  if (renderer.shadowMap.enabled) {
    const { shadowPairs } = await import("@/components/clay/kit"), { pairs, target } = shadowPairs(part);
    for (const { mesh, depth, own } of pairs) {
      if (lost()) break;
      const { material, children } = mesh, was = renderer.getRenderTarget();
      mesh.material = depth; mesh.children = []; renderer.setRenderTarget(target);
      try { renderer.compile(mesh, camera, scene as Scene).forEach((m) => waiting.add(m)); }
      finally { mesh.material = material; mesh.children = children; renderer.setRenderTarget(was); }
      if (!own) spare.set(renderer, [...(spare.get(renderer) ?? []), depth]);
      if (performance.now() - from > 5) { await frame(); from = performance.now(); }
    }
    target.dispose();
    if (lost()) return;
  }
  // One question at a time: every answer has to come back from the card.
  for (const m of waiting) for (let i = 0; i < 400 && !lost(); i++) {
    const { programs } = renderer.properties.get(m) as { programs?: Map<string, { isReady(): boolean }> };
    if (![...(programs?.values() ?? [])].some((made) => !made.isReady())) break;
    await new Promise((ok) => setTimeout(ok, 24));
  }
  await new Promise((ok) => setTimeout(ok, 0));
}

/** The same for several scenes of one drawing: together, because the card builds shaders for all of them side by side. */
export const allCompiled = (renderer: WebGLRenderer, of: { scene: Object3D; camera: Camera }[]) => Promise.all(of.map((c) => compiled(renderer, c.scene, c.camera)));

/** Waits until the graphics card has really finished what it was given, so first drawings queue up behind each other and never behind the page. */
export async function drawn(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  const two = gl as WebGL2RenderingContext, sync = two.fenceSync?.(two.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.flush();
  for (let i = 0; i < 60; i++) { await breath(); if (!sync || gl.isContextLost() || two.getSyncParameter(sync, two.SYNC_STATUS) === two.SIGNALED) break; }
  if (sync) two.deleteSync(sync);
}

/** Resolves once the page has stopped moving for a moment, after six seconds of never stopping, or when somebody needs the seat. */
const still = () => new Promise<void>((done) => {
  const from = performance.now(); let id = 0;
  const end = () => { leaving.delete(end); window.clearTimeout(id); window.removeEventListener("scroll", again); done(); };
  const again = () => { window.clearTimeout(id); id = window.setTimeout(end, performance.now() - from > 6000 ? 0 : 350); };
  leaving.add(end); window.addEventListener("scroll", again, { passive: true }); again();
});
/**
 * Gives the graphics card back. Everything the drawing owned has been thrown away by now; the context itself is closed
 * when the page is at rest and the card has nothing left to do, because closing it makes the page wait for the card.
 */
export function letGo(renderer: WebGLRenderer) {
  const gl = renderer.getContext();
  returned.add(renderer);
  spare.get(renderer)?.forEach((m) => m.dispose()); spare.delete(renderer);
  renderer.dispose();
  // Not while shaders are being made: closing waits in the same queue as they do.
  const quiet = async () => { for (const from = performance.now(); linking && performance.now() - from < (hurry ? 200 : 1200);) await frame(); };
  void still().then(quiet).then(() => drawn(gl)).then(() => { renderer.forceContextLoss(); open.delete(renderer); look(); });
}

/** A picture ready for a texture: decoded away from the page's own thread, upside down as WebGL wants it, cut and sized. */
export function readyPicture(blob: Blob, width?: number, cut?: [number, number, number, number]) {
  const how: ImageBitmapOptions = { imageOrientation: "flipY", resizeQuality: "high", ...(width ? { resizeWidth: width } : null) };
  return cut ? createImageBitmap(blob, ...cut, how) : createImageBitmap(blob, how);
}
export const blobOf = (url: string) => fetch(url).then((r) => { if (!r.ok) throw new Error(`${r.status}`); return r.blob(); });
