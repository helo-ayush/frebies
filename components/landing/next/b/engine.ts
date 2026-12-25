/**
 * A few hundred soft tiles on real springs, lit like a product photograph.
 * The tiles never appear or disappear: a new form only gives each tile a new place to be.
 */
import {
  AddEquation, BufferAttribute, BufferGeometry, BoxGeometry, Color, CustomBlending, DepthTexture, DoubleSide, InstancedBufferAttribute, InstancedBufferGeometry,
  LessEqualCompare, LinearFilter, LinearMipmapLinearFilter, MaxEquation, Matrix4, Mesh, OneFactor, OrthographicCamera, PerspectiveCamera, PlaneGeometry, RGBAFormat, Scene, ShaderMaterial,
  SRGBColorSpace, Texture, UnsignedIntType, UnsignedByteType, Vector2, Vector3, WebGLRenderTarget, WebGLRenderer, type IUniform,
} from "three";
import { mergeVertices } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import type { Form, Pose, World } from "./forms";

const R0 = 0.2;
const DIST = 56;
const KEY = new Vector3(-0.62, 0.95, 0.72).normalize();
const FLOOR = { x: -30, z: -30, w: 62, d: 50 };

const PLACE = /* glsl */ `
  attribute vec3 aPos; attribute vec3 aRot; attribute vec3 aScale; attribute vec3 aNear; attribute vec3 aFar; attribute vec3 aKit; attribute vec4 aBow; attribute vec2 aTilt;
  vec3 turn(vec3 v){ float a = length(aRot); if (a < 1e-4) return v; vec3 k = aRot / a; float c = cos(a), s = sin(a); return v*c + cross(k,v)*s + k*dot(k,v)*(1.-c); }
  /* a side that touches a neighbour closes until the two are one surface; a free side is round */
  vec3 joined(vec3 q){ return mix(aFar, aNear, step(0., q)); }
  vec3 corner(vec3 q){ vec3 R = mix(vec3(.46 + aBow.w), vec3(.03), joined(q)); vec3 b = abs(q - clamp(q, vec3(-.3), vec3(.3)))*(1. - joined(q)) + 1e-4; float xy = min(R.x,R.y), yz = min(R.y,R.z), xz = min(R.x,R.z);
    /* the rounder of two edges wins where they meet, so a round edge runs on unbroken across a seam */
    vec3 u = vec3(b.y*xy*xy + b.z*xz*xz, b.x*xy*xy + b.z*yz*yz, b.x*xz*xz + b.y*yz*yz); vec3 w = vec3(b.y*xy*xy*xy + b.z*xz*xz*xz, b.x*xy*xy*xy + b.z*yz*yz*yz, b.x*xz*xz*xz + b.y*yz*yz*yz);
    return min(w/u, aScale*.5); }
  /* which way the skin faces: a corner of a free tile is a ball, but where it is joined the round edge carries straight on */
  vec3 facing(vec3 q, vec3 b){ vec3 j = joined(q); return mix(b / sqrt(dot(b*b, 1.-j) + 1e-6), b, j); }
  vec3 shape(vec3 q, vec3 rad){ vec3 inner = vec3(.5-${R0.toFixed(2)}); vec3 c = clamp(q, -inner, inner); vec3 l = c/inner*(aScale*.5-rad) + facing(q, (q-c)/${R0.toFixed(2)})*rad; l += sign(q)*step(.29, abs(q))*joined(q)*.014; l.xz *= 1. + aBow.z*l.y; return l; }
  /* the tile takes the slope and the curve of the surface it belongs to; the end that meets another tile stays flat */
  void curve(inout vec3 l){ float k = l.z/max(aScale.z, 1e-3); float w = clamp(1. - aFar.z*(.5 - k) - aNear.z*(.5 + k), 0., 1.); l.z += (dot(aTilt, l.xy) - .5*(aBow.x*l.x*l.x + aBow.y*l.y*l.y))*w; }
  /* wedges of a round button: the tile is bent along the circle it belongs to */
  float bend(inout vec3 l){ if (abs(aKit.y) < .02) return 0.; float rc = 1./aKit.y, a = l.y/rc, ro = rc + l.x; l.xy = vec2(ro*cos(a) - rc, ro*sin(a)); return a; }
`;

const FIELD = /* glsl */ `
  uniform vec3 uA; uniform vec3 uB; uniform float uFlood; uniform vec2 uRes; uniform vec2 uAnchor; uniform float uGlow;
  float grain(vec2 p){ return fract(52.9829189*fract(dot(p, vec2(.06711056,.00583715)))); }
  vec3 field(vec2 px){
    vec2 d = (px - uAnchor) / uRes.y;
    float far = length(d - vec2(0., .32));
    float edge = uFlood * 2.9;
    vec3 c = mix(uB, uA, smoothstep(edge - .42, edge + .02, far));
    float ring = exp(-pow((far - edge + .2) / .16, 2.)) * smoothstep(0., .12, uFlood) * (1. - smoothstep(.55, 1., uFlood));
    c += c * ring * .22;
    float glow = exp(-dot(d - vec2(-.06, .42), (d - vec2(-.06, .42)) * vec2(.7, 1.2)) * 1.9);
    c = c * (.93 + .17 * glow) + vec3(1., .93, .82) * glow * uGlow;
    float ground = smoothstep(.12, -.26, d.y);
    c *= 1. + .055 * ground;
    return c;
  }
  vec3 film(vec3 c){ vec3 k = max(c - .72, 0.); c = min(c, .72) + .28*(1. - exp(-k/.28)); return mix(12.92*c, 1.055*pow(max(c, vec3(0.)), vec3(1./2.4)) - .055, step(.0031308, c)); }
`;

const tileVertex = /* glsl */ `
  attribute vec3 aTone; attribute vec4 aPic;
  uniform mat4 uLight; varying vec3 vN; varying vec3 vW; varying vec3 vTone; varying float vSeam; varying vec2 vPic; varying vec2 vMix; varying vec3 vLit;
  ${PLACE}
  void main(){
    vec3 rad = corner(position); vec3 l = shape(position, rad); vec3 e = clamp(l / max(aScale*.5, 1e-3), -1., 1.); vec3 n = normalize(facing(position, normal) / rad);
    /* where two tiles are one, the seam is lit like the face it lies in */
    vec3 opened = 1. - smoothstep(.5, .96, joined(position)); vec3 keep = sign(e)*opened*pow(abs(e), vec3(6.)); n = normalize(facing(position, normal)/rad*opened + keep*.02 + n*1e-4);
    n.xy += abs(aBow.xy)*l.xy*abs(n.z) - aTilt*n.z; n = normalize(n); curve(l); float wedge = bend(l); if (wedge != 0.) { float cw = cos(wedge), sw = sin(wedge); n.xy = vec2(n.x*cw - n.y*sw, n.x*sw + n.y*cw); n.xy += abs(aBow.x)/aKit.y*vec2(cw - 1., sw)*abs(n.z); n = normalize(n); }
    vec4 w = modelMatrix * vec4(aPos + turn(l), 1.);
    vN = mat3(modelMatrix) * turn(n);
    vSeam = min(1., dot(aNear, smoothstep(.93, 1., e)) + dot(aFar, smoothstep(.93, 1., -e)));
    vW = w.xyz; vTone = aTone; vMix = aKit.xz;
    vPic = aPic.xy + (e.xy*.5+.5)*aPic.zw;
    vec4 s = uLight * vec4(w.xyz + normalize(vN)*.14, 1.); vLit = s.xyz*.5+.5;
    gl_Position = projectionMatrix * viewMatrix * w;
  }
`;
const tileFragment = /* glsl */ `
  precision highp float; precision highp sampler2DShadow;
  uniform vec3 uField; uniform vec3 uKey; uniform vec3 uEye; uniform sampler2DShadow uDepth; uniform sampler2D uPic;
  varying vec3 vN; varying vec3 vW; varying vec3 vTone; varying float vSeam; varying vec2 vPic; varying vec2 vMix; varying vec3 vLit;
  ${FIELD}
  /* ten taps on a turning spiral: a soft edge, the way a big window lights things */
  float lit(){ vec3 q = vLit; q.z -= .0022; float a = grain(gl_FragCoord.xy)*6.2832, s = 0.; for (int i = 0; i < 10; i++) { float r = sqrt((float(i) + .5)/10.)*6./1024.; s += texture(uDepth, q + vec3(cos(a)*r, sin(a)*r, 0.)); a += 2.39996; } return s*.1; }
  void main(){
    vec3 N = normalize(vN); vec3 V = normalize(uEye - vW); float nl = dot(N, uKey);
    float s = nl > -.1 ? lit() : 0.; float d = clamp((nl + .12)/1.12, 0., 1.) * (.16 + .84*s);
    vec3 tone = vTone; if (vMix.x > .001) { vec3 p = texture2D(uPic, vPic).rgb; tone = mix(tone, p*1.32 + .012, vMix.x); } tone = mix(tone, vec3(.1, .008, .004), vMix.y*.94);
    float up = N.y*.5 + .5; float ao = (1. - .1*vSeam) * mix(.58, 1., smoothstep(-.6, 4.5, vW.y));
    float near = dot(vW - vec3(0., 9., 0.), vec3(-.034, .03, .02)); d *= clamp(1. + near, .62, 1.4);
    vec3 bounce = vec3(.07, .06, .05) + uField * (.42 + .34*max(N.x, 0.) + .3*max(-N.y, 0.));
    vec3 sky = vec3(1., .97, .94) * .56;
    vec3 around = mix(bounce, sky, smoothstep(.2, 1., up)) + vec3(1., .97, .93)*.09*max(N.z, 0.);
    vec3 c = tone * (vec3(1.08, .995, .89)*1.02*d*(1. - .05*vSeam) + around*ao);
    c += tone * uField * .14 * (1. - min(d, 1.)) * ao;
    vec3 H = normalize(uKey + V); float nh = max(dot(N, H), 0.);
    float shine = (1. + .8*smoothstep(.3, .75, tone.r - tone.b)) * (1. - .75*smoothstep(.75, 1., N.y)); c += (pow(nh, 60.)*.26 + pow(nh, 10.)*.05) * s * shine;
    float rim = pow(1. - max(dot(N, V), 0.), 3.5); c += rim * mix(uField, vec3(1.), .45) * .3 * ao;
    c += (grain(gl_FragCoord.xy) - .5) / 255.;
    gl_FragColor = vec4(film(c), 1.);
  }
`;

const screenVertex = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }";

interface Wave { x: number; y: number; z: number; at: number; amp: number }
export interface View { /** pixels per tile */ size: number; /** where the foot of the object stands, in panel pixels */ x: number; y: number }
export interface Options { n: number; forms: Record<string, Form>; first: string; field: string; view(width: number, height: number, form: Form): View; tilt?: number; /** half the thickness, for lying down */ lift?(): number; /** how far it comes forward as it lies down, in its own heights */ reach?(): number; still?: boolean; rest?: number; /** make a form that is not there yet */ need?(name: string): void; /** extra points across the flat faces, for tiles that bend */ fine?: number }

/** A rounded cube that also has points across its flat faces, so it can be bent. */
function softCube(bevel: number, flat: number) {
  const m = bevel * 2 + flat, g = new BoxGeometry(1, 1, 1, m, m, m); g.deleteAttribute("uv"); const p = g.getAttribute("position") as BufferAttribute, n = g.getAttribute("normal") as BufferAttribute; const v = new Vector3(), c = new Vector3(), b = new Vector3();
  for (let i = 0; i < p.count; i++) {
    v.fromBufferAttribute(p, i); for (const a of ["x", "y", "z"] as const) { const k = Math.round((v[a] + 0.5) * m); const out = k <= bevel ? -(bevel - k) / bevel : k >= m - bevel ? (k - m + bevel) / bevel : 0; const mid = k <= bevel ? -1 : k >= m - bevel ? 1 : ((k - bevel) / flat) * 2 - 1; c[a] = mid * (0.5 - R0); b[a] = Math.tan((out * Math.PI) / 4); }
    b.normalize(); n.setXYZ(i, b.x, b.y, b.z); p.setXYZ(i, c.x + b.x * R0, c.y + b.y * R0, c.z + b.z * R0);
  }
  return mergeVertices(g, 1e-5);
}

const hex = (value: string) => new Color(value);
const wrap = (a: number) => a - Math.PI * 2 * Math.round(a / (Math.PI * 2));

export class Tiles {
  readonly n: number;
  world: World = { t: 0, since: 9, hand: { x: 0, y: 0, in: 0, vx: 0, vy: 0 }, press: 0, open: 0, poke: 9, param: {} };
  private renderer: WebGLRenderer;
  private scene = new Scene();
  private casters = new Scene();
  private flat = new Scene();
  private blobs = new Scene();
  private post = new Scene();
  private postMesh: Mesh<PlaneGeometry, ShaderMaterial>;
  private camera = new PerspectiveCamera();
  private sun = new OrthographicCamera(-23, 23, 23, -23, 1, 90);
  private plain = new OrthographicCamera();
  private body: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private twins: Mesh[] = [];
  private depth: WebGLRenderTarget;
  private shade: WebGLRenderTarget[];
  private uniforms: Record<string, IUniform>;
  private attrs: Record<string, InstancedBufferAttribute>;
  /* what every tile is doing right now */
  private p: Float32Array; private v: Float32Array; private r: Float32Array; private w: Float32Array; private s: Float32Array; private u: Float32Array;
  private tone: Float32Array; private near: Float32Array; private far: Float32Array; private kit: Float32Array; private bowed: Float32Array; private tilted: Float32Array;
  private jitter: Float32Array;
  private from: Form; private to: Form;
  private poseA: Pose; private poseB: Pose;
  private disp: Float32Array; private trip: Float32Array;
  private waves: Wave[] = [];
  private flood = 1; private fieldName: string;
  private a: Color; private b: Color; private now = new Color();
  yaw = 0; private yawV = 0; private spin = 0; pitch = 0; private pitchV = 0; private lean = { x: 0, y: 0 };
  grabbed = false;
  private grabYaw = 0; private grabTo = 0;
  scroll = { lay: 0, slide: 0 }; private layNow = 0; private slideNow = 0; private bow = 0;
  private size = 20; private sizeV = 0; private foot = 0; private footV = 0;
  private ray = { o: new Vector3(), d: new Vector3(0, 0, -1), on: 0, target: 0, nx: 0, ny: 0 };
  private width = 1; private height = 1; private raf = 0; private last = 0; private quiet = 0; private seen = true; private dead = false;
  private model = new Matrix4(); private inverse = new Matrix4();
  private pic: Texture | null = null; private fitPic: ((form: Form) => Float32Array) | null = null; private uvTo: Float32Array | null = null; private openTo = 0; private openV = 0; private heart = new Float32Array(31 * 4); private picWave = { at: -9, on: 0, x: 0, y: 8 };
  /** one extra slab that can fly in from outside */
  guest = { on: false, p: new Vector3(), r: new Vector3(), s: new Vector3(), pic: [0, 0, 1, 1], mix: 1 };
  listeners = new Set<(dt: number) => void>();

  constructor(private canvas: HTMLCanvasElement, private opt: Options) {
    const n = (this.n = opt.n); const total = n + 1;
    this.renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.autoClear = false;
    const f = (k: number) => new Float32Array(total * k);
    this.p = f(3); this.v = f(3); this.r = f(3); this.w = f(3); this.s = f(3); this.u = f(3); this.tone = f(3); this.near = f(3); this.far = f(3); this.kit = f(3); this.bowed = f(4); this.tilted = f(2); this.disp = f(3); this.trip = f(1);
    this.jitter = Float32Array.from({ length: n }, (_, i) => { const x = Math.sin(i * 127.1 + 3.3) * 43758.5453; return x - Math.floor(x); });
    this.from = this.to = opt.forms[opt.first];
    this.poseA = { p: f(3), r: f(3), s: f(3), k: f(2), o: f(4), t: f(2) }; this.poseB = { p: f(3), r: f(3), s: f(3), k: f(2), o: f(4), t: f(2) };
    this.fieldName = opt.field; this.a = hex(opt.field); this.b = hex(opt.field);

    /* tiles */
    const box = softCube(2, opt.fine ?? 2);
    const attr = (array: Float32Array, k: number) => { const a = new InstancedBufferAttribute(array, k); a.setUsage(35048); return a; };
    this.attrs = { aPos: attr(this.p, 3), aRot: attr(this.r, 3), aScale: attr(this.s, 3), aTone: attr(this.tone, 3), aNear: attr(this.near, 3), aFar: attr(this.far, 3), aKit: attr(this.kit, 3), aBow: attr(this.bowed, 4), aTilt: attr(this.tilted, 2), aPic: attr(f(4), 4) };
    const share = (shape: BufferGeometry, names: string[]) => { const g = new InstancedBufferGeometry(); if (shape.index) g.setIndex(shape.index); for (const k of ["position", "normal", "uv"]) if (shape.getAttribute(k)) g.setAttribute(k, shape.getAttribute(k) as BufferAttribute); for (const k of names) g.setAttribute(k, this.attrs[k]); g.instanceCount = total; return g; };
    this.depth = new WebGLRenderTarget(1024, 1024); this.depth.depthTexture = new DepthTexture(1024, 1024, UnsignedIntType); this.depth.depthTexture.compareFunction = LessEqualCompare; this.depth.depthTexture.minFilter = this.depth.depthTexture.magFilter = LinearFilter;
    const rt = (size: number) => new WebGLRenderTarget(size, size, { depthBuffer: false, format: RGBAFormat, type: UnsignedByteType, minFilter: LinearFilter, magFilter: LinearFilter });
    this.shade = [rt(512), rt(256), rt(256), rt(128), rt(128), rt(128)];
    this.uniforms = {
      uA: { value: this.a }, uB: { value: this.b }, uFlood: { value: 1 }, uRes: { value: new Vector2(1, 1) }, uAnchor: { value: new Vector2() }, uGlow: { value: 0.05 },
      uField: { value: this.now }, uKey: { value: KEY }, uEye: { value: new Vector3() }, uDepth: { value: this.depth.depthTexture }, uPic: { value: null }, uLight: { value: new Matrix4() },
      uNear: { value: this.shade[2].texture }, uWide: { value: this.shade[4].texture }, uTouch: { value: this.shade[5].texture }, uFloor: { value: [FLOOR.x, FLOOR.z, FLOOR.w, FLOOR.d] },
    };
    this.body = new Mesh(share(box, Object.keys(this.attrs)), new ShaderMaterial({ uniforms: this.uniforms, vertexShader: tileVertex, fragmentShader: tileFragment }));
    const caster = new Mesh(share(box, ["aPos", "aRot", "aScale", "aNear", "aFar", "aKit", "aBow", "aTilt"]), new ShaderMaterial({ vertexShader: `${PLACE} void main(){ vec3 l = shape(position, corner(position)); curve(l); bend(l); gl_Position = projectionMatrix * viewMatrix * modelMatrix * vec4(aPos + turn(l), 1.); }`, fragmentShader: "void main(){ gl_FragColor = vec4(1.); }", colorWrite: false }));
    /* the shadow on the ground: every tile laid flat along the light, then blurred more the higher it was */
    const drop = `uniform vec4 uFloor; uniform vec3 uKey; vec4 ground(vec3 w){ vec2 g = w.xz - uKey.xz/uKey.y*w.y; return vec4((g - uFloor.xy)/uFloor.zw*2.-1., 0., 1.); }`;
    const flat = new Mesh(share(new BoxGeometry(1, 1, 1), ["aPos", "aRot", "aScale"]), new ShaderMaterial({ uniforms: this.uniforms, side: DoubleSide, depthTest: false, depthWrite: false, transparent: true, blending: CustomBlending, blendEquation: MaxEquation, blendSrc: OneFactor, blendDst: OneFactor, vertexShader: `varying float vH; ${drop} attribute vec3 aPos; attribute vec3 aRot; attribute vec3 aScale; vec3 turn(vec3 v){ float a = length(aRot); if (a < 1e-4) return v; vec3 k = aRot / a; float c = cos(a), s = sin(a); return v*c + cross(k,v)*s + k*dot(k,v)*(1.-c); } void main(){ vec4 w = modelMatrix * vec4(aPos + turn(position*aScale), 1.); vH = w.y; gl_Position = ground(w.xyz); }`, fragmentShader: "varying float vH; void main(){ gl_FragColor = vec4(1., clamp(vH/22., 0., 1.), 0., 1.); }" }));
    const blob = new Mesh(share(new PlaneGeometry(2, 2), ["aPos", "aScale"]), new ShaderMaterial({ uniforms: this.uniforms, depthTest: false, depthWrite: false, transparent: true, blending: CustomBlending, blendEquation: AddEquation, blendSrc: OneFactor, blendDst: OneFactor, vertexShader: `attribute vec3 aPos; attribute vec3 aScale; uniform vec4 uFloor; varying vec2 vQ; varying float vK; void main(){ vec3 w = (modelMatrix * vec4(aPos, 1.)).xyz; float h = max(0., w.y - aScale.y*.5); vK = exp(-h*.62)*.3*step(.05, aScale.x); vQ = position.xy; vec2 g = w.xz + position.xy*(aScale.x*.5 + 1.5 + h*.4); gl_Position = vec4((g - uFloor.xy)/uFloor.zw*2.-1., 0., 1.); }`, fragmentShader: "varying vec2 vQ; varying float vK; void main(){ float k = max(0., 1. - dot(vQ, vQ)); gl_FragColor = vec4(k*k*vK); }" }));
    this.twins = [caster, flat, blob];
    for (const m of [this.body, ...this.twins]) { m.frustumCulled = false; m.matrixAutoUpdate = false; m.matrixWorldAutoUpdate = false; }
    this.casters.add(caster); this.flat.add(flat); this.blobs.add(blob);
    this.postMesh = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({ depthTest: false, depthWrite: false, uniforms: { uT: { value: null }, uD: { value: new Vector2() } }, vertexShader: screenVertex, fragmentShader: "uniform sampler2D uT; uniform vec2 uD; varying vec2 vUv; void main(){ vec4 c = texture2D(uT, vUv)*.2; c += (texture2D(uT, vUv+uD*1.4)+texture2D(uT, vUv-uD*1.4))*.2; c += (texture2D(uT, vUv+uD*3.3)+texture2D(uT, vUv-uD*3.3))*.12; c += (texture2D(uT, vUv+uD*5.2)+texture2D(uT, vUv-uD*5.2))*.08; gl_FragColor = c; }" }));
    this.postMesh.frustumCulled = false; this.post.add(this.postMesh);

    /* the room */
    const back = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({ uniforms: this.uniforms, depthTest: false, depthWrite: false, vertexShader: screenVertex, fragmentShader: `precision highp float; ${FIELD} void main(){ gl_FragColor = vec4(film(field(gl_FragCoord.xy) + (grain(gl_FragCoord.xy)-.5)/150.), 1.); }` }));
    back.frustumCulled = false; back.renderOrder = -2;
    const ground = new Mesh(new PlaneGeometry(1, 1), new ShaderMaterial({ uniforms: this.uniforms, depthTest: false, depthWrite: false, vertexShader: `uniform vec4 uFloor; varying vec2 vG; varying vec3 vP; void main(){ vG = uv; vP = vec3(uFloor.x + uv.x*uFloor.z, 0., uFloor.y + uv.y*uFloor.w); gl_Position = projectionMatrix * viewMatrix * vec4(vP, 1.); }`, side: DoubleSide, fragmentShader: `precision highp float; ${FIELD} uniform sampler2D uNear; uniform sampler2D uWide; uniform sampler2D uTouch; varying vec2 vG; varying vec3 vP;
      void main(){ vec4 n = texture2D(uNear, vG), w = texture2D(uWide, vG); float h = w.g/max(w.r, .02); float s = mix(n.r, w.r, smoothstep(.02, .34, h)); s *= mix(1., .55, smoothstep(.1, .8, h));
        float t = 1. - exp(-texture2D(uTouch, vG).r*2.2); vec2 e = smoothstep(vec2(0.), vec2(.12), vG)*smoothstep(vec2(0.), vec2(.12), 1.-vG); float k = e.x*e.y;
        vec3 c = field(gl_FragCoord.xy); vec3 tint = pow(c, vec3(1.5))*.5; c = mix(c, tint, s*.62*k); c = mix(c, tint*.55, t*.55*k);
        gl_FragColor = vec4(film(c + (grain(gl_FragCoord.xy)-.5)/150.), 1.); }` }));
    ground.frustumCulled = false; ground.renderOrder = -1;
    this.scene.add(back, ground, this.body);

    this.seen = false; this.snap();
  }

  /** Let the graphics driver get everything ready beside the page, not in the middle of it. */
  async warm() {
    const jobs: Promise<unknown>[] = []; const ask = (scene: Scene, camera: OrthographicCamera | PerspectiveCamera, target: WebGLRenderTarget | null) => { this.renderer.setRenderTarget(target); jobs.push(this.renderer.compileAsync(scene, camera)); };
    ask(this.casters, this.sun, this.depth); ask(this.flat, this.plain, this.shade[0]); ask(this.blobs, this.plain, this.shade[5]); ask(this.post, this.plain, this.shade[1]); ask(this.scene, this.camera, null); await Promise.all(jobs).catch(() => undefined);
  }

  /* ---------- Commands ---------- */

  get form() { return this.to.name; }

  /** Put every tile straight where it belongs, without moving there. */
  snap(name?: string) {
    if (name) { this.from = this.to = this.opt.forms[name]; if (this.fitPic) this.wear(this.fitPic); }
    this.world.since = 9; this.from = this.to; if (!name) this.yaw = this.to.yaw;
    this.read(this.to, this.poseB);
    this.p.set(this.poseB.p); this.r.set(this.poseB.r); this.s.set(this.poseB.s); this.bowed.set(this.poseB.o); this.tilted.set(this.poseB.t); this.v.fill(0); this.w.fill(0); this.u.fill(0); for (let i = 0; i < this.n; i++) { this.kit[i * 3 + 1] = this.poseB.k[i * 2]; this.kit[i * 3 + 2] = this.poseB.k[i * 2 + 1]; }
    for (let i = 0; i < this.n; i++) for (let a = 0; a < 3; a++) { this.tone[i * 3 + a] = this.to.tone[i * 3 + a]; this.near[i * 3 + a] = this.to.near[i * 3 + a]; this.far[i * 3 + a] = this.to.far[i * 3 + a]; }
    this.a.copy(this.b); this.flood = 1; this.size = this.wantSize(); this.foot = this.opt.view(this.width, this.height, this.to).y; this.wake();
  }

  become(name: string, field?: string) {
    this.opt.need?.(name);
    if (field && field !== this.fieldName) { this.a.copy(this.now); this.b.set(field); this.fieldName = field; this.flood = 0; }
    if (this.opt.still) { this.snap(name); return; }
    if (name !== this.to.name) {
      this.from = this.to; this.to = this.opt.forms[name]; this.uvTo = this.fitPic?.(this.to) ?? null;
      // Tiles that had not left yet keep holding the old form, so a quick second click never jumps.
      this.world.since = 0; this.read(this.to, this.poseB); for (let i = 0; i < this.n; i++) { const k = i * 3; this.trip[i] = Math.hypot(this.p[k] - this.poseB.p[k], this.p[k + 1] - this.poseB.p[k + 1], this.p[k + 2] - this.poseB.p[k + 2]); }
      for (let i = 0; i < this.n * 3; i++) this.u[i] -= 1.6;
      for (let i = 0; i < this.n; i++) this.v[i * 3 + 2] += 3 * this.jitter[i];
    } else this.poke(0, this.to.h * 0.5, 1);
    this.wake();
  }

  /** A knock that runs through the whole thing. */
  poke(x: number, y: number, amp: number) { this.waves.push({ x, y, z: 0, at: this.world.t, amp }); if (this.waves.length > 5) this.waves.shift(); this.world.poke = 0; this.wake(); }

  /** Pointer in panel pixels, or null when it is away. */
  point(x: number | null, y = 0, touch = false) {
    if (x === null) { this.ray.target = 0; this.lean.x = this.lean.y = 0; }
    else {
      const nx = (x / this.width) * 2 - 1, ny = 1 - (y / this.height) * 2;
      this.ray.nx = nx; this.ray.ny = ny; this.ray.target = touch ? 0.8 : 1;
      this.lean.x = Math.max(-1, Math.min(1, (x - (this.uniforms.uAnchor.value.x / this.renderer.getPixelRatio())) / (this.width * 0.5))); this.lean.y = Math.max(-1, Math.min(1, ny));
    }
    this.wake();
  }
  hold(on: boolean) { this.world.param.hold = on ? 1 : 0; this.wake(); }
  grab(on: boolean) { this.grabbed = on; if (on) { this.grabYaw = this.yaw; this.grabTo = 0; } this.wake(); }
  turnBy(dx: number) { this.grabTo = dx; this.wake(); }
  nudge(v: number) { this.yawV += v; this.wake(); }
  /** Is this panel pixel over the object? */
  over(x: number, y: number) { const v = this.uniforms.uAnchor.value as Vector2, pr = this.renderer.getPixelRatio(); const ax = v.x / pr, ay = this.height - v.y / pr; const z = this.size; return Math.abs(x - ax) < (this.to.w / 2 + 1.5) * z && y < ay + 2 * z && y > ay - (this.to.h + 2) * z; }

  /** The picture the tiles can wear. Handing over the same canvas again just refreshes it. */
  picture(source: HTMLCanvasElement) {
    if (this.pic?.image !== source) { this.pic?.dispose(); const t = (this.pic = new Texture(source)); t.colorSpace = SRGBColorSpace; t.minFilter = LinearMipmapLinearFilter; t.anisotropy = 4; this.uniforms.uPic.value = t; }
    this.pic.needsUpdate = true; this.wake();
  }
  /** Let the picture run over the tiles from one point, or drain away again. */
  flow(on: boolean, x = 0, y = this.to.h / 2) { this.picWave = { at: this.world.t, on: on ? 1 : 0, x, y }; this.wake(); }
  /** Open up to take something in, or close again. */
  gape(on: boolean) { this.openTo = on ? 1 : 0; if (this.opt.still) return; this.wake(); }
  inside(v: Vector3) { return v.applyMatrix4(this.inverse.copy(this.model).invert()); }
  setPic(uv: Float32Array) { (this.attrs.aPic.array as Float32Array).set(uv.subarray(0, this.n * 4)); this.attrs.aPic.needsUpdate = true; }
  /** Wear a picture that fits every shape: `map` tells where each tile of a shape sits on it. */
  wear(map: (form: Form) => Float32Array) { this.fitPic = map; this.uvTo = map(this.to); this.setPic(this.uvTo); }
  /** Where a panel pixel lands at a given depth in the room. */
  spot(x: number, y: number, z: number) { const v = new Vector3((x / this.width) * 2 - 1, 1 - (y / this.height) * 2, 0.5).unproject(this.camera).sub(this.camera.position).normalize(); return this.camera.position.clone().addScaledVector(v, (z - this.camera.position.z) / v.z); }

  /** Jump to where the scroll says, instead of easing there. */
  place(lay: number, slide: number) { this.scroll.lay = this.layNow = lay; this.scroll.slide = this.slideNow = slide; }
  resize(width: number, height: number) { if (!width || !height) return; this.width = width; this.height = height; this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5)); this.renderer.setSize(width, height, false); this.size = this.wantSize(); this.foot = this.opt.view(width, height, this.to).y; this.look(); this.paintFrame(); }
  show(on: boolean) { this.seen = on; if (on) this.wake(); }
  wake() { this.quiet = 0; if (!this.raf && this.seen && !this.dead) { this.last = 0; this.raf = requestAnimationFrame(this.tick); } }

  dispose() {
    this.dead = true; cancelAnimationFrame(this.raf); this.listeners.clear(); this.pic?.dispose();
    this.depth.depthTexture?.dispose(); this.depth.dispose(); this.shade.forEach((t) => t.dispose());
    for (const s of [this.scene, this.casters, this.flat, this.blobs, this.post]) s.traverse((o) => { const m = o as Mesh; if (m.geometry) m.geometry.dispose(); if (m.material) (m.material as ShaderMaterial).dispose(); });
    this.renderer.dispose();
    /* the page is gone, so give the graphics context back now instead of whenever the browser tidies up */
    const canvas = this.renderer.domElement; window.setTimeout(() => { if (!canvas.isConnected) this.renderer.forceContextLoss(); }, 0);
  }

  /* ---------- Every frame ---------- */

  private wantSize() { return this.opt.view(this.width, this.height, this.to).size; }

  private read(form: Form, out: Pose) { out.p.set(form.p); out.r.set(form.r); out.s.set(form.s); out.k.set(form.k); out.o.set(form.o); out.t.set(form.t); form.live?.(out, this.world); }

  private tick = (now: number) => {
    this.raf = 0; if (this.dead || !this.seen) return;
    const real = this.last ? Math.min(0.05, (now - this.last) / 1000) : 1 / 60; this.last = now;
    let moving = 1;
    if (this.opt.still) { this.listeners.forEach((f) => f(real)); this.world.t += real; this.now.copy(this.b); this.flood = 1; this.stillPose(); moving = 0; }
    else {
      const steps = Math.max(1, Math.round(real / (1 / 120))); const dt = real / steps;
      this.listeners.forEach((f) => f(real));
      this.aim(real);
      for (let k = 0; k < steps; k++) moving = this.step(dt, k === steps - 1);
    }
    this.look(); this.paintFrame();
    this.quiet += real;
    if (!this.opt.still && (this.quiet < (this.opt.rest ?? 9) || moving > 0.02)) this.raf = requestAnimationFrame(this.tick);
  };

  private stillPose() { this.read(this.to, this.poseB); this.p.set(this.poseB.p); this.r.set(this.poseB.r); this.s.set(this.poseB.s); this.bowed.set(this.poseB.o); this.tilted.set(this.poseB.t); for (let i = 0; i < this.n; i++) { this.kit[i * 3] = this.picWave.on && this.to.pic[i] ? 1 : 0; this.kit[i * 3 + 1] = this.poseB.k[i * 2]; this.kit[i * 3 + 2] = this.poseB.k[i * 2 + 1]; for (let a = 0; a < 3; a++) this.tone[i * 3 + a] = this.to.tone[i * 3 + a]; } this.yaw = this.to.yaw; this.pitch = 0; this.size = this.wantSize(); this.foot = this.opt.view(this.width, this.height, this.to).y; }

  /** Whole-object motion: leaning to the cursor, being turned by hand, lying down with the scroll. */
  private aim(dt: number) {
    const idle = Math.max(0, 1 - Math.max(0, this.quiet - 5) / 4); this.world.param.idle = idle;
    const before = this.yaw;
    if (this.grabbed) { const want = this.grabYaw + this.grabTo; this.yawV += ((want - this.yaw) * 420 - this.yawV * 34) * dt; }
    else { const rest = this.to.yaw + this.lean.x * 0.2 * (1 - this.layNow) + Math.sin(this.world.t * 0.55) * 0.035 * idle + this.bow * 0.25; const off = wrap(this.yaw - rest); if (Math.abs(this.yawV) < 5) this.yawV += -off * 26 * dt; this.yawV *= Math.exp(-3.1 * dt); }
    this.yaw += this.yawV * dt; this.spin = (this.yaw - before) / Math.max(dt, 1e-4);
    const wantPitch = -this.lean.y * 0.05 * (1 - this.layNow); this.pitchV += ((wantPitch - this.pitch) * 60 - this.pitchV * 11) * dt; this.pitch += this.pitchV * dt;
    const ease = 1 - Math.exp(-13 * dt); this.layNow += (this.scroll.lay - this.layNow) * ease; this.slideNow += (this.scroll.slide - this.slideNow) * ease;
    if (Math.abs(this.scroll.lay - this.layNow) + Math.abs(this.scroll.slide - this.slideNow) > 0.002) this.quiet = Math.min(this.quiet, 1);
    this.openV += ((this.openTo - this.world.open) * 190 - this.openV * 15) * dt; this.world.open = Math.max(0, this.world.open + this.openV * dt); if (this.openTo) this.quiet = 0;
    const want = this.wantSize(); this.sizeV += ((want - this.size) * 90 - this.sizeV * 15) * dt; this.size += this.sizeV * dt; const low = this.opt.view(this.width, this.height, this.to).y; this.footV += ((low - this.foot) * 90 - this.footV * 15) * dt; this.foot += this.footV * dt;
    this.ray.on += (this.ray.target - this.ray.on) * (1 - Math.exp(-14 * dt));
    this.world.press += ((this.world.param.hold ?? 0) - this.world.press) * (1 - Math.exp(-18 * dt));
    if (this.flood < 1) { this.flood = Math.min(1, this.flood + dt / 0.95); }
    const e = 1 - Math.pow(1 - this.flood, 2.4); this.uniforms.uFlood.value = e; const q = Math.min(1, e * 1.7); this.now.copy(this.a).lerp(this.b, q); if (this.flood >= 1) this.a.copy(this.b);
    /* the hand, in the object's own space */
    this.camera.updateMatrixWorld(); const o = this.camera.position.clone(); const d = new Vector3(this.ray.nx, this.ray.ny, 0.5).unproject(this.camera).sub(o).normalize();
    this.inverse.copy(this.model).invert(); o.applyMatrix4(this.inverse); d.transformDirection(this.inverse); this.ray.o.copy(o); this.ray.d.copy(d);
    const h = this.world.hand; if (Math.abs(d.z) > 0.05) { const k = -o.z / d.z; const x = o.x + d.x * k, y = o.y + d.y * k; const f = 1 - Math.exp(-30 * dt); h.vx += ((x - h.x) / Math.max(dt, 0.004) - h.vx) * 0.5; h.vy += ((y - h.y) / Math.max(dt, 0.004) - h.vy) * 0.5; h.x += (x - h.x) * f; h.y += (y - h.y) * f; } h.in = this.ray.on;
  }

  private step(dt: number, final: boolean): number {
    const w = this.world, n = this.n; w.t += dt; w.since += dt; w.poke += dt;
    const { p, v, r, w: rv, s, u, disp, jitter } = this; const to = this.to, from = this.from;
    this.read(to, this.poseB); const B = this.poseB; const held = w.since < 0.9; if (held && from !== to) this.read(from, this.poseA); const A = this.poseA;
    const { o, d, on } = this.ray; const reach = 3.5 + w.press * 1.6; const gain = on * (1 - Math.min(1, this.layNow * 2)) * (this.grabbed ? 0.35 : 1) * to.give; const vx = Math.max(-60, Math.min(60, w.hand.vx)), vy = Math.max(-60, Math.min(60, w.hand.vy));
    const idle = w.param.idle ?? 0; const waves = this.waves.length > 0; const lag = Math.max(-0.12, Math.min(0.12, this.spin * dt)) * 0.55; let energy = 0;
    this.waves = this.waves.filter((k) => w.t - k.at < 1.6); const uvTo = w.since < 1.6 ? this.uvTo : null, pics = this.attrs.aPic.array as Float32Array; if (uvTo && final) this.attrs.aPic.needsUpdate = true;
    /* the middle of every hard piece: that is where it feels the hand and the waves */
    const heart = this.heart.fill(0); for (let i = 0; i < n; i++) { const g = to.solid[i] * 4; if (g) { heart[g] += B.p[i * 3]; heart[g + 1] += B.p[i * 3 + 1]; heart[g + 2] += B.p[i * 3 + 2]; heart[g + 3]++; } }
    for (let g = 4; g < heart.length; g += 4) if (heart[g + 3]) { heart[g] /= heart[g + 3]; heart[g + 1] /= heart[g + 3]; heart[g + 2] /= heart[g + 3]; }
    for (let i = 0; i < n; i++) {
      const a = i * 3, b = a + 1, c = a + 2; const gone = w.since - to.delay[i]; const T = gone >= 0 || from === to ? B : A; const fresh = gone >= 0 && gone < 0.62;
      let x = T.p[a], y = T.p[b], z = T.p[c], rx = T.r[a], ry = T.r[b], rz = T.r[c]; let sx = T.s[a], sy = T.s[b], sz = T.s[c]; let touched = 0; const g = gone > 0.75 ? to.solid[i] * 4 : 0;
      if (fresh && w.since < 2) { const k = Math.sin((gone / 0.62) * Math.PI); const far = Math.min(1, this.trip[i] / 9); z += k * far * 2.6; const q = 1 - k * 0.12 * far; sx *= q; sy *= q; sz *= q; }
      if (idle > 0.01) z += Math.sin(x * 0.34 + y * 0.27 - w.t * 1.15) * 0.07 * idle * to.give;
      if (gain > 0.01) {
        const qx = (g ? heart[g] : p[a]) - o.x, qy = (g ? heart[g + 1] : p[b]) - o.y, qz = (g ? heart[g + 2] : p[c]) - o.z; const k = qx * d.x + qy * d.y + qz * d.z; const wx = qx - d.x * k, wy = qy - d.y * k, wz = qz - d.z * k; const dist = Math.sqrt(wx * wx + wy * wy + wz * wz);
        if (dist < reach * 2.1) {
          const m = dist / reach; const dent = Math.exp(-m * m * 2.2) * gain; const mound = Math.exp(-(m - 1.25) * (m - 1.25) * 6) * gain; const along = g ? dent * (0.5 + 0.45 * w.press) : dent * (1.75 + 2.2 * w.press) - mound * 0.34; const side = g ? 0 : (dent * 1.15 * m) / Math.max(dist, 0.2);
          x += d.x * along + wx * side; y += d.y * along + wy * side; z += d.z * along + wz * side;
          if (!g) { touched = Math.min(1, dent * 1.25 + mound * 0.35); const tilt = dent * m * 1.15; const inv = tilt / Math.max(dist, 0.2); rx += (wy * -1) * inv; ry += wx * inv;
          v[a] += vx * dent * dt * 5.5; v[b] += vy * dent * dt * 5.5; }
        }
      }
      if (waves) for (const k of this.waves) { const age = w.t - k.at; const dx = (g ? heart[g] : p[a]) - k.x, dy = (g ? heart[g + 1] : p[b]) - k.y; const dist = Math.sqrt(dx * dx + dy * dy); const front = dist - age * 26; const hit = Math.exp(-(front * front) / 3.2) * Math.exp(-dist / 11) * k.amp; if (hit > 0.004) { v[c] -= hit * 300 * dt; const q = (hit * 90 * dt) / Math.max(dist, 0.5); if (!g) { v[a] += dx * q; v[b] += dy * q; } } }
      /* spring: loose and quick while travelling, taut once home */
      const home = Math.min(1, Math.max(0, gone - 0.25) / 0.5); const loose = held && gone < 0 ? 1 : home; const jig = 0.86 + jitter[i] * 0.28;
      const firm = to.bond[i] === 1 ? home : 0; const K = (92 + 150 * loose) * jig + 900 * firm, C = 12.4 + 0.2 * loose + 40 * firm; const N = 170 * loose * (1 - firm); const Q = 150 + 900 * firm, D = 13 + 42 * firm, S = 260 + 800 * firm, E = 17 + 38 * firm;
      let mx = 0, my = 0, mz = 0, cnt = 0; if (N > 1) for (let q = 0; q < 6; q++) { const j = to.links[i * 6 + q]; if (j < 0) break; mx += disp[j * 3]; my += disp[j * 3 + 1]; mz += disp[j * 3 + 2]; cnt++; }
      const ex = p[a] - x, ey = p[b] - y, ez = p[c] - z; if (cnt) { mx = mx / cnt - ex; my = my / cnt - ey; mz = mz / cnt - ez; }
      v[a] += (-K * ex - C * v[a] + N * mx) * dt; v[b] += (-K * ey - C * v[b] + N * my) * dt; v[c] += (-K * ez - C * v[c] + N * mz) * dt;
      p[a] += v[a] * dt; p[b] += v[b] * dt; p[c] += v[c] * dt; disp[a] = p[a] - x; disp[b] = p[b] - y; disp[c] = p[c] - z;
      if (Math.abs(lag) > 1e-5) { const k = lag * Math.min(1, Math.hypot(p[a], p[c]) / 9) * (0.4 + (p[b] / 17) * 0.6); const px = p[a], pz = p[c]; p[a] = px - pz * k; p[c] = pz + px * k; }
      if (this.layNow < 0.02 && p[b] < s[b] * 0.5) { p[b] = s[b] * 0.5; if (v[b] < 0) v[b] *= -0.35; }
      rv[a] += ((rx - r[a]) * Q - rv[a] * D) * dt; rv[b] += ((ry - r[b]) * Q - rv[b] * D) * dt; rv[c] += ((rz - r[c]) * Q - rv[c] * D) * dt; r[a] += rv[a] * dt; r[b] += rv[b] * dt; r[c] += rv[c] * dt;
      u[a] += ((sx - s[a]) * S - u[a] * E) * dt; u[b] += ((sy - s[b]) * S - u[b] * E) * dt; u[c] += ((sz - s[c]) * S - u[c] * E) * dt; s[a] = Math.max(0.02, s[a] + u[a] * dt); s[b] = Math.max(0.02, s[b] + u[b] * dt); s[c] = Math.max(0.02, s[c] + u[c] * dt);
      if (final) {
        energy += v[a] * v[a] + v[b] * v[b] + v[c] * v[c];
        const paint = gone >= 0 ? 0.16 : 0; if (uvTo && paint) for (let q = i * 4; q < i * 4 + 4; q++) pics[q] += (uvTo[q] - pics[q]) * (gone > 0.6 ? 1 : 0.2); const off = Math.abs(disp[a]) + Math.abs(disp[b]) + Math.abs(disp[c]); const apart = Math.min(1, Math.max(0, off - 0.35) * 0.3 * (1 - to.bond[i] * home) + touched * (1 - 0.6 * to.bond[i]) + (to.solid[i] ? Math.min(1, w.open * 1.6) : 0)); const join = home * (1 - apart) + (gone < 0 ? 1 - apart : 0); const src = gone >= 0 || from === to ? to : from;
        for (let q = 0; q < 3; q++) { this.tone[a + q] += (to.tone[a + q] - this.tone[a + q]) * paint; this.near[a + q] += (src.near[a + q] * Math.min(1, join) - this.near[a + q]) * 0.25; this.far[a + q] += (src.far[a + q] * Math.min(1, join) - this.far[a + q]) * 0.25; }
        const reached = Math.hypot(p[a] - this.picWave.x, p[b] - this.picWave.y) < (w.t - this.picWave.at) * 17; if (reached) { const m = this.picWave.on && to.pic[i] ? 1 : 0; this.kit[a] += (m - this.kit[a]) * 0.17; if (Math.abs(m - this.kit[a]) > 0.02) energy += 1; }
        this.kit[b] += (T.k[i * 2] - this.kit[b]) * 0.2; this.kit[c] += (T.k[i * 2 + 1] - this.kit[c]) * 0.35;
        for (let q = i * 4; q < i * 4 + 4; q++) this.bowed[q] += (T.o[q] - this.bowed[q]) * 0.3; this.tilted[i * 2] += (T.t[i * 2] - this.tilted[i * 2]) * 0.3; this.tilted[i * 2 + 1] += (T.t[i * 2 + 1] - this.tilted[i * 2 + 1]) * 0.3;
      }
    }
    return energy / n + Math.abs(this.yawV) * 0.1 + (this.flood < 1 ? 1 : 0) + (w.since < 1.5 ? 1 : 0) + Math.abs(this.layNow - this.scroll.lay) + Math.abs(this.sizeV) * 0.01 + (this.guest.on ? 1 : 0);
  }

  private look() {
    const { width: W, height: H, camera } = this; const view = { x: this.opt.view(W, H, this.to).x, y: this.foot }; const tilt = this.opt.tilt ?? 0.16; const lay = this.layNow, slide = this.slideNow;
    camera.position.set(0, 6 + Math.sin(tilt) * DIST, Math.cos(tilt) * DIST); camera.lookAt(0, 6, 0); camera.updateMatrixWorld();
    const near = 8, far = 160, top = (near * H) / (2 * this.size * DIST), right = (top * W) / H; camera.projectionMatrix.makePerspective(-right, right, top, -top, near, far);
    const foot = new Vector3(0, 0, 0).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix); const ax = (view.x / W) * 2 - 1, ay = 1 - (view.y / H) * 2;
    camera.projectionMatrix.elements[8] -= ax - foot.x; camera.projectionMatrix.elements[9] -= ay - foot.y; camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
    const m = this.model; const t = new Matrix4();
    m.makeTranslation(0, lay * (this.opt.lift?.() ?? 1.02), lay * this.to.h * (this.opt.reach?.() ?? 0.42) + slide * 34);
    m.multiply(t.makeRotationX(-lay * 1.52 + this.pitch)); m.multiply(t.makeRotationY(this.yaw * (1 - lay * 0.65)));
    for (const o of [this.body, ...this.twins]) { o.matrixWorld.copy(m); }
    const pr = this.renderer.getPixelRatio(); this.uniforms.uRes.value.set(W * pr, H * pr); this.uniforms.uAnchor.value.set(view.x * pr, (H - view.y) * pr); this.uniforms.uEye.value.copy(camera.position);
    const cx = 0, cy = 8, cz = slide * 30; this.sun.position.set(cx + KEY.x * 45, cy + KEY.y * 45, cz + KEY.z * 45); this.sun.lookAt(cx, cy, cz); this.sun.updateMatrixWorld(); this.uniforms.uLight.value.multiplyMatrices(this.sun.projectionMatrix, this.sun.matrixWorldInverse);
  }

  private pass(scene: Scene, camera: OrthographicCamera | PerspectiveCamera, target: WebGLRenderTarget | null, clear = true) { this.renderer.setRenderTarget(target); if (clear) this.renderer.clear(); this.renderer.render(scene, camera); }
  private blur(from: WebGLRenderTarget, over: WebGLRenderTarget, into: WebGLRenderTarget, spread: number) { const k = this.postMesh.material.uniforms; k.uT.value = from.texture; k.uD.value.set(spread / into.width, 0); this.pass(this.post, this.plain, over); k.uT.value = over.texture; k.uD.value.set(0, spread / into.width); this.pass(this.post, this.plain, into); }

  private paintFrame() {
    if (this.dead) return; const g = this.guest, i = this.n;
    if (g.on) { g.p.toArray(this.p, i * 3); g.r.toArray(this.r, i * 3); g.s.toArray(this.s, i * 3); this.kit.set([g.mix, 0, 0], i * 3); (this.attrs.aPic.array as Float32Array).set(g.pic, i * 4); this.attrs.aPic.needsUpdate = true; this.tone.set([0.95, 0.9, 0.82], i * 3); }
    else this.s.fill(0, i * 3, i * 3 + 3);
    for (const k of ["aPos", "aRot", "aScale", "aTone", "aNear", "aFar", "aKit", "aBow", "aTilt"]) this.attrs[k].needsUpdate = true;
    this.renderer.setClearColor(0x000000, 0);
    this.pass(this.casters, this.sun, this.depth);
    this.pass(this.flat, this.plain, this.shade[0]); this.blur(this.shade[0], this.shade[1], this.shade[2], 0.8); this.blur(this.shade[2], this.shade[3], this.shade[4], 1.5);
    this.pass(this.blobs, this.plain, this.shade[5]);
    this.pass(this.scene, this.camera, null);
  }
}
