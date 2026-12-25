/** The four objects from the top of the page, together again: they drop in as you scroll, land, and then watch the cursor. */
import * as THREE from "three";
import { clamp, contact, frameIn, softFloor, Spring } from "@/components/clay/kit";
import { makeFilm, makePages, makePicture, makeSound, type Mood, type Thing } from "../../objects/things";
import { openRoom, pause } from "../safe/room";

export interface CrowdOptions {
  canvas: HTMLCanvasElement;
  area: HTMLElement;
  calm: boolean;
  /** Pixels kept free above and below for the menu and the words. */
  clear(): { top: number; base: number };
  /** Where the section and its hill are at this moment. */
  now(): { s: number; round: number; top: number };
  onStrike(bar: number, force: number): void;
}
type Content = Parameters<Thing["hold"]>[0];
/** `s` is how far the section has come; the coral hill is a circle of `round` pixels whose top is `top` pixels down. */
export interface CrowdHandle { travel(s: number, round: number, top: number): void; cheer(): void; take(kind: string, content: Content): void; clear(): void; free(): void }

/** Where each one stands, how big, which way it faces, and when it falls. Wide screens, then phones. */
interface Seat { x: number; z: number; y?: number; size: number; yaw: number; lean: number }
const WIDE: Seat[] = [
  { x: 1.3, z: -0.6, size: 1.08, yaw: -0.36, lean: -0.05 },
  { x: -1.3, z: -0.1, size: 1, yaw: 0.16, lean: 0.05 },
  { x: 3.85, z: 0.5, size: 0.84, yaw: -0.4, lean: 0 },
  { x: -4.15, z: 0.75, size: 0.95, yaw: 0.34, lean: 0.02 },
];
const TALL: Seat[] = [
  { x: 0.82, z: -3, size: 0.8, yaw: -0.3, lean: -0.04 },
  { x: -1.02, z: 1.45, size: 0.7, yaw: 0.2, lean: 0.05 },
  { x: 0.92, z: 2, size: 0.56, yaw: -0.26, lean: 0 },
  { x: -1.28, z: -1.6, size: 0.72, yaw: 0.34, lean: 0.02 },
];
/** The picture is there first, folded flat, and opens as the hill comes up. Pages, sound and film: falling from this much scroll to that much. */
const FALL: [number, number][] = [[-9, -8], [0, 0.34], [0.22, 0.6], [0.44, 0.84]], WAKE = -0.3;
const HIGH = 6.2;
/** Which part of the picture the hill covers, in page pixels. */
const COVER = `uniform vec2 hill; uniform vec3 size;
      vec2 spot() { return vec2(gl_FragCoord.x, size.y * size.z - gl_FragCoord.y) / size.z; }
      float cover(vec2 p) { return clamp(0.5 - (length(p - vec2(size.x * 0.5, hill.x + hill.y)) - hill.x) * size.z, 0.0, 1.0); }`;

export async function createCrowd(o: CrowdOptions): Promise<CrowdHandle> {
  const { canvas, area, calm } = o;
  const things: Thing[] = [], rugs: THREE.Mesh[] = [];
  const act = Array.from({ length: 4 }, () => ({ y: new Spring(HIGH, 130, 17), hop: new Spring(0, 1, 1), sq: new Spring(1, 230, 10), yaw: new Spring(0, 60, 9), roll: new Spring(0, 90, 8), x: new Spring(0, 90, 10) }));
  const eyeUp = new Spring(0.12, 40, 12), eyeTurn = new Spring(0, 40, 12);
  let far = calm ? 1 : -1, time = 0, narrow = false, cheered = false, asleep = false;
  const pointer = { x: 0, y: 0, inside: false, id: -1, on: -1, lx: 0, ly: 0 };
  const mood: Mood = { px: 0, py: 0, near: 0, focus: 1, scroll: 0, time: 0, calm };
  const ripples: { i: number; at: number; force: number }[] = [];
  const seat = (i: number) => (narrow ? TALL : WIDE)[i];
  const jump = (i: number, v: number) => { act[i].hop.v = Math.max(act[i].hop.v, v); act[i].sq.v -= 1.2; };
  /** One lands or jumps; the others feel it, the nearest first. */
  const ripple = (from: number, force: number) => act.forEach((_, i) => { if (i !== from) ripples.push({ i, at: time + 0.05 + Math.abs(seat(i).x - seat(from).x) * 0.045, force: force / (1 + Math.abs(seat(i).x - seat(from).x) * 0.3) }); });

  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), nrm = new THREE.Vector3(), mid = new THREE.Vector3(), dir = new THREE.Vector3();
  const aim = () => { ndc.set((pointer.x / room.W) * 2 - 1, -(pointer.y / room.H) * 2 + 1); ray.setFromCamera(ndc, room.camera); };
  const onFace = (i: number) => {
    const t = things[i]; mid.set(0, t.size.y / 2, 0).applyMatrix4(t.root.matrixWorld);
    nrm.set(0, 0, 1).transformDirection(t.root.matrixWorld).lerp(room.camera.getWorldDirection(dir).negate(), 0.5).normalize(); plane.setFromNormalAndCoplanarPoint(nrm, mid);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    const l = t.root.worldToLocal(hit.clone()); l.y -= t.size.y / 2; return l;
  };
  const under = () => { aim(); let best = -1, depth = 1e9; things.forEach((t, i) => { const l = onFace(i); if (l && Math.abs(l.x) < t.size.x / 2 && Math.abs(l.y) < t.size.y / 2 + 0.1) { const d = hit.distanceTo(room.camera.position); if (d < depth) { depth = d; best = i; } } }); return best; };

  const step = (dt: number) => {
    time += dt;
    const live = pointer.inside && !calm, nx = live ? (pointer.x / room.W) * 2 - 1 : 0, ny = live ? (pointer.y / room.H) * 2 - 1 : 0;
    eyeUp.to = (narrow ? 0.42 : 0.15) - ny * 0.03; eyeTurn.to = nx * 0.045; eyeUp.step(dt); eyeTurn.step(dt);
    const c = o.clear();
    frameIn(room.camera, room.W, room.H, { ...c, tall: narrow ? 4.5 : 2.85, across: narrow ? 4.6 : 12.5, mid: narrow ? 1.3 : 1.2, pitch: eyeUp.x, turn: eyeTurn.x });
    if (live || pointer.on >= 0) aim();
    for (let k = ripples.length - 1; k >= 0; k--) if (ripples[k].at <= time) { const r = ripples.splice(k, 1)[0]; if (act[r.i].y.x < 0.05) jump(r.i, r.force); }
    things.forEach((t, i) => {
      const a = act[i], s = seat(i), [from, to] = FALL[i], k = clamp((far - from) / (to - from));
      // Falls faster and faster, and lifts off the same way when you scroll back.
      a.y.to = HIGH * (1 - k * k); a.y.step(dt);
      if (a.y.x < 0) { if (a.y.v < -1.4) { a.sq.v += Math.max(-7, a.y.v * 0.55); t.thump(); ripple(i, Math.min(2.3, -a.y.v * 0.26)); } a.y.x = 0; a.y.v = Math.max(0, -a.y.v * 0.1); }
      if (a.hop.x > 0 || a.hop.v > 0) { a.hop.v -= 15 * dt; a.hop.x += a.hop.v * dt; if (a.hop.x <= 0) { if (a.hop.v < -0.7) { a.sq.v += a.hop.v * 0.7; } a.hop.x = 0; a.hop.v = 0; } }
      const down = a.y.x < 0.4; let near = 0, px = 0, py = 0;
      if ((live && down) || pointer.on === i) { const l = onFace(i); if (l) { near = clamp(1 - Math.hypot(Math.max(0, Math.abs(l.x) - t.size.x / 2), Math.max(0, Math.abs(l.y) - t.size.y / 2)) / 1.4); px = clamp(l.x, -4, 4); py = clamp(l.y, -3, 3); } }
      // Everyone turns to look, and leans in when it comes close.
      const look = live ? clamp((nx * (narrow ? 2.2 : 5.6) - s.x) * 0.075, -0.42, 0.42) : 0;
      a.yaw.to = s.yaw * (live ? 0.55 : 1) + look; a.x.to = near * clamp(px, -1, 1) * 0.08; a.roll.to = s.lean - clamp(px * 0.03, -0.06, 0.06) * near + (1 - k) * (i % 2 ? 0.5 : -0.45); a.sq.to = 1 + near * 0.025;
      [a.sq, a.yaw, a.roll, a.x].forEach((q) => q.step(dt));
      Object.assign(mood, { px, py, near, time }); t.step(dt, mood);
      const q = clamp(a.sq.x + clamp(-a.y.v * 0.006, -0.05, 0.05) + a.hop.v * 0.018, 0.6, 1.25), up = a.y.x + a.hop.x + (s.y ?? 0);
      t.root.scale.set(s.size * (1 + (1 - q) * 0.55), s.size * q, s.size * (1 + (1 - q) * 0.55)); t.root.position.set(s.x + a.x.x, up, s.z); t.root.rotation.set(0, a.yaw.x, a.roll.x); t.root.visible = a.y.x < HIGH - 0.05;
      const rug = rugs[i], rm = rug.material as THREE.MeshBasicMaterial; rug.position.set(s.x, 0.004 + i * 0.001, s.z + 0.05); rug.rotation.z = a.yaw.x; rug.scale.setScalar(s.size); rm.opacity = 0.6 * clamp(1 - up * 0.8);
    });
  };
  const springs = () => [eyeUp, eyeTurn, ...act.flatMap((a) => [a.y, a.sq, a.yaw, a.roll, a.x])];
  const room = openRoom({
    canvas, ratio: Math.min(window.devicePixelRatio || 1, innerWidth > 860 ? 1.1 : 1.5), bounce: "#f2552c", reach: [8.4, 5.2], calm, step, breathe: 15000,
    settle: () => { springs().forEach((s) => s.set(s.to)); act.forEach((a) => a.hop.set(0)); things.forEach((t) => t.settle()); },
    busy: () => pointer.on >= 0 || ripples.length > 0 || act.some((a) => a.hop.x > 0) || springs().some((s) => s.busy) || things.some((t) => t.busy()),
    sized: () => { narrow = room.W < 700; },
  });
  room.key.position.set(-4.8, 7.4, 8.4);
  const floor = softFloor(40, 0.3), fm = floor.material as THREE.ShadowMaterial; fm.color.set("#8f1f02"); fm.opacity = 0.62; room.scene.add(floor);
  // The hill behind everybody, drawn here because repainting a page-sized gradient while scrolling is slow.
  const hill = new THREE.ShaderMaterial({
    uniforms: { hill: { value: new THREE.Vector2(1, 1e5) }, size: { value: new THREE.Vector3(1, 1, 1) } }, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
    vertexShader: "void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `${COVER}
      void main() {
        vec2 p = spot(); float c0 = cover(p), t = length((p - size.xy * vec2(0.5, 0.52)) / (size.xy * vec2(0.62, 0.58)));
        vec3 c = mix(vec3(255.0, 115.0, 71.0), vec3(242.0, 85.0, 44.0), clamp(t / 0.62, 0.0, 1.0)); c = mix(c, vec3(224.0, 69.0, 28.0), clamp((t - 0.62) / 0.56, 0.0, 1.0));
        gl_FragColor = vec4(c / 255.0 * c0, c0);
      }`,
  });
  // Shadows end where the hill ends: beyond it there is only the page.
  const soften = fm.onBeforeCompile;
  if (!calm) fm.onBeforeCompile = (shader, renderer) => {
    soften.call(fm, shader, renderer); Object.assign(shader.uniforms, hill.uniforms);
    shader.fragmentShader = shader.fragmentShader.replace("void main() {", `${COVER}\nvoid main() {`).replace("#include <tonemapping_fragment>", "gl_FragColor.a *= cover(spot());\n#include <tonemapping_fragment>");
  };
  const back = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), hill); back.frustumCulled = false; back.renderOrder = -10; back.visible = !calm; room.scene.add(back);
  const measure = () => (hill.uniforms.size.value as THREE.Vector3).set(room.W, room.H, canvas.width / room.W); back.onBeforeRender = measure;

  for (const make of [makePicture, makePages, () => makeSound(o.onStrike), () => makeFilm(() => {})]) {
    const t = make(), rug = contact(t.size.x * 1.5, t.size.z * 2.8); (rug.material as THREE.MeshBasicMaterial).color.set("#8f1f02");
    things.push(t); rugs.push(rug); room.scene.add(t.root, rug); await pause();
  }

  /* ---------- Pointer ---------- */
  const place = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top; };
  const control = (e: Event) => (e.target as HTMLElement).closest("a,button,input") !== null;
  const move = (e: PointerEvent) => {
    place(e); if (e.pointerType === "touch" && pointer.on < 0) return;
    pointer.inside = true; room.wake(700);
    if (pointer.on >= 0) { aim(); const l = onFace(pointer.on); if (l) { things[pointer.on].drag(l.x, l.y, l.x - pointer.lx, l.y - pointer.ly); pointer.lx = l.x; pointer.ly = l.y; } }
    else area.style.cursor = !control(e) && under() >= 0 ? "grab" : "";
  };
  const down = (e: PointerEvent) => {
    if (e.button || control(e)) return; place(e); const i = under(); if (i < 0 || act[i].y.x > 0.3) return;
    pointer.on = i; pointer.id = e.pointerId; pointer.inside = true; const l = onFace(i)!; pointer.lx = l.x; pointer.ly = l.y; things[i].press(l.x, l.y); act[i].sq.v -= 1.6;
    if (e.pointerType === "mouse") { area.setPointerCapture(e.pointerId); e.preventDefault(); } area.style.cursor = "grabbing"; room.wake(1500);
  };
  const up = (e: PointerEvent) => { if (e.pointerType === "touch") pointer.inside = false; if (pointer.on < 0 || e.pointerId !== pointer.id) return; const i = pointer.on; pointer.on = -1; area.style.cursor = ""; things[i].release(); if (e.type === "pointerup") { jump(i, 2.6); ripple(i, 2); } room.wake(1800); };
  const leave = () => { if (pointer.on < 0) { pointer.inside = false; area.style.cursor = ""; room.wake(1200); } };
  const EVENTS = [["pointermove", move], ["pointerdown", down], ["pointerup", up], ["pointercancel", up], ["pointerleave", leave]] as const;
  EVENTS.forEach(([n, f]) => area.addEventListener(n, f as (e: PointerEvent) => void));
  const first = o.now(); if (!calm) { far = first.s; (hill.uniforms.hill.value as THREE.Vector2).set(first.round, first.top); cheered = far > 0.94; asleep = far < WAKE; if (asleep) things[0].act(); }
  await room.start();

  const cheer = () => { if (calm) return; act.forEach((_, i) => ripples.push({ i, at: time + i * 0.07, force: 3.1 })); room.wake(1500); };
  return {
    travel(s, round, top) {
      // Nothing falls or lifts any more: the picture on the canvas is still right, so it is not drawn again.
      const next = calm ? 1 : s, at = hill.uniforms.hill.value as THREE.Vector2; if (next === far && at.x === round && at.y === top) return;
      far = next; at.set(round, top); room.wake(160);
      if (!calm && asleep !== far < WAKE) { asleep = far < WAKE; things[0].act(); act[0].sq.v += asleep ? -1.5 : 2.4; }
      // Once everybody has landed they jump, all together.
      if (s > 0.94 && !cheered) { cheered = true; cheer(); } else if (s < 0.8) cheered = false;
    },
    cheer,
    take(kind, content) { const i = ["image", "pdf", "audio", "video"].indexOf(kind); things.forEach((t) => t.hold(null)); if (i < 0) return; things[i].hold(content); things[i].thump(); if (!calm) { jump(i, 2.8); ripple(i, 1.8); } room.wake(2500); },
    clear() { things.forEach((t) => t.hold(null)); room.wake(1200); },
    free() { EVENTS.forEach(([n, f]) => area.removeEventListener(n, f as (e: PointerEvent) => void)); area.style.cursor = ""; things.forEach((t) => t.free()); room.free(); },
  };
}
