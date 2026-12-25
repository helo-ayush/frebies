/** The long row of clay bars. Every pose is a plain function of how far the page is scrolled; springs only give it weight. */
import * as THREE from "three";
import { ball, clamp, clay, cushion, dropHush, freeAll, INK, join, mixNum, newTint, paint, roundedPoly, roundedRect, softFloor, Spring, sharedStudio, turn } from "@/components/clay/kit";
import { compiled, drawn, letGo, seated } from "../../objects/kept";
import { write } from "./writing";

export interface RowOptions {
  canvas: HTMLCanvasElement;
  /** Hears the pointer. Null when only stills are wanted. */
  area: HTMLElement | null;
  /** Pixels at the top and bottom that belong to the menu and the words. */
  room(): { top: number; base: number };
  /** Before 0 the section is still coming in, after 1 it is leaving. */
  at(): number;
  onReady(): void;
  onStrike(note: number, force: number): void;
}
export interface RowHandle { wake(ms?: number): void; still(at: number, out: HTMLCanvasElement): void; free(): void }

/* ---------- Sizes, in metres ---------- */
const N = 64, FIRST = 25, KEPT = 15, LAST = FIRST + KEPT - 1, MID = 32;
const STEP = 0.62, THICK = 0.37, DEEP = 0.92;
const TOTAL = N + KEPT, R = 0.38;
const xOf = (i: number) => (i - MID) * STEP;

const RAMP = ["#ef4a22", "#f56a37", "#f88a3f", "#f8a531", "#f8b62d", "#fac95f", "#fddc9c", "#fbcdb8", "#f6a58e"];
const VOICE = ["#ee4a24", "#f1572f", "#f46a42", "#f1572f", "#ee4a24"], MUSIC = ["#f8b62d", "#fac353", "#fdd98f", "#fac353", "#f8b62d"];
const GREEN = "#1f7a61", LIT = "#1f7560", FLOOR = "#125a47", DARK = "#0c4838";
/** Three words said out loud, and a steady band under them. */
const SUNG = [1.3, 2.5, 3.35, 2.7, 1.45, 1.25, 2.2, 2.75, 2.1, 1.2, 1.5, 2.9, 3.5, 2.6, 1.35];
const BAND = [2.6, 1.25, 1.9, 1.25, 2.6, 1.25, 1.9, 1.25, 2.6, 1.25, 1.9, 1.25, 2.6, 1.25, 1.9];
const HIGH = Array.from({ length: N }, (_, i) => {
  if (i >= FIRST && i <= LAST) return Math.max(SUNG[i - FIRST], BAND[i - FIRST]);
  const h = 1.05 + 1.05 * Math.abs(Math.sin(i * 0.47 + 0.6)) + 0.65 * Math.abs(Math.sin(i * 1.27)) + 0.3 * Math.sin(i * 2.9);
  // The ball lands on every third bar, so those are never hidden behind the others.
  return i % 3 ? h : Math.max(2.35, h);
});

/* ---------- Curves ---------- */
const seg = (p: number, a: number, b: number) => clamp((p - a) / (b - a));
const soft = (t: number) => t * t * (3 - 2 * t);
const part = (p: number, a: number, b: number) => soft(seg(p, a, b));

/** A smooth line through points that never swings past them. */
function curve(points: [number, number][]) {
  const n = points.length, d = points.slice(1).map((q, i) => (q[1] - points[i][1]) / (q[0] - points[i][0]));
  const m = points.map((_, i) => (i === 0 || i === n - 1 ? 0 : d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i])));
  return (p: number) => {
    if (p <= points[0][0]) return points[0][1];
    if (p >= points[n - 1][0]) return points[n - 1][1];
    let i = 0; while (p > points[i + 1][0]) i++;
    const [x0, y0] = points[i], [x1, y1] = points[i + 1], h = x1 - x0, t = (p - x0) / h, t2 = t * t, t3 = t2 * t;
    return y0 * (2 * t3 - 3 * t2 + 1) + m[i] * h * (t3 - 2 * t2 + t) + y1 * (3 * t2 - 2 * t3) + m[i + 1] * h * (t3 - t2);
  };
}

interface Shot { p: number; turn: number; tilt: number; x: number; y: number; z: number; across: number; tall: number; fov: number; fog: number; far: number }
const shots = (list: Shot[]) => {
  const keys = ["turn", "tilt", "x", "y", "z", "across", "tall", "fov", "fog", "far"] as const;
  const lines = Object.fromEntries(keys.map((k) => [k, curve(list.map((s) => [s.p, s[k]]))])) as Record<(typeof keys)[number], (p: number) => number>;
  return lines;
};
const WIDE = shots([
  { p: -0.36, turn: -74, tilt: 7, x: -15.5, y: 2.45, z: 0, across: 6, tall: 5, fov: 40, fog: 12, far: 44 },
  { p: 0, turn: -70, tilt: 8, x: -10.5, y: 2.45, z: 0, across: 6, tall: 5.2, fov: 40, fog: 12, far: 44 },
  { p: 0.2, turn: -60, tilt: 9, x: -3.2, y: 2.4, z: 0, across: 8, tall: 5.9, fov: 36, fog: 14, far: 46 },
  { p: 0.35, turn: -9, tilt: 9, x: 0, y: 2.15, z: 0, across: 16.4, tall: 4.6, fov: 24, fog: 40, far: 90 },
  { p: 0.52, turn: 4, tilt: 11, x: 0, y: 2.1, z: 0, across: 16, tall: 4.6, fov: 24, fog: 40, far: 90 },
  { p: 0.655, turn: -88, tilt: 12, x: -2.6, y: 1.12, z: 0, across: 11, tall: 5.4, fov: 40, fog: 40, far: 90 },
  { p: 0.735, turn: -86, tilt: 14, x: -2.5, y: 1.2, z: 0, across: 11, tall: 6, fov: 40, fog: 40, far: 90 },
  { p: 0.84, turn: -7, tilt: 46, x: 0, y: 0, z: -0.9, across: 14.8, tall: 6.4, fov: 26, fog: 40, far: 90 },
  { p: 1, turn: 0, tilt: 52, x: 0, y: 0, z: -0.75, across: 15, tall: 5.6, fov: 26, fog: 40, far: 90 },
]);
const TALL = shots([
  { p: -0.36, turn: -68, tilt: 9, x: -16, y: 1.2, z: 0, across: 5, tall: 5.4, fov: 42, fog: 12, far: 40 },
  { p: 0, turn: -66, tilt: 9, x: -11.6, y: 1.3, z: 0, across: 5, tall: 5.4, fov: 42, fog: 12, far: 40 },
  { p: 0.2, turn: -54, tilt: 10, x: -4, y: 1.4, z: 0, across: 5.8, tall: 5.8, fov: 36, fog: 14, far: 44 },
  { p: 0.35, turn: -7, tilt: 11, x: 0, y: 1.9, z: 0, across: 12, tall: 5, fov: 26, fog: 50, far: 99 },
  { p: 0.52, turn: 4, tilt: 13, x: 0, y: 1.9, z: 0, across: 12, tall: 5, fov: 26, fog: 50, far: 99 },
  { p: 0.655, turn: -82, tilt: 27, x: -0.6, y: 0.8, z: -0.35, across: 8.8, tall: 9, fov: 30, fog: 40, far: 90 },
  { p: 0.735, turn: -80, tilt: 29, x: -0.6, y: 0.8, z: -0.35, across: 8.8, tall: 9, fov: 30, fog: 40, far: 90 },
  { p: 0.84, turn: -7, tilt: 52, x: 0.25, y: 0, z: 0, across: 8.2, tall: 8.6, fov: 28, fog: 40, far: 90 },
  { p: 1, turn: 0, tilt: 58, x: 0.2, y: 0, z: 0.05, across: 7.3, tall: 8.6, fov: 28, fog: 40, far: 90 },
]);
const BALL = curve([[-0.36, 0], [0, 10.5], [0.24, 27], [0.35, 33], [0.42, 33], [0.58, 27]]);
/** The colour runs ahead of the ball, and by the time of the cut it has reached the far end. */
const FRONT = curve([[-0.36, 2], [0, 13], [0.2, 28.5], [0.33, 70]]);

/* ---------- Dominoes ---------- */
/** How far a falling bar may tip before it touches the next one, itself tipped by `next`. Exact for square slabs. */
function reach(next: number, high: number, nextHigh: number) {
  let a = next, b = 1.35;
  const over = (t: number) => {
    const x = high * Math.sin(t) - STEP, y = high * Math.cos(t);
    // Distance in front of the next slab's near face, and how far up that face.
    const s = Math.sin(next), c = Math.cos(next), away = -(x * c - y * s) - THICK, up = x * s + y * c;
    if (up <= nextHigh) return away < 0;
    // Its shoulder rests against our side instead.
    const px = STEP - THICK * c + nextHigh * s, py = THICK * s + nextHigh * c;
    return px * Math.cos(t) - py * Math.sin(t) < 0;
  };
  for (let k = 0; k < 13; k++) { const m = (a + b) / 2; if (over(m)) b = m; else a = m; }
  return a;
}

/** The room is one soft pool of light. Everything far away melts into exactly this. */
const ROOM = /* glsl */ `
uniform vec2 uView; uniform vec4 uPool; uniform vec3 uFog;
vec3 roomAt(vec2 at){
  vec2 uv = at / uView; float r = length((uv - uPool.xy) / uPool.zw);
  vec3 c = mix(vec3(${rgb(LIT)}), vec3(${rgb(FLOOR)}), smoothstep(0.0, 0.62, r)); c = mix(c, vec3(${rgb(DARK)}), smoothstep(0.45, 1.25, r));
  return c + (fract(52.9829189 * fract(dot(at, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
}`;
function rgb(hex: string) { return [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255).toFixed(4)).join(","); }

export function createRow(o: RowOptions): RowHandle {
  const { canvas, area } = o, calm = !area;
  const renderer = seated(() => new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance", preserveDrawingBuffer: calm }), canvas, Math.min(window.devicePixelRatio || 1, (area?.clientWidth ?? 700) > 700 ? 1.2 : 1.5));
  renderer.setClearColor(DARK, 1); renderer.toneMapping = THREE.NeutralToneMapping; renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false; renderer.autoClear = true;
  const scene = new THREE.Scene(), env = sharedStudio(renderer); scene.environment = env.texture; scene.environmentIntensity = 0.5;
  const camera = new THREE.PerspectiveCamera(30, 2, 0.3, 120);
  const key = new THREE.DirectionalLight("#fff3e2", 2.4), light = new THREE.Vector3(-4.8, 6.6, 8.6); key.castShadow = true; key.shadow.mapSize.set(1024, 1024);
  Object.assign(key.shadow.camera, { left: -11, right: 11, top: 7, bottom: -7, near: 1, far: 34 }); key.shadow.bias = -0.0006; key.shadow.normalBias = 0.04; key.shadow.radius = 2;
  scene.add(key, key.target, new THREE.HemisphereLight("#ffffff", FLOOR, 0.85));

  /* ---------- Room ---------- */
  const share = { uView: { value: new THREE.Vector2(1, 1) }, uPool: { value: new THREE.Vector4(0.5, 0.58, 0.8, 0.9) }, uFog: { value: new THREE.Vector3(10, 40, 1) }, uWrite: { value: 0 } };
  const back = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ uniforms: share, depthWrite: false, depthTest: false, vertexShader: "void main(){ gl_Position = vec4(position.xy, 1.0, 1.0); }", fragmentShader: `${ROOM}\nvoid main(){ gl_FragColor = vec4(roomAt(gl_FragCoord.xy), 1.0); }` }));
  back.frustumCulled = false; back.renderOrder = -10; scene.add(back);
  const floor = softFloor(30, 0.3), shade = floor.material as THREE.ShadowMaterial; shade.color.set("#02211a"); shade.opacity = 0.62; floor.renderOrder = -5; scene.add(floor);

  type Kind = "plain" | "tall" | "rope";
  const VERT: Record<Kind, [string, string]> = {
    plain: ["", "vec3 transformed = position;"],
    tall: ["attribute float aTall;", "vec3 transformed = position; transformed.y += clamp((position.y - 0.13) / 1.4, 0.0, 1.0) * (aTall - 2.0);"],
    rope: ["attribute vec3 aCore; attribute float aWhen; uniform float uWrite;", "float wet = clamp((uWrite - aWhen) / 0.012, 0.0, 1.0); vec3 transformed = mix(aCore, position, sqrt(wet * (2.0 - wet)));"],
  };
  const shaped = (m: THREE.Material, kind: Kind, base?: THREE.Material["onBeforeCompile"]) => {
    m.onBeforeCompile = (shader, r) => {
      base?.call(m, shader, r); Object.assign(shader.uniforms, share);
      shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${VERT[kind][0]}`).replace("#include <begin_vertex>", VERT[kind][1]);
      if (base) shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${ROOM}`).replace("#include <colorspace_fragment>", "#include <colorspace_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, roomAt(gl_FragCoord.xy), uFog.z * smoothstep(uFog.x, uFog.y, vViewPosition.z));");
    };
    m.customProgramCacheKey = () => `sn-${kind}-${base ? "lit" : "depth"}`;
    return m;
  };
  const tint = newTint();
  const roomClay = (kind: Kind, options: Omit<Parameters<typeof clay>[0], "tint">) => { const m = clay({ ...options, tint }); return shaped(m, kind, m.onBeforeCompile); };
  const depth = (kind: Kind) => shaped(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), kind);

  /* ---------- Bars ---------- */
  // A tall slab, round on top. Only its straight middle stretches, so the round top stays round.
  const outline = roundedPoly([[-DEEP / 2, 0, 0.13], [DEEP / 2, 0, 0.13], [DEEP / 2, 2, DEEP / 2 - 0.004], [-DEEP / 2, 2, DEEP / 2 - 0.004]], 9, 9);
  const slabShape = cushion(outline, THICK, 0.15, 0, 1, 5).rotateY(Math.PI / 2);
  const tall = new THREE.InstancedBufferAttribute(new Float32Array(TOTAL).fill(2), 1); tall.setUsage(THREE.DynamicDrawUsage); slabShape.setAttribute("aTall", tall);
  const many = (g: THREE.BufferGeometry, m: THREE.Material, d?: THREE.Material) => { const q = new THREE.InstancedMesh(g, m, TOTAL); q.castShadow = q.receiveShadow = true; q.frustumCulled = false; q.instanceMatrix.setUsage(THREE.DynamicDrawUsage); if (d) q.customDepthMaterial = d; scene.add(q); return q; };
  const bars = many(slabShape, roomClay("tall", { rough: 0.48 }), depth("tall"));
  const pegs = many(ball(0.075, 10), roomClay("plain", { rough: 0.5 })); pegs.castShadow = false;
  const color = new THREE.Color(), green = new THREE.Color(GREEN), cream = new THREE.Color(INK.cream), ramp = RAMP.map((c) => new THREE.Color(c)), voice = VOICE.map((c) => new THREE.Color(c)), music = MUSIC.map((c) => new THREE.Color(c));
  const own = Array.from({ length: N }, (_, i) => { const w = Math.abs((((i - FIRST) * 0.58) % 16 + 16) % 16), t = w > 8 ? 16 - w : w, a = Math.min(7, Math.floor(t)); return ramp[a].clone().lerp(ramp[a + 1], t - a); });
  for (let i = 0; i < TOTAL; i++) { bars.setColorAt(i, green); pegs.setColorAt(i, cream); }
  bars.instanceColor!.setUsage(THREE.DynamicDrawUsage); pegs.instanceColor!.setUsage(THREE.DynamicDrawUsage);
  const feel = Array.from({ length: TOTAL }, () => ({ dip: new Spring(0, 210, 9), lean: new Spring(0, 150, 10) }));

  /* ---------- The two handles, the ball, the words ---------- */
  const lump = roomClay("plain", { painted: true, rough: 0.46 });
  const solid = (g: THREE.BufferGeometry) => { const m = new THREE.Mesh(g, lump); m.castShadow = m.receiveShadow = true; scene.add(m); return m; };
  const grip = () => {
    const post = paint(cushion(roundedRect(1.5, 4.3, 0.5, 9, 0.8), 0.5, 0.22, 0, 2, 7).rotateY(Math.PI / 2).translate(0, 2.15, 0), INK.coral);
    const knob = paint(cushion(roundedRect(0.94, 0.94, 0.468, 10, 9), 0.34, 0.13, 0.02, 3, 6).translate(0, 2.2, 0.86), INK.cream);
    const line = (x: number) => paint(cushion(roundedRect(0.075, 0.4, 0.037, 5, 9), 0.08, 0.035, 0, 1, 3).translate(x, 2.2, 1.04), INK.coral);
    return solid(join([post, knob, line(-0.11), line(0.11)]));
  };
  const handles = [-1, 1].map((side) => ({ side, m: grip(), y: new Spring(9, 170, 15), squash: new Spring(1, 300, 12) }));
  const beadShape = new THREE.SphereGeometry(R, 36, 24); beadShape.deleteAttribute("uv"); paint(beadShape, INK.paper);
  { const p = beadShape.getAttribute("position"), c = beadShape.getAttribute("color"), band = new THREE.Color(INK.coral); for (let i = 0; i < p.count; i++) if (Math.abs(p.getY(i)) < R * 0.2) c.setXYZ(i, band.r, band.g, band.b); }
  const bead = new THREE.Group(), marble = solid(beadShape); bead.add(marble); scene.add(bead);
  const roll = new THREE.Vector3(0, R, 0), axis = new THREE.Vector3(), spin = new THREE.Quaternion();
  marble.rotation.set(0.5, 0, 0.35);

  const ropeClay = roomClay("rope", { color: "#f5633a", rough: 0.5 }), ropeDepth = depth("rope");
  const lay = (rows: string[][], size: number) => {
    const w = write(rows, 0.15), m = new THREE.Mesh(w.geometry, ropeClay); m.customDepthMaterial = ropeDepth; m.castShadow = m.receiveShadow = true; m.frustumCulled = false; m.scale.setScalar(size); scene.add(m);
    return { ...w, m, size };
  };
  const lines = { wide: lay([["call", "me", "later"]], 1.06), narrow: lay([["call"], ["me"], ["later"]], 1.22) };

  // Two words painted on the floor in front of the rows.
  const signs = (["Voice", "Music"] as const).map((word, i) => {
    const c = document.createElement("canvas"); c.width = 512; c.height = 192; const x = c.getContext("2d")!;
    x.font = `500 150px ${getComputedStyle(document.querySelector(".ld-h2") ?? document.body).fontFamily}`; x.textAlign = "center"; x.textBaseline = "alphabetic"; x.fillStyle = "#fff"; x.fillText(word, 256, 142);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 0.8625), new THREE.MeshBasicMaterial({ map: t, color: "#fff1dc", transparent: true, depthWrite: false, toneMapped: false, opacity: 0 }));
    m.rotation.set(-Math.PI / 2, 0, -Math.PI / 2); m.position.y = 0.012; m.renderOrder = -4; m.userData.side = i ? -1 : 1; scene.add(m); return m;
  });

  /* ---------- State ---------- */
  let W = 1, H = 1, slim = false, top = 64, base = 230, ratio = Math.min(window.devicePixelRatio || 1, (area?.clientWidth ?? 700) > 700 ? 1.2 : 1.5);
  const where = new Spring(calm ? 1 : o.at(), 130, 21), eye = { turn: new Spring(0, 40, 11), tilt: new Spring(0, 40, 11) };
  const tips = new Float32Array(N), place = new THREE.Object3D(), spot = new THREE.Vector3(), pen = new THREE.Vector3(), was = new THREE.Vector3(0, R, 0);
  const pointer = { x: 0, y: 0, inside: false, down: false, last: -1 };
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), a3 = new THREE.Vector3(), b3 = new THREE.Vector3(), c3 = new THREE.Vector3();
  const mids = Array.from({ length: TOTAL }, () => new THREE.Vector4(0, 0, 0, 0));
  let time = 0, near = -1, landed = [false, false], rush = 0;

  const aim = (p: number) => {
    const s = slim ? TALL : WIDE, roomPx = H - top - base, fov = s.fov(p), dist = Math.max((s.tall(p) * H) / roomPx, (s.across(p) * H) / W) / 2 / Math.tan((fov * Math.PI) / 360);
    const t = (s.turn(p) * Math.PI) / 180 + eye.turn.x, k = (s.tilt(p) * Math.PI) / 180 + eye.tilt.x, x = s.x(p), y = s.y(p), z = s.z(p);
    camera.fov = fov; camera.aspect = W / H; camera.position.set(x + Math.sin(t) * Math.cos(k) * dist, Math.max(0.25, y + Math.sin(k) * dist), z + Math.cos(t) * Math.cos(k) * dist); camera.lookAt(x, y, z);
    camera.setViewOffset(W, H, 0, H / 2 - (top + roomPx / 2), W, H); camera.updateMatrixWorld();
    share.uFog.value.set(s.fog(p), s.far(p), 1);
    // The light travels with the view, in whole steps of its own grain, so shadows never crawl.
    const g = 22 / 1024, lx = Math.round((x + (p < 0.3 ? 3.5 * (1 - part(p, 0.2, 0.33)) : 0)) / g) * g; key.target.position.set(lx, 0, z * 0.5); key.position.copy(key.target.position).addScaledVector(light, 1.45); floor.position.set(lx, 0, z * 0.5);
  };

  /** While it is being made ready it stands where it is told to. */
  let hold: number | null = null;
  const update = (dt: number) => {
    time += dt;
    where.to = calm ? where.to : hold ?? o.at(); where.step(dt); rush = where.v;
    const nx = pointer.inside && !calm ? (pointer.x / W) * 2 - 1 : 0, ny = pointer.inside && !calm ? (pointer.y / H) * 2 - 1 : 0;
    eye.turn.to = nx * 0.045; eye.tilt.to = ny * 0.02; eye.turn.step(dt); eye.tilt.step(dt);
    const p = where.x, line = slim ? lines.narrow : lines.wide, off = slim ? lines.wide : lines.narrow;
    aim(p);

    /* The ball hops three bars at a time; every landing sends a ring out along the row. */
    const b = BALL(p), hop = b / 3, on = Math.floor(hop), air = hop - on;
    const split = part(p, 0.575, 0.7), drop = seg(p, 0.6, 0.655), go = part(p, 0.735, 0.8), w = seg(p, 0.795, 0.955), melt = part(p, 0.73, 0.79);
    const press = Math.exp(-(Math.min(air, 1 - air) ** 2) / 0.006);
    const ring = (i: number) => {
      let y = 0;
      for (let k = 0; k < 3; k++) { const age = air + k, d = Math.abs(i - (on - k) * 3); y += Math.exp(-age * 0.75) * Math.exp(-((d - age * 5) ** 2) / 3.2) * Math.min(1, age * 5); }
      const under = i - Math.round(hop) * 3; return y * 0.95 - press * 0.42 * Math.exp(-(under * under) / 1.4);
    };

    /* Handles: they drop, land with a thud, and later leave the way they came. */
    const come = seg(p, 0.285, 0.36), leaveUp = seg(p, 0.545, 0.605);
    handles.forEach((h, k) => {
      h.y.to = 8.6 * (1 - come * come) + 8.6 * leaveUp * leaveUp - 0.02; h.y.step(dt);
      if (h.y.x < 0) { if (h.y.v < -2) { h.squash.v += h.y.v * 0.55; if (!landed[k]) { landed[k] = true; feel.forEach((f, i) => { const d = Math.abs((i < N ? i : i - N + FIRST) - (h.side < 0 ? FIRST : LAST)); f.dip.v += 7 * Math.exp(-d * 0.45); }); } } h.y.x = 0; h.y.v = Math.max(0, -h.y.v * 0.22); }
      if (h.y.x > 2) landed[k] = false;
      h.squash.step(dt);
      const q = h.squash.x; h.m.position.set(h.side * (STEP * KEPT * 0.5 + 0.18), h.y.x, 0); h.m.scale.set(1 + (1 - q) * 0.7, q, 1 + (1 - q) * 0.4); h.m.visible = h.y.x < 8.3;
    });
    const shove = part(p, 0.345, 0.375) * (1 - part(p, 0.55, 0.6));

    /* Dominoes: one bar leads, all behind it lean on the next. */
    const fall = seg(p, 0.385, 0.5); let lead = Math.pow(fall, 0.85) * 21;
    for (const side of [-1, 1]) {
      const at = (n: number) => (side < 0 ? FIRST - 1 - n : LAST + 1 + n), count = side < 0 ? FIRST : N - LAST - 1, front = Math.floor(lead); let next = 0;
      for (let n = count - 1; n >= 0; n--) {
        const i = at(n), h = HIGH[i], h2 = n + 1 < count ? HIGH[at(n + 1)] : 9;
        const t = n > front || !fall ? 0 : n === front ? reach(0, h, h2) * (lead - front) ** 2 : reach(next, h, h2);
        next = t; tips[i] = t * side;
      }
    }
    const gone = p > 0.5 ? p : 0;

    /* The pen */
    share.uWrite.value = w * 1.02; off.m.visible = false; line.m.visible = w > 0.0005; const size = line.size, lift = slim ? 0.35 : 0.3;
    line.m.position.set(-0.16 * size, 0, lift * size);
    const inkAt = (u: number, out: THREE.Vector3) => { line.pen(u, pen); return out.set((pen.x - 0.16) * size, pen.z, -pen.y * size + lift * size); };

    /* Bars */
    const live = pointer.inside && !calm; let best = 0.5; near = -1;
    if (live) { ndc.set((pointer.x / W) * 2 - 1, -(pointer.y / H) * 2 + 1); ray.setFromCamera(ndc, camera); }
    const front = FRONT(p);
    for (let q = 0; q < TOTAL; q++) {
      const twin = q >= N, i = twin ? q - N + FIRST : q, kept = i >= FIRST && i <= LAST, k = i - FIRST, f = feel[q];
      let x = xOf(i), z = 0, h = HIGH[i], size1 = 1, grey = 1 - clamp((front - i) / 2.4), flat = 0;
      color.copy(own[i]);
      if (kept) {
        const word = Math.floor(k / 5), slot = k % 5, mark = line.words[word];
        if (split > 0) { h = mixNum(h, twin ? BAND[k] : SUNG[k], split); color.lerp((twin ? music : voice)[slot], part(split, 0.12, 0.8)); z = (twin ? -1 : 1) * split * 2.3; }
        if (twin) { z -= 15 * seg(p, 0.735, 0.85) ** 1.6; grey = Math.max(grey, go * 0.82); if (split <= 0.001) size1 = 0; }
        else if (melt > 0) {
          const u0 = mixNum(mark.from, mark.to, (slot + 0.15) / 5), tx = (mixNum(mark.left, mark.right, (slot + 0.5) / 5) - 0.16) * size, tz = (lift - mark.foot - 0.5) * size;
          x = mixNum(x, tx, melt); z = mixNum(z, tz, melt); if (slim) h *= mixNum(1, 0.74, melt);
          flat = part((p - 0.795) / 0.16, u0 - 0.13, u0 + 0.012);
          if (flat > 0) { inkAt(u0, spot); const s = part(flat, 0.4, 1); x = mixNum(x, spot.x, s); z = mixNum(z, spot.z, s); size1 = 1 - part(flat, 0.72, 1); h = mixNum(h, 0.58, 1 - (1 - flat) ** 2.2); }
        }
      } else {
        const side = i < FIRST ? -1 : 1, n = side < 0 ? FIRST - 1 - i : i - LAST - 1;
        x += side * shove * 0.36; grey = Math.max(grey, clamp(Math.abs(tips[i]) * 1.5) * 0.9);
        if (gone) size1 = 1 - part(gone, 0.507 + Math.min(n, 8) * 0.002, 0.53 + Math.min(n, 8) * 0.002);
      }
      const calmer = 1 - part(p, 0.36, 0.42) * 0.72;
      let high = h + ring(i) * calmer * (twin ? 1 - split : 1 - split) * (kept ? 1 : 1 - clamp(Math.abs(tips[i]) * 3));
      if (!calm) high += Math.sin(time * 1.15 - i * 0.55) * 0.035 * (1 - flat);

      /* The cursor: near bars bow away from it. */
      f.dip.to = f.lean.to = 0;
      const m = mids[q];
      if (live && size1 > 0.5 && !flat && !tips[i]) {
        a3.set(m.x, m.y * 0.15, m.z); b3.set(m.x, m.w, m.z); const d2 = ray.ray.distanceSqToSegment(a3, b3, undefined, c3), pull = Math.exp(-d2 / 0.45);
        if (d2 < best) { best = d2; near = q; }
        f.dip.to = -0.34 * pull * (pointer.down ? 1.7 : 1); f.lean.to = clamp((m.x - c3.x) * 0.3, -0.16, 0.16) * pull;
      }
      const l = q && q !== N ? feel[q - 1].dip.x : f.dip.x, r = q + 1 < TOTAL && q + 1 !== N ? feel[q + 1].dip.x : f.dip.x;
      f.dip.v += (l + r - 2 * f.dip.x) * 70 * dt; f.dip.step(dt); f.lean.step(dt);
      high = Math.max(0.58, high + f.dip.x * 0.8 * (1 - flat));

      // Pressed down it spreads, as clay does.
      const fat = 1 + flat * 0.55 * (1 - part(flat, 0.7, 1)) + clamp(-f.dip.x * 0.12, -0.05, 0.12), tip = tips[i], dir = Math.sign(tip) || 1, ang = Math.abs(tip);
      place.position.set(x + (ang ? dir * (THICK / 2) * (1 - Math.cos(ang)) : 0), (THICK / 2) * Math.sin(ang), z); place.rotation.set(0, 0, -tip - f.lean.x);
      const s = Math.max(0.0001, size1); place.scale.set(fat * s, s * (flat ? mixNum(1, 0.55, flat) : 1), fat * s); place.updateMatrix(); bars.setMatrixAt(q, place.matrix); tall.setX(q, high);
      m.set(x, high, z, high * s);
      color.lerp(green, clamp(grey)); bars.setColorAt(q, color);
      // The peg sits on the front, near the top.
      c3.set(0, high - DEEP / 2, DEEP / 2 + 0.012).applyMatrix4(place.matrix); place.position.copy(c3); place.scale.setScalar(s * (1 - part(flat, 0, 0.3) * 0.999)); place.updateMatrix(); pegs.setMatrixAt(q, place.matrix);
      color.copy(cream).lerp(green, clamp(grey)); pegs.setColorAt(q, color);
    }
    bars.instanceMatrix.needsUpdate = pegs.instanceMatrix.needsUpdate = tall.needsUpdate = bars.instanceColor!.needsUpdate = pegs.instanceColor!.needsUpdate = true;

    /* The ball: over the bars, down between the two rows, and then it holds the pen. */
    const topOf = (i: number) => { const c = Math.round(clamp(i, 0, N - 1)); return mids[c].y * 1; }, from = topOf(on * 3), to = topOf(on * 3 + 3);
    const lead3 = mixNum(0.85, slim ? 0.95 : 1.15, part(p, 0.2, 0.34)); roll.set(xOf(b), mixNum(from, to, air) + R * 0.94 + 4 * lead3 * air * (1 - air), 0);
    if (drop > 0) {
      // Falls, and bounces twice.
      const start = roll.y, t = seg(drop, 0, 0.62), t2 = seg(p, 0.634, 0.662), t3 = seg(p, 0.662, 0.678);
      roll.y = t2 > 0 ? R + 4 * 0.7 * t2 * (1 - t2) + 4 * 0.18 * t3 * (1 - t3) : mixNum(start, R, t * t);
      roll.x = xOf(b) + part(p, 0.655, 0.75) * 3.2;
    }
    if (go > 0) {
      inkAt(w, spot); const written = part(p, 0.955, 0.985), stop = line.words[2], sx = (stop.right + 0.04) * size, sz = (lift - stop.foot) * size - 0.08;
      spot.y += R * 0.92 + 0.1; if (written) spot.set(mixNum(spot.x, sx, written), mixNum(spot.y, R, written) + Math.sin(written * Math.PI) * 0.7, mixNum(spot.z, sz, written));
      roll.x = mixNum(roll.x, spot.x, go); roll.z = mixNum(0, spot.z, go); roll.y = mixNum(roll.y, spot.y, go) + Math.sin(go * Math.PI) * 3.3;
    }
    bead.position.copy(roll);
    const mx = roll.x - was.x, mz = roll.z - was.z, far = Math.hypot(mx, mz); if (far > 1e-4 && far < 3) { axis.set(mz / far, 0, -mx / far); marble.quaternion.premultiply(spin.setFromAxisAngle(axis, far / R)); } was.copy(roll);
    const flatBall = drop > 0 ? 0 : press; bead.scale.set(1 + flatBall * 0.08, 1 - flatBall * 0.15, 1 + flatBall * 0.08);

    const show = part(p, 0.65, 0.69) * (1 - part(p, 0.735, 0.76));
    signs.forEach((m) => { m.visible = show > 0.01; (m.material as THREE.MeshBasicMaterial).opacity = show; m.position.set(xOf(FIRST) - 1.0, 0.012, m.userData.side * 2.3); });
  };

  /* ---------- Drawing ---------- */
  let raf = 0, last = 0, awake = 0, owed = 0, slow = 0, seen = false, dead = false, started = false;
  const measure = (w = canvas.clientWidth, h = canvas.clientHeight) => {
    W = Math.max(1, w); H = Math.max(1, h); slim = W / H < 0.95; const r = o.room(); top = r.top; base = r.base;
    renderer.setPixelRatio(ratio); renderer.setSize(W, H, false); share.uView.value.set(W * ratio, H * ratio); share.uPool.value.set(0.5, 1 - (top + (H - top - base) * 0.62) / H, slim ? 1.1 : 0.72, slim ? 0.62 : 0.86);
  };
  const settle = () => { where.set(where.to); [eye.turn, eye.tilt].forEach((s) => s.set(s.to)); handles.forEach((h) => { h.y.set(Math.max(0, h.y.to)); h.squash.set(1); }); feel.forEach((f) => { f.dip.set(f.dip.to); f.lean.set(f.lean.to); }); };
  const draw = () => { renderer.shadowMap.needsUpdate = true; renderer.render(scene, camera); };
  const wake = (ms = 0) => { awake = Math.max(awake, performance.now() + ms); if (!raf && seen && started && !dead) { last = performance.now(); raf = requestAnimationFrame(frame); } };
  const frame = (now: number) => {
    raf = 0; if (dead || !seen) return;
    const gap = Math.min(now - last, 60); last = now; turn(now);
    const moving = now < awake || Math.abs(where.x - o.at()) > 0.0002 || Math.abs(where.v) > 0.0004 || eye.turn.busy || eye.tilt.busy || handles.some((h) => h.y.busy || h.squash.busy) || feel.some((f) => f.dip.busy || f.lean.busy);
    // Left alone it breathes at thirty pictures a second, and after a while it rests.
    if (!moving && now > awake + 20000) return;
    raf = requestAnimationFrame(frame);
    if (!moving && gap + owed < 31) { owed += gap; return; }
    if (moving && gap > 24) { if (++slow > 40 && ratio > 0.75) { slow = 0; ratio = Math.max(0.75, ratio - 0.2); measure(); } } else slow = Math.max(0, slow - 0.5);
    let t = Math.min((gap + owed) / 1000, 0.06); owed = 0;
    while (t > 0) { const s = Math.min(t, 1 / 90); update(s); t -= s; }
    draw();
  };

  /* ---------- Pointer ---------- */
  const control = (e: Event) => (e.target as HTMLElement).closest("a,button,input") !== null;
  const spotAt = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); pointer.x = e.clientX - r.left; pointer.y = e.clientY - r.top; };
  const strike = (q: number, force: number) => { if (q < 0) return; feel[q].dip.v -= 6 * force; if (q !== pointer.last) { const i = q < N ? q : q - N + FIRST; o.onStrike(10 - Math.round(clamp((HIGH[i] - 1) / 2.5) * 10), force); } pointer.last = q; wake(1500); };
  const move = (e: PointerEvent) => { spotAt(e); if (e.pointerType === "touch" && !pointer.down) return; pointer.inside = true; if (pointer.down && near !== pointer.last) strike(near, 1); area!.style.cursor = !control(e) && near >= 0 ? "pointer" : ""; wake(900); };
  const press = (e: PointerEvent) => { if (e.button || control(e)) return; spotAt(e); pointer.inside = pointer.down = true; pointer.last = -1; update(0.0001); strike(near, 1.2); if (e.pointerType === "mouse" && near >= 0) e.preventDefault(); };
  const up = (e: PointerEvent) => { pointer.down = false; pointer.last = -1; if (e.pointerType === "touch") pointer.inside = false; wake(1200); };
  const leave = () => { pointer.inside = false; pointer.down = false; wake(1200); };
  if (area) { area.addEventListener("pointermove", move); area.addEventListener("pointerdown", press); window.addEventListener("pointerup", up); area.addEventListener("pointercancel", up); area.addEventListener("pointerleave", leave); }

  const scrolled = () => wake(120);
  const io = new IntersectionObserver((es) => { seen = es[es.length - 1].isIntersecting; if (seen) { where.set(o.at()); wake(400); } else if (raf) { cancelAnimationFrame(raf); raf = 0; } }, { rootMargin: "10%" });
  const ro = new ResizeObserver(() => { measure(); wake(300); });
  measure(area ? undefined : 600, area ? undefined : 400); update(0.001); settle(); update(0.0001);
  // Let go of while its shaders are still being made, it waits for them first.
  let made = false; const release = () => { bars.customDepthMaterial?.dispose(); ropeDepth.dispose(); bars.dispose(); pegs.dispose(); freeAll(scene); dropHush(); key.dispose(); env.dispose(); letGo(renderer); };
  void (async () => {
    await compiled(renderer, scene, camera);
    // Everything is drawn once before anybody sees it, one pose after another, so nothing is met for the first time in the middle of the scroll.
    if (!calm) for (const pose of [0.02, 0.31, 0.45, 0.7, 0.8, 0.9, 1]) { if (dead) break; hold = pose; where.set(pose); update(0.0001); settle(); update(0.0001); draw(); await drawn(renderer.getContext()); }
    made = true; if (dead) { release(); return; }
    hold = null; where.set(o.at()); update(0.0001); settle(); update(0.0001); draw(); started = true;
    if (area) { io.observe(canvas); ro.observe(canvas); window.addEventListener("scroll", scrolled, { passive: true }); }
    o.onReady();
  })();

  return {
    wake,
    still(at, out) {
      const w = out.clientWidth, h = out.clientHeight; ratio = Math.min(window.devicePixelRatio || 1, 1.5); measure(w, h);
      where.set(at); update(0.0001); settle(); update(0.0001); settle(); update(0.0001); draw();
      out.width = canvas.width; out.height = canvas.height; out.getContext("2d")!.drawImage(canvas, 0, 0);
    },
    free() {
      dead = true; if (raf) cancelAnimationFrame(raf); io.disconnect(); ro.disconnect(); window.removeEventListener("scroll", scrolled);
      if (area) { area.removeEventListener("pointermove", move); area.removeEventListener("pointerdown", press); window.removeEventListener("pointerup", up); area.removeEventListener("pointercancel", up); area.removeEventListener("pointerleave", leave); area.style.cursor = ""; }
      if (made) release();
    },
  };
}
