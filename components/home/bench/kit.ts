import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import type { Rect } from "./plan";

/** Small shared parts: springs, the paper sheets, and turned shapes. */
export class Spring {
  v = 0;
  t: number;
  constructor(public x: number, public k: number, public c: number) { this.t = x; }
  step(dt: number) { this.v += ((this.t - this.x) * this.k - this.v * this.c) * dt; this.x += this.v * dt; }
  set(x: number) { this.x = this.t = x; this.v = 0; }
  get busy() { return Math.abs(this.t - this.x) > 0.0006 || Math.abs(this.v) > 0.004; }
}
export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const mix = (a: number, b: number, k: number) => a + (b - a) * k;
export const ease = (a: number, b: number, x: number) => { const k = clamp((x - a) / (b - a)); return k * k * (3 - 2 * k); };
export const TAU = Math.PI * 2;

export function pictureTexture(renderer: THREE.WebGLRenderer, image: ImageBitmap | HTMLCanvasElement) {
  const t = new THREE.Texture(image as unknown as HTMLImageElement);
  t.flipY = false; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter; t.anisotropy = 4; t.needsUpdate = true;
  renderer.initTexture(t);
  return t;
}

/** Many slabs of paper in one draw, each with its own size, place, turn and part of the picture. */
export class Sheets {
  geometry = new THREE.InstancedBufferGeometry();
  private at: Record<"iPos" | "iQuat" | "iSize" | "iRect" | "iTone", THREE.InstancedBufferAttribute>;
  constructor(count: number) {
    const unit = new RoundedBoxGeometry(2, 2, 2, 3, 0.5);
    this.geometry.setAttribute("position", unit.getAttribute("position"));
    this.geometry.setAttribute("normal", unit.getAttribute("normal"));
    const make = (n: number) => { const x = new THREE.InstancedBufferAttribute(new Float32Array(count * n), n); x.setUsage(THREE.DynamicDrawUsage); return x; };
    this.at = { iPos: make(3), iQuat: make(4), iSize: make(3), iRect: make(4), iTone: make(4) };
    for (const [name, attr] of Object.entries(this.at)) this.geometry.setAttribute(name, attr);
    this.geometry.instanceCount = count;
  }
  put(i: number, p: THREE.Vector3, q: THREE.Quaternion, sx: number, sy: number, sz: number, r: Rect, dim = 1, open = 1, glow = 0, blank = 0) {
    const a = this.at;
    a.iPos.setXYZ(i, p.x, p.y, p.z); a.iQuat.setXYZW(i, q.x, q.y, q.z, q.w); a.iSize.setXYZ(i, Math.max(0, sx), Math.max(0, sy), sz); a.iRect.setXYZW(i, r.x0, r.y0, r.x1, r.y1); a.iTone.setXYZW(i, dim, open, glow, blank);
  }
  hide(i: number) { this.at.iSize.setXYZ(i, 0, 0, 0); }
  flush() { for (const a of Object.values(this.at)) a.needsUpdate = true; }
}

/** A shape turned on a lathe around the y axis, its corners rounded off by the curve through the points. */
export function turned(points: [number, number][], around = 56) {
  const curve = new THREE.CatmullRomCurve3(points.map(([r, y]) => new THREE.Vector3(r, y, 0)), false, "centripetal");
  return new THREE.LatheGeometry(curve.getPoints(points.length * 5).map((p) => new THREE.Vector2(Math.max(0, p.x), p.y)), around);
}

/** A camera that keeps the plane z = 0 lying exactly on the page, 100 pixels to the unit, wherever the eye moves. */
export function shiftLens(camera: THREE.PerspectiveCamera, w: number, h: number, x: number, y: number, eye: number) {
  camera.position.set(x, y, eye);
  const near = 0.5, k = near / eye;
  camera.projectionMatrix.makePerspective((-w / 2 - x) * k, (w / 2 - x) * k, (h / 2 - y) * k, (-h / 2 - y) * k, near, 40);
  camera.projectionMatrixInverse.copy(camera.projectionMatrix).invert();
  camera.updateMatrixWorld();
}
