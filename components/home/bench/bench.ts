import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { Form, formPictures, Note, notePicture } from "./everyday";
import { DAY, DAYFIELD, FULL } from "./glsl";
import { breath, compiled, drawn, letGo, seated } from "../objects/kept";
import { Spring, TAU, clamp, ease, mix, pictureTexture, shiftLens, turned } from "./kit";
import { CREAM, FULL_RECT, GREEN, PX, Set } from "./set";

/* One canvas behind all five cards. Each card is its own small set, drawn only in its own rectangle. */
const EYE = 12;
export type Card = "fit" | "convert" | "sign" | "pdf" | "note";
/** A picture of our own for the cards that show one. */
export interface Art { fit: ImageBitmap; pdf: ImageBitmap }

const v = new THREE.Vector3(), q = new THREE.Quaternion(), q2 = new THREE.Quaternion(), e = new THREE.Euler(), Z = new THREE.Vector3(0, 0, 1), Y = new THREE.Vector3(0, 1, 0);

const LIMITS = [20, 50, 100];
const HOMES = [0.86, 1.50, 2.34];
const SCALE = [0.54, 0.71, 0.92];

/** A plank on a ball: the picture on one end, the limit on the other. It levels out when the file fits. */
class Balance extends Set {
  tilt = new Spring(0.2, 34, 3.6);
  lift = new Spring(0, 70, 7);
  thick = new Spring(0.7, 150, 14);
  bytes = 193000; first = 193000; limit = -1;
  img = 1.5;
  hops = LIMITS.map(() => new Spring(0, 30, 9.5));
  size = 1;
  footTop = 400;
  private print: ReturnType<Balance["sheets"]>;
  private plank: THREE.Mesh; private ball: THREE.Mesh; private weights: THREE.Mesh[];
  private day: THREE.ShaderMaterial;
  private small = new THREE.WebGLRenderTarget(96, 80, { depthBuffer: false });
  back = new THREE.Scene();
  constructor(tex: THREE.Texture, font: string, renderer: THREE.WebGLRenderer) {
    super(new THREE.Vector3(0.26, 0.10, 0.05));
    const quad = new THREE.PlaneGeometry(2, 2);
    this.day = new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: DAY, depthTest: false, depthWrite: false, uniforms: { uField: { value: this.small.texture }, uTime: { value: 0 }, uSize: { value: new THREE.Vector2(6, 5) }, uPointer: { value: new THREE.Vector2(-9, -9) }, uDpr: { value: Math.min(typeof window === "undefined" ? 1 : window.devicePixelRatio || 1, 1.5) }, uGround: { value: 2 } } });
    const sky = new THREE.Mesh(quad, this.day); sky.frustumCulled = false; sky.renderOrder = -5; this.scene.add(sky);
    const field = new THREE.ShaderMaterial({ vertexShader: FULL, fragmentShader: DAYFIELD, depthTest: false, depthWrite: false, uniforms: this.day.uniforms }); const low = new THREE.Mesh(quad, field); low.frustumCulled = false; this.back.add(low); this.junk.push(quad, this.day, field, this.small);
    this.print = this.sheets(1, tex, tex, tex, 0, 0.04);
    this.plank = this.solid(new RoundedBoxGeometry(5.7, 0.19, 1.05, 5, 0.09), CREAM, 0.9);
    this.ball = this.solid(new THREE.SphereGeometry(0.5, 48, 32), GREEN, 1.1);
    const body: [number, number][] = [[0, 0], [0.42, 0], [0.50, 0.03], [0.53, 0.10], [0.53, 0.52], [0.50, 0.62], [0.40, 0.69], [0.22, 0.73], [0.14, 0.79], [0.15, 0.85], [0.21, 0.91], [0.23, 0.99], [0.19, 1.07], [0.09, 1.11], [0, 1.115]];
    this.weights = LIMITS.map((n) => {
      const c = document.createElement("canvas"); c.width = 256; c.height = 160; const d = c.getContext("2d")!; d.fillStyle = "#000"; d.fillRect(0, 0, 256, 160); d.fillStyle = "#fff"; d.textAlign = "center"; d.font = `400 104px ${font}`; d.letterSpacing = "-4px"; d.fillText(String(n), 126, 92); d.font = `500 42px ${font}`; d.letterSpacing = "0px"; d.fillText("KB", 128, 142);
      const map = pictureTexture(renderer, c); this.junk.push(map);
      return this.solid(turned(body), GREEN, 1.1, { map, box: new THREE.Vector4(0, 0.315, 0.40, 0.25) });
    });
  }
  picture(tex: THREE.Texture, ratio: number) { this.print.u.uBefore.value = tex; this.print.u.uAfter.value = tex; this.img = ratio; }
  put(limit: number) { this.limit = limit; this.hops.forEach((h, i) => { h.t = i === limit ? 1 : 0; }); }
  resize() { this.wide.value = 99; this.size = clamp(this.w / 6.5, 0.52, 1.04); this.floor = this.h / 2 - this.footTop / PX + 0.32; this.day.uniforms.uSize.value.set(this.w, this.h); this.day.uniforms.uGround.value = this.floor + this.h / 2; }
  step(dt: number) {
    const has = this.limit >= 0 && this.hops[this.limit].x > 0.86; const r = has ? Math.log2(this.bytes / (LIMITS[this.limit] * 1000)) : 9;
    const lean = this.near.x * clamp(this.px.x / 2.6, -1, 1) * -0.035;
    this.tilt.t = (r > 0 ? Math.min(0.19, 0.05 + r * 0.12) : Math.max(-0.05, r * 0.1)) + lean;
    const before = this.tilt.v; this.tilt.step(dt); if (this.tilt.v < before - 0.02) this.lift.v += (before - this.tilt.v) * 1.1;
    this.lift.t = 0; this.lift.step(dt); if (this.lift.x < 0) { this.lift.x = 0; this.lift.v *= -0.25; }
    const w = this.bytes / this.first; this.thick.t = 0.70 * Math.max(0.07, Math.pow(Math.min(1.4, w), 0.86)); this.thick.step(dt);
    this.hops.forEach((h, i) => { const was = h.x; h.step(dt); if (was < 0.92 && h.x >= 0.92 && h.t === 1) this.tilt.v -= 0.75 * SCALE[i]; });
  }
  get busy() { return super.busy || this.tilt.busy || this.lift.busy || this.thick.busy || this.hops.some((h) => h.busy); }
  bake(r: THREE.WebGLRenderer) { r.setRenderTarget(this.small); r.render(this.back, this.camera); r.setRenderTarget(null); }
  weightAt(x: number, y: number) {
    return this.weights.findIndex((m, i) => { const s = m.scale.x, p = v.copy(m.position); p.y += 0.5 * s; const eye = this.camera.position, k = EYE / (EYE - p.z); const px = eye.x + (p.x - eye.x) * k, py = eye.y + (p.y - eye.y) * k; return i !== this.limit && Math.abs(px - x) < 0.60 * s && Math.abs(py - y) < 0.64 * s; });
  }
  kick(x: number) { this.tilt.v += x < 0 ? 0.9 : -0.9; }
  pose(time: number) {
    const S = this.size, k = clamp(this.enter.x, 0, 1.2), F = this.floor, tilt = this.tilt.x, z = -0.35;
    this.ground.position.y = F; this.day.uniforms.uTime.value = time; this.day.uniforms.uPointer.value.set(this.px.x + this.w / 2, this.py.x + this.h / 2);
    const R = 0.5 * S; this.ball.position.set(0, F + R, z); this.ball.scale.setScalar(S); this.ball.rotation.z = tilt * 2;
    const drop = (1 - Math.min(1, k)) * 0.5; const base = v.set(-tilt * R * 1.2, F + R * 2 + drop, z).clone(); q.setFromAxisAngle(Z, tilt);
    const on = (x: number, y: number) => v.set(x, y, 0).applyQuaternion(q).add(base);
    this.plank.position.copy(on(0, 0.085 * S)); this.plank.quaternion.copy(q); this.plank.scale.setScalar(S);
    const maxW = 2.16 * S, maxH = 1.44 * S; const w = Math.min(maxW, maxH * this.img), h = w / this.img; const x = -1.62 * S;
    const yaw = 0.42 + this.near.x * clamp(this.px.x / 6, -0.5, 0.5) * 0.3 + (1 - Math.min(1, k)) * 0.8; const p = on(x, 0.17 * S + h / 2 + this.lift.x + (1 - Math.min(1, k)) * 2.4).clone();
    q2.setFromAxisAngle(Y, yaw).premultiply(q); this.print.s.put(0, p, q2, w, h, this.thick.x * S, FULL_RECT); this.print.s.flush();
    this.hops.forEach((hop, i) => {
      const t = clamp(hop.x, 0, 1), m = this.weights[i], s = S * SCALE[i]; const top = on(2.0 * S, 0.17 * S).clone(); const home = v.set(HOMES[i] * S, F, 0.95 * S);
      const x2 = mix(home.x, top.x, t), y2 = mix(home.y, top.y, ease(0, 1, t)) + Math.sin(t * Math.PI) * 0.9 * S, z2 = mix(home.z, top.z, t);
      m.position.set(x2, y2, z2); m.quaternion.setFromAxisAngle(Z, tilt * t + Math.sin(t * Math.PI) * -0.25); m.scale.setScalar(s);
      this.shade(3 + i, x2, z2, 0.34 * s, 0.34 * s, 0, Math.max(0, y2 - F) * 0.5, 0.62 * (1 - ease(0.0, 1.6, y2 - F)));
    });
    const under = (this.plank.position.y - F) * 0.3; this.shade(0, 0, z, 0.16 * S, 0.16 * S, 0, 0, 0.62); this.shade(1, 0.1, z, 2.7 * S, 0.34 * S, 0, under, 0.40);
    this.shade(2, -2.3 * S, z, 0.5 * S, 0.34 * S, 0, 0.15, 0.36 * ease(0.02, 0.2, tilt));
    [this.plank, this.ball, ...this.weights].forEach((m) => { (m.material as THREE.ShaderMaterial).uniforms.uFloor2.value = F; });
    shiftLens(this.camera, this.w, this.h, this.near.x * this.px.x * 0.12, F + 1.9 + this.near.x * this.py.x * 0.12, EYE);
  }
}

/** Three sleeves of paper, each as thick as that format of the same picture really is. */
class Formats extends Set {
  /** Below zero: this browser cannot make that format, and its sleeve is left out. */
  bytes = [0, 0, 0];
  up = [0, 1, 2].map(() => new Spring(0, 120, 11)); fat = [0, 1, 2].map(() => new Spring(0.04, 80, 13));
  private s: ReturnType<Formats["sheets"]>;
  constructor(atlas: THREE.Texture) { super(); this.s = this.sheets(3, atlas, atlas, atlas, 0, 0.03); }
  step(dt: number) {
    const most = Math.max(...this.bytes, 1); const at = this.near.x > 0.3 ? this.px.x : 9;
    const nearest = [-0.62, 0.08, 0.62].reduce((best, x, i, all) => (Math.abs(x - at) < Math.abs(all[best] - at) ? i : best), 0);
    this.up.forEach((s, i) => { s.t = at < 5 && i === nearest ? 1 : 0; s.step(dt); }); this.fat.forEach((s, i) => { s.t = Math.max(0.035, (this.bytes[i] / most) * 0.70); s.step(dt); });
  }
  get busy() { return super.busy || [...this.up, ...this.fat].some((s) => s.busy); }
  pose() {
    const k = Math.min(1.15, this.enter.x), F = this.floor; this.ground.position.y = F; const lean = this.near.x * clamp(this.px.x, -1.2, 1.2); const yaw = 0.62 + lean * 0.14;
    const n = v.set(Math.sin(yaw), 0, Math.cos(yaw)).clone(); let along = -1.0; const side = 0.92;
    if (this.bytes[2] < 0) along += 0.3;
    [0, 1, 2].forEach((i) => {
      if (this.bytes[i] < 0) { v.set(0, F - 40, 0); this.s.s.put(i, v, q, 0.001, 0.001, 0.001, { x0: i / 3, y0: 0, x1: (i + 1) / 3, y1: 1 }); this.shade(i, 0, 0, 0.001, 0.001, 0, 1, 0); return; }
      const f = this.fat[i].x; along += f / 2; const lift = this.up[i].x * 0.13 + (1 - Math.min(1, k)) * (0.5 + i * 0.35); q.setFromEuler(e.set(-this.up[i].x * 0.05, yaw, 0, "YXZ"));
      const x = n.x * along + (i - 1) * 0.27 + 0.06, z = n.z * along - 0.3;
      v.set(x, F + side / 2 + lift, z); this.s.s.put(i, v, q, side, side, f, { x0: i / 3, y0: 0, x1: (i + 1) / 3, y1: 1 }); this.shade(i, x, z, side / 2, f / 2, yaw, lift, 0.5 * Math.min(1, k)); along += f / 2 + 0.26 + this.near.x * 0.05;
    });
    this.s.s.flush(); shiftLens(this.camera, this.w, this.h, lean * 0.25, F + 1.55 + this.near.x * this.py.x * 0.2, 9);
  }
}

/** Pages held at the foot, opened like a hand of cards. */
class Pages extends Set {
  open = [0, 1, 2, 3].map(() => new Spring(0, 70, 9.5));
  private s: ReturnType<Pages["sheets"]>;
  constructor(atlas: THREE.Texture) { super(); this.s = this.sheets(4, atlas, atlas, atlas, 0, 0.02); }
  step(dt: number) { const n = this.near.x, at = clamp(this.px.x / 1.2, -1, 1); const wide = 0.16 + n * 0.10; this.open.forEach((s, i) => { s.t = (1.5 - i) * wide - n * at * 0.10; s.k = 70 - i * 9; s.step(dt); }); }
  get busy() { return super.busy || this.open.some((s) => s.busy); }
  pose() {
    const k = Math.min(1.1, this.enter.x), F = this.floor; this.ground.position.y = F; const W = 0.94, H = 1.30; const lean = this.near.x * clamp(this.px.x, -1.2, 1.2); const yaw = 0.24 + lean * 0.12;
    [3, 2, 1, 0].forEach((i, order) => {
      const a = this.open[i].x * Math.min(1, k); q.setFromEuler(e.set(-0.05, yaw, a, "YXZ")); v.set(0, H / 2 + 0.20, (3 - i) * 0.0 + (3 - order) * 0).applyQuaternion(q); const z = i * 0.085 - 0.25;
      v.x += Math.sin(yaw) * z; v.z += Math.cos(yaw) * z; v.y += F - 0.14 + (1 - Math.min(1, k)) * 0.5; this.s.s.put(i, v, q, W, H, 0.05, { x0: i / 4, y0: 0, x1: (i + 1) / 4, y1: 1 });
    });
    this.s.s.flush(); this.shade(0, 0, -0.12, 0.40, 0.20, yaw, 0.04, 0.5 * Math.min(1, k)); shiftLens(this.camera, this.w, this.h, lean * 0.2, F + 1.5, 9);
  }
}

export class Bench {
  private renderer: THREE.WebGLRenderer;
  private sets = {} as Record<Card, Set>;
  private fit!: Balance; private formats!: Formats;
  private trash: { dispose(): void }[] = [];
  private own: THREE.Texture | null = null;
  private raf = 0; private last = 0; private tick = 0; private time = 20; private until = 0; private seen = false; private share = 0; private gone = false; private H = 1;
  private look?: IntersectionObserver; private size?: ResizeObserver; private font: string;
  private onMove = (ev: PointerEvent) => this.point(ev);
  private onScroll = () => { if (this.seen) { this.place(); this.wake(); } };

  constructor(private grid: HTMLElement, host: HTMLElement, private els: Record<Card, HTMLElement>, private calm: boolean) {
    this.font = getComputedStyle(host).getPropertyValue("--font-host") || "sans-serif";
    const r = this.renderer = seated(() => new THREE.WebGLRenderer({ antialias: true, alpha: true, premultipliedAlpha: true })); r.autoClear = false; r.debug.checkShaderErrors = false; r.outputColorSpace = THREE.LinearSRGBColorSpace; r.setClearColor(0, 0); host.appendChild(r.domElement);
  }

  /** Built one small piece at a time, with a breath between them, so a visitor who is already scrolling never feels it. */
  async build(art: Art, again: boolean) {
    const r = this.renderer, font = this.font, images = Object.values(art) as ImageBitmap[]; const quit = () => { images.forEach((x) => x.close()); return false; };
    this.trash.push({ dispose: () => images.forEach((x) => x.close()) });
    await breath(); if (this.gone) return quit();
    const fit = pictureTexture(r, art.fit); this.trash.push(fit); await breath(); if (this.gone) return quit();
    const labels = pictureTexture(r, sleeves(font)); this.trash.push(labels); await breath(); if (this.gone) return quit();
    const pages = pictureTexture(r, leaves(art.pdf, font)); this.trash.push(pages); await breath(); if (this.gone) return quit();
    const [signed, blank] = formPictures(font).map((c) => pictureTexture(r, c)); this.trash.push(signed, blank); await breath(); if (this.gone) return quit();
    const said = notePicture(font), sayings = pictureTexture(r, said.canvas); this.trash.push(sayings); await breath(); if (this.gone) return quit();
    const add: [Card, () => Set][] = [["fit", () => { this.fit = new Balance(fit, font, r); this.fit.img = art.fit.width / art.fit.height; return this.fit; }], ["convert", () => (this.formats = new Formats(labels))], ["sign", () => new Form(signed, blank, labels)], ["pdf", () => new Pages(pages)], ["note", () => new Note(sayings, said.words)]];
    for (const [name, make] of add) {
      const s = make(); this.sets[name] = s; if (this.calm || again) s.enter.set(1);
      await (this.linking = compiled(r, s.scene, s.camera)); if (s === this.fit && !this.gone) await (this.linking = compiled(r, this.fit.back, s.camera));
      await breath(); if (this.gone) return quit();
      if (s === this.fit) { this.fit.bake(r); await drawn(r.getContext()); if (this.gone) return quit(); } s.pose(this.time); r.setScissorTest(true); r.setScissor(0, 0, 1, 1); r.render(s.scene, s.camera); await drawn(r.getContext()); if (this.gone) return quit();
    }
    return true;
  }
  /** Starts the drawing. A bench that comes back is already at rest, just as it was left. */
  open(again: boolean) {
    if (this.gone) return;
    this.layout();
    if (again) for (const s of Object.values(this.sets)) for (let i = 0; i < 260; i++) { s.base(0.012); s.step(0.012, this.time); }
    this.size = new ResizeObserver(() => this.layout()); this.size.observe(this.grid);
    this.look = new IntersectionObserver(([x]) => { this.seen = x.isIntersecting; this.share = x.intersectionRatio; if (this.seen) { this.place(); this.wake(); } }, { rootMargin: "80px", threshold: [0, 0.2, 0.45, 0.7] }); this.look.observe(this.grid);
    window.addEventListener("pointermove", this.onMove, { passive: true }); window.addEventListener("scroll", this.onScroll, { passive: true });
  }

  picture(view: ImageBitmap, first: number) { const t = pictureTexture(this.renderer, view); this.fit.picture(t, view.width / view.height); this.fit.first = first; this.freeOwn(); this.own = t; this.wake(); }
  private freeOwn() { if (this.own) { const im = this.own.image as ImageBitmap; this.own.dispose(); im.close?.(); this.own = null; } }
  /** What the file weighed as it came: the print's full thickness. */
  first(n: number) { if (this.fit) this.fit.first = n; }
  bytes(n: number) { if (!this.fit) return; this.fit.bytes = n; this.wake(); }
  weight(i: number) { if (!this.fit) return; this.fit.put(i); this.wake(); }
  sizes(list: number[]) { if (!this.formats) return; this.formats.bytes = list; this.wake(); }
  /** A press on the balance: on a weight it says which one, anywhere else it rocks the plank. */
  press(clientX: number, clientY: number) {
    if (!this.fit) return -1;
    const r = this.els.fit.getBoundingClientRect(), x = (clientX - r.left - r.width / 2) / PX, y = (r.height / 2 - (clientY - r.top)) / PX;
    const hit = this.fit.weightAt(x, y); if (hit < 0) this.fit.kick(x); this.wake(); return hit;
  }

  private layout() {
    const g = this.grid.getBoundingClientRect(); const dpr = Math.min(window.devicePixelRatio || 1, 1.5); this.H = g.height; this.renderer.setPixelRatio(dpr); this.renderer.setSize(g.width, g.height, false);
    for (const [name, s] of Object.entries(this.sets) as [Card, Set][]) { const r = this.els[name].getBoundingClientRect(); s.unit = s === this.fit ? PX : PX * Math.min(1, r.width / 239); s.w = r.width / s.unit; s.h = r.height / s.unit; s.left = r.left - g.left; s.top = r.top - g.top; if (s === this.fit) this.fit.footTop = (this.els.fit.parentElement!.querySelector(".ldc-fit-foot") as HTMLElement).offsetTop; s.resize(); }
    this.place(); this.wake();
  }
  /** Which cards are on screen: a card comes to life when a third of it can be seen. */
  private place() { for (const [name, s] of Object.entries(this.sets) as [Card, Set][]) { const r = this.els[name].getBoundingClientRect(); s.on = r.bottom > -20 && r.top < innerHeight + 20; if (r.top < innerHeight - r.height * 0.3 && r.bottom > 0) s.enter.t = 1; } }
  private point(ev: PointerEvent) {
    if (!this.seen || ev.pointerType === "touch") return;
    for (const [name, s] of Object.entries(this.sets) as [Card, Set][]) { const card = this.els[name].closest(".ld-card")!.getBoundingClientRect(), r = this.els[name].getBoundingClientRect(); const inside = ev.clientX > card.left && ev.clientX < card.right && ev.clientY > card.top && ev.clientY < card.bottom; if (inside) { s.px.t = (ev.clientX - r.left - r.width / 2) / s.unit; s.py.t = (r.height / 2 - (ev.clientY - r.top)) / s.unit; if (s.near.x < 0.02) { s.px.x = s.px.t; s.py.x = s.py.t; } } if (s.near.t !== Number(inside) || inside) this.wake(); s.near.t = inside ? 1 : 0; }
  }
  private wake() { this.until = performance.now() + 700; if (!this.raf && !this.gone && this.seen) { this.last = performance.now(); this.raf = requestAnimationFrame(this.frame); } }
  private frame = (now: number) => {
    this.raf = 0; if (this.gone || !this.seen || document.hidden) return; const live = Object.values(this.sets).filter((s) => s.on); const quiet = now > this.until && !live.some((s) => s.busy);
    if (!(quiet && (this.calm || now > this.until + 25000))) this.raf = requestAnimationFrame(this.frame); this.tick++; if (quiet ? this.tick % 3 : this.share < 0.45 && this.tick % 2) return;
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now; const n = this.calm ? 40 : Math.max(1, Math.ceil(dt / 0.009)); const one = this.calm ? 0.012 : dt / n; if (!this.calm) this.time += dt;
    const r = this.renderer; if (this.fit.on && (this.tick % 3 === 0 || this.tick < 5)) this.fit.bake(r); r.setScissorTest(false); r.clear();
    r.setScissorTest(true);
    for (const s of live) { for (let i = 0; i < n; i++) { s.base(one); s.step(one, this.time); } s.pose(this.time); const w = s.w * s.unit, h = s.h * s.unit, y = this.H - s.top - h; r.setViewport(s.left, y, w, h); r.setScissor(s.left, y, w, h); r.render(s.scene, s.camera); }
  };
  /** The shaders being made right now, if any. */
  private linking: Promise<void> = Promise.resolve();
  dispose() {
    this.gone = true; cancelAnimationFrame(this.raf); this.size?.disconnect(); this.look?.disconnect(); window.removeEventListener("pointermove", this.onMove); window.removeEventListener("scroll", this.onScroll);
    this.renderer.domElement.remove();
    void this.linking.then(() => { Object.values(this.sets).forEach((s) => s.dispose()); this.trash.forEach((x) => x.dispose()); this.freeOwn(); letGo(this.renderer); });
  }
}

function sleeves(font: string) {
  const c = document.createElement("canvas"); c.width = 1536; c.height = 512; const d = c.getContext("2d")!;
  [["PNG", "#123c2e", "#fbe8c9", "#f2552c"], ["JPG", "#1a1614", "#fbe8c9", "#f2552c"], ["WebP", "#fbeed6", "#dd4119", "#123c2e"]].forEach(([name, bg, ink, dot], i) => {
    d.save(); d.translate(i * 512, 0); d.fillStyle = bg; d.fillRect(0, 0, 512, 512); d.fillStyle = dot; d.beginPath(); d.arc(430, 432, 34, 0, TAU); d.fill(); d.fillStyle = ink; d.font = `400 ${name === "WebP" ? 112 : 122}px ${font}`; d.letterSpacing = "-5px"; d.fillText(name, 30, 124); d.restore();
  });
  return c;
}
/** Four receipts, each photographed onto its own page. */
function leaves(picture: ImageBitmap, font: string) {
  const c = document.createElement("canvas"); c.width = 2048; c.height = 710; const d = c.getContext("2d")!; const w = picture.width, h = picture.height; d.imageSmoothingQuality = "high";
  [0.125, 0.373, 0.63, 0.872].forEach((mid, i) => {
    d.save(); d.translate(i * 512, 0); d.fillStyle = "#fbf2e2"; d.fillRect(0, 0, 512, 710); const pw = 0.25 * w, ph = Math.min(h * 0.94, (pw * 540) / 424); d.drawImage(picture, Math.max(0, mid * w - pw / 2), 0.07 * h, pw, ph, 44, 44, 424, 540);
    d.fillStyle = "#d9c9ad"; [614, 648].forEach((yy, j) => { d.beginPath(); d.roundRect(44, yy, [424, 240][j], 13, 6); d.fill(); });
    if (i === 3) { d.fillStyle = "#f2552c"; d.beginPath(); d.roundRect(284, 566, 196, 108, 54); d.fill(); d.fillStyle = "#12100f"; d.font = `600 64px ${font}`; d.letterSpacing = "-1px"; d.fillText("PDF", 318, 643); }
    d.restore();
  });
  return c;
}
