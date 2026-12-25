/** A browser window you could put on a shelf: a deep clay box whose door is the window, and a file that will not come out. */
import * as THREE from "three";
import { INK, ball, clamp, clay, contact, cushion, faceUV, frameIn, join, mixNum, newTint, paint, rim, roundedPoly, roundedRect, slab, softFloor, Spring } from "@/components/clay/kit";
import { doughShadow, doughy, newPull } from "./dough";
import { lettering, openRoom, pause, solid } from "./room";

export interface BoxOptions {
  canvas: HTMLCanvasElement;
  /** Listens for the pointer. */
  area: HTMLElement;
  calm: boolean;
  floor: string; shade: string;
  onReady(): void;
}
export interface BoxHandle { tug(): void; wear(content: { image?: TexImageSource & { width: number; height: number }; name?: string } | null): void; free(): void }

const W = 3.75, H = 2.85, D = 1.5, T = 0.36, BAR = 0.44, WALL = 0.3;
/** The hole in the door, in the box's own metres. */
const HOLE = { x: W / 2 - WALL, top: H / 2 - WALL - BAR, low: -H / 2 + WALL };
const ease = (a: number, b: number, x: number) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };

export async function createBox(o: BoxOptions): Promise<BoxHandle> {
  const { canvas, area, calm } = o;
  const body = new THREE.Group(), door = new THREE.Group(), lever = new THREE.Group(), file = new THREE.Group();
  const tint = newTint(), hold = newPull();

  /* ---------- Movement ---------- */
  const swing = new Spring(1, 95, 11), arm = new Spring(1, 120, 6.5);           // 1 is open
  const slide = new Spring(1, 90, 13);                                          // 1 is outside, 0 is in its place
  const yaw = new Spring(-0.4, 70, 12), roll = new Spring(0, 120, 9), tilt = new Spring(0, 90, 11), shove = new Spring(0, 90, 10), squash = new Spring(1, 260, 12);
  const px = new Spring(0, 230, 8.5), py = new Spring(0, 230, 8.5), pz = new Spring(0, 230, 8.5), gx = new Spring(0, 160, 20), gy = new Spring(0, 160, 20);
  const eyeUp = new Spring(0.14, 40, 12), eyeTurn = new Spring(0, 40, 12), bob = new Spring(0, 40, 6);
  const all = [swing, arm, slide, yaw, roll, tilt, shove, squash, px, py, pz, gx, gy, eyeUp, eyeTurn, bob];
  let travel = calm ? 1 : 0, past = 0, time = 0, held = false, tugging = 0;
  const pointer = { x: 0, y: 0, inside: false, id: -1 };
  const at = new THREE.Vector2(), start = new THREE.Vector2(), raw = new THREE.Vector2();

  const step = (dt: number) => {
    time += dt;
    // The file comes in first, then the door, and the bar only drops once the door is shut.
    slide.to = 1 - ease(0, 0.46, travel); swing.to = 1 - clamp((travel - 0.3) / 0.54); arm.to = travel > 0.86 && swing.x < 0.05 ? 0 : 1;
    const live = pointer.inside && !calm, nx = live ? (pointer.x / room.W) * 2 - 1 : 0, ny = live ? (pointer.y / room.H) * 2 - 1 : 0;
    if (live || held) reach();
    const inside = clamp(1 - slide.x * 1.4), near = live ? clamp(1.25 - Math.hypot(Math.max(0, Math.abs(at.x) - 0.7), Math.max(0, Math.abs(at.y) - 0.9))) : 0;
    let over = 0, overY = 0;
    if (held) {
      // Rubber: free at first, and near the window's edge it hardly gives any more.
      const dx = raw.x - start.x, dy = raw.y - start.y, l = Math.hypot(dx, dy);
      const wx = HOLE.x - 0.3 - Math.sign(dx) * gx.x, wy = dy > 0 ? HOLE.top - 0.12 - gy.x : gy.x - HOLE.low - 0.15;
      px.to = wx * Math.tanh(dx / Math.max(0.2, wx)); py.to = wy * Math.tanh(dy / Math.max(0.2, wy)); pz.to = 0.95 * (1 - Math.exp(-l * 1.5)) + 0.08;
      over = dx - px.to; overY = dy - py.to;
      px.c = py.c = pz.c = 22;
    } else {
      px.c = py.c = pz.c = 7.5; px.to = py.to = 0; pz.to = near * inside * 0.16;
      if (near > 0.05) { gx.to = clamp(at.x, -0.5, 0.5); gy.to = clamp(at.y, -0.7, 0.7); }
      if (tugging > 0) { tugging -= dt; const k = Math.sin(clamp(1 - tugging / 0.75) * Math.PI); px.to = 0.95 * k; py.to = 0.2 * k; pz.to = 0.85 * k; over = k * 1.6; gx.to = 0.4; gy.to = 0.15; }
    }
    // The box is dragged along a little, and holds.
    shove.to = clamp(over * 0.07, -0.2, 0.2); roll.to = clamp(-over * 0.022, -0.06, 0.06); tilt.to = clamp(-overY * 0.03, -0.06, 0.06) - ny * 0.03;
    yaw.to = mixNum(-0.52, -0.34, ease(0, 0.8, travel)) + nx * 0.1 - past * 0.24 + over * 0.03; squash.to = held ? 0.985 : 1;
    eyeUp.to = 0.13 + past * 0.12 - ny * 0.03; eyeTurn.to = nx * 0.05; bob.to = calm ? 0 : Math.sin(time * 0.9) * 0.02;
    all.forEach((s) => s.step(dt));
    // The door meets the box: a knock that travels through the whole thing.
    if (swing.x < 0) { if (swing.v < -0.25) { squash.v += swing.v * 0.5; roll.v += swing.v * 0.12; pz.v += swing.v * -1.4; } swing.x = 0; swing.v = Math.abs(swing.v) * 0.22; }
    if (arm.x < 0) { if (arm.v < -0.6) { squash.v += arm.v * 0.09; roll.v -= arm.v * 0.05; } arm.x = 0; arm.v = Math.abs(arm.v) * 0.3; }

    const q = squash.x, wide = 1 + (1 - q) * 0.6;
    body.scale.set(wide, q, wide); body.position.set(shove.x, (H / 2 + 0.1) * q, 0); body.rotation.set(tilt.x, yaw.x, roll.x);
    door.rotation.y = -swing.x * 1.9;
    lever.rotation.z = mixNum(Math.PI, 1.18, arm.x);
    const s = clamp(slide.x, -0.05, 1.05), up = Math.sin(clamp(s) * Math.PI) * 0.18;
    file.position.set(1.35 * s + px.x * 0.14, -0.235 + 0.75 * s * s + up + bob.x * s + py.x * 0.1, 0.12 + 2.3 * s + pz.x * 0.1);
    file.rotation.set(-py.x * 0.12 - s * 0.1, px.x * 0.2 - s * 0.42 + (calm ? 0 : nx * 0.05 * inside), -s * 0.2 + slide.v * -0.03 - px.x * 0.03);
    hold.grab.value.x = gx.x; hold.grab.value.y = gy.x; hold.pull.value.set(px.x, py.x, pz.x);
    // The further it is pulled, the more of the sheet comes along, so it never folds over itself.
    const wideHold = 0.44 + Math.hypot(px.x, py.x) * 0.46; hold.grab.value.z = 1 / (2 * wideHold * wideHold);
    const rm = rug.material as THREE.MeshBasicMaterial; rug.position.x = shove.x; rug.rotation.z = yaw.x; rm.opacity = 0.5;
    look();
  };
  const room = openRoom({ canvas, ratio: Math.min(window.devicePixelRatio || 1, innerWidth > 860 ? 1.25 : 1.5), bounce: o.floor, reach: [4.6, 3.6], calm, step, settle: () => all.forEach((s) => s.set(s.to)), busy: () => held || tugging > 0 || all.some((s) => s.busy), breathe: 0 });
  const { scene, camera } = room;
  // The lamp stands a little higher here, so the shadow stays with the box.
  room.key.position.set(-3.4, 8.2, 8.4);
  const look = () => {
    const phone = room.W < 600;
    frameIn(camera, room.W, room.H, { top: phone ? 34 : 96, base: phone ? 34 : 74, tall: 3.25, across: phone ? 5.1 : 6, mid: 1.45, pitch: eyeUp.x, turn: eyeTurn.x, left: phone ? 10 : -44 });
  };

  /* ---------- Pointer ---------- */
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), nrm = new THREE.Vector3(), mid = new THREE.Vector3();
  /** Where the cursor is on the file's own face. */
  function reach() {
    ndc.set((pointer.x / room.W) * 2 - 1, -(pointer.y / room.H) * 2 + 1); ray.setFromCamera(ndc, camera);
    mid.set(0, 0, 0.1).applyMatrix4(file.matrixWorld); nrm.set(0, 0, 1).transformDirection(body.matrixWorld);
    plane.setFromNormalAndCoplanarPoint(nrm, mid);
    if (!ray.ray.intersectPlane(plane, hit)) return;
    body.worldToLocal(hit); raw.set(hit.x, hit.y); at.set(hit.x - file.position.x, hit.y - file.position.y);
  }
  const place = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top; };
  const over = () => Math.abs(at.x) < 0.85 && Math.abs(at.y) < 0.98;
  const move = (e: PointerEvent) => {
    place(e); if (e.pointerType === "touch" && !held) return;
    pointer.inside = true; room.wake(500); reach(); if (!held) area.style.cursor = over() ? "grab" : "";
  };
  const down = (e: PointerEvent) => {
    if (e.button || (e.target as HTMLElement).closest("a,button")) return;
    place(e); reach();
    if (!over()) { if (Math.abs(raw.x) < W / 2 && Math.abs(raw.y) < H / 2) { squash.v -= 0.9; roll.v += raw.x > 0 ? -0.5 : 0.5; room.wake(800); } return; }
    held = true; pointer.inside = true; pointer.id = e.pointerId; tugging = 0;
    gx.set(clamp(at.x, -0.55, 0.55)); gy.set(clamp(at.y, -0.75, 0.75)); start.copy(raw); squash.v -= 0.4;
    if (e.pointerType === "mouse") { area.setPointerCapture(e.pointerId); e.preventDefault(); } area.style.cursor = "grabbing"; room.wake(1500);
  };
  const up = (e: PointerEvent) => { if (e.pointerType === "touch") pointer.inside = false; if (!held || e.pointerId !== pointer.id) return; held = false; area.style.cursor = ""; roll.v += clamp(px.x * 0.7, -0.8, 0.8); squash.v -= pz.x * 0.8; room.wake(1800); };
  const leave = () => { if (!held) { pointer.inside = false; area.style.cursor = ""; room.wake(900); } };
  const EVENTS = [["pointermove", move], ["pointerdown", down], ["pointerup", up], ["pointercancel", up], ["pointerleave", leave]] as const;

  /* ---------- Scroll ---------- */
  const scrolled = () => {
    const r = canvas.getBoundingClientRect(), y = (r.top + r.height * 0.52) / innerHeight;
    if (calm) return;
    const was = travel + past; travel = clamp((1.1 - y) / 0.6); past = clamp((0.5 - y) / 0.6);
    if (travel + past !== was) room.wake(120);
  };

  /* ---------- Clay ---------- */
  const outer = roundedRect(W - WALL, H - WALL, 0.36, 10, 5), shell = clay({ painted: true, tint, rough: 0.55 });
  body.add(solid(join([
    paint(rim(outer, WALL, D, 0.13, 6), INK.pine), paint(cushion(roundedRect(W - 0.12, H - 0.12, 0.42, 10, 5), 0.22, 0.09, 0, 1, 5).translate(0, 0, -D / 2 + 0.05), INK.pine),
    ...[-1, 1].map((s) => paint(cushion(roundedRect(0.62, 0.2, 0.09, 6, 5), 0.9, 0.08, 0, 1, 4).translate(s * (W / 2 - 0.75), -H / 2 - 0.02, 0), INK.cream)),
  ]), shell));
  const lit = clay({ painted: true, tint, rough: 0.7, emit: 0.22 });
  const lining = solid(join([
    paint(rim(roundedRect(W - WALL * 2 - 0.02, H - WALL * 2 - 0.02, 0.24, 8, 5), 0.07, D - 0.16, 0.02, 2).translate(0, 0, 0.02), "#f9c25a"),
    paint(cushion(roundedRect(W - WALL * 2, H - WALL * 2, 0.24, 8, 5), 0.08, 0.02).translate(0, 0, -D / 2 + 0.17), INK.sun),
  ]), lit); lining.castShadow = false; body.add(lining);
  await pause();

  // The door: a frame with the top of a browser across it.
  door.position.set(-W / 2 + 0.06, 0, D / 2 + 0.02); body.add(door);
  const face = new THREE.Group(); face.position.set(W / 2 - 0.06, 0, T / 2); door.add(face);
  const barY = H / 2 - WALL - BAR / 2 + 0.03, front = T / 2 - 0.05;
  const cradle = roundedPoly([[-0.2, -0.2, 0.09], [0.2, -0.2, 0.09], [0.2, 0.16, 0.05], [0.09, 0.16, 0.05], [0.09, -0.02, 0.085], [-0.09, -0.02, 0.085], [-0.09, 0.16, 0.05], [-0.2, 0.16, 0.05]], 6, 5);
  const hook = new THREE.Shape(cradle.p), LEVER = -0.3;
  face.add(solid(join([
    paint(rim(outer, WALL, T, 0.13, 6), INK.coral),
    paint(cushion(roundedRect(W - WALL * 2 + 0.12, BAR + 0.08, 0.05, 5, 5), T - 0.1, 0.045).translate(0, barY, 0), INK.cream),
    ...[INK.coral, INK.sun, INK.moss].map((c, i) => paint(ball(0.082, 22).scale(1, 1, 0.62).translate(-W / 2 + 0.56 + i * 0.235, barY, front), c)),
    paint(cushion(roundedRect(1.86, 0.25, 0.124, 8, 5), 0.1, 0.045, 0, 1, 4, false).translate(0.4, barY, front), INK.paper),
    paint(slab(hook, 0.24, 0.05, 10).translate(W / 2 - 0.17, LEVER, T / 2 + 0.08), INK.cream),
  ]), shell));
  const address = new THREE.Mesh(new THREE.PlaneGeometry(1.7, 0.2), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, toneMapped: false, map: lettering(1088, 128, (g, f) => {
    g.fillStyle = "#6b5642"; g.textBaseline = "middle"; g.font = `500 74px ${f}`; g.fillText("frebies.in", 92, 68);
    // A small closed lock, drawn, before the address.
    g.strokeStyle = "#6b5642"; g.lineWidth = 9; g.beginPath(); g.arc(44, 54, 15, Math.PI, 0); g.lineTo(59, 66); g.moveTo(29, 54); g.lineTo(29, 66); g.stroke(); g.beginPath(); g.roundRect(20, 62, 48, 38, 8); g.fill();
  }) }));
  address.position.set(0.42, barY, front + 0.057); face.add(address);
  const pin = (y: number) => { const g = new THREE.CylinderGeometry(0.1, 0.1, 0.46, 20, 1); g.deleteAttribute("uv"); return paint(g.translate(-W / 2 - 0.03, y, D / 2 + 0.02), INK.cream); };
  body.add(solid(join([pin(0.8), pin(-0.8), ...[0.8, -0.8].flatMap((y) => [-0.23, 0.23].map((d) => paint(ball(0.1, 16).translate(-W / 2 - 0.03, y + d, D / 2 + 0.02), INK.cream))),
    paint(cushion(roundedRect(0.34, 0.5, 0.12, 7, 5), D * 0.5 + T, 0.09, 0, 1, 4).translate(W / 2 + 0.1, LEVER, D / 4 + T / 2 + 0.02), INK.cream)]), shell));
  // The bar that drops into the hook.
  lever.position.set(W / 2 + 0.12, LEVER + 0.06, D / 2 + T + 0.12); body.add(lever);
  lever.add(solid(join([paint(cushion(roundedRect(0.86, 0.17, 0.084, 8, 5), 0.17, 0.08).translate(0.33, 0, 0), INK.sun), paint(ball(0.15, 24).translate(0.72, 0, 0), INK.sun), paint(ball(0.16, 24).scale(1, 1, 0.7).translate(0, 0, 0.02), INK.coral)]), shell));
  await pause();

  // The file. Fine enough to stretch.
  const fw = 1.5, fh = 1.7, cut = 0.34, ft = 0.15;
  const dough = doughy(clay({ painted: true, tint, rough: 0.72 }), hold), shade = doughShadow(hold);
  const bit = (x: number, y: number, w: number, h: number, c: string) => paint(cushion(roundedRect(w, h, Math.min(w, h) / 2 - 0.001, 4, 0.1), 0.06, 0.026, 0, 2, 2, false).translate(x + w / 2, y, ft / 2), c);
  const sheet = solid(join([
    paint(cushion(roundedPoly([[-fw / 2, -fh / 2, 0.14], [fw / 2, -fh / 2, 0.14], [fw / 2, fh / 2 - cut, 0.07], [fw / 2 - cut, fh / 2, 0.07], [-fw / 2, fh / 2, 0.14]], 6, 0.07), ft, 0.065, 0.02, 16, 4), INK.paper),
    paint(cushion(roundedPoly([[fw / 2 - cut + 0.015, fh / 2 - cut + 0.015, 0.07], [fw / 2 - 0.02, fh / 2 - cut + 0.015, 0.03], [fw / 2 - cut + 0.015, fh / 2 - 0.02, 0.03]], 4, 0.3), 0.08, 0.034, 0, 2, 3, false).translate(0, 0, ft / 2 + 0.01), INK.coral),
  ]), dough);
  const lines = solid(join([bit(-0.54, 0.56, 0.6, 0.16, INK.coral), bit(-0.54, 0.31, 1.08, 0.08, "#dcbf9a"), bit(-0.54, 0.15, 1.08, 0.08, "#dcbf9a"), bit(-0.54, -0.01, 0.74, 0.08, "#dcbf9a")]), dough);
  const mound = new THREE.Shape(); mound.moveTo(-0.46, -0.7); mound.lineTo(0.46, -0.7); mound.quadraticCurveTo(0.54, -0.7, 0.54, -0.62); mound.lineTo(0.54, -0.42); mound.splineThru([new THREE.Vector2(0.3, -0.35), new THREE.Vector2(0.02, -0.5), new THREE.Vector2(-0.24, -0.52), new THREE.Vector2(-0.54, -0.59)]); mound.quadraticCurveTo(-0.54, -0.7, -0.46, -0.7);
  const view = solid(join([paint(cushion(roundedRect(1.1, 0.56, 0.09, 5, 0.1), 0.07, 0.03, 0, 6, 3, false).translate(0, -0.43, ft / 2), INK.sun), paint(ball(0.11, 18).scale(1, 1, 0.4).translate(-0.28, -0.34, ft / 2 + 0.035), INK.paper), paint(slab(mound, 0.08, 0.02, 24).translate(0, 0, ft / 2 + 0.03), INK.pine)]), dough);
  for (const m of [sheet, lines, view]) m.customDepthMaterial = shade;
  file.add(sheet, lines, view); body.add(file);

  const floor = softFloor(26, 0.4), fm = floor.material as THREE.ShadowMaterial; fm.color.set(o.shade); fm.opacity = 0.5;
  const rug = contact(W * 1.45, D * 2.7); (rug.material as THREE.MeshBasicMaterial).color.set(o.shade); rug.position.y = 0.004;
  scene.add(floor, rug, body);
  tint.color.value.set(INK.cream);

  EVENTS.forEach(([n, f]) => area.addEventListener(n, f as (e: PointerEvent) => void));
  window.addEventListener("scroll", scrolled, { passive: true }); scrolled();
  await room.start(); if (!room.dead) { scrolled(); room.wake(600); o.onReady(); }

  const worn: THREE.Mesh[] = [];
  return {
    tug() { tugging = 0.75; room.wake(2500); },
    wear(c) {
      worn.splice(0).forEach((m) => { file.remove(m); const k = m.material as THREE.MeshStandardMaterial; k.map?.dispose(); k.dispose(); m.geometry.dispose(); });
      lines.visible = !c?.name; view.visible = !c?.image; if (!c) { room.wake(600); return; }
      const add = (w: number, h: number, x: number, y: number, map: THREE.Texture, thick: number) => {
        const g = thick ? faceUV(cushion(roundedRect(w, h, 0.08, 5, 0.1), thick, 0.03, 0, 10, 3), w, h) : new THREE.PlaneGeometry(w, h, 16, 10);
        const k = clay({ map, tint, rough: 0.72, emit: 0.05 }); k.transparent = !thick; const m = solid(g.translate(x, y, ft / 2 + (thick ? 0.03 : 0.022)), doughy(k, hold)); m.castShadow = false; file.add(m); worn.push(m);
      };
      if (c.name) add(1.2, 0.573, 0, 0.29, lettering(832, 397, (g, f) => {
        g.fillStyle = "#1a1512"; g.textBaseline = "top"; g.font = `500 80px ${f}`; let line = "", y = 12;
        for (let word of c.name!.split(/(?<=[\s_\-.])/)) {
          if (line && g.measureText(line + word).width > 780) { g.fillText(line, 20, y); y += 98; line = ""; }
          while (g.measureText(word).width > 780) { let k = word.length; while (g.measureText(word.slice(0, k)).width > 780) k--; g.fillText(word.slice(0, k), 20, y); y += 98; word = word.slice(k); }
          if (y > 310) { line = ""; break; } line += word;
        }
        g.fillText(line, 20, y);
      }), 0);
      if (c.image) { const cv = document.createElement("canvas"); cv.width = 640; cv.height = 372; const k = Math.max(640 / c.image.width, 372 / c.image.height); cv.getContext("2d")!.drawImage(c.image as CanvasImageSource, (640 - c.image.width * k) / 2, (372 - c.image.height * k) / 2, c.image.width * k, c.image.height * k); const t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; add(1.12, 0.65, 0, -0.42, t, 0.08); }
      pz.v += 2; squash.v -= 0.7; room.wake(1500);
    },
    free() { window.removeEventListener("scroll", scrolled); EVENTS.forEach(([n, f]) => area.removeEventListener(n, f as (e: PointerEvent) => void)); area.style.cursor = ""; shade.dispose(); room.free(); },
  };
}
