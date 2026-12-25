/** The scene: a wide ring of speech bubbles turning round the person on the screen, which opens out into a strip of film. */
import * as THREE from "three";
import { INK, clamp, clay, contact, cushion, dropHush, frameIn, freeAll, join, mixNum, newTint, paint, polar, slab, softFloor, Spring, sharedStudio } from "@/components/clay/kit";
import { canvasFont, COUNT, LANGUAGES, wrap } from "./languages";
import { makeSpeaker, SCREEN } from "./speaker";
import { compiled, letGo, seated } from "../../objects/kept";

export interface RingOptions {
  canvas: HTMLCanvasElement;
  /** The part that stays on screen; it listens for the pointer. */
  area: HTMLElement;
  /** The tall section that is scrolled through. */
  pin: HTMLElement;
  /** What the scene must stay clear of: the word above and the words below. */
  above: HTMLElement; below: HTMLElement;
  calm: boolean;
  alive(): boolean;
  /** Where the ring is, counted in languages. */
  onTurn(at: number): void;
  onLanguage(index: number): void;
  /** True once the ring has become a strip. */
  onStrip(on: boolean): void;
  onReady(): void;
}
export interface RingHandle { go(steps: number): void; to(index: number): void; free(): void }

const N = 10, HALF = N / 2;
/** How much of the scroll the ring turns for; the rest opens it out into film. */
const RINGS_FOR = 0.74;
const ROOM = { clay: "#f0a58c", shade: "#a34a2c", floor: "#f6bfab", ink: "#863012" };
const pause = () => new Promise<void>((done) => setTimeout(done, 0));
const smooth = (x: number, a = 0, b = 1) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };

export async function createRing(o: RingOptions): Promise<RingHandle | null> {
  const { canvas, area, pin, calm } = o;
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }), canvas, Math.min(window.devicePixelRatio || 1, area.clientWidth > 700 ? 1.2 : 1.5));
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  let ratio = Math.min(window.devicePixelRatio || 1, area.clientWidth > 700 ? 1.2 : 1.5);
  const scene = new THREE.Scene(), env = sharedStudio(renderer);
  scene.environment = env.texture; scene.environmentIntensity = 0.5;
  const camera = new THREE.PerspectiveCamera(21, 2, 1, 60);
  const key = new THREE.DirectionalLight("#fff3e2", 2.35);
  key.position.set(-4.8, 7.4, 8.6); key.target.position.set(0, 0.6, -0.2); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -6, right: 6, top: 4.4, bottom: -4.4, near: 1, far: 22 });
  key.shadow.bias = -0.0006; key.shadow.normalBias = 0.032; key.shadow.radius = 2.4;
  scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", ROOM.floor, 0.85));
  const floor = softFloor(21, 0.3), fm = floor.material as THREE.ShadowMaterial; fm.color.set(ROOM.shade); fm.opacity = 0.36; scene.add(floor);
  const rug = contact(2.6, 1.9), rm = rug.material as THREE.MeshBasicMaterial; rm.color.set(ROOM.shade); rm.opacity = 0.6; rug.position.y = 0.004; scene.add(rug);
  let words: THREE.CanvasTexture | null = null;
  const drop = () => { freeAll(scene); words?.dispose(); dropHush(); key.dispose(); env.dispose(); letGo(renderer); };
  const quit = () => { drop(); return null; };

  await pause(); if (!o.alive()) return quit();
  const speaker = makeSpeaker(); scene.add(speaker.root);

  await pause(); if (!o.alive()) return quit();
  /* ---------- Bubbles, tails, words and film frames: one draw each ---------- */
  const BW = 0.86, BH = 0.46, POWER = 3.4;
  const reach = (a: number) => Math.pow(Math.pow(Math.abs(Math.cos(a)) / BW, POWER) + Math.pow(Math.abs(Math.sin(a)) / BH, POWER), -1 / POWER);
  const tint = newTint(), soft = clay({ tint, rough: 0.6 });
  const many = (g: THREE.BufferGeometry, m: THREE.Material, shadow = true) => { const i = new THREE.InstancedMesh(g, m, N); i.castShadow = shadow; i.receiveShadow = true; i.frustumCulled = false; scene.add(i); return i; };
  const horn = new THREE.LatheGeometry(Array.from({ length: 13 }, (_, i) => { const t = i / 12; return new THREE.Vector2(i === 12 ? 0 : 0.026 + 0.2 * Math.pow(1 - t, 1.7) - 0.026 * Math.pow(t, 9), t * 0.5); }), 18);
  horn.deleteAttribute("uv"); horn.scale(0.86, 1, 0.6);
  // A slight curl, as if it had been pulled out between two fingers.
  { const p = horn.getAttribute("position"); for (let i = 0; i < p.count; i++) { const y = p.getY(i); p.setX(i, p.getX(i) + y * y * 0.42); } horn.computeVertexNormals(); }
  const tails = many(horn, soft, false);
  // One chunky frame of film for every bubble; side by side they are a strip.
  const FS = 0.87, FW = 1.5, FH = 1.22, cell = new THREE.Shape(), e = FW / 2 - 0.006, r = 0.06, f = FH / 2;
  cell.moveTo(-e + r, -f); cell.lineTo(e - r, -f); cell.quadraticCurveTo(e, -f, e, -f + r); cell.lineTo(e, f - r); cell.quadraticCurveTo(e, f, e - r, f); cell.lineTo(-e + r, f); cell.quadraticCurveTo(-e, f, -e, f - r); cell.lineTo(-e, -f + r); cell.quadraticCurveTo(-e, -f, -e + r, -f);
  for (const y of [-1, 1]) for (let i = 0; i < 5; i++) {
    const cx = (i - 2) * (FW / 5), cy = y * (f - 0.13), w = 0.075, h = 0.052, q = 0.03, hole = new THREE.Path();
    hole.moveTo(cx - w + q, cy - h); hole.lineTo(cx + w - q, cy - h); hole.quadraticCurveTo(cx + w, cy - h, cx + w, cy - h + q); hole.lineTo(cx + w, cy + h - q); hole.quadraticCurveTo(cx + w, cy + h, cx + w - q, cy + h); hole.lineTo(cx - w + q, cy + h); hole.quadraticCurveTo(cx - w, cy + h, cx - w, cy + h - q); hole.lineTo(cx - w, cy - h + q); hole.quadraticCurveTo(cx - w, cy - h, cx - w + q, cy - h);
    cell.holes.push(hole);
  }
  const film = many(slab(cell, 0.15, 0.03, 5), clay({ color: INK.pine, tint, rough: 0.5 }));

  await pause(); if (!o.alive()) return quit();
  // Every greeting, written once into one sheet of letters: white here, inked for each bubble.
  const COLS = 4, ROWS = Math.ceil(COUNT / COLS), CW = 512, CH = 204;
  const sheet = document.createElement("canvas"); sheet.width = COLS * CW; sheet.height = ROWS * CH;
  const pen = sheet.getContext("2d")!; pen.fillStyle = "#fff"; pen.textAlign = "center"; pen.textBaseline = "alphabetic";
  await document.fonts.load(canvasFont(LANGUAGES[0], 500, 100), "Olá čšă").catch(() => {});
  for (let i = 0; i < COUNT; i++) {
    const l = LANGUAGES[i]; pen.font = canvasFont(l, 600, 100); let m = pen.measureText(l.hello);
    const own = l.font.startsWith("var"), size = Math.min(132, (CW * 0.84 * 100) / m.width, (CH * 0.7 * 100) / (m.actualBoundingBoxAscent + m.actualBoundingBoxDescent));
    pen.font = canvasFont(l, own ? 500 : 600, size); m = pen.measureText(l.hello);
    pen.fillText(l.hello, ((i % COLS) + 0.5) * CW, (Math.floor(i / COLS) + 0.5) * CH + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
    if (i % 4 === 3) { await pause(); if (!o.alive()) return quit(); }
  }
  words = new THREE.CanvasTexture(sheet); words.colorSpace = THREE.SRGBColorSpace; words.anisotropy = 4;
  // The greeting is printed into the clay itself, so it bends, leans and catches the light with its bubble.
  const printed = clay({ tint, rough: 0.6 }), bake = printed.onBeforeCompile, page = { value: words };
  printed.onBeforeCompile = (s, g) => {
    bake.call(printed, s, g); s.uniforms.uWords = page;
    s.vertexShader = s.vertexShader.replace("#include <common>", "#include <common>\nattribute vec2 aCell; attribute vec3 aInk; varying vec2 vCell; varying vec3 vInk; varying vec3 vSpot;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvCell = aCell; vInk = aInk; vSpot = vec3(position.x / 1.5 + 0.5, position.y / 0.598 + 0.5, position.z);");
    s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform sampler2D uWords; varying vec2 vCell; varying vec3 vInk; varying vec3 vSpot;")
      .replace("diffuseColor.rgb = mix(diffuseColor.rgb, uTint, uMix);", `{ vec2 w = clamp(vSpot.xy, 0.01, 0.99); float on = texture2D(uWords, (w + vCell) * vec2(${(1 / COLS).toFixed(6)}, ${(1 / ROWS).toFixed(6)})).a; diffuseColor.rgb = mix(diffuseColor.rgb, vInk, on * step(0.02, vSpot.z)); }`);
  };
  printed.customProgramCacheKey = () => "clay-vo-printed";
  const shell = cushion(polar(reach, 72), 0.36, 0.165, 0.03, 4, 5);
  const cells = new THREE.InstancedBufferAttribute(new Float32Array(N * 2), 2), inks = new THREE.InstancedBufferAttribute(new Float32Array(N * 3), 3);
  shell.setAttribute("aCell", cells); shell.setAttribute("aInk", inks);
  const bodies = many(shell, printed);
  renderer.initTexture(words);

  /* ---------- State ---------- */
  interface Slot { k: number; lang: number; pop: Spring; film: Spring; press: Spring; lean: Spring; nod: Spring; own: Spring; pos: THREE.Vector3; size: number; front: number }
  const slots: Slot[] = Array.from({ length: N }, () => ({ k: 0, lang: -1, pop: new Spring(0, 130, 10.5), film: new Spring(0, 150, 13), press: new Spring(0, 260, 11), lean: new Spring(0, 90, 10), nod: new Spring(0, 90, 10), own: new Spring(0, 110, 14), pos: new THREE.Vector3(), size: 1, front: 0 }));
  const at = new Spring(0, 68, 13.5), rest = new Spring(0, 40, 13), strip = new Spring(0, 90, 15), open = new Spring(0, 60, 12);
  const eye = { pitch: new Spring(0.11, 40, 12), turn: new Spring(0, 40, 11) };
  const pointer = { x: 0, y: 0, inside: false, down: false, id: -1, sx: 0, sy: 0, lx: 0, v: 0, dragging: false, on: -1, idle: true };
  let W = 1, H = 1, clearTop = 200, clearBase = 130, wide = 1;
  let base = 0, spin = 0, enter = 0, trip = 0, scrolledAt = 0, current = 0, said = -1, strung = false, hover = -1, time = 0;
  const RX = () => mixNum(1.95, 3.75, wide), step = () => ((H - clearTop - clearBase) / 2.74) * 2.65;

  const readScroll = () => {
    const b = pin.getBoundingClientRect(), long = b.height - innerHeight;
    if (calm) { enter = 1; trip = 1; base = 0; return; }
    enter = clamp(1 - b.top / innerHeight); trip = clamp(-b.top / Math.max(1, long));
    // The ring lingers a little whenever a bubble is in front.
    const raw = clamp(trip / RINGS_FOR) * (innerWidth > 700 ? 8 : 6), whole = Math.floor(raw), part = raw - whole; base = whole + mixNum(part, smooth(part, 0.12, 0.88), 0.7);
  };

  /* ---------- Where everything goes ---------- */
  const dummy = new THREE.Object3D(), tail = new THREE.Object3D(), film3 = new THREE.Object3D(), m4 = new THREE.Matrix4(), aim = new THREE.Vector3(), inv = new THREE.Matrix4();
  const cream = new THREE.Color(INK.paper), room = new THREE.Color(ROOM.clay), coral = new THREE.Color("#c23a14"), hush = new THREE.Color(ROOM.ink), cl = new THREE.Color();
  tint.color.value.copy(room);
  const placeSlots = (dt: number) => {
    const mouth = speaker.mouthAt(), rx = RX();
    slots.forEach((s, j) => {
      const L = j + N * Math.round((at.x - j) / N), k = L - at.x, lang = wrap(L), a = Math.abs(k);
      if (Math.sign(k) !== Math.sign(s.k) && a > 1) { s.pop.set(0); }
      s.k = k; if (lang !== s.lang) { s.lang = lang; cells.setXY(j, lang % COLS, ROWS - 1 - Math.floor(lang / COLS)); cells.needsUpdate = true; }
      const line = smooth(strip.x * 1.55 - a * 0.11, 0, 1);
      s.pop.to = a < 0.5 ? 1 : hover === j ? 0.3 : 0; s.film.to = clamp((line - 0.55) / 0.3);
      s.own.to = Math.max(line, a < 0.5 ? 1 : hover === j ? 0.8 : 0);
      s.lean.to = clamp(-at.v * 0.05, -0.3, 0.3) + (hover === j ? 0.06 : 0); s.nod.to = hover === j ? -0.12 : 0;
      [s.pop, s.film, s.press, s.lean, s.nod, s.own].forEach((q) => q.step(dt));
      // Round the ring: low in front, high behind, with room left either side of the one in front.
      const u = Math.min(1, a / HALF), th = Math.PI * Math.sign(k) * Math.pow(u, 0.72), c = Math.cos(th), out = clamp(open.x, 0, 1.2);
      const bob = calm ? 0 : Math.sin(time * 0.8 + j * 1.9) * 0.028, q = s.pop.x;
      const x0 = Math.sin(th) * rx * out, z0 = mixNum(-0.7, 0.1 + c * 2.15, out) + q * 0.4, y0 = mixNum(1.7, 1.55 - c * 0.74, out) + bob, s0 = (mixNum(0.64, 0.78, (c + 1) / 2) + q * 0.27) * clamp(out * 1.15), last = smooth(HALF - a, 0, 0.45);
      const x1 = k * FW * FS, z1 = 1.95 - k * k * 0.05, y1 = 0.96 + Math.sin(k * 0.95 + 0.4) * 0.045, s1 = 0.78 * FS + q * 0.025;
      s.pos.set(mixNum(x0, x1, line), mixNum(y0, y1, line) + Math.sin(line * Math.PI) * 0.16, mixNum(z0, z1, line));
      s.size = Math.max(0.001, mixNum(s0, s1, line) * last); s.front = s.pos.z;
      dummy.position.copy(s.pos); dummy.rotation.set(s.nod.x, mixNum(Math.sin(th) * 0.3, k * -0.05, line) + s.lean.x * 0.6, s.lean.x * -0.35 * (1 - line) + (1 - line) * Math.sin(j * 2.3) * 0.05 * (1 - clamp(q)) + Math.cos(k * 0.95 + 0.4) * 0.03 * line);
      dummy.scale.set(s.size * (1 + s.press.x * 0.2), s.size * (1 - s.press.x * 0.3), s.size * (1 - s.press.x * 0.5)); dummy.updateMatrix();
      bodies.setMatrixAt(j, dummy.matrix);
      // The tail always points at whoever is talking.
      inv.copy(dummy.matrix).invert(); aim.copy(mouth).applyMatrix4(inv); const ang = Math.atan2(aim.y, aim.x), rim = reach(ang) - 0.13, wag = mixNum(1, a < 0.5 ? 1 : 0.02, line);
      tail.position.set(Math.cos(ang) * rim * 0.9, Math.sin(ang) * rim, -0.01); tail.rotation.set(0, 0, ang - Math.PI / 2); tail.scale.set(wag, wag * (0.84 - q * 0.12), wag); tail.updateMatrix();
      m4.multiplyMatrices(dummy.matrix, tail.matrix); tails.setMatrixAt(j, m4);
      const g = Math.max(0.001, s.film.x * last); film3.position.copy(s.pos); film3.rotation.copy(dummy.rotation); film3.scale.set(Math.min(1, 0.6 + g * 0.4) * FS, g * FS, FS); film3.translateZ(-0.12); if (g < 0.01) film3.scale.setScalar(0.0001); film3.updateMatrix(); film.setMatrixAt(j, film3.matrix);
      // Far away it is the colour of the room; in front it is itself.
      const fade = (1 - clamp(s.own.x)) * mixNum(0.62, 0.96, (1 - c) / 2);
      bodies.setColorAt(j, cl.copy(cream).lerp(room, fade)); tails.setColorAt(j, cl); cl.copy(coral).lerp(hush, clamp(fade * 1.2)); inks.setXYZ(j, cl.r, cl.g, cl.b);
    });
    inks.needsUpdate = true;
    for (const i of [bodies, tails, film]) { i.instanceMatrix.needsUpdate = true; if (i.instanceColor) i.instanceColor.needsUpdate = true; }
  };

  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), Z = new THREE.Vector3(0, 0, 1);
  const cast = () => { ndc.set((pointer.x / W) * 2 - 1, -(pointer.y / H) * 2 + 1); ray.setFromCamera(ndc, camera); };
  const meet = (z: number) => { plane.setFromNormalAndCoplanarPoint(Z, aim.set(0, 0, z)); return ray.ray.intersectPlane(plane, hit); };
  /** The bubble under the cursor, -2 for the person, -1 for nothing. */
  const under = () => {
    cast(); let best = -1, z = -99;
    slots.forEach((s, j) => { if (s.front > z && s.size > 0.3 && meet(s.front + 0.1) && Math.abs(hit.x - s.pos.x) < BW * s.size && Math.abs(hit.y - s.pos.y) < BH * s.size) { best = j; z = s.front; } });
    if (z < 0.4 && meet(0.4) && Math.abs(hit.x) < SCREEN.w / 2 && Math.abs(hit.y - SCREEN.foot - SCREEN.h / 2) < SCREEN.h / 2) best = -2;
    return best;
  };

  const update = (dt: number) => {
    time += dt;
    const now = performance.now();
    rest.to = !pointer.dragging && now - scrolledAt > 260 ? 1 : 0; rest.step(dt);
    at.to = mixNum(base, Math.round(base), clamp(rest.x)) + spin; at.k = pointer.dragging ? 320 : 68; at.c = pointer.dragging ? 34 : 13.5; at.step(dt);
    strip.to = smooth(trip, RINGS_FOR + 0.03, 0.95); strip.step(dt);
    open.to = smooth(enter, 0.35, 0.96); open.step(dt);
    const live = pointer.inside && !calm, nx = live ? (pointer.x / W) * 2 - 1 : 0, ny = live ? (pointer.y / H) * 2 - 1 : 0;
    eye.pitch.to = 0.11 - ny * 0.03; eye.turn.to = nx * 0.055 + (calm ? 0 : mixNum(0.07, -0.05, trip) * (1 - strip.x)); eye.pitch.step(dt); eye.turn.step(dt);
    const pull = strip.x;
    frameIn(camera, W, H, { top: clearTop, base: clearBase, tall: mixNum(2.74, 2.8, pull), across: mixNum(3.3, 3.1, wide), mid: 1.34, pitch: eye.pitch.x, turn: eye.turn.x });
    speaker.step(dt, { x: live ? nx * 3 : 0, y: live ? -(ny - 0.05) * 2 : 0, near: live ? 1 : 0, swing: clamp(at.v * 0.35, -2, 2), time, calm });
    speaker.root.updateMatrixWorld(true);
    placeSlots(dt);
    // The button names where the ring is going, so a second choice made on the way starts from the right place.
    const goal = Math.round(at.to), i = Math.round(at.x);
    if (goal !== current) { current = goal; o.onLanguage(wrap(goal)); }
    if (i !== said && (calm || Math.abs(at.v) < 6)) { said = i; speaker.say(LANGUAGES[wrap(i)], calm); }
    if (strip.x > 0.72 !== strung) { strung = strip.x > 0.72; o.onStrip(strung); }
  };
  /** The ring may turn under a cursor that keeps still, so this is asked for every picture. */
  const point = () => { if (pointer.idle || pointer.down || !pointer.inside) return; hover = under(); cursor(hover === -1 ? "grab" : "pointer"); };
  const springs = [at, rest, strip, open, eye.pitch, eye.turn];
  const busy = () => springs.some((s) => s.busy) || speaker.busy() || slots.some((s) => s.pop.busy || s.film.busy || s.press.busy || s.lean.busy || s.own.busy);
  const settle = () => { springs.forEach((s) => s.set(s.to)); slots.forEach((s) => [s.pop, s.film, s.press, s.lean, s.nod, s.own].forEach((q) => q.set(q.to))); speaker.settle(); };

  /* ---------- Pointer ---------- */
  const place = (ev: PointerEvent) => { const b = canvas.getBoundingClientRect(); pointer.x = ev.clientX - b.left; pointer.y = ev.clientY - b.top; };
  const control = (ev: Event) => (ev.target as HTMLElement).closest("a,button,select,label") !== null;
  const cursor = (c: string) => { if (area.style.cursor !== c) area.style.cursor = c; };
  const turnTo = (steps: number) => { spin = Math.round(spin + steps); scrolledAt = 0; wake(2500); };
  const move = (ev: PointerEvent) => {
    place(ev); pointer.inside = true; wake(900);
    if (pointer.down && ev.pointerId === pointer.id) {
      if (!pointer.dragging && Math.abs(ev.clientX - pointer.sx) > 6) { pointer.dragging = true; pointer.lx = ev.clientX; if (ev.pointerType === "mouse") area.setPointerCapture(ev.pointerId); }
      if (pointer.dragging) { const d = -(ev.clientX - pointer.lx) / step(); spin += d; pointer.v = pointer.v * 0.6 + d * 0.4; pointer.lx = ev.clientX; cursor("grabbing"); hover = -1; }
      return;
    }
    if (ev.pointerType === "touch") return;
    if (control(ev)) { pointer.idle = true; hover = -1; cursor(""); return; }
    pointer.idle = false;
  };
  const down = (ev: PointerEvent) => {
    if (ev.button || control(ev)) return;
    place(ev); Object.assign(pointer, { inside: true, down: true, dragging: false, id: ev.pointerId, sx: ev.clientX, sy: ev.clientY, lx: ev.clientX, v: 0 }); pointer.on = under();
    if (pointer.on >= 0) { slots[pointer.on].press.to = 1; } else if (pointer.on === -2) speaker.poke();
    if (ev.pointerType === "mouse") ev.preventDefault(); wake(1500);
  };
  const up = (ev: PointerEvent) => {
    if (!pointer.down || ev.pointerId !== pointer.id) return;
    slots.forEach((s) => (s.press.to = 0)); pointer.down = false;
    if (pointer.dragging) { pointer.dragging = false; spin = Math.round(spin + clamp(pointer.v * 7, -4, 4)); }
    else if (ev.type === "pointerup" && Math.hypot(ev.clientX - pointer.sx, ev.clientY - pointer.sy) < 8) {
      const s = slots[pointer.on];
      if (pointer.on === -2 || (s && Math.abs(s.k) < 0.5)) speaker.say(LANGUAGES[wrap(current)]); else if (s) turnTo(Math.round(at.x + s.k) - Math.round(at.to));
    }
    if (ev.pointerType === "touch") { pointer.inside = false; pointer.idle = true; hover = -1; } cursor(""); wake(2200);
  };
  const out = () => { if (!pointer.down) { pointer.inside = false; pointer.idle = true; hover = -1; cursor(""); wake(1500); } };
  area.addEventListener("pointermove", move); area.addEventListener("pointerdown", down); area.addEventListener("pointerup", up); area.addEventListener("pointercancel", up); area.addEventListener("pointerleave", out);

  /* ---------- Frame ---------- */
  let raf = 0, last = 0, awake = 0, seen = false, dead = false, started = false, owed = 0, slow = 0, beat = 0, sent = NaN;
  function wake(ms: number) { awake = Math.max(awake, performance.now() + ms); if (!raf && seen && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  const size = () => {
    const b = canvas.getBoundingClientRect(), top = o.above.getBoundingClientRect(), low = o.below.getBoundingClientRect();
    W = Math.max(1, canvas.clientWidth); H = Math.max(1, canvas.clientHeight); wide = clamp((W / Math.max(1, area.clientHeight) - 0.55) / 0.9);
    clearTop = top.bottom - b.top - top.height * 0.03; clearBase = b.bottom - low.top + (W > 860 ? 6 : Math.max(30, H * 0.085));
    renderer.setPixelRatio(ratio); renderer.setSize(W, H, false); wake(500);
  };
  const tell = () => { if (at.x !== sent) { sent = at.x; o.onTurn(at.x); } };
  const draw = (shadows = true) => { if (shadows) renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera); };
  function frame(now: number) {
    raf = 0; if (dead || !seen) return;
    const gap = now - last; last = now;
    const moving = now < awake || busy();
    if (!moving && (calm || now > awake + 25000)) return;
    raf = requestAnimationFrame(frame);
    // On a fast screen every second picture is plenty while it moves, and every fourth while it only breathes.
    if (gap + owed < (moving ? 11 : 31)) { owed = Math.min(owed + gap, 50); return; }
    if (moving && gap > 24 && gap < 90) { if (++slow > 40 && ratio > 0.75) { slow = 0; ratio = Math.max(0.75, ratio - 0.2); size(); } } else slow = Math.max(0, slow - 0.5);
    let t = Math.min((gap + owed) / 1000, 0.05); owed = 0;
    if (calm) { update(t); settle(); update(0); settle(); update(0); } else while (t > 0) { const s = Math.min(t, 1 / 90); update(s); t -= s; }
    point(); tell(); draw(++beat % 2 === 0 || !moving);
  }
  const scrolled = () => { readScroll(); scrolledAt = performance.now(); wake(900); };
  const eyes = new IntersectionObserver(([entry]) => { seen = entry.isIntersecting; if (seen) { readScroll(); wake(300); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } });
  const sizes = new ResizeObserver(size);

  readScroll(); size(); scrolledAt = calm ? 0 : performance.now();
  rest.to = 1; at.set(Math.round(base)); update(0.001); settle(); update(0); settle(); update(0); tell();
  await compiled(renderer, scene, camera);
  const free = () => {
    if (dead) return; dead = true; if (raf) cancelAnimationFrame(raf); eyes.disconnect(); sizes.disconnect(); window.removeEventListener("scroll", scrolled);
    area.removeEventListener("pointermove", move); area.removeEventListener("pointerdown", down); area.removeEventListener("pointerup", up); area.removeEventListener("pointercancel", up); area.removeEventListener("pointerleave", out); cursor("");
    [bodies, tails, film].forEach((i) => i.dispose()); drop();
  };
  if (!o.alive()) { free(); return null; }
  draw(); started = true;
  window.addEventListener("scroll", scrolled, { passive: true }); eyes.observe(area); sizes.observe(area); sizes.observe(o.below); sizes.observe(o.above); o.onReady();
  return {
    go: turnTo,
    to(index) { let d = index - wrap(Math.round(base) + Math.round(spin)); if (d > COUNT / 2) d -= COUNT; if (d < -COUNT / 2) d += COUNT; if (d) turnTo(d); else { speaker.say(LANGUAGES[index], calm); wake(2000); } },
    free,
  };
}
