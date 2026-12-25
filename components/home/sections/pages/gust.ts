/** The yellow room: a gust of loose sheets that scrolling gathers, cuts, reads and signs. */
import * as THREE from "three";
import { INK, clamp, clay, contact, dropHush, freeAll, mixNum, newTint, softFloor, Spring, sharedStudio, turn } from "@/components/clay/kit";
import { travelled } from "../../scroll";
import { blankLeaf, clip, curlShadow, GAP, makeInk, makeKnife, makeLamp, makePen, paperClay, scanTextures, sheet, sheets, SH, SIGN_Y, ST, SW, tag, type Kind } from "./sheets";
import { compiled, letGo, seated } from "../../objects/kept";

export interface GustOptions {
  canvas: HTMLCanvasElement;
  /** The part that stays on screen, and the tall part it travels through. */
  area: HTMLElement; pin: HTMLElement;
  /** The big heading: the wind leaves this alone. */
  eye: HTMLElement;
  calm: boolean;
  onReady(): void;
}
export interface GustHandle { free(): void }

/** When the first sheet leaves, how long until the last one does, and how long one is in the air. */
const START = 0.03, SPREAD = 0.183, FLY = 0.085, DROP0 = 0.305, DROP1 = 0.33;
const N = 36, THIRD = N / 3, SCAN = THIRD, ROOM = "#f0a91f", SHADE = "#9a5200";
const smooth = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const ease = (a: number, b: number, x: number) => { const t = clamp((x - a) / (b - a)); return t * t * t * (t * (t * 6 - 15) + 10); };
const span = (a: number, b: number, x: number) => clamp((x - a) / (b - a));
const X = new THREE.Vector3(1, 0, 0), Y = new THREE.Vector3(0, 1, 0), Z = new THREE.Vector3(0, 0, 1);
const breath = () => new Promise<void>((r) => setTimeout(r, 0));

/** Where the camera is at a few moments of the story; between them it glides. */
interface View { at: number; x: number; y: number; z: number; pitch: number; yaw: number; tall: number; across: number }
const VIEWS: View[] = [
  { at: 0.03, x: 0, y: 2.3, z: 0, pitch: 0.07, yaw: 0, tall: 5.4, across: 1 },
  { at: 0.2, x: 0, y: 1.45, z: 0, pitch: 0.36, yaw: 0.1, tall: 4.5, across: 3.9 },
  { at: 0.3, x: 0, y: 1.5, z: 0, pitch: 0.4, yaw: 0.05, tall: 4.3, across: 3.9 },
  { at: 0.34, x: 0, y: 0.8, z: 0, pitch: 0.44, yaw: 0, tall: 3.3, across: 3.4 },
  { at: 0.4, x: 0, y: 0.86, z: 0.1, pitch: 0.38, yaw: -0.12, tall: 3.4, across: 3.9 },
  { at: 0.5, x: 0, y: 0.8, z: 0.2, pitch: 0.46, yaw: 0.04, tall: 3.4, across: 4.2 },
  { at: 0.575, x: 0, y: 0.34, z: 0.1, pitch: 0.72, yaw: 0, tall: 4, across: 6.25 },
  { at: 0.6, x: 0, y: 0.4, z: 0.1, pitch: 0.7, yaw: 0, tall: 4, across: 6.2 },
  { at: 0.7, x: 0, y: 1.72, z: 2.1, pitch: 0.24, yaw: 0, tall: 2.72, across: 2.3 },
  { at: 0.81, x: 0, y: 1.66, z: 2.1, pitch: 0.24, yaw: 0, tall: 2.62, across: 2.2 },
  { at: 0.875, x: 0.02, y: 1.52, z: 2.1, pitch: 0.26, yaw: -0.05, tall: 2.32, across: 2.1 },
  { at: 0.95, x: 0.06, y: 1.5, z: 2.1, pitch: 0.26, yaw: 0.04, tall: 2.3, across: 2.1 },
  { at: 1, x: 0.16, y: 1.68, z: 2.1, pitch: 0.24, yaw: 0, tall: 2.8, across: 2.6 },
];
/** On a phone the words are above the page, so the camera may not go as close while it is signed. */
const SMALL = VIEWS.map((v) => (v.at > 0.85 && v.at < 1 ? { ...v, x: 0.08, y: 1.66, tall: 2.72, across: 2.4 } : v));

export async function createGust(o: GustOptions): Promise<GustHandle> {
  const { canvas, area, pin, calm } = o;
  let dead = false, started = false;
  /** A full window is a lot of pixels: never more of them than a modest laptop can paint sixty times a second. */
  const finest = () => clamp(Math.sqrt(1.3e6 / Math.max(1, area.clientWidth * area.clientHeight)), 0.75, Math.min(window.devicePixelRatio || 1, 1.5));
  let ratio = finest();
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: "high-performance" }), canvas, ratio);
  renderer.setClearColor(0, 0);
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene(), env = sharedStudio(renderer);
  scene.environment = env.texture; scene.environmentIntensity = 0.5;
  const camera = new THREE.PerspectiveCamera(24, 2, 0.5, 60);
  const key = new THREE.DirectionalLight("#fff3e2", 2.35);
  key.position.set(-4.8, 7.6, 7.4); key.target.position.set(0, 0.4, 0); key.castShadow = true;
  key.shadow.mapSize.set(1024, 1024); Object.assign(key.shadow.camera, { left: -5.4, right: 5.4, top: 4.6, bottom: -4.2, near: 0.5, far: 22 });
  key.shadow.bias = -0.0006; key.shadow.normalBias = 0.03; key.shadow.radius = 2.2;
  scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", "#f6b52f", 0.85));
  const floor = softFloor(21, 0.26), fm = floor.material as THREE.ShadowMaterial, laid = fm.onBeforeCompile; fm.color.set(SHADE); scene.add(floor);
  // Where the light's own window ends, shadows fade instead of stopping at a line.
  fm.onBeforeCompile = (shader, r) => { laid.call(fm, shader, r); shader.fragmentShader = shader.fragmentShader.replace("smoothstep(0.0, 0.09, min(rim.x, rim.y))", "smoothstep(0.0, 0.16, min(rim.x, rim.y))"); };

  let compiling = false;
  const free = () => { if (dead) return; dead = true; if (raf) cancelAnimationFrame(raf); off(); if (!compiling) dispose(); };
  // While the shaders are still being prepared nothing may be taken away, so then this waits.
  const dispose = () => {
    freeAll(scene); maps?.crisp.dispose(); maps?.smudge.dispose(); maps?.mark.dispose(); soft.dispose(); dropHush(); key.dispose(); env.dispose(); letGo(renderer);
  };
  let off = () => {}, raf = 0, maps: ReturnType<typeof scanTextures> | null = null;
  const soft = curlShadow(), tint = newTint(); tint.color.value.set(ROOM);
  const handle = { free };

  /* ---------- The sheets ---------- */
  const plan: { kind: Kind; color?: string }[] = [{ kind: "text" }, { kind: "dyed", color: INK.coral }, { kind: "table" }, { kind: "text" }, { kind: "dyed", color: INK.pine }, { kind: "chart" }, { kind: "form" }, { kind: "dyed", color: INK.blush }, { kind: "cover" }, { kind: "text" }, { kind: "dyed", color: INK.coral }];
  const what = (level: number) => (level === 0 ? { kind: "cover" as Kind } : level === THIRD * 2 ? { kind: "chart" as Kind } : plan[(level * 5 + 3) % plan.length]) as { kind: Kind; color?: string };
  const levels = Array.from({ length: N }, (_, i) => i), paper = paperClay(tint);
  const packs: { set: ReturnType<typeof sheets>; own: number[] }[] = [];
  for (const kind of ["cover", "text", "chart", "table", "form", "dyed"] as Kind[]) {
    const own = levels.filter((i) => i !== SCAN && what(i).kind === kind); if (!own.length) continue;
    const set = sheets(sheet(kind), paper, own.length, soft);
    own.forEach((i, k) => set.o.setColorAt(k, new THREE.Color(what(i).color ?? "#ffffff")));
    packs.push({ set, own }); scene.add(set.o);
    await breath(); if (dead) return handle;
  }
  await document.fonts.ready; maps = scanTextures(); await breath(); if (dead) return handle;
  const bar = { value: 1.3 }, lit = { value: 0 };
  const scan = sheets(blankLeaf(), paperClay(tint, { bar, lit, ...maps }), 1, soft); packs.push({ set: scan, own: [SCAN] }); scene.add(scan.o);

  // Everything that belongs to one page moves in its space.
  const page = new THREE.Group(), toolTint = newTint(); toolTint.color.value.set(ROOM);
  const lamp = makeLamp(toolTint), pen = makePen(toolTint), ink = makeInk(toolTint), knife = makeKnife(toolTint);
  const pile = new THREE.Group(); scene.add(page, pile); pile.add(knife); page.add(lamp, ink.group, pen);
  ink.group.position.set(-0.6, SIGN_Y + 0.06, ST / 2 + 0.006); const INK_SCALE = 1.2; ink.group.scale.setScalar(INK_SCALE);
  const tags = ["1\u201312", "13\u201324", "25\u201336"].map((t) => { const m = tag(t, toolTint); scene.add(m); return m; });
  await breath(); if (dead) return handle;
  const CLIPS: [number, number, number, string][] = [[-1.5, 1.0, 0.5, INK.coral], [1.3, 1.35, -0.7, INK.pine], [1.62, 0.55, 1.2, INK.paper], [-1.7, -0.6, 2.4, INK.pine]];
  const clipMaterial = clay({ painted: true, tint, rough: 0.4 }), clipGeometry = clip();
  const clips = new THREE.InstancedMesh(clipGeometry, clipMaterial, CLIPS.length); clips.castShadow = clips.receiveShadow = true; clips.frustumCulled = false; CLIPS.forEach((c, i) => clips.setColorAt(i, new THREE.Color(c[3]))); scene.add(clips);
  const rugs = [0, 1, 2].map(() => { const m = contact(SW * 1.75, SH * 1.7), mm = m.material as THREE.MeshBasicMaterial; mm.color.set(SHADE); scene.add(m); return m; });

  /* ---------- One sheet's own weight ---------- */
  let seed = 11; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647, some = (a: number) => (rnd() * 2 - 1) * a;
  interface Leaf { u: number; v: number; depth: number; big: number; start: number; go: number; from: THREE.Vector3; qa: THREE.Quaternion; tilt: [number, number, number]; curl: [number, number, number, number]; slack: [number, number, number]; x: Spring; y: Spring; rx: Spring; ry: Spring; k: Spring; sx: number; sy: number }
  const loose = (): [Spring, Spring, Spring, Spring, Spring] => { const e = 26 + rnd() * 16; return [new Spring(0, e, 5.2), new Spring(0, e, 5.2), new Spring(0, e * 1.3, 5), new Spring(0, e * 1.3, 5), new Spring(0, 60, 6)]; };
  const leaves: Leaf[] = levels.map((i) => {
    const [x, y, rx, ry, k] = loose(), s = rnd() > 0.5 ? 1 : -1;
    return { u: 0, v: 0, depth: 12, big: 100, start: 0, go: 0, from: new THREE.Vector3(), qa: new THREE.Quaternion(), tilt: [some(0.75), some(0.85), some(0.7)], curl: [s * (0.45 + rnd() * 0.75), rnd() * Math.PI, 0.1 + rnd() * 0.16, rnd() * 6.3], slack: [some(0.05), some(0.05), some(0.05)], x, y, rx, ry, k, sx: 0, sy: 0, i } as Leaf;
  });

  /* ---------- Size ---------- */
  let W = 1, H = 1, wide = true, focal = 1;
  const NAV = 64;
  const rest = { cx: 0.5, cy: 0.5, w: 1, h: 1 };
  const setCamera = (p: number, extraPitch: number, extraYaw: number) => {
    const views = wide ? VIEWS : SMALL; let i = 0; while (i < views.length - 2 && p > views[i + 1].at) i++;
    const a = views[i], b = views[i + 1], t = smooth(a.at, b.at, p), m = (k: keyof View) => mixNum(a[k], b[k], t);
    // The storm fills the room; everything after it belongs beside the words (below them on a phone).
    const s = smooth(0.05, 0.22, p), rw = mixNum(W, rest.w, s), rh = mixNum(H - NAV, rest.h, s), cx = mixNum(W / 2, rest.cx, s), cy = mixNum((H + NAV) / 2, rest.cy, s);
    const metres = Math.max((m("tall") * H) / rh, (m("across") * H) / rw), dist = metres / 2 / Math.tan((camera.fov * Math.PI) / 360), pitch = m("pitch") + extraPitch, yaw = m("yaw") + extraYaw;
    const x = m("x"), y = m("y"), z = m("z");
    camera.position.set(x + Math.sin(yaw) * Math.cos(pitch) * dist, y + Math.sin(pitch) * dist, z + Math.cos(yaw) * Math.cos(pitch) * dist);
    camera.lookAt(x, y, z); camera.aspect = W / H; camera.setViewOffset(W, H, W / 2 - cx, H / 2 - cy, W, H); camera.updateMatrixWorld();
  };
  /** Sheets stand in a ring round the heading: small and far close to it, big and near at the edges of the window. */
  const scatter = () => {
    seed = 23; focal = H / 2 / Math.tan((camera.fov * Math.PI) / 360);
    setCamera(0, 0, 0);
    let bx = o.eye.offsetLeft, by = o.eye.offsetTop; for (let n = o.eye.offsetParent as HTMLElement | null; n && n !== area; n = n.offsetParent as HTMLElement | null) { bx += n.offsetLeft; by += n.offsetTop; }
    const hw = o.eye.offsetWidth / 2, hh = o.eye.offsetHeight / 2, hx = bx + hw, hy = by + hh, air = wide ? 18 : 10;
    const radius = (depth: number) => (focal / depth) * 1.12;
    const spots = leaves.map((l, i) => {
      const f = Math.pow((i + 0.5) / N, 0.85), depth = mixNum(wide ? 25 : 27, wide ? 7.6 : 10, f), a = i * 2.39996 + 0.9;
      const c = Math.cos(a), s = Math.sin(a), r = radius(depth), inner = Math.min((hw + r + air) / Math.max(1e-3, Math.abs(c)), (hh + r + air) / Math.max(1e-3, Math.abs(s)));
      const outer = Math.min((W * 0.5 + r * 0.35) / Math.max(1e-3, Math.abs(c)), (H * 0.5 + r * 0.35) / Math.max(1e-3, Math.abs(s))), d = mixNum(inner, Math.max(inner, outer), rnd());
      l.depth = depth; l.big = r; return { x: hx + c * d, y: hy + s * d, r };
    });
    for (let pass = 0; pass < 60; pass++) {
      for (let i = 0; i < N; i++) for (let j = 0; j < i; j++) {
        const a = spots[i], b = spots[j], dx = a.x - b.x, dy = a.y - b.y, d = Math.hypot(dx, dy) || 1, want = (a.r + b.r) * 0.86; if (d >= want) continue;
        const push = (want - d) * 0.18, share = b.r / (a.r + b.r); a.x += (dx / d) * push * share * 2; a.y += (dy / d) * push * share * 2; b.x -= (dx / d) * push * (1 - share) * 2; b.y -= (dy / d) * push * (1 - share) * 2;
      }
      for (const q of spots) {
        q.x = clamp(q.x, -q.r * 0.3, W + q.r * 0.3); q.y = clamp(q.y, NAV - q.r * 0.25, H + q.r * 0.3);
        const ox = hw + q.r + air - Math.abs(q.x - hx), oy = hh + q.r + air - Math.abs(q.y - hy);
        if (ox > 0 && oy > 0) { if (oy < ox * 1.6 && hy - hh > q.r) q.y += Math.sign(q.y - hy || 1) * oy; else q.x += Math.sign(q.x - hx || 1) * ox; }
      }
    }
    const v = new THREE.Vector3(), order = spots.map((q, i) => [wide ? q.x : q.y, i]).sort((a, b) => a[0] - b[0]);
    // Those standing where the words are about to appear leave first and close together, the others in their own time.
    const crowd = order.filter(([at]) => at < (wide ? W * 0.44 : H * 0.42)).length;
    leaves.forEach((l, i) => {
      const q = spots[i]; l.u = q.x; l.v = q.y;
      v.set(((q.x - W / 2) / focal) * l.depth, (-(q.y - (H + NAV) / 2) / focal) * l.depth, -l.depth); l.from.copy(v).applyMatrix4(camera.matrixWorld);
      l.qa.setFromEuler(new THREE.Euler(l.tilt[0], l.tilt[1], -Math.atan2(q.y - hy, q.x - hx) + Math.PI / 2 + l.tilt[2])).premultiply(camera.quaternion);
    });
    // The bottom of the pile is filled first, whoever gets there.
    order.forEach(([, i], k) => { leaves[i].start = k; leaves[i].go = k < crowd ? START + (k / crowd) * 0.03 : START + 0.04 + ((k - crowd) / Math.max(1, N - 1 - crowd)) * (SPREAD - 0.04); });
  };
  const size = () => {
    W = Math.max(1, canvas.clientWidth); H = Math.max(1, canvas.clientHeight); wide = W > 860;
    if (wide) Object.assign(rest, { cx: W * (calm ? 0.72 : 0.69), cy: (H + NAV) / 2, w: W * 0.56, h: H - NAV - 40 }); else { const top = calm ? H - 430 : Math.max(330, H * 0.46), foot = calm ? 20 : 70; Object.assign(rest, { cx: W / 2, cy: (top + H - foot) / 2, w: W, h: H - foot - top }); }
    renderer.setPixelRatio(ratio); renderer.setSize(W, H, false); scatter(); wake(400);
  };

  /* ---------- Story ---------- */
  const flow = new Spring(0, 130, 21), thud = new Spring(0, 260, 11), flop = new Spring(0, 190, 8), jump = new Spring(0, 210, 9), leanX = new Spring(0, 70, 9), leanY = new Spring(0, 70, 9), eyeX = new Spring(0, 34, 11), eyeY = new Spring(0, 34, 11), rushed = new Spring(0, 60, 9), penLag = new Spring(0, 160, 13), penSway = new Spring(0, 90, 8);
  const all = [flow, thud, flop, jump, leanX, leanY, eyeX, eyeY, rushed, penLag, penSway];
  let lens = -1, landed = false, enter = 1, time = 0, rush = 0;
  const pointer = { x: 0, y: 0, vx: 0, vy: 0, inside: false }, puffs: { x: number; y: number; age: number }[] = [];

  const flat = new THREE.Quaternion().setFromAxisAngle(X, -Math.PI / 2), q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), q3 = new THREE.Quaternion(), qPage = new THREE.Quaternion();
  const v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), v3 = new THREE.Vector3(), right = new THREE.Vector3(), up = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), m4 = new THREE.Matrix4(), tip = new THREE.Vector3(), ahead = new THREE.Vector3();
  const levelOf = new Array<number>(N);

  const update = (dt: number) => {
    time += dt; flow.step(dt);
    const p = clamp(flow.x), still = calm;
    const live = pointer.inside && !still;
    eyeX.to = live ? (pointer.x / W) * 2 - 1 : 0; eyeY.to = live ? (pointer.y / H) * 2 - 1 : 0;
    const face = smooth(0.62, 0.7, p);
    leanX.to = live ? clamp((pointer.x - rest.cx) / (W * 0.4), -1, 1) : 0; leanY.to = live ? clamp((pointer.y - rest.cy) / (H * 0.5), -1, 1) : 0; rushed.to = rush;
    all.forEach((s) => s !== flow && s.step(dt));
    rush *= Math.exp(-dt * 6); pointer.vx *= Math.exp(-dt * 9); pointer.vy *= Math.exp(-dt * 9);
    setCamera(p, eyeY.x * -0.025 + thud.x * 0.05, eyeX.x * 0.045);
    right.setFromMatrixColumn(camera.matrixWorld, 0); up.setFromMatrixColumn(camera.matrixWorld, 1);

    // The drop: everything hangs in the air, a little untidy, and then has weight.
    const neat = smooth(0.285, 0.312, p), fall = Math.pow(span(DROP0, DROP1, p), 2.2), hover = (1 - fall) * mixNum(0.9, 0.62, smooth(0.2, 0.29, p)), gap = GAP * mixNum(1.5, 1, neat) * (1 + thud.x * 0.35);
    if (!landed && p > DROP1 - 0.002) { landed = true; if (!still) { thud.v -= 5.5; flop.v += 5.5; jump.v += 3.4; } } else if (landed && p < DROP0) landed = false;
    const spin = mixNum(-1.25, -0.42, smooth(0.05, 0.33, p)) + smooth(0.33, 0.4, p) * 0.2 + smooth(0.44, 0.56, p) * 0.22;

    // The cut: the knife goes through once each way, and each part gives way behind it.
    const c1 = span(0.405, 0.455, p), c2 = span(0.462, 0.512, p), openA = smooth(0.2, 1, c1), openB = smooth(0.2, 1, c2);
    const away = ease(0.5, 0.572, p), slide = ease(0.505, 0.56, p), settle = ease(0.53, 0.585, p), home = smooth(0.61, 0.7, p);
    const third = THIRD * gap, D = 1.98;
    const calmDown = smooth(0.6, 0.68, p) * (1 - smooth(0.955, 1, p) * 0.75);
    const part = [
      { x: -D * away, y: mixNum(2 * third + 0.16 * openA + 0.12 * openB, 0, ease(0.525, 0.58, p)) + Math.sin(away * Math.PI) * 0.7, z: 0, yaw: spin * (1 - away) + 0.13 * away, roll: 0.07 * Math.sin(openA * Math.PI) },
      { x: 0, y: mixNum(third + 0.13 * openB, 0, settle) + Math.sin(settle * Math.PI) * 0.12, z: 0, yaw: mixNum(spin, -0.03, away), roll: -0.05 * Math.sin(openB * Math.PI) },
      { x: D * slide, y: 0, z: 0, yaw: mixNum(spin, -0.16, slide), roll: 0 },
    ];
    // Behind the page that is being read, the piles step back.
    part[0].x += 0.92 * home; part[0].z = -1.5 * home; part[1].z = -1.9 * home; part[2].z = -1.2 * home; part[2].x += 0.1 * home;

    // Where the read page stands, and how it turns to us.
    const lift = ease(0.592, 0.69, p);
    page.position.set(0, 1.72, 2.1); qPage.setFromEuler(new THREE.Euler(-0.2 + leanY.x * 0.07 * face - thud.x * 0.05, leanX.x * 0.14 * face - 0.1 + smooth(0.7, 0.84, p) * 0.14, -0.018 * face));

    fm.opacity = 0.6 * smooth(0.13, 0.3, p); floor.visible = fm.opacity > 0.01;
    // The light looks closely at one page, or widely at the whole floor.
    const close = smooth(0.62, 0.7, p), sc = key.shadow.camera;
    if (close !== lens) { lens = close; sc.left = -(sc.right = mixNum(5.4, 3.1, close)); sc.top = mixNum(4.6, 2.9, close); sc.bottom = mixNum(-4.2, -2.7, close); sc.updateProjectionMatrix(); key.target.position.set(0, mixNum(0.4, 1.1, close), mixNum(0, 0.9, close)); key.position.set(-4.8, 7.2, 7.4).add(key.target.position); key.shadow.radius = mixNum(2.2, 3, close); }
    for (let i = 0; i < N; i++) {
      const l = leaves[i], level = N - 1 - l.start; levelOf[i] = level;
      const s = l.go, t = span(s, s + FLY, p), e = ease(0, 1, t), air = 1 - e;
      // Wind: sheets lean away from the cursor, are dragged along by it, and curl when the page rushes past.
      let wx = 0, wy = 0;
      if (air > 0.02) {
        const dx = l.u - pointer.x, dy = l.v - pointer.y, d = Math.hypot(dx, dy) || 1, near = live ? Math.exp(-Math.pow(d / (170 + l.big * 0.8), 2)) : 0;
        wx = (dx / d) * near * 0.42; wy = (-dy / d) * near * 0.42;
        l.x.v += pointer.vx * near * dt * 0.06; l.y.v -= pointer.vy * near * dt * 0.06; l.ry.v += pointer.vx * near * dt * 0.11; l.rx.v += pointer.vy * near * dt * 0.11; l.k.v += near * (Math.abs(pointer.vx) + Math.abs(pointer.vy)) * dt * 0.035;
        for (const f of puffs) { const ax = l.u - f.x, ay = l.v - f.y, r = Math.hypot(ax, ay) || 1, wave = f.age * 1500, hit = Math.exp(-Math.pow((r - wave) / 130, 2)) * Math.exp(-r / 700) * 60 * dt; l.x.v += (ax / r) * hit; l.y.v -= (ay / r) * hit; l.rx.v += (ay / r) * hit * 1.6; l.ry.v += (ax / r) * hit * 1.6; l.k.v += hit * 0.5; }
      }
      l.x.to = wx; l.y.to = wy + rushed.x * 0.22; l.rx.to = wy * -0.9 + rushed.x * 0.4; l.ry.to = wx * 0.9; l.k.to = Math.abs(wx) * 0.4 + rushed.x * 0.25;
      l.x.step(dt); l.y.step(dt); l.rx.step(dt); l.ry.step(dt); l.k.step(dt);

      // In the air.
      const bob = still ? 0 : Math.sin(time * 0.55 + i * 1.7) * 0.05, out = 1 + (1 - enter) * (0.25 + 5 / l.depth);
      v1.copy(l.from).sub(camera.position); // the gust closes in from the edges as the room arrives
      const du = ((l.u - W / 2) / focal) * l.depth * (out - 1), dv = (-(l.v - H / 2) / focal) * l.depth * (out - 1);
      v1.copy(l.from).addScaledVector(right, du + l.x.x * (l.depth / 13)).addScaledVector(up, dv + l.y.x * (l.depth / 13) + bob);
      q1.copy(l.qa).multiply(q3.setFromEuler(new THREE.Euler(l.rx.x + bob * 0.8, l.ry.x + (1 - enter) * 0.7, (1 - enter) * 0.9)));
      // On the pile.
      const g = level < THIRD ? 0 : level < THIRD * 2 ? 1 : 2, w = part[g], inside = THIRD - 1 - (level % THIRD), mess = 1 - neat * 0.86;
      const sway = Math.max(0, 1 - level / 7) * (1 - face) * landedNess(p);
      const ly = w.y + (inside + 0.5) * gap + hover + Math.abs(l.slack[2]) * mess * 0.4, lx = l.slack[0] * mess + leanX.x * 0.035 * sway, lz = l.slack[1] * mess;
      const cy = Math.cos(w.yaw), sy = Math.sin(w.yaw);
      v2.set(w.x + lx * cy + lz * sy, ly, w.z - lx * sy + lz * cy);
      q2.setFromAxisAngle(Y, w.yaw + l.slack[2] * 1.6 * mess).multiply(q3.setFromAxisAngle(Z, w.roll)).multiply(flat);
      // Down from above, in one long curve.
      if (e < 1) {
        v3.set(v2.x + (v1.x - v2.x) * 0.22, v2.y + (wide ? 2.5 : 0.9) + l.slack[0] * 8, v2.z + (v1.z - v2.z) * 0.12 + 0.35);
        const a = air * air, b = 2 * air * e, c = e * e; v2.set(v1.x * a + v3.x * b + v2.x * c, v1.y * a + v3.y * b + v2.y * c, v1.z * a + v3.z * b + v2.z * c);
        q2.slerp(q1, 1 - smooth(0.12, 0.92, t)); q2.multiply(q3.setFromAxisAngle(X, Math.sin(t * Math.PI) * 0.5 * Math.sign(l.curl[0])));
      }
      const droop = Math.pow(1 - level / N, 2);
      let curl = l.curl[0] * (1 - smooth(0.35, 0.98, t)) * (1 + l.k.x * 0.6) + Math.sin(t * Math.PI) * 0.5 * Math.sign(l.curl[0]), wave = l.curl[2] * (1 - smooth(0.4, 0.95, t)), dir = l.curl[1];
      if (t >= 1) { curl = -flop.x * 0.3 * droop + Math.max(0, 1 - level / 5) * 0.05 * sway * (1 + leanY.x); dir = 0.5; }
      let fade = clamp((l.depth - 13) / 22) * air * 0.75 + calmDown * 0.86 * e;
      if (i === scanLeaf()) {
        // The page to be read is lifted off the middle pile.
        if (lift > 0) {
          v3.set(v2.x + 0.25, v2.y + 1.9, v2.z + 0.9); const a = (1 - lift) * (1 - lift), b = 2 * lift * (1 - lift), c = lift * lift; v2.set(v2.x * a + v3.x * b + page.position.x * c, v2.y * a + v3.y * b + page.position.y * c, v2.z * a + v3.z * b + page.position.z * c);
          q2.slerp(qPage, smooth(0.1, 1, lift)); curl += Math.sin(lift * Math.PI) * -0.5 + thud.x * 0.1; dir = mixNum(0.5, 1.45, lift);
        }
        fade *= 1 - e; page.position.copy(v2); page.quaternion.copy(q2);
      }
      const [pack, k] = seat[i];
      m4.compose(v2, q2, one); pack.set.o.setMatrixAt(k, m4); pack.set.curl.setXYZW(k, curl, dir, wave, l.curl[3]); pack.set.fade.setX(k, fade);
    }
    packs.forEach(({ set }) => { set.o.instanceMatrix.needsUpdate = set.curl.needsUpdate = set.fade.needsUpdate = true; });

    /* The tools */
    knife.visible = p > 0.375 && p < 0.545;
    if (knife.visible) {
      const inn = smooth(0.378, 0.405, p), between = smooth(0.453, 0.464, p), leave = smooth(0.508, 0.54, p), x = c2 > 0 ? mixNum(-1.75, 1.75, smooth(0, 1, c2)) : mixNum(1.75, -1.75, smooth(0, 1, c1));
      const highA = 2 * third + 0.08, highB = third + 0.065;
      pile.rotation.y = spin; knife.position.set(x + (1 - inn) * 3.4 + leave * 4.2, mixNum(highA, highB, between) + (1 - inn) * 0.9 + leave * 1.1, 0.42); knife.rotation.set(0, 0, (1 - inn) * -0.5 + leave * -0.4);
    }
    const lampOn = p > 0.655 && p < 0.86; lamp.visible = lampOn;
    bar.value = mixNum(wide ? 1.12 : 1.03, -0.1, span(0.69, 0.806, p)); lit.value = smooth(0.665, 0.69, p) * (1 - smooth(0.8, 0.825, p));
    if (lampOn) { const come = smooth(0.655, 0.69, p), go = smooth(0.806, 0.858, p); lamp.position.set(go * 3.6 + (wide ? 0 : (1 - come) * 3), (bar.value - 0.5) * SH + 0.11 + (wide ? (1 - come) * 1.6 : 0), 0.17 + go * 0.5 + (1 - come) * 0.4); lamp.rotation.set(0.12, 0, go * -0.5 + rushed.x * 0.02); }
    // The pen follows its own line and leans where it is going.
    const wrote = span(0.866, 0.942, p), dot = smooth(0.944, 0.956, p); ink.upTo(wrote, smooth(0.955, 0.962, p)); pen.visible = p > 0.825;
    if (pen.visible) {
      ink.curve.getPointAt(wrote, tip); ink.curve.getPointAt(Math.min(1, wrote + 0.012), ahead);
      const come = ease(0.828, 0.866, p), go = smooth(0.964, 0.996, p), busy = wrote > 0 && wrote < 1 ? 1 : 0;
      penSway.to = (ahead.x - tip.x) * 9 * busy; penLag.to = (ahead.y - tip.y) * 7 * busy; tip.lerp(ink.dot, dot);
      const z = ST / 2 + 0.012 + (1 - come) * 1.1 + Math.sin(dot * Math.PI) * 0.16 + Math.sin(go * Math.PI) * 0.25 + go * 0.16;
      pen.position.set(ink.group.position.x + tip.x * INK_SCALE + (1 - come) * 2.4 + go * 1.32, ink.group.position.y + tip.y * INK_SCALE - (1 - come) * 0.5 - go * 0.42, z);
      pen.rotation.set(0.86 - penLag.x * 0.12 - go * 0.62, 0, -0.62 - penSway.x * 0.12 + go * 0.36 + (1 - come) * 0.3, "ZXY");
    }
    const shown = [ease(0.572, 0.592, p), ease(0.578, 0.598, p), ease(0.584, 0.604, p)], hide = smooth(0.615, 0.65, p);
    tags.forEach((m, i) => { const k = shown[i] * (1 - hide); m.visible = k > 0.01; m.scale.setScalar(Math.max(0.001, k)); m.position.set(part[i].x + (i - 1) * 0.04, 0.19 * k, SH / 2 + 0.34 + part[i].z); m.rotation.set(-0.42, part[i].yaw * 0.6, 0); });
    CLIPS.forEach(([x, z, r], i) => { const k = smooth(0.12, 0.2, p) * (1 - smooth(0.36, 0.4, p)), hop = Math.max(0, jump.x) * (0.55 + (i % 3) * 0.3); q1.setFromEuler(new THREE.Euler(hop * 1.4, r + hop * (i % 2 ? 2 : -2), hop)); m4.compose(v1.set(x, 0.04 + hop, z), q1, v2.setScalar(Math.max(0.0001, k))); clips.setMatrixAt(i, m4); });
    clips.instanceMatrix.needsUpdate = true; clips.visible = p > 0.12 && p < 0.4;
    rugs.forEach((r, i) => { const w = part[i], m = r.material as THREE.MeshBasicMaterial, g = i === 2 ? 1 : i === 0 ? away : settle; r.position.set(w.x, 0.004 + i * 0.001, w.z); r.rotation.z = w.yaw; m.opacity = 0.75 * g * (1 - clamp((w.y + hover) * 1.3)) * smooth(0.12, 0.33, p); r.visible = m.opacity > 0.01; });
  };
  const landedNess = (p: number) => smooth(0.33, 0.35, p);
  let scanAt = 0; const scanLeaf = () => scanAt;
  /** Which draw, and which place in it, belongs to each sheet. */
  let seat: [(typeof packs)[number], number][] = [];
  const seats = () => {
    // The pile is filled in the order sheets leave, so what a sheet looks like is decided by the level it ends on.
    const byLevel: [(typeof packs)[number], number][] = new Array(N); packs.forEach((pack) => pack.own.forEach((level, k) => (byLevel[level] = [pack, k])));
    seat = leaves.map((l) => byLevel[N - 1 - l.start]); scanAt = leaves.findIndex((l) => N - 1 - l.start === SCAN);
  };

  /* ---------- Pointer and scroll ---------- */
  const move = (e: PointerEvent) => {
    if (e.pointerType === "touch") return;
    const r = canvas.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    if (pointer.inside) { pointer.vx = clamp(pointer.vx + (x - pointer.x) * 9, -1600, 1600); pointer.vy = clamp(pointer.vy + (y - pointer.y) * 9, -1600, 1600); }
    pointer.x = x; pointer.y = y; pointer.inside = true; wake(1400);
  };
  const down = (e: PointerEvent) => {
    if (e.button || calm || (e.target as HTMLElement).closest("a,button")) return;
    const r = canvas.getBoundingClientRect(); puffs.push({ x: e.clientX - r.left, y: e.clientY - r.top, age: 0 }); if (puffs.length > 3) puffs.shift();
    if (flow.x > 0.3) { thud.v -= 3; flop.v += 2.6; jump.v += 1.2; } wake(2200);
  };
  const leave = () => { pointer.inside = false; wake(1600); };
  let lastY = window.scrollY, coast = 0;
  const scrolled = () => {
    flow.to = calm ? 1 : travelled(pin); const top = pin.getBoundingClientRect().top; enter = calm ? 1 : clamp(1 - top / innerHeight);
    rush = clamp(rush + (window.scrollY - lastY) / 260, -1, 1); lastY = window.scrollY; coast = performance.now() + 600; wake(0);
  };
  area.addEventListener("pointermove", move); area.addEventListener("pointerdown", down); area.addEventListener("pointerleave", leave); window.addEventListener("scroll", scrolled, { passive: true });

  /* ---------- Frame ---------- */
  let last = 0, awake = 0, seen = true, share = 1, owed = 0, slow = 0;
  const wake = (ms: number) => { awake = Math.max(awake, performance.now() + ms); if (!raf && seen && !dead && started) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const busy = () => all.some((s) => s.busy) || (flow.x < 0.3 && leaves.some((l) => l.x.busy || l.y.busy || l.rx.busy || l.ry.busy)) || puffs.length > 0;
  const frame = (now: number) => {
    raf = 0; if (dead || !seen) return;
    const gap = now - last; last = now; const beat = turn(now), moving = now < awake || now < coast || busy();
    if (!moving && (calm || now > Math.max(awake, coast) + 25000)) return;
    raf = requestAnimationFrame(frame);
    // Half out of the window it takes turns with its neighbours; at rest it breathes thirty times a second.
    if ((share < 0.6 && beat % 2) || (!moving && gap + owed < 31)) { owed = Math.min(owed + gap, 50); return; }
    if (moving && gap > 21 && gap < 90) { if (++slow > 40 && ratio > 0.8) { slow = 0; ratio = Math.max(0.8, ratio - 0.2); renderer.setPixelRatio(ratio); renderer.setSize(W, H, false); } } else slow = Math.max(0, slow - 0.4);
    let t = Math.min(gap + owed, 50) / 1000; owed = 0;
    for (let i = puffs.length - 1; i >= 0; i--) if ((puffs[i].age += t) > 1.2) puffs.splice(i, 1);
    if (calm) { flow.set(flow.to); update(0); } else while (t > 0) { const s = Math.min(t, 1 / 90); update(s); t -= s; }
    renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera);
  };
  const io = new IntersectionObserver(([e]) => { seen = e.isIntersecting; share = e.intersectionRatio; if (seen) wake(0); else if (raf) { cancelAnimationFrame(raf); raf = 0; } }, { threshold: [0, 0.3, 0.6, 0.9] });
  const ro = new ResizeObserver(() => { size(); seats(); });
  off = () => { io.disconnect(); ro.disconnect(); window.removeEventListener("scroll", scrolled); area.removeEventListener("pointermove", move); area.removeEventListener("pointerdown", down); area.removeEventListener("pointerleave", leave); };

  size(); seats(); scrolled(); rush = 0; all.forEach((s) => s.set(s.to)); update(0);
  compiling = true; await compiled(renderer, scene, camera); compiling = false;
  if (dead) { dispose(); return handle; }
  renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera); await breath(); if (dead) return handle;
  // Everything that only comes later is drawn once now, unseen, so nothing has to be fetched in the middle of a scroll.
  ink.upTo(1, 1);
  for (const g of [knife, lamp, pen, clips, ink.group, floor, ...tags]) {
    const drawn: THREE.Object3D[] = []; g.visible = true; g.traverse((n) => { if (n.frustumCulled) { n.frustumCulled = false; drawn.push(n); } });
    renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera); drawn.forEach((n) => (n.frustumCulled = true)); g.visible = false; await breath(); if (dead) return handle;
  }
  ink.group.visible = true; update(0); started = true;
  io.observe(canvas); ro.observe(canvas); last = performance.now(); wake(600); o.onReady();
  return handle;
}
