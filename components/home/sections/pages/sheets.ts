/** Loose sheets of clay paper that can really curl, and the few things that work on them: a knife, a lamp and a pen. */
import * as THREE from "three";
import { INK, ball, clay, cushion, faceUV, join, newTint, paint, roundedPoly, roundedRect, slab, type Tint } from "@/components/clay/kit";

/** One sheet, in metres: width, height, thickness, and how far apart they lie in a pile. */
export const SW = 1.62, SH = 2.14, ST = 0.04, GAP = 0.043;
export const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };

/* ---------- Paper that curls without stretching ---------- */

/** x: how tightly it curls, y: along which direction, z and w: a small wave and where it starts. */
const CURL = /* glsl */ `
attribute vec4 aCurl; attribute float aFade; varying float vFade; varying float vFront; varying vec2 vPage;
vec2 curlDir() { return vec2(cos(aCurl.y), sin(aCurl.y)); }
float curlAngle(float u) { return aCurl.x * u + aCurl.z * cos(u * 2.6 + aCurl.w); }
vec3 curlPoint(vec3 p) {
  vec2 d = curlDir(), e = vec2(-d.y, d.x); float u = dot(p.xy, d), k = aCurl.x, a = k * u, t = curlAngle(u);
  float x = abs(k) < 0.004 ? u : sin(a) / k, z = abs(k) < 0.004 ? 0.5 * k * u * u : (1.0 - cos(a)) / k;
  z += aCurl.z * (sin(u * 2.6 + aCurl.w) - sin(aCurl.w)) / 2.6;
  return vec3(d * (x - sin(t) * p.z) + e * dot(p.xy, e), z + cos(t) * p.z);
}
vec3 curlNormal(vec3 p, vec3 n) {
  vec2 d = curlDir(), e = vec2(-d.y, d.x); float t = curlAngle(dot(p.xy, d)), nu = dot(n.xy, d);
  return vec3(d * (nu * cos(t) - n.z * sin(t)) + e * dot(n.xy, e), nu * sin(t) + n.z * cos(t));
}`;
const curling = (vertex: string) => vertex
  .replace("#include <common>", `#include <common>\n${CURL}`)
  .replace("#include <beginnormal_vertex>", "vec3 objectNormal = curlNormal(position, normal);")
  .replace("#include <begin_vertex>", "vec3 transformed = curlPoint(position);");

/** Shadows have to curl with the paper, or a rolled sheet would throw a flat one. */
export function curlShadow() {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (s) => { s.vertexShader = curling(s.vertexShader); };
  m.customProgramCacheKey = () => "pg-curl-depth";
  return m;
}

export interface ScanLight { bar: { value: number }; lit: { value: number }; smudge: THREE.Texture; crisp: THREE.Texture; mark: THREE.Texture }

export function paperClay(tint: Tint, scan?: ScanLight) {
  const m = clay({ painted: true, tint, rough: 0.76 }), base = m.onBeforeCompile;
  m.onBeforeCompile = (s, r) => {
    base.call(m, s, r);
    s.vertexShader = curling(s.vertexShader).replace("vec3 transformed = curlPoint(position);", `vec3 transformed = curlPoint(position); vFade = aFade; vFront = step(0.5, normal.z) * step(position.z, ${(ST / 2 + 0.003).toFixed(4)}); vPage = vec2(position.x / ${SW.toFixed(3)} + 0.5, position.y / ${SH.toFixed(3)} + 0.5);`);
    let dye = "diffuseColor.rgb = mix(diffuseColor.rgb, uTint, vFade);";
    let head = "\nvarying float vFade; varying float vFront; varying vec2 vPage;";
    if (scan) {
      Object.assign(s.uniforms, { uBar: scan.bar, uLit: scan.lit, uSmudge: { value: scan.smudge }, uCrisp: { value: scan.crisp }, uMark: { value: scan.mark } });
      head += " uniform float uBar; uniform float uLit; uniform sampler2D uSmudge; uniform sampler2D uCrisp; uniform sampler2D uMark;";
      // Above the lamp the page has been read: sharp words, and for a moment a highlighter behind each one.
      dye = `float since = vPage.y - uBar, read = smoothstep(-0.004, 0.004, since);
        vec3 leaf = mix(texture2D(uSmudge, vPage).rgb, texture2D(uCrisp, vPage).rgb, read);
        leaf = mix(leaf, leaf * vec3(1.0, 0.62, 0.1), texture2D(uMark, vPage).r * read * (1.0 - smoothstep(0.05, 0.3, since)) * uLit);
        diffuseColor.rgb = mix(diffuseColor.rgb, leaf, step(0.5, vFront));\n` + dye;
      s.fragmentShader = s.fragmentShader.replace("#include <opaque_fragment>", "outgoingLight += diffuseColor.rgb * vec3(1.0, 0.8, 0.45) * uLit * vFront * (exp(-pow((vPage.y - uBar + 0.012) / 0.03, 2.0)) * 1.1 + exp(-pow((vPage.y - uBar) / 0.11, 2.0)) * 0.5);\n#include <opaque_fragment>");
    }
    s.fragmentShader = s.fragmentShader.replace("#include <common>", `#include <common>${head}`).replace("diffuseColor.rgb = mix(diffuseColor.rgb, uTint, uMix);", dye);
  };
  m.customProgramCacheKey = () => `pg-paper${scan ? "-scan" : ""}`;
  return m;
}

/* ---------- What is on the sheets ---------- */

const cut = 0.34;
const outline = (fine: number) => roundedPoly([[-SW / 2, -SH / 2, 0.12], [SW / 2, -SH / 2, 0.12], [SW / 2, SH / 2 - cut, 0.05], [SW / 2 - cut, SH / 2, 0.05], [-SW / 2, SH / 2, 0.12]], fine, 0.2);
type Dye = string | THREE.Color;
const pill = (x: number, y: number, w: number, h: number, color: Dye, r = Math.min(w, h) / 2 - 0.001) => paint(cushion(roundedRect(w, h, r, 3, 0.16), 0.05, 0.022, 0, Math.ceil(Math.max(w, h) / 0.24), 2, false).translate(x + w / 2, y, ST / 2 + 0.002), color);
const LINE = "#dcbf9a", X = -SW / 2 + 0.21, FULL = SW - 0.42;

function blank(color: Dye, flap: Dye, fine = 4) {
  const f = roundedPoly([[SW / 2 - cut + 0.012, SH / 2 - cut + 0.012, 0.06], [SW / 2 - 0.015, SH / 2 - cut + 0.012, 0.025], [SW / 2 - cut + 0.012, SH / 2 - 0.015, 0.025]], 3, 0.3);
  return [paint(cushion(outline(fine), ST, 0.018, 0, 8, fine > 4 ? 4 : 2), color), paint(cushion(f, 0.05, 0.02, 0, 2, 2, false).translate(0, 0, ST / 2), flap)];
}
const lines = (from: number, count: number, color: Dye, last = 0.6, step = 0.17) => Array.from({ length: count }, (_, i) => pill(X, from - i * step, i === count - 1 ? FULL * last : FULL, 0.066, color));

export type Kind = "cover" | "text" | "chart" | "table" | "form" | "dyed";
export function sheet(kind: Kind) {
  const parts = kind === "dyed" ? blank("#ffffff", new THREE.Color(0.8, 0.66, 0.52)) : blank(INK.paper, "#f3d9b8");
  if (kind === "cover") {
    parts.push(pill(X, 0.74, 0.66, 0.16, INK.coral), ...lines(0.44, 3, LINE, 0.72, 0.18));
    parts.push(paint(cushion(roundedRect(FULL, 0.74, 0.1, 4, 0.3), 0.05, 0.022, 0, 2, 2, false).translate(0, -0.5, ST / 2), INK.sun));
    parts.push(paint(ball(0.14, 14).scale(1, 1, 0.3).translate(-0.3, -0.38, ST / 2 + 0.02), INK.paper));
    const e = FULL / 2 - 0.02, m = new THREE.Shape();
    m.moveTo(-e + 0.09, -0.85); m.lineTo(e - 0.09, -0.85); m.quadraticCurveTo(e, -0.85, e, -0.76); m.lineTo(e, -0.44);
    m.splineThru([new THREE.Vector2(0.32, -0.36), new THREE.Vector2(0.02, -0.56), new THREE.Vector2(-0.26, -0.6), new THREE.Vector2(-e, -0.7)]); m.lineTo(-e, -0.76); m.quadraticCurveTo(-e, -0.85, -e + 0.09, -0.85);
    parts.push(paint(slab(m, 0.05, 0.014, 10).translate(0, 0, ST / 2 + 0.02), INK.pine));
  } else if (kind === "text") parts.push(pill(X, 0.76, 0.62, 0.12, "#c79a68"), ...lines(0.5, 5, LINE), ...lines(-0.46, 3, LINE, 0.45));
  else if (kind === "chart") {
    parts.push(pill(X, 0.76, 0.5, 0.13, INK.pine), ...lines(0.5, 2, LINE));
    [0.42, 0.68, 0.54, 0.9, 0.74].forEach((h, i) => parts.push(pill(X + i * 0.245, -0.78 + h / 2, 0.19, h, [INK.blush, INK.coral, INK.sun, INK.pine, INK.coral][i], 0.06)));
  } else if (kind === "table") {
    parts.push(pill(X, 0.76, 0.42, 0.13, "#c79a68"), pill(X, 0.46, FULL, 0.17, INK.sun, 0.05));
    for (let r = 0; r < 5; r++) parts.push(pill(X, 0.22 - r * 0.2, 0.62, 0.066, LINE), pill(X + FULL - 0.3, 0.22 - r * 0.2, 0.3, 0.066, LINE));
    parts.push(pill(X + FULL - 0.46, -0.86, 0.46, 0.13, INK.coral));
  } else if (kind === "form") {
    parts.push(pill(X, 0.76, 0.74, 0.13, INK.coral));
    for (let r = 0; r < 4; r++) parts.push(pill(X, 0.44 - r * 0.27, 0.15, 0.15, r === 1 || r === 2 ? INK.pine : "#ecd3b2", 0.04), pill(X + 0.25, 0.44 - r * 0.27, r % 2 ? 0.7 : 0.92, 0.066, LINE));
    parts.push(pill(X + 0.42, -0.84, FULL - 0.42, 0.04, "#c79a68"));
  } else parts.push(pill(X, 0.76, 0.62, 0.12, new THREE.Color(0.8, 0.62, 0.46)), ...lines(0.5, 8, new THREE.Color(0.8, 0.62, 0.46), 0.5, 0.165));
  return join(parts);
}
export const blankLeaf = () => join(blank(INK.paper, "#e3cda9", 11));

/** Many of one kind of sheet in one draw, each with its own curl and its own share of the room's colour. */
export function sheets(g: THREE.BufferGeometry, m: THREE.Material, count: number, shadow: THREE.Material) {
  const curl = new THREE.InstancedBufferAttribute(new Float32Array(count * 4), 4), fade = new THREE.InstancedBufferAttribute(new Float32Array(count), 1);
  curl.setUsage(THREE.DynamicDrawUsage); fade.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute("aCurl", curl); g.setAttribute("aFade", fade);
  const o = new THREE.InstancedMesh(g, m, count);
  o.castShadow = o.receiveShadow = true; o.frustumCulled = false; o.customDepthMaterial = shadow; o.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  return { o, curl, fade };
}

/* ---------- The scanned page ---------- */

const PX = 1024, PY = Math.round((PX * SH) / SW);
export const LETTER = ["The flat above the bakery is let to Mira", "for twelve months, from the first of March.", "Rent is due on the first of each month.", "The oven is on from four, so the bedroom", "is always warm and often smells of bread.", "Mira waters the balcony plants. The baker", "fixes the roof."];
/** Where the signature goes, in metres from the middle of the sheet. */
export const SIGN_Y = -0.79;
const fonts = () => { const get = (q: string) => getComputedStyle(document.querySelector(q) ?? document.body).fontFamily; return { head: get(".ld-h2"), body: get(".ld") }; };
const skin = (c: HTMLCanvasElement) => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t; };
const board = (w: number, h: number) => { const c = document.createElement("canvas"); c.width = w; c.height = h; return [c, c.getContext("2d")!] as const; };

export function scanTextures() {
  const { head, body } = fonts(), left = 136, right = PX - 136;
  const boxes: [number, number, number, number][] = [];
  const write = (x: CanvasRenderingContext2D, ink: string, keep = false) => {
    x.fillStyle = ink; x.textBaseline = "alphabetic";
    x.font = `500 82px ${head}`; x.fillText("Rental", left, 214); x.fillText("agreement", left, 300);
    if (keep) { boxes.push([left, 146, x.measureText("Rental").width, 84], [left, 232, x.measureText("agreement").width, 88]); }
    x.font = `400 37px ${body}`;
    LETTER.forEach((line, i) => {
      const y = 420 + i * 72; x.fillText(line, left, y);
      if (keep) { let at = left; const gap = x.measureText(" ").width; for (const w of line.split(" ")) { const wide = x.measureText(w).width; boxes.push([at, y - 34, wide, 46]); at += wide + gap; } }
    });
    x.fillRect(left, 1220, right - left, 4); x.font = `400 30px ${body}`; x.fillText("Signed", left, 1268);
  };
  const [a, ca] = board(PX, PY); ca.fillStyle = INK.paper; ca.fillRect(0, 0, PX, PY); write(ca, "#2a1c10", true);
  // The scan: the same page, crooked, grey and out of focus. Shrinking and stretching it is a blur every browser has.
  const [n, cn] = board(PX, PY); cn.fillStyle = "#e7dcc6"; cn.fillRect(0, 0, PX, PY); cn.translate(PX / 2, PY / 2); cn.rotate(-0.014); cn.translate(-PX / 2, -PY / 2 + 6); write(cn, "#4a3a28");
  let t = n; for (const k of [2, 4, 8, 12]) { const [c, x] = board(Math.round(PX / k), Math.round(PY / k)); x.imageSmoothingQuality = "high"; x.drawImage(t, 0, 0, c.width, c.height); t = c; }
  const [b, cb] = board(PX, PY); cb.imageSmoothingQuality = "high"; cb.drawImage(t, 0, 0, PX, PY); cb.globalAlpha = 0.45; cb.drawImage(t, 9, 5, PX, PY); cb.globalAlpha = 1;
  let seed = 7; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 900; i++) { cb.fillStyle = rnd() > 0.45 ? `rgba(90,68,40,${rnd() * 0.3})` : `rgba(255,250,238,${rnd() * 0.5})`; const r = 0.6 + rnd() * rnd() * 4; cb.fillRect(rnd() * PX, rnd() * PY, r * 2, r * (0.6 + rnd())); }
  cb.fillStyle = "rgba(90,68,40,0.13)"; for (const [y, h] of [[372, 3], [905, 5]]) cb.fillRect(0, y, PX, h);
  const [m, cm] = board(PX / 2, Math.round(PY / 2)); cm.fillStyle = "#000"; cm.fillRect(0, 0, m.width, m.height); cm.fillStyle = "#fff";
  for (const [x, y, w, h] of boxes) { cm.beginPath(); cm.roundRect((x - 7) / 2, y / 2, (w + 14) / 2, h / 2, 5); cm.fill(); }
  const mark = skin(m); mark.colorSpace = THREE.NoColorSpace;
  return { crisp: skin(a), smudge: skin(b), mark };
}

/* ---------- Tools ---------- */

/** A cook's knife for paper. The blade lies flat along z, the handle is at +z. */
export function makeKnife(tint: Tint) {
  const lay = (g: THREE.BufferGeometry) => g.rotateX(Math.PI / 2);
  const blade = roundedPoly([[-0.24, -1.62, 0.2], [0.24, -1.3, 0.24], [0.24, 1.12, 0.05], [-0.24, 1.12, 0.05]], 5, 0.5);
  return mesh(join([
    paint(lay(cushion(blade, 0.05, 0.02, 0, 1, 3)), INK.paper),
    paint(lay(cushion(roundedRect(0.5, 0.17, 0.07, 4, 1), 0.17, 0.05, 0, 1, 3).translate(0, 1.19, 0)), INK.sun),
    paint(lay(cushion(roundedRect(0.4, 1.02, 0.19, 6, 1), 0.28, 0.13, 0, 2, 6).translate(0, 1.74, 0)), INK.coral),
  ]), clay({ painted: true, tint, rough: 0.5 }));
}

/** A lamp as wide as the page. Its light faces the sheet and spills out underneath. */
export function makeLamp(tint: Tint) {
  const g = new THREE.Group(), w = SW + 0.42;
  const cap = (x: number) => paint(cushion(roundedRect(0.2, 0.34, 0.09, 5, 1), 0.3, 0.09, 0, 1, 4).translate(x, 0, 0), INK.pine);
  g.add(mesh(join([paint(cushion(roundedRect(w, 0.2, 0.09, 6, 0.6), 0.22, 0.08, 0, 1, 5), INK.coral), cap(-w / 2), cap(w / 2)]), clay({ painted: true, tint, rough: 0.5 })));
  const glow = new THREE.Mesh(new THREE.CapsuleGeometry(0.052, w - 0.32, 4, 10).rotateZ(Math.PI / 2).translate(0, -0.105, -0.03), new THREE.MeshBasicMaterial({ color: "#fff3cf", toneMapped: false }));
  g.add(glow);
  return g;
}

/** Stands on its point at the origin and reaches up along +y. */
export function makePen(tint: Tint) {
  const turn = (pts: [number, number][], color: string) => paint(new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(r, y)), 24), color);
  return mesh(join([
    turn([[0.004, 0], [0.018, 0.02], [0.05, 0.16], [0.058, 0.2]], INK.sun),
    turn([[0.07, 0.19], [0.082, 0.2], [0.104, 0.42], [0.112, 0.6], [0.112, 0.64]], INK.pine),
    turn([[0.112, 0.63], [0.128, 0.645], [0.13, 0.69], [0.128, 0.73], [0.112, 0.745]], INK.paper),
    turn([[0.114, 0.74], [0.124, 0.8], [0.13, 1.1], [0.126, 1.7], [0.112, 1.94], [0.08, 2.03], [0.04, 2.065], [0.001, 2.07]], INK.coral),
    paint(cushion(roundedRect(0.07, 0.62, 0.034, 4, 1), 0.05, 0.02, 0, 1, 3).translate(0, 1.6, 0.155), INK.paper),
  ]), clay({ painted: true, tint, rough: 0.42 }));
}

/** The signature as one long rope of clay ink that can be drawn up to any point. */
export function makeInk(tint: Tint) {
  const pts: [number, number][] = [[0, 0.02], [0.05, 0.2], [0.085, 0.3], [0.1, 0.16], [0.115, 0.015], [0.16, 0.16], [0.205, 0.285], [0.222, 0.14], [0.245, 0.01], [0.285, 0.07], [0.305, 0.125], [0.315, 0.04], [0.345, 0.005], [0.385, 0.08], [0.4, 0.13], [0.425, 0.115], [0.445, 0.1], [0.445, 0.03], [0.475, 0.005], [0.525, 0.07], [0.585, 0.125], [0.545, 0.13], [0.51, 0.07], [0.535, 0.01], [0.58, 0.05], [0.6, 0.12], [0.605, 0.04], [0.64, 0.005], [0.72, 0.09], [0.86, 0.23], [0.93, 0.21], [0.88, 0.06], [0.7, -0.05], [0.42, -0.085], [0.2, -0.085], [0.3, -0.115], [0.62, -0.105], [1.02, -0.03]];
  // Cutting the corners a few times turns a row of points into handwriting.
  let q = pts; for (let k = 0; k < 3; k++) q = [q[0], ...q.slice(0, -1).flatMap(([x, y], i): [number, number][] => { const [u, v] = q[i + 1]; return [[x * 0.75 + u * 0.25, y * 0.75 + v * 0.25], [x * 0.25 + u * 0.75, y * 0.25 + v * 0.75]]; }), q[q.length - 1]];
  const curve = new THREE.CatmullRomCurve3(q.map(([x, y]) => new THREE.Vector3(x, y * 1.12, 0)), false, "centripetal"); curve.arcLengthDivisions = 1200;
  const N = 560, R = 8, g = new THREE.TubeGeometry(curve, N, 0.0165, R, false); g.deleteAttribute("uv");
  // Slow strokes are thick and quick ones are thin, the way a real nib writes.
  const p = g.getAttribute("position"), v = new THREE.Vector3(), c = new THREE.Vector3();
  for (let i = 0; i <= N; i++) {
    curve.getPointAt(i / N, c); const t = curve.getTangentAt(i / N), k = 0.72 + 0.5 * Math.max(0, -t.y) + 0.12 * Math.sin(i * 0.2), end = Math.min(1, i / 5, (N - i) / 26 + 0.12);
    for (let j = 0; j <= R; j++) { const q = i * (R + 1) + j; v.fromBufferAttribute(p, q).sub(c).multiplyScalar(k * end).add(c); p.setXYZ(q, v.x, v.y, v.z); }
  }
  const rope = mesh(paint(g, INK.pine), clay({ painted: true, tint, rough: 0.35 })), whole = g.index!.count;
  const group = new THREE.Group(), dot = new THREE.Vector3(0.325, 0.205, 0), spot = mesh(paint(ball(0.021, 12), INK.pine), rope.material); spot.position.copy(dot); group.add(rope, spot);
  return { group, curve, dot, upTo(t: number, dotted: number) { const n = Math.floor(t * N) * R * 6; g.setDrawRange(0, Math.min(whole, n)); rope.visible = n > 0; spot.visible = dotted > 0; spot.scale.setScalar(Math.max(0.01, dotted)); } };
}

/** Paper clips, for the floor: three turns of one wire. */
export function clip() {
  const P: [number, number][] = [[-0.075, -0.16], [-0.075, 0.2], [0, 0.285], [0.075, 0.2], [0.075, -0.24], [-0.02, -0.35], [-0.15, -0.24], [-0.15, 0.26], [-0.02, 0.42], [0.15, 0.27], [0.15, -0.12]], r = 0.031;
  const path = new THREE.CatmullRomCurve3(P.map(([x, y]) => new THREE.Vector3(x, y, 0)), false, "centripetal"), end = (i: number) => ball(r, 8).translate(P[i][0], P[i][1], 0);
  return paint(join([new THREE.TubeGeometry(path, 90, r, 8, false), end(0), end(P.length - 1)]).rotateX(-Math.PI / 2), "#ffffff");
}

/** A small folded name card: "1–12". */
export function tag(words: string, tint: Tint) {
  const w = 0.86, h = 0.4, [c, x] = board(344, 160), { head } = fonts();
  x.fillStyle = INK.paper; x.fillRect(0, 0, 344, 160); x.fillStyle = "#2a1c10"; x.textAlign = "center"; x.textBaseline = "middle"; x.font = `500 88px ${head}`; x.fillText(words, 172, 86);
  const g = faceUV(cushion(roundedRect(w, h, 0.09, 5, 0.6), 0.09, 0.035, 0, 1, 4), w, h);
  return mesh(g, clay({ map: skin(c), tint, rough: 0.6 }));
}
export { newTint };
