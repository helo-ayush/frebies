/** The paint: colour field, light, paper, rail and knob. All colours are worked out here, nothing is a photograph. */

const NOISE = /* glsl */ `
vec3 perm(vec3 x){ return mod(((x*34.0)+1.0)*x, 289.0); }
float sn(vec2 v){
  const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
  vec2 i = floor(v + dot(v, C.yy)); vec2 x0 = v - i + dot(i, C.xx);
  vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
  vec4 x12 = x0.xyxy + C.xxzz; x12.xy -= i1; i = mod(i, 289.0);
  vec3 p = perm(perm(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
  vec3 m = max(0.5 - vec3(dot(x0,x0), dot(x12.xy,x12.xy), dot(x12.zw,x12.zw)), 0.0); m = m*m; m = m*m;
  vec3 x = 2.0 * fract(p * C.www) - 1.0; vec3 h = abs(x) - 0.5; vec3 ox = floor(x + 0.5); vec3 a0 = x - ox;
  m *= 1.79284291400159 - 0.85373472095314 * (a0*a0 + h*h);
  vec3 g; g.x = a0.x * x0.x + h.x * x0.y; g.yz = a0.yz * x12.xz + h.yz * x12.yw;
  return 130.0 * dot(m, g);
}`;

export const HASH = /* glsl */ `
float hash(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
vec3 lin(vec3 c){ return pow(c, vec3(2.2)); }
vec3 enc(vec3 c){ return pow(max(c, 0.0), vec3(0.4545)); }`;

export const FULL = /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 1.0, 1.0); }`;

/** Drawn very small, a few times a second: one slow landscape of light, kept as plain numbers. */
export const FIELD = /* glsl */ `
precision highp float; varying vec2 vUv; uniform float uTime; uniform vec2 uSize; uniform vec2 uSun; uniform vec2 uPointer; uniform float uStir; uniform vec4 uCalm; uniform vec2 uSunR;
${NOISE}
void main(){
  vec2 p = vec2(vUv.x * uSize.x, vUv.y * uSize.y);
  float t = uTime * 0.035;
  vec2 d = uPointer - p; float near = exp(-dot(d, d) * 0.22);
  vec2 q = p * 0.24 + vec2(sn(p * 0.16 + vec2(t, 3.0)), sn(p * 0.17 + vec2(9.0, -t))) * 0.42;
  q += normalize(d + 0.001) * near * 0.10;
  float folds = sn(q * vec2(0.62, 1.25) + vec2(-t * 1.3, t * 0.6)) * 0.62 + sn(q * vec2(1.5, 2.7) + vec2(t, 4.0)) * 0.24;
  vec2 s = (p - uSun) / uSunR;
  float sun = exp(-dot(s, s) * 0.9);
  float v = sun * 1.16 + folds * (0.15 + 0.26 * sun) + near * 0.07 + uStir * sun * 0.10;
  float ridge = sin((q.y * 2.6 + q.x * 0.7 + folds * 1.4 + t) * 3.1416);
  v += ridge * 0.055 * (0.35 + sun);
  v *= smoothstep(0.0, 1.0, (p.x - uCalm.x) / uCalm.y) * smoothstep(0.0, 1.0, (uCalm.z - p.y) / uCalm.w);
  gl_FragColor = vec4(clamp(v, 0.0, 1.0), clamp(folds * 0.5 + 0.5, 0.0, 1.0), clamp(ridge * 0.5 + 0.5, 0.0, 1.0), 1.0);
}`;

/** Turns those numbers into pigment, with the grain doing the blending the way a riso print does. */
export const PAINT = /* glsl */ `
precision highp float; varying vec2 vUv; uniform sampler2D uField; uniform float uDpr; uniform float uFloor;
${HASH}
void main(){
  vec4 f = texture2D(uField, vUv);
  vec2 px = floor(gl_FragCoord.xy / max(1.0, uDpr * 0.8));
  float g = hash(px) - 0.5, g2 = hash(px + 71.7) - 0.5;
  float v = f.r + g * 0.17 * smoothstep(0.02, 0.4, f.r) + g2 * 0.02;
  vec3 deep = vec3(0.030, 0.118, 0.094), green = vec3(0.070, 0.235, 0.180), moss = vec3(0.150, 0.330, 0.235);
  vec3 rust = vec3(0.560, 0.165, 0.080), coral = vec3(0.949, 0.333, 0.173), apricot = vec3(1.000, 0.610, 0.380), cream = vec3(0.992, 0.905, 0.780);
  vec3 c = mix(deep, green, smoothstep(0.0, 0.22, v + (f.g - 0.5) * 0.22 + g * 0.05));
  c = mix(c, moss, smoothstep(0.16, 0.36, v) * 0.55);
  c = mix(c, rust, smoothstep(0.30, 0.44, v));
  c = mix(c, coral, smoothstep(0.40, 0.62, v));
  c = mix(c, apricot, smoothstep(0.70, 0.88, v));
  c = mix(c, cream, smoothstep(0.86, 1.02, v));
  c *= mix(0.52, 1.0, smoothstep(uFloor - 0.16, uFloor + 0.02, vUv.y));
  c += (g2 * 0.030 + g * 0.018);
  gl_FragColor = vec4(c, 1.0);
}`;

/** One soft window of light up on the left, the field's own glow coming back from behind on the right. */
export const LIGHT = /* glsl */ `
uniform vec3 uKey;
vec3 studio(vec3 N){
  float k = max(dot(N, uKey) * 0.82 + 0.18, 0.0);
  vec3 c = vec3(1.0, 0.95, 0.87) * k * 1.02;
  c += mix(vec3(0.045, 0.085, 0.065), vec3(0.30, 0.29, 0.27), N.y * 0.5 + 0.5);
  float back = max(dot(N, normalize(vec3(0.85, 0.12, -0.28))), 0.0);
  c += vec3(1.0, 0.33, 0.14) * back * 0.62;
  return c;
}
float gleam(vec3 N, vec3 V, float tight){ return pow(max(dot(N, normalize(uKey + V)), 0.0), tight); }`;

export const SHEET_VERT = /* glsl */ `
attribute vec3 iPos; attribute vec4 iQuat; attribute vec3 iSize; attribute vec4 iRect; attribute vec4 iTone;
uniform float uRound;
varying vec3 vLocal; varying vec3 vFlat; varying vec3 vN; varying vec3 vW; varying vec3 vHalf; varying vec4 vRect; varying vec4 vTone;
vec3 turn(vec4 q, vec3 v){ return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
void main(){
  vec3 h = iSize * 0.5; float r = min(uRound, 0.92 * min(h.z, min(h.x, h.y)));
  vec3 p = sign(position) * (h - r) + normal * r;
  vLocal = p; vFlat = normal; vHalf = h; vRect = iRect; vTone = iTone;
  vN = turn(iQuat, normal); vec3 w = turn(iQuat, p) + iPos; vW = w;
  gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
}`;

/** The print: the picture in front, a stack of paper seen from the side, a printed label on the back. */
export const SHEET_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uBefore; uniform sampler2D uAfter; uniform sampler2D uBack; uniform float uCut; uniform float uCutOn; uniform float uBlocks; uniform float uSheet; uniform float uShelf;
varying vec3 vLocal; varying vec3 vFlat; varying vec3 vN; varying vec3 vW; varying vec3 vHalf; varying vec4 vRect; varying vec4 vTone;
${HASH}
${LIGHT}
vec3 leaf(float d){
  float id = floor(d), f = fract(d); vec3 p = mix(vec3(0.90, 0.80, 0.64), vec3(0.98, 0.93, 0.83), hash(vec2(id, 3.0)));
  if (mod(id, 5.0) == 2.0) p = vec3(0.90, 0.27, 0.12);
  if (mod(id, 10.0) == 6.0) p = vec3(0.09, 0.27, 0.20);
  return p * (1.0 - 0.34 * (1.0 - smoothstep(0.0, 0.16, min(f, 1.0 - f))));
}
void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  vec2 k = vLocal.xy / vHalf.xy * 0.5 + 0.5;
  vec2 uv = vec2(mix(vRect.x, vRect.z, k.x), mix(vRect.w, vRect.y, k.y));
  float grain = hash(floor(gl_FragCoord.xy)) - 0.5;
  vec3 c;
  if (vFlat.z > 0.30) {
    vec3 before = texture2D(uBefore, uv).rgb, after = texture2D(uAfter, uv).rgb;
    float w = max(fwidth(uv.x), 0.0002);
    float side = mix(smoothstep(uCut - w, uCut + w, uv.x), vTone.y, uBlocks);
    vec3 pic = mix(before, after, side);
    pic = mix(pic, vec3(0.93, 0.85, 0.73), vTone.w);
    float lineAt = (1.0 - smoothstep(w * 0.8, w * 1.9, abs(uv.x - uCut))) * uCutOn;
    vec3 L = studio(N);
    float even = dot(L, vec3(0.34));
    c = lin(pic) * mix(vec3(1.0), L / 1.12, 0.42) * mix(0.96, 1.0, even);
    float sheen = smoothstep(0.90, 1.0, dot(N, normalize(uKey * 0.6 + V)));
    c += vec3(1.0, 0.93, 0.84) * (sheen * 0.030 + pow(1.0 - max(dot(N, V), 0.0), 3.0) * 0.16);
    float join = uBlocks * vTone.y;
    c = mix(c, vec3(0.98, 0.93, 0.84), lineAt);
    c *= mix(0.72, 1.0, smoothstep(0.30, 0.95, vFlat.z)) * (1.0 + (1.0 - smoothstep(0.55, 0.95, vFlat.z)) * 0.35);
    c = mix(c, lin(pic) * 1.02, join);
  } else if (vFlat.z < -0.30) {
    vec2 b = vec2(1.0 - k.x, 1.0 - k.y);
    c = lin(texture2D(uBack, b).rgb) * mix(vec3(1.0), studio(N) / 1.12, 0.5) * vec3(1.09, 1.05, 1.0);
    c *= 1.0 + grain * 0.06;
  } else {
    float bare = vTone.w;
    float deep = (vHalf.z - vLocal.z) / uSheet;
    // Five looks across the width of the pixel, so thin sheets blend instead of crawling.
    float thin = fwidth(deep), lost = smoothstep(2.4, 5.0, thin); vec3 paper = vec3(0.0);
    for (int i = 0; i < 5; i++) paper += leaf(deep + (float(i) - 2.0) * 0.2 * max(thin, 0.02));
    paper = mix(paper * 0.2, vec3(0.93, 0.83, 0.69), lost);
    if (uBlocks > 0.5) { vec2 mid = vec2(mix(vRect.x, vRect.z, 0.5), mix(vRect.w, vRect.y, 0.5)); paper = mix(texture2D(uBefore, mid).rgb, textureLod(uAfter, mid, 4.0).rgb, vTone.y); }
    paper = mix(paper, vec3(0.93, 0.85, 0.73), bare);
    float id = floor(deep); vec3 bent = normalize(N + vec3(0.0, (hash(vec2(id, 11.0)) - 0.5) * 0.10 * (1.0 - smoothstep(0.2, 0.6, thin)), 0.0));
    c = lin(paper) * studio(bent);
    float run = abs(vFlat.x) > 0.5 ? vLocal.y : vLocal.x;
    c *= 1.0 + (hash(vec2(floor(run * 90.0), id)) - 0.5) * 0.07 + grain * 0.05;
  }
  float low = clamp((vW.y - uShelf) / 0.55, 0.0, 1.0);
  c *= mix(0.70, 1.0, max(uBlocks, smoothstep(0.0, 1.0, low + vTone.y)));
  c *= vTone.x; c += vTone.z * vec3(0.10, 0.06, 0.035);
  gl_FragColor = vec4(enc(c), 1.0);
}`;

const BEND = /* glsl */ `
uniform float uSag; uniform float uLoad; uniform float uEnd; uniform float uPress; uniform float uPressAt;
float bend(float x){
  float side = x < uLoad ? uLoad + uEnd : uEnd - uLoad; float k = clamp((x - uLoad) / side, -1.0, 1.0); float a = 1.0 - k * k;
  float s2 = x < uPressAt ? uPressAt + uEnd : uEnd - uPressAt; float k2 = clamp((x - uPressAt) / s2, -1.0, 1.0); float a2 = 1.0 - k2 * k2;
  return -(uSag * a * a + uPress * a2 * a2);
}`;

export const RAIL_VERT = /* glsl */ `
${BEND}
uniform float uTop; varying vec3 vW; varying vec3 vN; varying vec3 vS;
void main(){
  vec3 p = position; float e = 0.01; float b = bend(p.x); float slope = (bend(p.x + e) - b) / e;
  vS = position; p.y += b + uTop; vN = normalize(vec3(normal.x - slope * normal.y, normal.y, normal.z)); vW = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

/** The rail everything stands on: satin lacquer, a slot cut in its front, a fine scale under the slot. Its shadows and its reflection are worked out from the shapes themselves, so they stay soft at any size. */
export const RAIL_FRAG = /* glsl */ `
precision highp float;
varying vec3 vW; varying vec3 vN; varying vec3 vS;
uniform vec4 uBox; uniform vec3 uBoxTurn; uniform float uBars; uniform vec2 uBarsAt; uniform sampler2D uBarsMap;
uniform vec4 uGroove; uniform vec2 uKnobs; uniform float uHead; uniform vec4 uStops; uniform float uHigh; uniform float uSunX; uniform float uTicks;
uniform sampler2D uAfter; uniform sampler2D uBack; uniform vec3 uFaceC; uniform vec3 uFaceX; uniform vec3 uFaceY; uniform vec2 uFaceHalf; uniform vec4 uFaceRect; uniform float uFaceBack; uniform float uMirror;
${HASH}
${LIGHT}
float soft(vec2 p, vec2 h, float b){ vec2 a = 1.0 - smoothstep(max(h - b, 0.0) - 0.001, h + b, abs(p)); return a.x * a.y; }
void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  float grain = hash(floor(gl_FragCoord.xy)) - 0.5;
  vec3 L = studio(N);
  float shade = 0.0;
  float lift = uBoxTurn.z, ca = uBoxTurn.x, sa = uBoxTurn.y;
  vec2 d = vW.xz - uBox.xy; vec2 r = vec2(ca * d.x - sa * d.y, sa * d.x + ca * d.y);
  float touch = soft(r, uBox.zw, 0.05 + lift * 0.5) * mix(0.80, 0.30, clamp(lift * 2.0, 0.0, 1.0));
  float far = 0.0;
  for (int i = 0; i < 5; i++) {
    float up = lift * 0.6 + float(i) * 0.34 + 0.06; vec2 dc = d - vec2(0.80, -0.62) * up; vec2 rc = vec2(ca * dc.x - sa * dc.y, sa * dc.x + ca * dc.y);
    far = max(far, soft(rc, uBox.zw, 0.10 + up * 0.55) * (0.72 - up * 0.20));
  }
  shade = max(touch, far) * (1.0 - uBars);
  if (uBars > 0.01) {
    float u = (vW.x - 0.10 - uBarsAt.x) / (uBarsAt.y - uBarsAt.x);
    float tall = texture2D(uBarsMap, vec2(clamp(u, 0.0, 1.0), 0.5)).r * step(0.0, u) * step(u, 1.0);
    float z = vW.z - uBox.y;
    shade += uBars * (soft(vec2(0.0, z), vec2(1.0, 0.16), 0.14) * 0.55 * smoothstep(0.0, 0.12, tall) + soft(vec2(0.0, z + 0.5), vec2(1.0, 0.3), 0.5) * 0.42 * tall);
  }
  float flat_ = smoothstep(0.2, 0.9, N.y);
  shade *= flat_;
  vec3 base = vec3(0.925, 0.845, 0.725);
  vec3 c = lin(base) * L * (1.0 - shade * vec3(0.84, 0.94, 0.98));

  // The light belongs to the glow behind the print: it dies away to the left and warms the back edge.
  float away = smoothstep(-7.6, 0.2, vW.x - uSunX);
  c *= mix(vec3(0.026, 0.092, 0.080), vec3(1.05, 1.0, 0.95), away * away * (0.35 + 0.65 * away));
  c += vec3(1.0, 0.30, 0.11) * exp(-pow((vW.x - uSunX - 0.9) / 2.5, 2.0)) * smoothstep(-0.5, -2.1, vW.z) * 0.62 * max(N.y, 0.0) * (1.0 - shade * 0.7);
  c += vec3(1.0, 0.95, 0.86) * 0.30 * away * pow(max(dot(N, normalize(vec3(-0.12, 0.72, 0.68))), 0.0), 30.0);

  // A soft reflection of the print in the lacquer.
  if (uMirror > 0.01 && N.y > 0.3) {
    vec3 R = reflect(-V, N); vec3 F = normalize(cross(uFaceX, uFaceY)); float run = dot(uFaceC - vW, F) / min(dot(R, F), -0.02);
    if (run > 0.0) {
      vec3 h = vW + R * run - uFaceC; vec2 k = vec2(dot(h, uFaceX), dot(h, uFaceY)); k.y = run * 0.95 - uFaceHalf.y;
      float seen = soft(vec2(k.x, 0.0), uFaceHalf, 0.10 + run * 0.34) * smoothstep(0.0, 0.10 + lift, run) * mix(1.0, 0.55, clamp(lift * 3.0, 0.0, 1.0)); vec2 q = k / uFaceHalf * 0.5 + 0.5; q = clamp(q, 0.02, 0.98);
      vec3 pic = uFaceBack > 0.5 ? textureLod(uBack, vec2(q.x, 1.0 - q.y), 3.0 + run * 2.0).rgb : textureLod(uAfter, vec2(mix(uFaceRect.x, uFaceRect.z, q.x), mix(uFaceRect.w, uFaceRect.y, q.y)), 3.0 + run * 2.0).rgb;
      float k2 = pow(1.0 - max(dot(N, V), 0.0), 2.0) * 1.05 * exp(-run * 0.95) * uMirror * flat_;
      c = mix(c, lin(pic) * 1.15, seen * k2);
    }
  }

  if (N.z > 0.4) {
    float y = vS.y + uHigh * 0.5;
    for (int i = 0; i < 2; i++) { float kx = i == 0 ? uKnobs.x : uKnobs.y; vec2 k = vec2(vW.x - kx - 0.09, y + 0.09); c *= 1.0 - 0.62 * (1.0 - smoothstep(0.24, 0.62, length(k))); }
    float gy = y - 0.028; float cx = clamp(vW.x, uGroove.x, uGroove.y); float dg = length(vec2(vW.x - cx, gy)) - 0.040; float aa = fwidth(dg) + 0.004;
    float inside = 1.0 - smoothstep(-aa, aa, dg);
    vec3 slot = mix(vec3(0.030, 0.022, 0.016), vec3(0.120, 0.080, 0.052), smoothstep(0.04, -0.04, gy));
    float cf = clamp(vW.x, uGroove.z, uGroove.w); float df = length(vec2(vW.x - cf, gy + 0.004)) - 0.032; float fill = 1.0 - smoothstep(-aa, aa, df);
    vec3 thread = lin(vec3(0.949, 0.333, 0.173)) * mix(0.62, 1.25, smoothstep(-0.03, 0.022, gy)) * mix(0.75, 1.05, away);
    slot = mix(slot, thread, fill);
    float head = 1.0 - smoothstep(0.02, 0.05, abs(vW.x - uHead)); slot = mix(slot, vec3(1.0, 0.9, 0.75), head);
    // Rolled lips of the slot: dark above, light below.
    c *= 1.0 - 0.30 * smoothstep(0.045, 0.0, dg) * smoothstep(0.0, 0.03, gy) * (1.0 - inside);
    c += vec3(1.0, 0.93, 0.80) * 0.22 * mix(0.25, 1.0, away) * smoothstep(0.020, 0.0, abs(dg - 0.010)) * smoothstep(0.0, -0.03, gy) * (1.0 - inside);
    c = mix(c, slot, inside);
    if (uTicks > 0.0) {
      float n = (vW.x - uGroove.x) / (uGroove.y - uGroove.x) * uTicks, near = floor(n + 0.5); float w = fwidth(n);
      float big = step(mod(near + 0.01, 5.0), 0.1); float line = (1.0 - smoothstep(w * 0.45, w * 1.15, abs(n - near))) * step(-0.01, near) * step(near, uTicks + 0.01);
      float tall = smoothstep(-0.066, -0.072, y) * smoothstep(mix(-0.118, -0.146, big), mix(-0.112, -0.140, big), y);
      c = mix(c, c * vec3(0.30, 0.24, 0.20), line * tall * mix(0.62, 0.90, big));
    }
    for (int i = 0; i < 4; i++) { float sx = i == 0 ? uStops.x : i == 1 ? uStops.y : i == 2 ? uStops.z : uStops.w; float dd = length(vec2(vW.x - sx, gy)) - 0.062; c = mix(c, mix(vec3(0.030, 0.022, 0.016), vec3(0.10, 0.07, 0.045), smoothstep(0.05, -0.05, gy)), 1.0 - smoothstep(-aa, aa, dd)); }
  }
  c *= 1.0 + grain * 0.045;
  gl_FragColor = vec4(enc(c), 1.0);
}`;

export const KNOB_VERT = /* glsl */ `
varying vec3 vW; varying vec3 vN; varying vec3 vP;
void main(){ vP = position; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`;

export const KNOB_FRAG = /* glsl */ `
precision highp float; varying vec3 vW; varying vec3 vN; varying vec3 vP; uniform float uHot;
${HASH}
${LIGHT}
void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW); float r = length(vP.xy);
  float grain = hash(floor(gl_FragCoord.xy)) - 0.5;
  vec3 coral = vec3(0.955, 0.310, 0.150), cream = vec3(0.985, 0.930, 0.835);
  float aa = fwidth(r) + 0.001; float face = 1.0 - smoothstep(0.236 - aa, 0.236 + aa, r);
  vec3 base = mix(coral, cream, face);
  // One mark, cut from the middle of the dish to its rim, so you can see it roll.
  vec2 m = vec2(vP.x, vP.y - clamp(vP.y, 0.105, 0.190)); float dm = length(m) - 0.016; float mark = 1.0 - smoothstep(-aa, aa, dm);
  base = mix(base, vec3(0.955, 0.310, 0.150), mark * face);
  vec3 c = lin(base) * studio(N);
  // Turned satin: the light runs round the rim in a long soft streak, and the dish catches it on the far side.
  c += vec3(1.0, 0.94, 0.86) * (gleam(N, V, 46.0) * 0.42 + gleam(N, V, 9.0) * 0.07) * mix(1.0, 0.7, face);
  c *= 1.0 - 0.45 * smoothstep(0.200, 0.236, r) * face;
  c *= mix(1.0, 0.55, smoothstep(0.03, -0.10, vP.z));
  c *= 1.0 + uHot * 0.10 + grain * 0.035;
  gl_FragColor = vec4(enc(c), 1.0);
}`;

/** Any plain solid: a colour, the same light, and a word pressed into its front if it has one. */
export const SOLID_FRAG = /* glsl */ `
precision highp float; varying vec3 vW; varying vec3 vN; varying vec3 vP; uniform vec3 uColor; uniform sampler2D uLabel; uniform vec4 uLabelBox; uniform float uFloor2; uniform float uShine;
${HASH}
${LIGHT}
void main(){
  vec3 N = normalize(vN), V = normalize(cameraPosition - vW);
  float grain = hash(floor(gl_FragCoord.xy)) - 0.5;
  vec3 base = uColor;
  if (uLabelBox.z > 0.0 && vP.z > 0.0) { vec2 q = (vP.xy - uLabelBox.xy) / uLabelBox.zw * 0.5 + 0.5; if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) base = mix(base, vec3(0.992, 0.93, 0.83), texture2D(uLabel, vec2(q.x, 1.0 - q.y)).r); }
  vec3 c = lin(base) * studio(N);
  c += vec3(1.0, 0.95, 0.88) * (gleam(N, V, 30.0) * 0.26 + gleam(N, V, 6.0) * 0.05) * uShine;
  c *= mix(0.62, 1.0, smoothstep(0.0, 0.42, vW.y - uFloor2));
  c *= 1.0 + grain * 0.055;
  gl_FragColor = vec4(enc(c), 1.0);
}`;

/** The floor of a card: nothing but the soft shadows of what stands on it. */
export const GROUND_VERT = /* glsl */ `varying vec3 vW; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
export const GROUND_FRAG = /* glsl */ `
precision highp float; varying vec3 vW; uniform vec4 uSpot[6]; uniform vec4 uSpotTurn[6]; uniform vec3 uTint; uniform float uWide;
float soft(vec2 p, vec2 h, float b){ vec2 a = 1.0 - smoothstep(max(h - b, 0.0) - 0.001, h + b, abs(p)); return a.x * a.y; }
void main(){
  float s = 0.0;
  for (int i = 0; i < 6; i++) {
    vec4 b = uSpot[i], t = uSpotTurn[i]; if (t.w <= 0.0) continue;
    for (int k = 0; k < 3; k++) { float up = t.z + float(k) * 0.19; vec2 d = vW.xz - b.xy - vec2(0.62, -0.50) * up; vec2 r = vec2(t.x * d.x - t.y * d.y, t.y * d.x + t.x * d.y); s = max(s, soft(r, b.zw, 0.07 + up * 0.55) * t.w * (1.0 - up * 0.42)); }
  }
  s *= 1.0 - smoothstep(uWide * 0.60, uWide * 0.94, abs(vW.x));
  gl_FragColor = vec4(uTint, clamp(s, 0.0, 0.75));
}`;

/** The big card's light: one low sun behind the balance, worked out very small first. */
export const DAYFIELD = /* glsl */ `
precision highp float; varying vec2 vUv; uniform float uTime; uniform vec2 uSize; uniform vec2 uPointer; uniform float uGround;
${NOISE}
void main(){
  vec2 p = vUv * uSize; float t = uTime * 0.03;
  vec2 q = p + vec2(sn(p * 0.22 + vec2(t, 1.0)), sn(p * 0.22 + vec2(5.0, -t))) * 0.30;
  vec2 c = vec2(uSize.x * 0.60, uGround + 0.85); vec2 s = (q - c) / vec2(uSize.x * 0.47, uSize.x * 0.40);
  float r = length(s); float sun = 1.0 - smoothstep(0.12, 1.12, r);
  float ring = sin(r * 7.5 - t * 1.6) * 0.045 * smoothstep(0.1, 0.5, sun);
  vec2 d = uPointer - p; float v = sun + ring + exp(-dot(d, d) * 0.35) * 0.07 * smoothstep(0.0, 0.4, sun);
  gl_FragColor = vec4(clamp(v * 0.5 + 0.25, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

/** Its pigment and grain, cut to the card's rounded corners. */
export const DAY = /* glsl */ `
precision highp float; varying vec2 vUv; uniform sampler2D uField; uniform vec2 uSize; uniform float uDpr; uniform float uGround;
${HASH}
void main(){
  vec2 p = vUv * uSize; float v = (texture2D(uField, vUv).r - 0.25) * 2.0;
  vec2 px = floor(gl_FragCoord.xy / max(1.0, uDpr * 0.8)); float g = hash(px) - 0.5, g2 = hash(px + 71.7) - 0.5;
  v += g * 0.20 * smoothstep(0.02, 0.35, v);
  vec3 paper = vec3(0.958, 0.930, 0.880), cream = vec3(0.992, 0.900, 0.765), apricot = vec3(1.000, 0.655, 0.420), coral = vec3(0.955, 0.365, 0.195), ember = vec3(0.850, 0.225, 0.105);
  vec3 c = mix(paper, cream, smoothstep(0.02, 0.26, v)); c = mix(c, apricot, smoothstep(0.24, 0.48, v)); c = mix(c, coral, smoothstep(0.44, 0.74, v)); c = mix(c, ember, smoothstep(0.86, 1.10, v) * 0.45);
  // The table: the glow stops at its far edge and comes back as a faint warmth on top of it.
  float table = smoothstep(uGround + 0.30, uGround + 0.24, p.y); vec3 top = mix(vec3(0.950, 0.905, 0.835), vec3(0.985, 0.800, 0.640), smoothstep(0.30, 0.9, v) * smoothstep(uGround - 1.0, uGround + 0.25, p.y));
  c = mix(c, top, table);
  c += g2 * 0.026;
  vec2 e = abs(p - uSize * 0.5) - (uSize * 0.5 - 0.18); float m = length(max(e, 0.0)) - 0.18; float a = 1.0 - smoothstep(-0.006, 0.006, m);
  gl_FragColor = vec4(c * a, a);
}`;
