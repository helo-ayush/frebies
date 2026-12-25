/** One hidden renderer that paints the five PDF cards into their own small canvases, and only the ones that move. */
import * as THREE from "three";
import { clamp, contact, dropHush, frameIn, freeAll, softFloor, Spring, sharedStudio, turn } from "@/components/clay/kit";
import { PANELS, SCAN_TALL, SCAN_WIDE } from "./plan";
import { board, makeBill, makePrint, makeScan, makeStrip, makeTray, skinOf, type Feel, type Prop } from "./props";
import { breath, allCompiled, drawn, letGo, seated } from "../../objects/kept";

export type CardKind = "bill" | "tray" | "print" | "strip" | "scan";
export interface CardSpec {
  kind: CardKind; canvas: HTMLCanvasElement; area: HTMLElement;
  /** A flat piece of the page that lies on the object: the invoice's fields, the scan's words. */
  skin?: HTMLElement | null;
  /** Pixels kept free for words, metres of object to fit in the rest, and the room it stands in. */
  top: number; base: number; tall: number; across: number; left?: number;
  floor: string; shade: string; pitch: number; flat?: boolean;
}
export interface BentoEvents { onOrder(order: number[]): void; onTurn(on: boolean): void; onSlide(at: number): void; onLamp(px: number, top: number, height: number): void; onFolds(px: number[], top: number, height: number): void; onReady(): void }
export interface BentoHandle {
  pick(line: number): void; tap(): void; nextOrder(): void; flip(): void; cut(cuts: boolean[]): void; hint(fold: number): void; slide(at: number, soft?: boolean): void; hold(on: boolean): void; free(): void;
}
/** The page that PDF to JPG turns into a picture: drawn at 150 dots an inch, then really saved as a JPG. */
export const PAGE = { w: 1240, h: 1754 };

interface Card { spec: CardSpec; prop: Prop; scene: THREE.Scene; camera: THREE.PerspectiveCamera; key: THREE.DirectionalLight; out: CanvasRenderingContext2D; seen: boolean; dirty: boolean; w: number; h: number; pitch: Spring; turn: Spring; pt: { x: number; y: number; inside: boolean; down: boolean; id: number; lx: number }; feel: Feel; awake: number; coast: number; owed: number; share: number; off(): void }

/** Written out in the visitor's browser, with the picture on it. */
export function drawPage(picture: ImageBitmap | null) {
  const [c, x] = board(PAGE.w, PAGE.h, true), get = (q: string) => getComputedStyle(document.querySelector(q) ?? document.body).fontFamily;
  x.fillStyle = "#fffaf1"; x.fillRect(0, 0, c.width, c.height);
  x.save(); x.beginPath(); x.roundRect(120, 660, 1000, 640, 34); x.clip(); x.fillStyle = "#f8b62d"; x.fillRect(120, 660, 1000, 640);
  if (picture) { const s = Math.max(1000 / picture.width, 640 / picture.height), w = picture.width * s, h = picture.height * s; x.drawImage(picture, 120 + (1000 - w) / 2, 660 + (640 - h) / 2, w, h); }
  x.restore(); x.fillStyle = "#2a1c10"; x.textBaseline = "alphabetic"; x.font = `400 168px ${get(".ld-h2")}`; x.letterSpacing = "-6px"; x.fillText("The view", 112, 290); x.fillText("from Capri", 112, 466); x.letterSpacing = "0px";
  x.fillStyle = "#f2552c"; x.beginPath(); x.roundRect(120, 552, 300, 34, 17); x.fill();
  x.fillStyle = "#d8bd96"; [1000, 1000, 620].forEach((w, i) => { x.beginPath(); x.roundRect(120, 1396 + i * 78, w, 30, 15); x.fill(); });
  return c;
}

/** Built one object at a time, so the page keeps scrolling meanwhile. */
export async function createBento(specs: CardSpec[], pageCanvas: HTMLCanvasElement, jpg: CanvasImageSource, calm: boolean, phone: boolean, ev: BentoEvents): Promise<BentoHandle> {
  const gl = document.createElement("canvas"), renderer = seated(() => new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: true, powerPreference: "high-performance" }));
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;
  const env = sharedStudio(renderer), ratio = Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 1.25);
  const half = (from: CanvasImageSource) => { const [c, x] = board(PAGE.w / 2, PAGE.h / 2); x.imageSmoothingQuality = "high"; x.drawImage(from, 0, 0, c.width, c.height); return skinOf(c); };
  const front = half(pageCanvas), back = half(jpg);
  let dead = false, started = false, raf = 0, last = 0, time = 0, scroll = 0;
  await breath(); const bill = makeBill(); await breath(); const tray = makeTray(ev.onOrder); await breath(); const strip = makeStrip(); await breath(); const print = makePrint(front, back, ev.onTurn); await breath();
  const scan = makeScan(phone ? SCAN_TALL : SCAN_WIDE, (at) => { ev.onSlide(at); const c = cards?.find((k) => k.spec.kind === "scan"); if (c) lampAt(c); });
  const props: Record<CardKind, Prop> = { bill, tray, strip, print, scan };
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), nrm = new THREE.Vector3(), mid = new THREE.Vector3(), dir = new THREE.Vector3(), v = new THREE.Vector3(), m = new THREE.Matrix4(), k4 = new THREE.Matrix4();

  const find = (kind: CardKind) => cards.find((c) => c.spec.kind === kind) ?? null;
  const wake = (c: Card | null, ms: number) => {
    const until = performance.now() + ms; if (c) c.awake = Math.max(c.awake, until); else cards.forEach((k) => (k.awake = Math.max(k.awake, until)));
    if (!raf && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); }
  };
  let cards: Card[] = [];
  cards = specs.map((spec) => {
    const prop = props[spec.kind], scene = new THREE.Scene(); scene.environment = env.texture; scene.environmentIntensity = 0.5;
    const camera = new THREE.PerspectiveCamera(21, 1, 1, 80), key = new THREE.DirectionalLight("#fff3e2", 2.35), big = Math.max(prop.size.x, prop.size.y * 1.3) * 0.5 + 0.9;
    key.position.set(-4.8, 7, 8.6); key.target.position.set(0.2, prop.size.y * 0.3, -0.3); if (spec.kind === "bill") key.position.set(-4.4, 11.5, 6.4); key.castShadow = true; key.shadow.mapSize.setScalar(768); Object.assign(key.shadow.camera, { left: -big - 0.4, right: big + 0.4, top: big * 0.95, bottom: -big * 0.85, near: 1, far: 22 }); key.shadow.bias = -0.0006; key.shadow.normalBias = 0.03; key.shadow.radius = 2;
    scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", spec.floor, 0.85), prop.root); prop.root.rotation.y = prop.yaw; prop.tint.color.value.set(spec.floor);
    if (!spec.flat) { const floor = softFloor(24, 0.34), fm = floor.material as THREE.ShadowMaterial; fm.color.set(spec.shade); fm.opacity = spec.kind === "bill" ? 0.34 : 0.5; const rug = contact(prop.size.x * 1.25, prop.size.z * 2.6), rm = rug.material as THREE.MeshBasicMaterial; rm.color.set(spec.shade); rm.opacity = 0.45; rug.position.y = 0.004; rug.rotation.z = prop.yaw; scene.add(floor, rug); }
    const c: Card = { spec, prop, scene, camera, key, out: spec.canvas.getContext("2d")!, seen: false, dirty: true, w: 1, h: 1, pitch: new Spring(spec.pitch, 40, 12), turn: new Spring(0, 40, 12), pt: { x: 0, y: 0, inside: false, down: false, id: -1, lx: 0 }, feel: { px: 0, py: 0, near: 0, time: 0, scroll: 0, calm, pitch: spec.pitch }, awake: 0, coast: 0, owed: 0, share: 1, off: () => {} };
    c.off = listen(c); return c;
  });

  function face(c: Card) {
    ndc.set((c.pt.x / c.w) * 2 - 1, -(c.pt.y / c.h) * 2 + 1); ray.setFromCamera(ndc, c.camera); const t = c.prop;
    mid.set(0, t.size.y / 2, 0).applyMatrix4(t.root.matrixWorld); nrm.set(0, 0, 1).transformDirection(t.root.matrixWorld).lerp(c.camera.getWorldDirection(dir).negate(), 0.35).normalize(); plane.setFromNormalAndCoplanarPoint(nrm, mid);
    if (!ray.ray.intersectPlane(plane, hit)) return null; const l = t.root.worldToLocal(hit.clone()); l.y -= t.size.y / 2; return l;
  }
  function listen(c: Card) {
    const { area, canvas, kind } = c.spec;
    const place = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); c.pt.x = e.clientX - r.left; c.pt.y = e.clientY - r.top; };
    const move = (e: PointerEvent) => { place(e); c.pt.inside = true; wake(c, 900); if (c.pt.down && e.pointerId === c.pt.id) { const l = face(c); if (l) { c.prop.drag(l.x, l.y, l.x - c.pt.lx); c.pt.lx = l.x; } } };
    const down = (e: PointerEvent) => {
      if (e.button || kind === "scan" || kind === "bill" || (e.target as HTMLElement).closest("a,button,input,label")) return;
      place(e); const l = face(c); if (!l || Math.abs(l.x) > c.prop.size.x / 2 + 0.2 || Math.abs(l.y) > c.prop.size.y / 2 + 0.3) return;
      c.pt.inside = c.pt.down = true; c.pt.id = e.pointerId; c.pt.lx = l.x; c.prop.press(l.x, l.y); wake(c, 1500); area.classList.add("is-held");
      if (e.pointerType === "mouse") e.preventDefault(); try { area.setPointerCapture(e.pointerId); } catch { /* the finger has already gone */ }
    };
    const up = (e: PointerEvent) => { area.classList.remove("is-held"); if (c.pt.down && e.pointerId === c.pt.id) { c.pt.down = false; c.prop.release(); wake(c, 1800); } if (e.pointerType === "touch") c.pt.inside = false; };
    const leave = () => { if (!c.pt.down) { c.pt.inside = false; wake(c, 1500); } };
    area.addEventListener("pointermove", move); area.addEventListener("pointerdown", down); area.addEventListener("pointerup", up); area.addEventListener("pointercancel", up); area.addEventListener("pointerleave", leave);
    return () => { area.removeEventListener("pointermove", move); area.removeEventListener("pointerdown", down); area.removeEventListener("pointerup", up); area.removeEventListener("pointercancel", up); area.removeEventListener("pointerleave", leave); };
  }

  /** Where a point of the object lands in the card, in pixels. */
  const spot = (c: Card, x: number, y: number, z: number) => { v.set(x, y, z).applyMatrix4(c.prop.root.matrixWorld).project(c.camera); return [((v.x + 1) / 2) * c.w, ((1 - v.y) / 2) * c.h] as const; };
  const folds = () => {
    const c = find("strip"); if (!c) return; const p = new THREE.Vector3(), xs: number[] = []; let lo = 0, hi = 0;
    for (let i = 0; i < PANELS - 1; i++) { strip.foldAt(i, p); xs.push(spot(c, p.x, p.y, 0)[0]); } lo = spot(c, 0, c.prop.size.y + 0.05, 0)[1]; hi = spot(c, 0, -0.05, 0)[1]; ev.onFolds(xs, lo, hi - lo);
  };
  const lampAt = (c: Card) => { const H = c.prop.size.y; v.set((clamp(scan.now()) - 0.5) * c.prop.size.x, 0, 0.2).applyMatrix4(c.prop.skin!.on.matrixWorld).project(c.camera); const x = ((v.x + 1) / 2) * c.w; ev.onLamp(x, spot(c, 0, H + 0.2, 0)[1], spot(c, 0, -0.35, 0)[1] - spot(c, 0, H + 0.2, 0)[1]); };
  /** Lay a flat element exactly over the paper: the same sum the camera does, written as CSS. */
  const lay = (c: Card) => {
    const s = c.prop.skin, el = c.spec.skin; if (!s || !el) return; s.on.updateWorldMatrix(true, false); const u = 1 / s.metre;
    k4.set(u, 0, 0, (-s.w / 2) * u, 0, -u, 0, (s.h / 2) * u, 0, 0, 1, 0.055, 0, 0, 0, 1);
    m.set(c.w / 2, 0, 0, c.w / 2, 0, -c.h / 2, 0, c.h / 2, 0, 0, 0, 0, 0, 0, 0, 1).multiply(c.camera.projectionMatrix).multiply(c.camera.matrixWorldInverse).multiply(s.on.matrixWorld).multiply(k4);
    const e = m.elements, w = e[15]; for (let i = 0; i < 16; i++) e[i] /= w;
    // Facing us squarely it is just a size and a place, and then the browser draws the letters at their sharpest.
    if (Math.abs(e[3]) + Math.abs(e[7]) < 2e-6) el.style.transform = `translate(${Math.round(e[12])}px, ${Math.round(e[13])}px) scale(${((e[0] + e[5]) / 2).toFixed(4)})`;
    else el.style.transform = `matrix3d(${[e[0], e[1], 0, e[3], e[4], e[5], 0, e[7], 0, 0, 1, 0, e[12], e[13], 0, 1].map((n) => n.toFixed(7)).join(",")})`;
  };

  const measure = () => {
    let W = 1, H = 1;
    cards.forEach((c) => { c.w = Math.max(1, c.spec.canvas.clientWidth); c.h = Math.max(1, c.spec.canvas.clientHeight); const w = Math.round(c.w * ratio), h = Math.round(c.h * ratio); if (c.spec.canvas.width !== w || c.spec.canvas.height !== h) { c.spec.canvas.width = w; c.spec.canvas.height = h; } W = Math.max(W, w); H = Math.max(H, h); c.dirty = true; });
    if (gl.width !== W || gl.height !== H) { renderer.setPixelRatio(1); renderer.setSize(W, H, false); }
    cards.forEach((c) => { update(c, 0); }); folds(); const s = find("scan"); if (s) lampAt(s); wake(null, 200);
  };
  const update = (c: Card, dt: number) => {
    const s = c.spec, t = c.prop, f = c.feel, live = (c.pt.inside && !calm) || c.pt.down, still = s.kind === "bill" || s.kind === "scan";
    c.pitch.to = s.pitch + (calm || still ? 0 : scroll * 0.1); c.turn.to = live && !calm && !still ? ((c.pt.x / c.w) * 2 - 1) * 0.04 : 0; c.pitch.step(dt); c.turn.step(dt);
    frameIn(c.camera, c.w, c.h, { top: s.top, base: s.base, left: s.left, tall: s.tall, across: s.across, mid: t.size.y / 2, pitch: c.pitch.x, turn: c.turn.x }); c.camera.updateProjectionMatrix();
    let near = 0; if (live) { const l = face(c); if (l) { near = clamp(1 - Math.hypot(Math.max(0, Math.abs(l.x) - t.size.x / 2), Math.max(0, Math.abs(l.y) - t.size.y / 2)) / 1.1); f.px = clamp(l.x, -4, 4); f.py = clamp(l.y, -2.4, 2.4); } }
    f.near = near; f.time = time; f.scroll = calm ? 0 : scroll; f.pitch = c.pitch.x; t.step(dt, f); t.root.updateMatrixWorld(true);
  };
  const settle = (c: Card) => { [c.pitch, c.turn].forEach((q) => q.set(q.to)); c.prop.settle(); };
  const draw = (c: Card, shadows = true) => {
    const w = c.spec.canvas.width, h = c.spec.canvas.height; renderer.setViewport(0, 0, w, h); renderer.setScissor(0, 0, w, h); renderer.setScissorTest(true);
    if (shadows) renderer.shadowMap.needsUpdate = true; renderer.render(c.scene, c.camera); c.out.globalCompositeOperation = "copy"; c.out.drawImage(gl, 0, gl.height - h, w, h, 0, 0, w, h); lay(c);
  };
  const frame = (now: number) => {
    raf = 0; if (dead) return; const gap = Math.min(now - last, 50); last = now; time += gap / 1000; let any = false; const beat = turn(now), shown = cards.filter((c) => c.seen);
    for (const [i, c] of shown.entries()) {
      const moving = c.dirty || now < c.awake || c.prop.busy() || c.pitch.busy || c.turn.busy, coasting = !moving && now < c.coast;
      if (!moving && !coasting) continue; any = true;
      // Only the scroll is moving it: the cards take turns, so scrolling never waits for more than one.
      if (coasting && (c.share < 0.12 || beat % Math.max(2, shown.length) !== i)) { c.owed = Math.min(c.owed + gap, 60); continue; }
      let t = Math.min(gap + c.owed, 60) / 1000; c.owed = 0;
      if (calm) { update(c, t); settle(c); update(c, 0); } else while (t > 0) { const s = Math.min(t, 1 / 100); update(c, s); t -= s; }
      draw(c, !coasting || beat % 3 === 0); c.dirty = false;
    }
    if (any) raf = requestAnimationFrame(frame);
  };
  const onScroll = () => { const r = specs[0].area.getBoundingClientRect(); scroll = clamp((innerHeight * 0.5 - (r.top + r.height / 2)) / innerHeight, -1, 1); const until = performance.now() + 600; cards.forEach((c) => (c.coast = until)); wake(null, 0); };
  const io = new IntersectionObserver((es) => { es.forEach((e) => { const c = cards.find((k) => k.spec.canvas === e.target); if (c) { if (!c.seen && e.isIntersecting) c.dirty = true; c.seen = e.isIntersecting; c.share = e.intersectionRatio; } }); wake(null, 0); }, { rootMargin: "40px", threshold: [0, 0.12, 0.3] });
  const ro = new ResizeObserver(measure);
  measure(); cards.forEach((c) => { update(c, 0.001); settle(c); update(c, 0); settle(c); update(c, 0); });
  let compiling = true;
  const dispose = () => { cards.forEach((c) => { freeAll(c.scene); c.key.dispose(); }); front.dispose(); back.dispose(); dropHush(); env.dispose(); letGo(renderer); };
  void (async () => {
    await allCompiled(renderer, cards);
    for (const c of cards) { if (dead) break; update(c, 0); draw(c); await drawn(renderer.getContext()); if (dead) break; c.spec.canvas.dataset.drawn = ""; }
    compiling = false; if (dead) { dispose(); return; }
    started = true; measure(); cards.forEach((c) => { io.observe(c.spec.canvas); ro.observe(c.spec.canvas); }); window.addEventListener("scroll", onScroll, { passive: true }); onScroll(); ev.onReady();
  })();
  return {
    pick(line) { bill.pick(line); wake(find("bill"), 1500); }, tap() { bill.tap(); wake(find("bill"), 900); },
    nextOrder() { tray.next(); wake(find("tray"), 2000); }, flip() { print.flip(); wake(find("print"), 2500); },
    cut(cuts) { strip.cut(cuts); folds(); wake(find("strip"), 2000); }, hint(i) { strip.hint(i); wake(find("strip"), 900); },
    slide(at, soft) { scan.to(at, soft); wake(find("scan"), 1200); }, hold(on) { if (on) scan.press(0, 0); else scan.release(); wake(find("scan"), 600); },
    free() { if (dead) return; dead = true; if (raf) cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); window.removeEventListener("scroll", onScroll); cards.forEach((c) => c.off()); if (!compiling) dispose(); },
  };
}
