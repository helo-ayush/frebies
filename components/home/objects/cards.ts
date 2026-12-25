/** One hidden renderer that draws every card of the Images section into its own small canvas, and only when that card moves. */
import * as THREE from "three";
import { clamp, dropHush, contact, frameIn, freeAll, softFloor, Spring, sharedStudio, turn } from "@/components/clay/kit";
import { breath, allCompiled, drawn, letGo, seated } from "./kept";
import { makeBinder, makeBlock, makeCrop, makeDie, makeSharp, type Feel, type Kept, type Toy } from "./toys";

export type CardKind = "block" | "die" | "crop" | "binder" | "sharp";
export interface CardSpec {
  kind: CardKind;
  canvas: HTMLCanvasElement;
  area: HTMLElement;
  /** Pixels kept free for words above and below, and metres of object to fit in the rest. */
  top: number; base: number; tall: number; across: number; left?: number;
  /** The room, the quiet clay, and the shadow. */
  floor: string; clay: string; shade: string;
  /** What changes when the card is narrow. */
  narrow?: { under: number; top?: number; base?: number; across?: number };
}
/** One picture for each card that shows one, upside down as WebGL wants them. The renderer closes them when it is done. */
export interface Pictures { block: ImageBitmap; crop: ImageBitmap; binder: ImageBitmap[]; sharp: ImageBitmap; whole: { w: number; h: number } }
export interface CardsHandle { act(kind: CardKind): boolean; thick(ratio: number, kick?: boolean): void; repaint(image: ImageBitmap): void; free(): void }
export interface CardEvents { onSqueeze(d: number): void; onFace(i: number): void; onSize(w: number, h: number): void; onBind(on: boolean): void; onReady(): void; over(): boolean }

interface Card { spec: CardSpec; toy: Toy; scene: THREE.Scene; camera: THREE.PerspectiveCamera; key: THREE.DirectionalLight; rug: THREE.Mesh; out: CanvasRenderingContext2D; seen: boolean; dirty: boolean; w: number; h: number; pitch: Spring; turn: Spring; pt: { x: number; y: number; inside: boolean; down: boolean; id: number; lx: number }; feel: Feel; awake: number; coast: number; share: number; owed: number; off(): void }

/** Built a card at a time with a breath in between. Null when the page has gone on without it. */
export async function createCards(specs: CardSpec[], pictures: Pictures, kept: Kept, calm: boolean, ev: CardEvents): Promise<CardsHandle | null> {
  const gl = document.createElement("canvas");
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: true, powerPreference: "high-performance" }));
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false; renderer.autoClear = true; renderer.debug.checkShaderErrors = false;
  const env = sharedStudio(renderer);
  const trash: THREE.Texture[] = [];
  const drop = (t: THREE.Texture) => { (t.image as ImageBitmap | null)?.close(); t.dispose(); };
  const wrap = (image: ImageBitmap) => { const t = new THREE.Texture(image); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.needsUpdate = true; trash.push(t); return t; };
  const large = wrap(pictures.block), town = wrap(pictures.crop), cat = wrap(pictures.sharp), leaves = pictures.binder.map(wrap);
  const ratio = Math.min(window.devicePixelRatio || 1, innerWidth > 860 ? 1.2 : 1.5);
  let big: ReturnType<typeof makeBlock> | null = null;
  let dead = false, started = false, raf = 0, last = 0, time = 0, scroll = 0, pace = 16.7;
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), plane = new THREE.Plane(), hit = new THREE.Vector3(), nrm = new THREE.Vector3(), mid = new THREE.Vector3(), dir = new THREE.Vector3();

  const wake = (c: Card | null, ms: number) => {
    if (c) c.awake = Math.max(c.awake, performance.now() + ms); else cards.forEach((k) => (k.awake = Math.max(k.awake, performance.now() + ms)));
    if (!raf && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); }
  };

  const cards: Card[] = [];
  const make = (spec: CardSpec) => {
    const toy = spec.kind === "block" ? (big = makeBlock(large, ev.onSqueeze, kept)) : spec.kind === "die" ? makeDie(ev.onFace, kept) : spec.kind === "crop" ? makeCrop(town, pictures.whole, ev.onSize, kept) : spec.kind === "binder" ? makeBinder(leaves, ev.onBind, kept) : makeSharp(cat, kept);
    const scene = new THREE.Scene(); scene.environment = env.texture; scene.environmentIntensity = 0.5;
    const camera = new THREE.PerspectiveCamera(21, 1, 1, 60);
    const key = new THREE.DirectionalLight("#fff3e2", 2.35); key.position.set(-4.8, 6.6, 8.6); key.target.position.set(0.2, 0, -0.6); key.castShadow = true;
    key.shadow.mapSize.setScalar(spec.kind === "block" ? 1024 : 768); Object.assign(key.shadow.camera, { left: -4, right: 4, top: 3, bottom: -2.6, near: 1, far: 20 });
    key.shadow.bias = -0.0006; key.shadow.normalBias = 0.03; key.shadow.radius = 2;
    const floor = softFloor(24, 0.42), fm = floor.material as THREE.ShadowMaterial; fm.color.set(spec.shade); fm.opacity = 0.5;
    const rug = contact(toy.size.x * 1.4, toy.size.z * 2.6), rm = rug.material as THREE.MeshBasicMaterial; rm.color.set(spec.shade); rm.opacity = 0.5; rug.position.y = 0.004; rug.rotation.z = toy.yaw;
    toy.root.rotation.y = toy.yaw; toy.tint.color.value.set(spec.clay);
    scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", spec.floor, 0.85), floor, rug, toy.root);
    const c: Card = { spec, toy, scene, camera, key, rug, out: spec.canvas.getContext("2d")!, seen: false, dirty: true, w: 1, h: 1, pitch: new Spring(0.13, 40, 12), turn: new Spring(0, 40, 12), pt: { x: 0, y: 0, inside: false, down: false, id: -1, lx: 0 }, feel: { px: 0, py: 0, near: 0, time: 0, scroll: 0, calm }, awake: 0, coast: 0, share: 1, owed: 0, off: () => {} };
    c.off = listen(c);
    return c;
  };

  function face(c: Card) {
    ndc.set((c.pt.x / c.w) * 2 - 1, -(c.pt.y / c.h) * 2 + 1); ray.setFromCamera(ndc, c.camera);
    const t = c.toy; mid.set(0, t.size.y / 2, 0).applyMatrix4(t.root.matrixWorld);
    nrm.set(0, 0, 1).transformDirection(t.root.matrixWorld).lerp(c.camera.getWorldDirection(dir).negate(), 0.35).normalize();
    plane.setFromNormalAndCoplanarPoint(nrm, mid);
    if (!ray.ray.intersectPlane(plane, hit)) return null;
    const l = t.root.worldToLocal(hit.clone()); l.y -= t.size.y / 2; return l;
  }
  function listen(c: Card) {
    const { area, canvas } = c.spec;
    const place = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); c.pt.x = e.clientX - r.left; c.pt.y = e.clientY - r.top; };
    const control = (e: Event) => (e.target as HTMLElement).closest("a,button,input,label") !== null;
    const move = (e: PointerEvent) => {
      place(e); c.pt.inside = true; wake(c, 900);
      if (c.pt.down && e.pointerId === c.pt.id) { const l = face(c); if (l) { c.toy.drag(l.x, l.y, l.x - c.pt.lx); c.pt.lx = l.x; } }
    };
    const down = (e: PointerEvent) => {
      if (e.button || control(e)) return;
      place(e); const l = face(c); if (!l || Math.abs(l.x) > c.toy.size.x / 2 + 0.3 || Math.abs(l.y) > c.toy.size.y / 2 + 0.3) return;
      c.pt.inside = c.pt.down = true; c.pt.id = e.pointerId; c.pt.lx = l.x; c.toy.press(l.x, l.y); wake(c, 1500);
      if (e.pointerType === "mouse") { area.setPointerCapture(e.pointerId); e.preventDefault(); }
      area.classList.add("is-held");
    };
    const up = (e: PointerEvent) => {
      area.classList.remove("is-held");
      if (c.pt.down && e.pointerId === c.pt.id) { c.pt.down = false; if (e.type === "pointerup") c.toy.release(); else c.toy.release(); wake(c, 1800); }
      if (e.pointerType === "touch") c.pt.inside = false;
    };
    const leave = () => { if (!c.pt.down) { c.pt.inside = false; wake(c, 1500); } };
    area.addEventListener("pointermove", move); area.addEventListener("pointerdown", down); area.addEventListener("pointerup", up); area.addEventListener("pointercancel", up); area.addEventListener("pointerleave", leave);
    return () => { area.removeEventListener("pointermove", move); area.removeEventListener("pointerdown", down); area.removeEventListener("pointerup", up); area.removeEventListener("pointercancel", up); area.removeEventListener("pointerleave", leave); };
  }

  const measure = () => {
    let W = 1, H = 1;
    cards.forEach((c) => {
      c.w = Math.max(1, c.spec.canvas.clientWidth); c.h = Math.max(1, c.spec.canvas.clientHeight);
      const w = Math.round(c.w * ratio), h = Math.round(c.h * ratio);
      if (c.spec.canvas.width !== w || c.spec.canvas.height !== h) { c.spec.canvas.width = w; c.spec.canvas.height = h; }
      W = Math.max(W, w); H = Math.max(H, h); c.dirty = true;
    });
    if (gl.width !== W || gl.height !== H) { renderer.setPixelRatio(1); renderer.setSize(W, H, false); }
    wake(null, 200);
  };

  const update = (c: Card, dt: number) => {
    const s = c.spec, t = c.toy, f = c.feel, live = (c.pt.inside && !calm) || c.pt.down;
    c.pitch.to = 0.12 + (calm ? 0 : scroll * 0.14); c.turn.to = live && !calm ? ((c.pt.x / c.w) * 2 - 1) * 0.05 : 0;
    c.pitch.step(dt); c.turn.step(dt);
    frameIn(c.camera, c.w, c.h, { top: s.top, base: s.base, left: s.left, tall: s.tall, across: s.across, ...(s.narrow && c.w < s.narrow.under ? s.narrow : null), mid: t.size.y / 2, pitch: c.pitch.x, turn: c.turn.x });
    let near = 0;
    if (live) { const l = face(c); if (l) { const d = Math.hypot(Math.max(0, Math.abs(l.x) - t.size.x / 2), Math.max(0, Math.abs(l.y) - t.size.y / 2)); near = clamp(1 - d / 1.2); f.px = clamp(l.x, -3, 3); f.py = clamp(l.y, -2.4, 2.4); } }
    f.near = near; f.time = time; f.scroll = calm ? 0 : scroll;
    t.step(dt, f);
  };
  const settle = (c: Card) => { [c.pitch, c.turn].forEach((q) => q.set(q.to)); c.toy.settle(); };
  const draw = (c: Card, shadows = true) => {
    const w = c.spec.canvas.width, h = c.spec.canvas.height;
    renderer.setViewport(0, 0, w, h); renderer.setScissor(0, 0, w, h); renderer.setScissorTest(true);
    if (shadows) renderer.shadowMap.needsUpdate = true;
    renderer.render(c.scene, c.camera);
    c.out.globalCompositeOperation = "copy"; c.out.drawImage(gl, 0, gl.height - h, w, h, 0, 0, w, h);
  };
  const frame = (now: number) => {
    raf = 0; if (dead) return;
    const gap = Math.min(now - last, 50); last = now; time += gap / 1000;
    let any = false; const beat = turn(now); if (gap > 3) pace = Math.min(pace, gap);
    // Which of the small cards on screen has this turn, and whether shadows are due.
    const small = cards.filter((c, i) => i && c.seen && c.share >= 0.12), round = Math.floor(beat / (pace < 11 ? 4 : 2)), next = small[round % Math.max(1, small.length)];
    for (const [i, c] of cards.entries()) {
      if (!c.seen) continue;
      const coasting = !c.dirty && now < c.coast && now >= c.awake;
      const moving = !coasting && (c.dirty || now < c.awake || c.toy.busy() || c.pitch.busy || c.turn.busy);
      if (!moving && !coasting && (calm || now > Math.max(c.awake, c.coast) + 25000)) continue;
      any = true;
      // Only the scroll is moving it: the stage has the even frames, and on fast screens the big card and the small ones share the odd ones.
      if (coasting && (c.share < 0.12 || beat % 2 === 0 || (pace < 11 ? beat % 4 !== (i ? 3 : 1) || (i > 0 && c !== next) : i > 0 && c !== next))) { c.owed += gap; continue; }
      // A card nobody is touching breathes at thirty pictures a second, if it breathes at all.
      if (!moving && !coasting && (c.share < 0.12 || gap + c.owed < 31 || (c.spec.kind !== "block" && c.spec.kind !== "binder"))) { c.owed = Math.min(c.owed + gap, 50); continue; }
      let t = Math.min(gap + c.owed, 60) / 1000; c.owed = 0;
      if (calm) { update(c, t); settle(c); update(c, 0); } else while (t > 0) { const s = Math.min(t, 1 / 100); update(c, s); t -= s; }
      draw(c, !coasting || round % 3 === 0); c.dirty = false;
    }
    if (any) raf = requestAnimationFrame(frame);
  };
  const onScroll = () => {
    const r = specs[0].area.getBoundingClientRect(); scroll = clamp((innerHeight * 0.5 - (r.top + r.height / 2)) / innerHeight, -1, 1);
    const until = performance.now() + 700; cards.forEach((c) => (c.coast = until)); wake(null, 0);
  };
  const io = new IntersectionObserver((es) => { es.forEach((e) => { const c = cards.find((k) => k.spec.canvas === e.target); if (c) { if (!c.seen && e.isIntersecting) c.dirty = true; c.seen = e.isIntersecting; c.share = e.intersectionRatio; } }); wake(null, 0); }, { rootMargin: "30px", threshold: [0, 0.12, 0.3] });
  const ro = new ResizeObserver(measure);
  const free = () => {
    dead = true; if (raf) cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); window.removeEventListener("scroll", onScroll);
    cards.forEach((c) => { c.off(); freeAll(c.scene); c.key.dispose(); }); trash.forEach(drop); dropHush(); env.dispose(); letGo(renderer);
  };

  for (const t of trash) { await breath(); if (ev.over()) { free(); return null; } renderer.initTexture(t); }
  for (const spec of specs) { await breath(); if (ev.over()) { free(); return null; } cards.push(make(spec)); }
  await breath(); if (ev.over()) { free(); return null; }
  measure();
  for (const c of cards) { for (let i = 0; i < 3; i++) { update(c, i ? 0 : 0.001); settle(c); } update(c, 0); }
  await allCompiled(renderer, cards);
  for (const c of cards) {
    await breath(); if (ev.over()) { free(); return null; }
    draw(c); c.dirty = false; await drawn(renderer.getContext()); if (ev.over()) { free(); return null; }
    c.spec.canvas.dataset.drawn = "";
  }
  started = true;
  cards.forEach((c) => { io.observe(c.spec.canvas); ro.observe(c.spec.canvas); }); window.addEventListener("scroll", onScroll, { passive: true }); onScroll(); ev.onReady();

  return {
    act(kind) { const c = cards.find((k) => k.spec.kind === kind); if (!c) return false; wake(c, 2500); return c.toy.act(); },
    thick(r, kick) { big?.thick(r, kick); wake(cards.find((k) => k.spec.kind === "block") ?? null, kick ? 2000 : 0); },
    repaint(image) {
      // Same size, same place on the graphics card: only the picture itself is sent again.
      (large.image as ImageBitmap).close(); large.image = image; large.needsUpdate = true;
      const c = cards.find((k) => k.spec.kind === "block"); if (c) { c.dirty = true; wake(c, 300); }
    },
    free,
  };
}
