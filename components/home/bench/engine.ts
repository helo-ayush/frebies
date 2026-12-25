import * as THREE from "three";
import { FIELD, FULL, KNOB_FRAG, KNOB_VERT, PAINT, RAIL_FRAG, RAIL_VERT, SHEET_FRAG, SHEET_VERT } from "./glsl";
import { breath, compiled, drawn, letGo, seated } from "../objects/kept";
import { Sheets, Spring, TAU, clamp, ease, mix, pictureTexture, shiftLens } from "./kit";
import { BARS, WHOLE, plan, type JobName, type Rect } from "./plan";

/* One world unit is 100 CSS pixels, and the plane z = 0 lies exactly on the page, so HTML and 3D always agree. */
const PX = 100;
const EYE = 12;
const BACK = -0.95;
const DEEP = 2.45;
const HIGH = 0.44;
const THICK = 0.92;
const LOOSE = 12;
const KNOB = 0.36;
const FIRST_BAR = 5 + LOOSE;
const MOST = FIRST_BAR + BARS;

export interface Overlay { tag: HTMLElement | null; rings: (HTMLElement | null)[]; corners: (HTMLElement | null)[]; labels: Element | null }
export interface Hit { u: number; v: number; inside: boolean }
export interface Label { title: string; size: string; name: string }

interface Loose { on: boolean; p: THREE.Vector3; v: THREE.Vector3; q: THREE.Quaternion; w: THREE.Vector3; size: THREE.Vector3; rect: Rect }

export class Engine {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private back = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.5, 40);
  private flat = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private field = new THREE.WebGLRenderTarget(176, 88, { depthBuffer: false });
  private u: Record<string, THREE.IUniform> = {};
  private sheets = new Sheets(MOST);
  private knobs: THREE.Mesh[] = [];
  private trash: { dispose(): void }[] = [];
  private texBefore: THREE.Texture;
  private texAfter: THREE.Texture;
  private texBack: THREE.CanvasTexture;
  private barMap: THREE.DataTexture;

  private W = 1180; private H = 540; private dpr = 1;
  private job: JobName = "compress";
  private raf = 0; private last = 0; private tick = 0; private time = 40;
  private seen = true; private share = 1; private gone = false; private wakeUntil = 0;
  private watch: IntersectionObserver;
  private size: ResizeObserver;
  private onMove = (e: PointerEvent) => this.point(e);
  private onOut = () => { this.pointer.on = false; this.wake(); };
  private onScroll = () => this.scrolled();
  private pointer = { x: 0, y: 0, on: false };
  private scroll = { at: 0, y: 0 };

  private lift = new Spring(5.6, 58, 7.2);
  private sag = new Spring(0, 260, 9.5);
  private thick = new Spring(THICK, 150, 13);
  private yaw = new Spring(0.36, 46, 8.2);
  private pitch = new Spring(0, 60, 9);
  private roll = new Spring(0, 50, 8);
  private push = new Spring(0, 150, 13);
  private cut = new Spring(0, 420, 34);
  private cutOn = new Spring(1, 90, 18);
  private eyeX = new Spring(0, 40, 12);
  private eyeY = new Spring(1.62, 40, 12);
  private a = new Spring(9, 240, 21);
  private b = new Spring(9, 240, 21);
  private railA = new Spring(-5, 90, 17);
  private railB = new Spring(5, 90, 17);
  private fillA = new Spring(-5, 200, 26);
  private press = new Spring(0, 260, 12);
  private stir = new Spring(0, 14, 5);
  private hot = [new Spring(0, 210, 13), new Spring(0, 210, 13)];
  private view = [0, 0, 1, 1].map((x) => new Spring(x, 95, 14));
  private part = [0, 0, 1, 1].map((x) => new Spring(x, 700, 46));
  private kept: Rect = WHOLE;
  private room = new Spring(1, 80, 15);
  private pulling = false;
  private falling = true;
  private weight = 1;
  private turns = 0;
  private spun = 0;
  private spinning = false;
  private over = false;
  private img = { w: 1200, h: 801 };
  private stops: number[] = [];
  private knobAt = [1, 1];
  private held = false;
  private bars = Array.from({ length: BARS }, () => ({ m: new Spring(0, 90, 13), h: new Spring(0.3, 170, 14), up: new Spring(0, 200, 13), dim: new Spring(1, 60, 15), fall: new Spring(0, 70, 7), peak: 0.3 }));
  private trim: [number, number] = [0, 1];
  private head: number | null = null;
  private level = 0;
  private loose: Loose[] = Array.from({ length: LOOSE }, () => ({ on: false, p: new THREE.Vector3(), v: new THREE.Vector3(), q: new THREE.Quaternion(), w: new THREE.Vector3(), size: new THREE.Vector3(), rect: WHOLE }));
  private later: { at: number; run(): void }[] = [];
  private pose = { c: new THREE.Vector3(), q: new THREE.Quaternion(), w: 4, h: 3, t: 0.6, k: 1, ox: 0, oy: 0 };
  private font: string;

  constructor(private panel: HTMLElement, private host: HTMLElement, private overlay: Overlay, private calm: boolean) {
    this.font = getComputedStyle(host).getPropertyValue("--font-host") || "sans-serif";
    this.renderer = seated(() => new THREE.WebGLRenderer({ antialias: true, alpha: false, stencil: false }));
    this.renderer.autoClear = false; this.renderer.debug.checkShaderErrors = false;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    host.appendChild(this.renderer.domElement);

    const blank = new THREE.DataTexture(new Uint8Array([60, 70, 60, 255]), 1, 1); blank.needsUpdate = true;
    this.texBefore = blank; this.texAfter = blank; this.trash.push(blank);
    const card = document.createElement("canvas"); card.width = 1024; card.height = 684;
    this.texBack = new THREE.CanvasTexture(card); this.texBack.flipY = false; this.texBack.anisotropy = 4;
    this.barMap = new THREE.DataTexture(new Uint8Array(BARS), BARS, 1, THREE.RedFormat); this.barMap.magFilter = THREE.LinearFilter; this.barMap.needsUpdate = true;
    const num = (value: unknown): THREE.IUniform => ({ value });
    const u = this.u = {
      uTime: num(40), uSize: num(new THREE.Vector2(11.8, 5.4)), uSun: num(new THREE.Vector2(7.8, 3)), uPointer: num(new THREE.Vector2(-9, -9)), uStir: num(0), uCalm: num(new THREE.Vector4(3.4, 2.6, 99, 1)), uSunR: num(new THREE.Vector2(3.6, 2.35)),
      uField: num(this.field.texture), uDpr: num(1), uFloor: num(0.25),
      uKey: num(new THREE.Vector3(-0.5, 0.62, 0.6).normalize()),
      uRound: num(0.045), uBefore: num(blank), uAfter: num(blank), uBack: num(this.texBack), uCut: num(0), uCutOn: num(1), uBlocks: num(0), uSheet: num(0.05), uShelf: num(-1), 
      uSag: num(0), uLoad: num(1.6), uEnd: num(7), uPress: num(0), uPressAt: num(0), uTop: num(-1.2),
      uBox: num(new THREE.Vector4()), uBoxTurn: num(new THREE.Vector3()), uBars: num(0), uBarsAt: num(new THREE.Vector2()), uBarsMap: num(this.barMap),
      uGroove: num(new THREE.Vector4()), uKnobs: num(new THREE.Vector2()), uHead: num(99), uStops: num(new THREE.Vector4(99, 99, 99, 99)), uHigh: num(HIGH), uSunX: num(1.6), uHot: num(0), uTicks: num(0),
      uFaceC: num(new THREE.Vector3()), uFaceX: num(new THREE.Vector3(1, 0, 0)), uFaceY: num(new THREE.Vector3(0, 1, 0)), uFaceHalf: num(new THREE.Vector2(1, 1)), uFaceRect: num(new THREE.Vector4(0, 0, 1, 1)), uFaceBack: num(0), uMirror: num(0),
    };
    const mat = (vertexShader: string, fragmentShader: string, more: THREE.ShaderMaterialParameters = {}) => { const m = new THREE.ShaderMaterial({ vertexShader, fragmentShader, uniforms: u, ...more }); this.trash.push(m); return m; };

    const quad = new THREE.PlaneGeometry(2, 2); this.trash.push(quad);
    const fieldMesh = new THREE.Mesh(quad, mat(FULL, FIELD, { depthTest: false, depthWrite: false })); fieldMesh.frustumCulled = false; this.back.add(fieldMesh);
    const paint = new THREE.Mesh(quad, mat(FULL, PAINT, { depthTest: false, depthWrite: false })); paint.frustumCulled = false; paint.renderOrder = -1; this.scene.add(paint);

    this.trash.push(this.sheets.geometry);
    const prints = new THREE.Mesh(this.sheets.geometry, mat(SHEET_VERT, SHEET_FRAG)); prints.frustumCulled = false; this.scene.add(prints);

    const railGeo = beam(9, DEEP, HIGH); this.trash.push(railGeo);
    const rail = new THREE.Mesh(railGeo, mat(RAIL_VERT, RAIL_FRAG)); rail.frustumCulled = false; this.scene.add(rail);
    const knobGeo = dial(); this.trash.push(knobGeo);
    const knobMat = mat(KNOB_VERT, KNOB_FRAG);
    for (let i = 0; i < 2; i++) { const k = new THREE.Mesh(knobGeo, knobMat); this.knobs.push(k); this.scene.add(k); }

    this.size = new ResizeObserver(() => this.fit()); this.size.observe(panel);
    this.watch = new IntersectionObserver(([e]) => { this.seen = e.isIntersecting; this.share = e.intersectionRatio; if (this.seen) this.wake(); }, { rootMargin: "60px", threshold: [0, 0.2, 0.45, 0.7] }); this.watch.observe(panel);
    window.addEventListener("pointermove", this.onMove, { passive: true });
    document.documentElement.addEventListener("pointerleave", this.onOut);
    window.addEventListener("scroll", this.onScroll, { passive: true });
    this.fit(true);
    this.scroll.y = window.scrollY; this.scrolled();
    if (calm) { this.lift.set(0); this.falling = false; }
  }

  /** Shaders are made on the graphics card's own time, and nothing is drawn before they are done, so the page never waits for them. */
  async ready() {
    await (this.linking = compiled(this.renderer, this.scene, this.camera)); if (this.gone) return; await (this.linking = compiled(this.renderer, this.back, this.flat));
    await breath(); if (this.gone) return; this.prime(); await drawn(this.renderer.getContext()); if (this.gone) return; this.opened = true; this.wake();
  }
  private opened = false;
  /** The shaders being made right now, if any: nothing is freed before they are done. */
  private linking: Promise<void> = Promise.resolve();

  /** Everything at once where it was heading: how a stage that has been away comes back. */
  settle() {
    if (this.gone) return;
    this.falling = this.leaving = false; const calm = this.calm; this.calm = true; this.scroll.at = clamp(this.scroll.at, -1, 1);
    for (let i = 0; i < 260; i++) this.step(0.012);
    for (const x of this.later.splice(0)) x.run();
    for (let i = 0; i < 160; i++) this.step(0.012);
    this.calm = calm; this.loose.forEach((s) => { s.on = false; }); this.draw(); this.wake();
  }

  /* ----- What the page tells it ----- */

  /** A new picture arrives from above and lands. One that was here before simply stands there again, cut the way it was. */
  picture(view: ImageBitmap, w: number, h: number, how: "first" | "next" | Rect) {
    const first = how !== "next", again = typeof how === "object" ? how : null;
    const swap = () => {
      this.img = { w, h };
      const next = this.texture(view);
      this.drop(this.texBefore); if (this.texAfter !== this.texBefore) this.drop(this.texAfter);
      this.texBefore = next; this.texAfter = next; this.u.uBefore.value = next; this.u.uAfter.value = next;
      this.view.forEach((s, i) => s.set(i < 2 ? 0 : 1)); this.part.forEach((s, i) => s.set(i < 2 ? 0 : 1)); this.kept = WHOLE;
      if (again) { [again.x0, again.y0, again.x1, again.y1].forEach((x, i) => { this.view[i].set(x); this.part[i].set(x); }); this.kept = again; this.lift.set(0); this.falling = false; this.wake(); return; }
      this.lift.x = this.calm ? 0 : 5.2; this.lift.v = -4; this.falling = !this.calm;
      this.yaw.v += first ? -2.2 : 2.4; this.turns = Math.round(this.turns / 2) * 2; if (!this.spinning) this.yaw.x = this.turns * Math.PI + 0.9;
      this.wake();
    };
    if (first || this.calm) return swap();
    this.leaving = true; this.wake();
    this.after(0.26, () => { this.leaving = false; swap(); });
  }
  private leaving = false;

  result(view: ImageBitmap | null) {
    if (this.texAfter !== this.texBefore) this.drop(this.texAfter);
    this.texAfter = view ? this.texture(view) : this.texBefore; this.u.uAfter.value = this.texAfter; this.wake();
  }

  setWeight(w: number) { if (Math.abs(w - this.weight) > 0.002) this.stir.v += clamp(Math.abs(w - this.weight) * 5, 0, 1.4); this.weight = w; this.wake(); }

  setJob(job: JobName) {
    if (job === this.job) return;
    const was = this.job; this.job = job;
    if (was === "convert" && this.turns % 2) { this.turns += 1; this.lift.v += 1.6; }
    if (job === "sound") { this.bars.forEach((b, i) => { b.h.set(1); b.m.v = 0; b.dim.set(1); b.fall.set(0); this.after(this.calm ? 0 : i * 0.011, () => { b.m.t = 1; }); }); this.sag.v += 2; }
    if (was === "sound") { this.bars.forEach((b, i) => { this.after(this.calm ? 0 : (BARS - i) * 0.005, () => { b.m.t = 0; }); }); this.head = null; }
    if (was === "crop") { this.kept = WHOLE; [this.part, this.view].forEach((four) => four.forEach((s, i) => { s.t = i < 2 ? 0 : 1; })); this.pulling = false; }
    this.fit(false);
    this.wake();
  }

  setKnobs(a: number, b: number, stops: number[], held: boolean) { this.knobAt = [a, b]; this.stops = stops; if (held !== this.held) this.press.v += held ? 1.1 : -0.4; this.held = held; this.wake(); }
  setCut(u: number) { this.cut.t = u; this.wake(); }
  setOver(over: boolean) { this.over = over; this.wake(); }

  /** The label is already facing forward, as it was left. */
  turned(text: Label) { this.write(text); this.turns = 1; this.yaw.set(Math.PI + 0.36); this.wake(); }
  /** Turns the print over to its label. Already showing the label: once right round, so it comes back with new words. */
  label(text: Label, side: "same" | "back") {
    const draw = () => { this.write(text); };
    if (side === "back") {
      if (this.turns % 2) { this.turns += 2; this.lift.v += 2.6; this.after(this.calm ? 0 : 0.16, draw); } else { draw(); this.turns += 1; this.lift.v += 2.2; }
    } else draw();
    this.wake();
  }
  flip() { this.turns += 1; this.lift.v += 2.2; this.wake(); }
  get backShown() { return Math.abs(this.turns % 2) === 1; }
  spinStart() { this.spinning = true; this.spun = this.yaw.x; }
  spinBy(px: number) { this.yaw.v = (this.spun + px * 0.0095 - this.yaw.x) * 22; this.yaw.t = this.spun + px * 0.0095; this.wake(); }
  spinEnd() { this.spinning = false; this.turns = Math.round((this.yaw.x - 0.3 + this.yaw.v * 0.18) / Math.PI); this.wake(); }

  pull(rect: Rect) { this.pulling = true; [rect.x0, rect.y0, rect.x1, rect.y1].forEach((x, i) => { this.part[i].t = x; }); this.wake(); }
  /** The part outside `rect` comes off and falls. */
  crop(rect: Rect, from?: Rect) {
    if (from) { this.kept = from; [from.x0, from.y0, from.x1, from.y1].forEach((x, i) => { this.part[i].t = x; this.view[i].t = x; }); this.after(this.calm ? 0 : 0.34, () => this.crop(rect)); this.wake(); return; }
    [rect.x0, rect.y0, rect.x1, rect.y1].forEach((x, i) => { this.part[i].set(x); });
    if (!this.calm) this.strips().forEach((s, i) => {
      const w = (s.x1 - s.x0), h = (s.y1 - s.y0); if (w < 0.004 || h < 0.004) return;
      const slot = this.loose.find((x) => !x.on) ?? this.loose[i]; const at = this.place(s);
      slot.on = true; slot.rect = s; slot.p.copy(at.p); slot.p.z += 0.12; slot.q.copy(this.pose.q); slot.size.copy(at.size);
      const side = i === 2 ? -1 : i === 3 ? 1 : (i ? 0.4 : -0.5);
      slot.v.set(side * 1.5, i === 0 ? 2.3 : i === 1 ? 0.2 : 1.2, 2.5); slot.w.set(i === 0 ? 1.9 : i === 1 ? 1.2 : 0.5, side * 0.9, -side * 1.7);
    });
    this.kept = rect; this.pulling = false;
    [rect.x0, rect.y0, rect.x1, rect.y1].forEach((x, i) => { this.view[i].t = x; });
    this.push.v -= 1.4; this.wake();
  }

  setSound(peaks: Float32Array) { this.bars.forEach((b, i) => { b.peak = peaks[i] ?? 0; }); this.wake(); }
  setTrim(a: number, b: number) { this.trim = [a, b]; this.wake(); }
  setHead(at: number | null, level = 0) { this.head = at; this.level = level; this.wake(); }

  poke(x: number, y: number) { const p = this.world(x, y); this.push.v -= 2.6; this.yaw.v += clamp(p.x - this.pose.c.x, -2, 2) * 0.9; this.pitch.v += clamp(p.y - this.pose.c.y, -2, 2) * -0.7; this.wake(); }

  /** Where on the picture a point of the screen falls. */
  at(clientX: number, clientY: number): Hit {
    const o = this.world(clientX, clientY); const eye = this.camera.position; const { c, q, w, h, t } = this.pose;
    const n = new THREE.Vector3(0, 0, 1).applyQuaternion(q); const face = new THREE.Vector3(0, 0, t / 2).applyQuaternion(q).add(c);
    const dir = new THREE.Vector3(o.x, o.y, 0).sub(eye); const k = face.sub(eye).dot(n) / (dir.dot(n) || 1e-5);
    const hit = dir.multiplyScalar(k).add(eye).sub(c).applyQuaternion(q.clone().invert());
    const [x0, y0, x1, y1] = this.view.map((s) => s.x);
    const u = x0 + (hit.x / w + 0.5) * (x1 - x0), v = y0 + (0.5 - hit.y / h) * (y1 - y0);
    return { u, v, inside: Math.abs(hit.x) < w / 2 + 0.1 && Math.abs(hit.y) < h / 2 + 0.1 };
  }

  dispose() {
    this.gone = true; cancelAnimationFrame(this.raf); this.size.disconnect(); this.watch.disconnect();
    window.removeEventListener("pointermove", this.onMove); document.documentElement.removeEventListener("pointerleave", this.onOut); window.removeEventListener("scroll", this.onScroll);
    this.renderer.domElement.remove();
    void this.linking.then(() => {
      this.trash.forEach((x) => x.dispose()); this.drop(this.texBefore); this.drop(this.texAfter); this.texBack.dispose(); this.barMap.dispose(); this.field.dispose();
      letGo(this.renderer);
    });
  }

  /* ----- Inside ----- */

  private after(seconds: number, run: () => void) { if (seconds <= 0) run(); else this.later.push({ at: this.time + seconds, run }); }
  private texture(view: ImageBitmap) { return pictureTexture(this.renderer, view); }
  private drop(t: THREE.Texture) { const image = t.image as ImageBitmap | undefined; t.dispose(); if (image && "close" in image) image.close(); }
  private world(clientX: number, clientY: number) { const r = this.panel.getBoundingClientRect(); return { x: (clientX - r.left - this.W / 2) / PX, y: (this.H / 2 - (clientY - r.top)) / PX }; }
  /** The world x that shows up at this pixel when it is `z` behind the page. */
  private xAt(px: number, z: number) { const e = this.camera.position; return e.x + ((px - this.W / 2) / PX - e.x) * (EYE - z) / EYE; }
  private toPage(p: THREE.Vector3): [number, number] { const e = this.camera.position; const k = EYE / (EYE - p.z); return [(e.x + (p.x - e.x) * k) * PX + this.W / 2, this.H / 2 - (e.y + (p.y - e.y) * k) * PX]; }

  private point(e: PointerEvent) {
    if (e.pointerType === "touch") return;
    const p = this.world(e.clientX, e.clientY); const on = Math.abs(p.x) < this.W / PX / 2 + 0.6 && Math.abs(p.y) < this.H / PX / 2 + 0.8;
    if (!on && !this.pointer.on) return;
    this.pointer.x = p.x; this.pointer.y = p.y; this.pointer.on = on; this.wake();
  }
  private scrolled() {
    const r = this.panel.getBoundingClientRect(); const y = window.scrollY; const by = clamp(y - this.scroll.y, -80, 80); this.scroll.y = y;
    this.scroll.at = clamp((r.top + r.height / 2 - window.innerHeight * 0.62) / window.innerHeight, -1, 1);
    if (!this.calm && by) { this.lift.v += by * 0.0065; this.pitch.v += by * 0.0045; this.roll.v += by * 0.0012; }
    this.wake();
  }

  private fit(first = false) {
    const W = this.panel.clientWidth, H = this.panel.clientHeight; const p = plan(W, this.job);
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    if (W !== this.W || H !== this.H || dpr !== this.dpr || first) { this.W = W; this.H = H; this.dpr = dpr; this.renderer.setPixelRatio(dpr); this.renderer.setSize(W, H, false); }
    const X = (px: number) => (px - W / 2) / PX;
    this.railA.t = X(p.rail[0]); this.railB.t = X(p.rail[1]); this.fillA.t = this.railA.t;
    if (first) { this.railA.set(this.railA.t); this.railB.set(this.railB.t); this.fillA.set(this.fillA.t); this.a.set(this.railB.t); this.b.set(9); }
    const u = this.u;
    u.uSize.value.set(W / PX, H / PX); u.uSun.value.set((p.cx + (p.phone ? 20 : 60)) / PX, (H - (p.phone ? p.shelf - 96 : p.shelf - 188)) / PX); u.uDpr.value = dpr; u.uFloor.value = (H - p.shelf - 6) / H; if (p.phone) { u.uCalm.value.set(-99, 1, (H - 160) / PX, 1.0); u.uSunR.value.set(W / PX * 0.62, 1.35); } else { const calm = Math.max(3.1, p.cx / PX - 4.0); u.uCalm.value.set(calm, Math.min(2.6, Math.max(1.2, p.cx / PX - 0.9 - calm)), 99, 1); u.uSunR.value.set(3.6, 2.35); }
    u.uTop.value = (H / 2 - p.shelf) / PX; u.uShelf.value = u.uTop.value; u.uEnd.value = W / PX / 2 + 0.7; u.uSunX.value = X(p.cx);
    this.wake();
  }

  private wake() { this.wakeUntil = performance.now() + 900; if (!this.raf && !this.gone && this.seen && this.opened) { this.last = performance.now(); this.raf = requestAnimationFrame(this.frame); } }

  private frame = (now: number) => {
    this.raf = 0; if (this.gone) return; if (!this.seen || document.hidden) return;
    const quiet = now > this.wakeUntil && !this.moving();
    // Nobody near it for a while: it rests until the next move of the cursor or the page.
    if (!(quiet && (this.calm || now > this.wakeUntil + 25000))) this.raf = requestAnimationFrame(this.frame);
    // At rest thirty pictures a second are plenty, whatever the screen can show.
    if ((quiet || this.share < 0.45) && this.raf && now - this.last < 30) return;
    this.tick += quiet ? 2 - (this.tick % 2) : 1;
    const dt = Math.min(0.05, (now - this.last) / 1000); this.last = now;
    if (this.calm) { for (let i = 0; i < 40; i++) this.step(0.012); } else { const n = Math.max(1, Math.ceil(dt / 0.009)); for (let i = 0; i < n; i++) this.step(dt / n); }
    this.draw();
  };
  private moving() { return this.head !== null || this.falling || this.leaving || this.loose.some((s) => s.on) || this.later.length > 0 || [this.lift, this.sag, this.thick, this.yaw, ...this.hot, this.a, this.b, this.railA, ...this.view, ...this.part].some((s) => s.busy) || this.bars.some((b) => b.m.busy || b.h.busy || b.fall.busy); }
  private prime() { this.step(0.001); this.draw(); }

  private step(dt: number) {
    if (!this.calm || this.later.length) this.time += dt;
    for (const x of this.later.filter((l) => l.at <= this.time)) { this.later.splice(this.later.indexOf(x), 1); x.run(); }
    const p = plan(this.W, this.job), X = (px: number) => (px - this.W / 2) / PX; const w = this.weight; const sound = this.job === "sound";
    const light = 1 - ease(0.1, 0.92, w);
    const mx = this.pointer.on ? clamp((this.pointer.x - this.pose.c.x) / 4.6, -1, 1) : 0, my = this.pointer.on ? clamp((this.pointer.y - this.pose.c.y) / 2.8, -1, 1) : 0;
    const turning = this.spinning || Math.abs(this.yaw.v) > 1.1;

    // How heavy it is, and what that does to it.
    this.thick.t = THICK * (w <= 1 ? Math.max(0.09, Math.pow(w, 0.7)) : 1 + 0.17 * Math.log2(w));
    let up = light * (p.phone ? 0.22 : 0.24);
    if (this.job === "crop") up = this.pulling ? 0.2 : 0.16 + light * 0.1;
    if (turning) up = Math.max(up, 0.3);
    if (this.over) up = 0.62;
    if (this.leaving) up = 7;
    this.lift.t = up;
    if (this.falling) { this.lift.v -= 34 * dt; this.lift.x += this.lift.v * dt; if (this.lift.x <= 0) { this.falling = false; } }
    else { if (this.leaving) this.lift.v += 90 * dt; this.lift.step(dt); }
    const touch = 1 - ease(0, 0.12, this.lift.x);
    if (this.lift.x < 0) { this.sag.v += -this.lift.v * 0.55 * (0.35 + Math.min(1.6, w)); this.lift.x = 0; this.lift.v *= -0.2; if (Math.abs(this.lift.v) < 0.12) this.lift.v = 0; }
    this.sag.t = sound ? 0.03 : touch * (0.17 * Math.min(1, w) + (w > 1 ? 0.045 * Math.log2(w) : 0)); this.sag.step(dt); this.thick.step(dt);

    // How it stands: upright and squared to the rail when heavy, loose and leaning when light.
    const free = this.calm ? 0.4 : clamp(this.lift.x / 0.2);
    let yaw = mix(0.52, 0.44, light) + mx * 0.16; let pitch = -(0.02 + my * 0.12) * free - my * 0.015; let roll = (0.035 + mx * 0.03) * free * light;
    if (this.job === "convert") { yaw = 0.36 + mx * 0.2; roll *= 0.4; }
    if (this.job === "crop") { yaw = this.pulling ? 0.08 : 0.17 + mx * 0.06; pitch *= 0.35; roll = 0; }
    if (this.over) { yaw = 0.12; pitch = -0.14; roll = 0; }
    if (!this.spinning) this.yaw.t = yaw + this.turns * Math.PI;
    this.pitch.t = pitch + this.scroll.at * 0.10 * free; this.roll.t = roll;
    this.yaw.step(dt); this.pitch.step(dt); this.roll.step(dt); this.push.step(dt); this.cut.step(dt); this.stir.step(dt);
    this.cutOn.t = this.job === "compress" && !this.over ? 1 : 0; this.cutOn.step(dt);
    this.eyeX.t = this.pointer.on && !this.calm ? this.pointer.x * 0.10 : 0; this.eyeY.t = 1.62 + (this.calm ? 0 : this.scroll.at * 1.5) + (this.pointer.on && !this.calm ? this.pointer.y * 0.09 : 0); this.eyeX.step(dt); this.eyeY.step(dt);
    this.room.t = this.job === "crop" ? 0.9 : 1; this.room.step(dt);
    this.view.forEach((s) => s.step(dt)); this.part.forEach((s) => s.step(dt));

    // Rail and knobs.
    this.railA.step(dt); this.railB.step(dt); this.fillA.step(dt);
    const span = (t: number) => mix(this.railA.t, this.railB.t, t);
    this.a.t = span(this.knobAt[0]); this.b.t = sound ? span(this.knobAt[1]) : this.W / PX / 2 + 1.2; this.a.step(dt); this.b.step(dt);
    this.press.t = this.held ? 0.05 : 0; this.press.step(dt);
    [this.a.x, this.b.x].forEach((x, i) => { this.hot[i].t = this.pointer.on && Math.hypot(this.pointer.x - x, this.pointer.y - this.u.uTop.value + HIGH / 2) < 0.5 ? 1 : 0; this.hot[i].step(dt); });

    // The bars of the sound.
    const tall = p.tall / PX * (EYE - BACK) / EYE;
    this.bars.forEach((b, i) => {
      const at = (i + 0.5) / BARS; const inside = at >= this.trim[0] && at <= this.trim[1];
      const px = mix(X(p.rail[0]), X(p.rail[1]), at); const near = this.pointer.on && this.pointer.y > this.u.uTop.value - 0.2 ? Math.exp(-((this.pointer.x - px) ** 2) * 3.2) : 0;
      const now = this.head !== null ? Math.exp(-(((at - this.head) * BARS) ** 2) * 0.16) : 0;
      const full = (0.10 + b.peak * 0.90) * tall; b.h.t = inside ? full * (1 + near * 0.05) : Math.min(full, 1.42);
      b.fall.t = inside || b.m.t === 0 ? 0 : 1; b.up.t = inside ? near * 0.07 + now * (0.10 + this.level * 0.34) : 0; b.dim.t = inside ? 1 + now * 0.22 : near > 0.4 ? 1 : 0.80;
      b.m.step(dt); b.h.step(dt); b.up.step(dt); b.dim.step(dt);
      // Outside the cut a bar tips over backwards, slaps the rail once and lies there.
      if (b.fall.t && b.fall.x < 1) { b.fall.v += (6 + 34 * b.fall.x) * dt; b.fall.x += b.fall.v * dt; } else if (!b.fall.t) b.fall.step(dt);
      if (b.fall.x > 1) { b.fall.x = 1; b.fall.v *= -0.24; if (Math.abs(b.fall.v) < 0.25) b.fall.v = 0; } if (b.fall.x < 0) { b.fall.x = 0; b.fall.v *= -0.3; }
    });

    for (const s of this.loose) { if (!s.on) continue; s.v.y -= 15 * dt; s.p.addScaledVector(s.v, dt); const a = s.w.length() * dt; if (a > 0) s.q.premultiply(quick.setFromAxisAngle(axis.copy(s.w).normalize(), a)); if (s.p.y < -this.H / PX / 2 - 3.4) s.on = false; }
  }

  private strips(): Rect[] {
    const k = this.kept, [x0, y0, x1, y1] = this.part.map((s) => s.x);
    return [{ x0: k.x0, y0: k.y0, x1: k.x1, y1: y0 }, { x0: k.x0, y0: y1, x1: k.x1, y1: k.y1 }, { x0: k.x0, y0, x1: x0, y1 }, { x0: x1, y0, x1: k.x1, y1 }];
  }
  /** Where a part of the picture sits in the world right now. */
  private place(r: Rect) {
    const { c, q, w, h, t } = this.pose; const [x0, y0, x1, y1] = this.view.map((s) => s.x); const sx = w / (x1 - x0), sy = h / (y1 - y0);
    const p = new THREE.Vector3(((r.x0 + r.x1) / 2 - (x0 + x1) / 2) * sx, -((r.y0 + r.y1) / 2 - (y0 + y1) / 2) * sy, 0).applyQuaternion(q).add(c);
    return { p, size: new THREE.Vector3((r.x1 - r.x0) * sx, (r.y1 - r.y0) * sy, t) };
  }

  private put(i: number, p: THREE.Vector3, q: THREE.Quaternion, sx: number, sy: number, sz: number, r: Rect, dim = 1, glow = 0, blank = 0) { this.sheets.put(i, p, q, sx, sy, sz, r, dim, clamp(this.lift.x * 2.4), glow, blank); }
  private hide(i: number) { this.sheets.hide(i); }

  private bend(x: number) {
    const u = this.u, end = u.uEnd.value as number, f = (at: number) => { const side = x < at ? at + end : end - at; const k = clamp((x - at) / side, -1, 1); return (1 - k * k) ** 2; };
    return -((u.uSag.value as number) * f(u.uLoad.value) + (u.uPress.value as number) * f(u.uPressAt.value));
  }

  private draw() {
    const u = this.u, p = plan(this.W, this.job), W = this.W / PX, H = this.H / PX;
    shiftLens(this.camera, W, H, this.eyeX.x, this.eyeY.x, EYE);

    const grow = (EYE - BACK) / EYE; const t = this.thick.x, bob = this.calm ? 0 : clamp(this.lift.x / 0.25) * (Math.sin(this.time * 0.9) * 0.022 + Math.sin(this.time * 0.53 + 1) * 0.014);
    const [x0, y0, x1, y1] = this.view.map((s) => s.x); const iw = (x1 - x0) * this.img.w, ih = (y1 - y0) * this.img.h; const s = Math.min(p.maxW / iw, p.maxH / ih) / PX * grow * this.room.x; const w = iw * s, h = ih * s;
    const px = this.xAt(p.cx, BACK); u.uSag.value = this.sag.x; u.uLoad.value = px; u.uPress.value = this.press.x; u.uPressAt.value = clamp(this.a.x, -W / 2, W / 2);
    const pose = this.pose; pose.w = w; pose.h = h; pose.t = t; pose.q.setFromEuler(euler.set(this.pitch.x, this.yaw.x, this.roll.x, "YXZ"));
    const foot = u.uTop.value + this.bend(px) + this.lift.x + bob;
    pose.c.set(0, h / 2, 0).applyQuaternion(pose.q); pose.c.x += px; pose.c.y += foot; pose.c.z += BACK + this.push.x * 0.3 - (this.over ? 0.4 : 0);

    // The side of the print that the rail mirrors.
    v1.set(0, 0, 1).applyQuaternion(pose.q); v2.copy(this.camera.position).sub(pose.c); const backward = v1.dot(v2) < 0; const sgn = backward ? -1 : 1;
    u.uFaceC.value.copy(pose.c).addScaledVector(v1, (t / 2) * sgn); u.uFaceX.value.set(sgn, 0, 0).applyQuaternion(pose.q); u.uFaceY.value.set(0, 1, 0).applyQuaternion(pose.q); u.uFaceHalf.value.set(w / 2, h / 2); u.uFaceRect.value.set(x0, y0, x1, y1); u.uFaceBack.value = backward ? 1 : 0;
    u.uTicks.value = this.job === "compress" ? 50 : 0;

    // The print, or the strips coming off it, or the bars it splits into.
    const split = this.bars.some((b) => b.m.x > 0.004 || b.m.t > 0);
    if (split) { for (let i = 0; i < 5; i++) this.hide(i); } else {
      const [a, b, c, d] = this.part.map((q) => q.x); const main = this.place({ x0: a, y0: b, x1: c, y1: d }); this.put(0, main.p, pose.q, main.size.x, main.size.y, t, { x0: a, y0: b, x1: c, y1: d });
      const show = this.job === "crop" && this.pulling; const gap = 0.022;
      this.strips().forEach((r, i) => { if (!show || r.x1 - r.x0 < 0.003 || r.y1 - r.y0 < 0.003) return this.hide(i + 1); const at = this.place(r); at.p.add(v1.set(0, 0, -0.09).applyQuaternion(pose.q)); this.put(i + 1, at.p, pose.q, at.size.x - gap, at.size.y - gap, t, r, 0.42); });
    }
    this.loose.forEach((l, i) => { if (l.on) this.put(5 + i, l.p, l.q, l.size.x, l.size.y, l.size.z, l.rect, 0.96); else this.hide(5 + i); });
    if (split) {
      const zb = -0.72; const left = this.xAt(p.rail[0], zb), right = this.xAt(p.rail[1], zb); const step = (right - left) / BARS; const wide = step * BARS, tall = p.tall / PX * grow; const seen = Math.min(1, (tall / wide) * (this.img.w / this.img.h)); const top = (1 - seen) * 0.5; const full = seen < 1 ? 1 : (wide / tall) / (this.img.w / this.img.h); const from = (1 - full) / 2; const map = this.barMap.image.data as Uint8Array;
      let most = 0;
      this.bars.forEach((b, i) => {
        const m = clamp(b.m.x, 0, 1.15), mm = clamp(m); most += mm; const hh = b.h.x;
        const x = left + (i + 0.5) * step; const down = clamp(b.fall.x), ang = down * Math.PI / 2, thin = mix(0.34, 0.15, down);
        v1.set(x, u.uTop.value + this.bend(x) + b.up.x + 0.002 + (hh / 2) * Math.cos(ang) + (thin / 2) * Math.sin(ang), zb - 0.17 - (hh / 2) * Math.sin(ang) + (thin / 2) * Math.cos(ang) + 0.10 * down);
        v2.set(((i + 0.5) / BARS - 0.5) * w, 0, 0).applyQuaternion(pose.q).add(pose.c); v2.lerp(v1, m); v2.y += Math.sin(mm * Math.PI) * 0.12;
        quick.copy(pose.q).slerp(lying.setFromAxisAngle(axis.set(1, 0, 0), -ang), mm);
        const share = hh / tall; const r = { x0: mix(i / BARS, from + (i / BARS) * full, mm), x1: mix((i + 1) / BARS, from + ((i + 0.86) / BARS) * full, mm), y0: mix(0, top + seen * (1 - share), mm), y1: mix(1, top + seen, mm) };
        this.put(FIRST_BAR + i, v2, quick, mix(w / BARS, step * 0.80, m), mix(h, hh, m), mix(t, thin, mm), r, mix(1, clamp(b.dim.x), mm), mm * Math.max(0, b.dim.x - 1) * 2, mm * down * 0.52);
        map[i] = clamp((hh / tall) * mm * (1 - down * 0.93)) * 255;
      });
      this.barMap.needsUpdate = true; u.uBars.value = most / BARS; u.uMirror.value = 1 - most / BARS; u.uBarsAt.value.set(left, right);
      this.shadow(px, w, t);
    } else { for (let i = 0; i < BARS; i++) this.hide(FIRST_BAR + i); u.uBars.value = 0; u.uMirror.value = 1; this.shadow(px, w, t); }
    this.sheets.flush();

    // Rail and knobs.
    const two = this.job === "sound"; const A = this.a.x, B = this.b.x;
    u.uGroove.value.set(this.railA.x, this.railB.x, two ? A : this.railA.x, two ? B : A); u.uKnobs.value.set(A, B);
    const st = this.stops.map((q) => mix(this.railA.x, this.railB.x, q)); u.uStops.value.set(st[0] ?? 99, st[1] ?? 99, st[2] ?? 99, st[3] ?? 99);
    u.uHead.value = this.head !== null ? mix(this.railA.x, this.railB.x, this.head) : 99;
    [A, B].forEach((x, i) => { const m = this.knobs[i]; const ey = this.camera.position; m.position.set(x, u.uTop.value - HIGH / 2 + 0.028 + this.bend(x), 0.05); m.rotation.set(-Math.atan2(ey.y - m.position.y, EYE) * 0.7, Math.atan2(ey.x - x, EYE) * 0.82, -x / KNOB, "XYZ"); m.scale.setScalar((p.phone ? 0.84 : 1) + this.press.x * (i === 0 ? 0.9 : 0.4) + this.hot[i].x * 0.07); m.visible = Math.abs(x) < W / 2 + 0.5; this.move(this.overlay.rings[i], x * PX + this.W / 2, this.H / 2 - m.position.y * PX); });

    for (const el of this.overlay.labels?.getElementsByClassName("ldc-label") ?? []) { const dip = Math.round(-this.bend(mix(this.railA.t, this.railB.t, Number((el as HTMLElement).dataset.at))) * PX * 0.9); if ((el as HTMLElement).dataset.dip !== String(dip)) { (el as HTMLElement).dataset.dip = String(dip); (el as HTMLElement).style.translate = `0 ${dip}px`; } }

    // Things the page draws, pinned to the print.
    if (this.overlay.tag) { v1.set((this.cut.x - 0.5) * w, h / 2, t / 2).applyQuaternion(pose.q).add(pose.c); const [tx, ty] = this.toPage(v1); u.uCut.value = this.cut.x; this.move(this.overlay.tag, tx, ty); this.overlay.tag.style.opacity = String(clamp(this.cutOn.x * (this.falling ? 0 : 1) * (split ? 0 : 1))); }
    u.uCutOn.value = clamp(this.cutOn.x);
    if (this.job === "crop") { const [a, b, c, d] = this.part.map((q) => q.x); [[a, b], [c, b], [a, d], [c, d]].forEach(([cx, cy], i) => { v1.set((((cx - x0) / (x1 - x0)) - 0.5) * w, (0.5 - (cy - y0) / (y1 - y0)) * h, t / 2).applyQuaternion(pose.q).add(pose.c); const [hx, hy] = this.toPage(v1); this.move(this.overlay.corners[i], hx, hy); }); }

    u.uHot.value = Math.max(this.hot[0].x, this.hot[1].x); u.uTime.value = this.time; u.uStir.value = this.stir.x;
    const q = u.uPointer.value as THREE.Vector2; q.set(mix(q.x, this.pointer.on ? this.pointer.x + W / 2 : q.x, 0.06), mix(q.y, this.pointer.on ? this.pointer.y + H / 2 : q.y, 0.06));
    if (this.tick % 2 === 0 || this.tick < 4) { this.renderer.setRenderTarget(this.field); this.renderer.render(this.back, this.flat); this.renderer.setRenderTarget(null); }
    this.renderer.clearDepth(); this.renderer.render(this.scene, this.camera);
  }
  private shadow(px: number, w: number, t: number) { const u = this.u; u.uBox.value.set(px, BACK, w / 2, t / 2); u.uBoxTurn.value.set(Math.cos(this.yaw.x), Math.sin(this.yaw.x), Math.max(0, this.lift.x)); }
  private move(el: HTMLElement | null, x: number, y: number) { if (el) el.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`; }

  /** The printed back: the format's name as big as the paper allows. */
  private write(text: Label) {
    const canvas = this.texBack.image as HTMLCanvasElement; const w = 1024, h = Math.round(clamp(1024 * this.img.h / this.img.w, 420, 1536)); canvas.width = w; canvas.height = h; const c = canvas.getContext("2d")!;
    const tones: Record<string, [string, string, string]> = { PNG: ["#123c2e", "#fbe8c9", "#f2552c"], WebP: ["#fbeed6", "#e2451c", "#123c2e"], JPG: ["#1a1614", "#fbe8c9", "#f2552c"] }; const [bg, ink, dot] = tones[text.title] ?? tones.JPG;
    c.fillStyle = bg; c.fillRect(0, 0, w, h);
    c.fillStyle = dot; c.beginPath(); c.arc(w - 118, 118, 46, 0, TAU); c.fill();
    c.fillStyle = ink; c.textBaseline = "alphabetic"; c.letterSpacing = "-18px";
    let size = 420; c.font = `300 ${size}px ${this.font}`; size = Math.min(430, size * (w - 150) / c.measureText(text.title).width, h * 0.62); c.font = `300 ${size}px ${this.font}`; c.fillText(text.title, 62, h - 74);
    c.letterSpacing = "-2px"; c.font = `400 62px ${this.font}`; c.fillText(text.size, 72, 128);
    this.texBack.dispose(); this.texBack.needsUpdate = true;
  }
}

const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), axis = new THREE.Vector3(), quick = new THREE.Quaternion(), lying = new THREE.Quaternion(), euler = new THREE.Euler();

/** A long bar with softly rounded edges, running along x, its top front edge at y = 0, z = 0. */
function beam(half: number, deep: number, high: number) {
  const r = 0.10, ring: [number, number, number, number][] = [];
  const corner = (y: number, z: number, from: number) => { for (let i = 0; i <= 4; i++) { const a = from + (i / 4) * (Math.PI / 2); ring.push([y + Math.sin(a) * r, z + Math.cos(a) * r, Math.sin(a), Math.cos(a)]); } };
  corner(-r, -r, 0); corner(-r, -deep + r, Math.PI / 2); corner(-high + r, -deep + r, Math.PI); corner(-high + r, -r, Math.PI * 1.5);
  const cols = 72, n = ring.length, pos: number[] = [], nor: number[] = [], idx: number[] = [];
  for (let i = 0; i <= cols; i++) { const x = -half + (2 * half * i) / cols; for (const [y, z, ny, nz] of ring) { pos.push(x, y, z); nor.push(0, ny, nz); } }
  for (let i = 0; i < cols; i++) for (let j = 0; j < n; j++) { const a = i * n + j, b = i * n + ((j + 1) % n), c = a + n, d = b + n; idx.push(a, c, b, b, c, d); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx); return g;
}

/** A turned knob: a fine grip all the way round, a rolled shoulder, and a dish for the fingertip. */
function dial() {
  const line: [number, number, number][] = [[0, 0.232, 0], [0.08, 0.235, 0], [0.16, 0.246, 0], [0.215, 0.262, 0], [0.238, 0.276, 0], [0.256, 0.286, 0], [0.280, 0.284, 0], [0.306, 0.270, 0], [0.328, 0.246, 0.25], [0.344, 0.214, 0.9], [0.351, 0.180, 1], [0.354, 0.10, 1], [0.354, 0.00, 1], [0.348, -0.06, 0.9], [0.330, -0.10, 0.2], [0.30, -0.12, 0]];
  const teeth = 44, around = teeth * 6, pos: number[] = [], idx: number[] = [], n = line.length;
  for (let i = 0; i < around; i++) { const a = (i / around) * TAU; for (const [r, z, cut] of line) { const k = r * (1 - cut * 0.034 * (0.5 + 0.5 * Math.cos(a * teeth))); pos.push(Math.cos(a) * k, Math.sin(a) * k, z); } }
  for (let i = 0; i < around; i++) for (let j = 0; j < n - 1; j++) { const a = i * n + j, b = a + 1, c = ((i + 1) % around) * n + j, d = c + 1; idx.push(a, b, c, b, d, c); }
  const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}
