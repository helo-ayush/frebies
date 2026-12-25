/** One hidden renderer that draws every object standing in the text into its own small canvas, and only while something moves. */
import * as THREE from "three";
import { clamp, contact, dropHush, freeAll, sharedStudio, turn } from "@/components/clay/kit";
import { makeMini, type Look, type Mini, type MiniKind } from "./minis";
import { compiled, letGo, seated } from "../../objects/kept";

export interface Slot { kind: MiniKind; el: HTMLElement; canvas: HTMLCanvasElement }
export interface InlineHandle { /** 0 is the grey of unread words, 1 is full colour. */ colour(index: number, t: number): void; free(): void }

/** How the canvas sits round the letters, in em: see .wd-obj canvas. One metre of clay is this many em. */
const TALL = 2.3, UNDER = 0.42, METRE = 1;

export function createInline(slots: Slot[], area: HTMLElement, calm: boolean, onReady: () => void): InlineHandle {
  const gl = document.createElement("canvas");
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas: gl, antialias: true, alpha: true, powerPreference: "high-performance" }));
  renderer.setClearColor(0, 0); renderer.toneMapping = THREE.NeutralToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false; renderer.setPixelRatio(1);
  const env = sharedStudio(renderer), ratio = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2);
  let dead = false, started = false, raf = 0, last = 0, awake = 0, seen = false, rush = 0, lastY = window.scrollY, em = 40, pageTop = 0, client: [number, number] | null = null;

  const build = (slot: Slot) => {
    const mini: Mini = makeMini(slot.kind), scene = new THREE.Scene(); scene.environment = env.texture; scene.environmentIntensity = 0.55;
    const camera = new THREE.PerspectiveCamera(21, 1, 1, 30), key = new THREE.DirectionalLight("#fff3e2", 2.35);
    key.position.set(-2.6, 3.9, 5); key.target.position.set(0, 0.5, 0); key.castShadow = true; key.shadow.mapSize.set(512, 512);
    Object.assign(key.shadow.camera, { left: -1.3, right: 1.3, top: 1.2, bottom: -1.2, near: 1, far: 12 }); key.shadow.bias = -0.0008; key.shadow.normalBias = 0.018; key.shadow.radius = 2;
    const rug = contact(mini.w * 1.5, 0.75), rm = rug.material as THREE.MeshBasicMaterial; rm.color.set("#6d6052"); rm.opacity = 0.4; rug.position.set(0.05, 0.002, 0);
    mini.tint.color.value.set("#cdc8c1"); mini.tint.mix.value = calm ? 0 : 1;
    scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", "#f4f3f1", 0.85), rug, mini.root);
    return { slot, mini, scene, camera, key, rug, out: slot.canvas.getContext("2d")!, w: 1, h: 1, x: 0, y: 0, t: calm ? 1 : 0, shown: calm ? 1 : 0, over: false, lx: 0, dirty: true, look: { px: 0, py: 0, near: 0, rush: 0 } as Look };
  };
  type Item = ReturnType<typeof build>;
  const items: Item[] = [];

  const wake = (ms: number) => { awake = Math.max(awake, performance.now() + ms); if (!raf && started && seen && !dead) { last = performance.now(); raf = requestAnimationFrame(frame); } };

  const measure = () => {
    const box = area.getBoundingClientRect(); let W = 1, H = 1; pageTop = box.top + window.scrollY; em = parseFloat(getComputedStyle(slots[0].el).fontSize) || 40;
    for (const it of items) {
      const c = it.slot.canvas, r = it.slot.el.getBoundingClientRect();
      // Where the middle of the object is, measured from the text block.
      it.x = r.left + r.width / 2 - box.left; it.y = r.bottom - box.top - 0.5 * METRE * em;
      it.w = Math.max(1, Math.round(c.clientWidth * ratio)); it.h = Math.max(1, Math.round(c.clientHeight * ratio));
      if (c.width !== it.w || c.height !== it.h) { c.width = it.w; c.height = it.h; }
      const tall = TALL / METRE, dist = tall / 2 / Math.tan((it.camera.fov * Math.PI) / 360), mid = (TALL / 2 - UNDER) / METRE, pitch = 0.13;
      it.camera.aspect = it.w / it.h; it.camera.position.set(0, mid + Math.sin(pitch) * dist, Math.cos(pitch) * dist); it.camera.lookAt(0, mid, 0); it.camera.updateProjectionMatrix(); it.dirty = true;
      W = Math.max(W, it.w); H = Math.max(H, it.h);
    }
    if (gl.width !== W || gl.height !== H) renderer.setSize(W, H, false);
    wake(100);
  };

  /** Each object looks at the cursor from about three letters away, and is pushed over when the cursor runs through it. */
  const point = () => {
    const box = client ? area.getBoundingClientRect() : null, metre = METRE * em;
    for (const it of items) {
      if (!box || !client || calm) { it.look.near = 0; it.over = false; continue; }
      const px = (client[0] - box.left - it.x) / metre, py = -(client[1] - box.top - it.y) / metre;
      const far = Math.hypot(Math.max(0, Math.abs(px) - it.mini.w / 2), Math.max(0, Math.abs(py) - it.mini.h / 2));
      it.look.near = clamp(1 - far / 2.2); it.look.px = clamp(px, -3, 3); it.look.py = clamp(py, -2, 2);
      const over = far < 0.02; if (over && !it.over) it.mini.shove(clamp((px - it.lx) * -1.6, -1.6, 1.6)); it.over = over; it.lx = px;
    }
  };
  const move = (e: PointerEvent) => { client = [e.clientX, e.clientY]; point(); wake(500); };
  const leave = () => { client = null; point(); wake(500); };
  const press = (e: PointerEvent) => {
    if (e.button) return;
    client = [e.clientX, e.clientY]; const box = area.getBoundingClientRect(), metre = METRE * em;
    const hit = items.find((it) => Math.abs(client![0] - box.left - it.x) < it.mini.w * 0.5 * metre + 8 && Math.abs(client![1] - box.top - it.y) < it.mini.h * 0.5 * metre + 8);
    if (hit) { hit.mini.poke(1); if (e.pointerType === "mouse") e.preventDefault(); }
    if (e.pointerType === "touch") client = null; else point();
    wake(900);
  };
  area.addEventListener("pointermove", move); area.addEventListener("pointerleave", leave); area.addEventListener("pointerdown", press);

  const draw = (it: Item) => {
    renderer.setViewport(0, 0, it.w, it.h); renderer.setScissor(0, 0, it.w, it.h); renderer.setScissorTest(true);
    renderer.shadowMap.needsUpdate = true; renderer.render(it.scene, it.camera);
    it.out.globalCompositeOperation = "copy"; it.out.drawImage(gl, 0, gl.height - it.h, it.w, it.h, 0, 0, it.w, it.h); it.dirty = false;
  };
  const step = (it: Item, dt: number) => {
    it.look.rush = calm ? 0 : rush; it.shown += (it.t - it.shown) * (1 - Math.exp(-dt * 12)); it.mini.tint.mix.value = clamp(1 - it.shown); it.mini.step(dt, it.look);
  };
  const frame = (now: number) => {
    raf = 0; if (dead || !seen) return;
    const gap = Math.min(now - last, 50); last = now; const beat = turn(now);
    rush *= Math.exp(-gap / 140); if (Math.abs(rush) < 0.004) rush = 0;
    let any = now < awake || rush !== 0;
    const line = pageTop - window.scrollY;
    items.forEach((it, i) => {
      // Out of the window: it waits as it is, and draws when its line comes in.
      if (line + it.y < -1.5 * em || line + it.y > innerHeight + 1.5 * em) { it.dirty = true; return; }
      const moving = it.dirty || it.mini.busy() || Math.abs(it.t - it.shown) > 0.004 || (now < awake && it.look.near > 0) || rush !== 0;
      if (!moving) return; any = true;
      let t = gap / 1000; while (t > 0) { const s = Math.min(t, 0.01); step(it, s); t -= s; }
      if (calm) { it.mini.settle(); step(it, 0); }
      // The page scrolls first: half of them draw on this frame and half on the next.
      if (rush === 0 || (beat + i) % 2 === 0) draw(it);
    });
    if (any) raf = requestAnimationFrame(frame);
  };
  const onScroll = () => { const y = window.scrollY; rush = calm ? 0 : clamp(rush + (y - lastY) / 320, -1, 1); lastY = y; if (client) point(); wake(120); };

  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; if (seen) { lastY = window.scrollY; pageTop = area.getBoundingClientRect().top + lastY; items.forEach((it) => (it.dirty = true)); wake(100); } }, { rootMargin: "60px" });
  const ro = new ResizeObserver(measure);
  // One object at a time, in moments when the page has nothing else to do. Their pictures stand in until then.
  const idle = () => new Promise<void>((go) => { if ("requestIdleCallback" in window) window.requestIdleCallback(() => go(), { timeout: 500 }); else setTimeout(go, 30); });
  let ready: Promise<unknown> | null = null;
  void (async () => {
    for (const slot of slots) { await idle(); if (dead) return; const it = build(slot); items.push(it); step(it, 0.001); it.mini.settle(); step(it, 0); }
    measure();
    for (const it of items) { ready = compiled(renderer, it.scene, it.camera); await ready; ready = null; if (dead) return; draw(it); await idle(); if (dead) return; }
    started = true; io.observe(area); ro.observe(area); window.addEventListener("scroll", onScroll, { passive: true }); onReady();
  })();

  return {
    colour(i, t) {
      const it = items[i]; if (!it || it.t === t) return;
      if (it.t < 0.5 && t >= 0.5) it.mini.poke(0.6);
      it.t = t; wake(200);
    },
    free() {
      dead = true; if (raf) cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); window.removeEventListener("scroll", onScroll);
      area.removeEventListener("pointermove", move); area.removeEventListener("pointerleave", leave); area.removeEventListener("pointerdown", press);
      // The materials may still be on their way to the graphics chip; pulling them away then would throw.
      const drop = () => { items.forEach((it) => { freeAll(it.scene); it.key.dispose(); }); dropHush(); env.dispose(); letGo(renderer); };
      if (ready) void ready.then(drop, drop); else drop();
    },
  };
}
