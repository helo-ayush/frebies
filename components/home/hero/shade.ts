/** Soft shadows on the white without any grain: what the lamp sees standing before the white, blurred a little and blurred a lot. */
import * as THREE from "three";
import type { Hush } from "./cuts";

const QUAD = "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
/** Metres: a shadow close to the white, and one thrown from far off it. */
const NEAR = 0.05, FAR = 0.2;

export function makeShade(renderer: THREE.WebGLRenderer) {
  const target = (n: number) => new THREE.WebGLRenderTarget(n, n, { depthBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  const a = target(512), b = target(512), c = target(256), d = target(256), at = new THREE.Matrix4(), plain = { depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false, vertexShader: QUAD };
  // How much of this spot is covered, and how far off the white the thing is that covers it (in quarters of a metre).
  const take = new THREE.ShaderMaterial({ ...plain, uniforms: { uMap: { value: null }, uWall: { value: new THREE.Vector3() }, uLong: { value: 1 } }, fragmentShader: `#include <packing>
varying vec2 vUv; uniform sampler2D uMap; uniform vec3 uWall; uniform float uLong;
void main() {
  float hits = 0.0, high = 0.0;
  for (int x = -1; x < 2; x++) for (int y = -1; y < 2; y++) {
    vec2 p = vUv + vec2(float(x), float(y)) / 1536.0; float off = (dot(uWall, vec3(p, 1.0)) - unpackRGBAToDepth(texture2D(uMap, p))) * uLong;
    if (off > 0.05) { hits += 1.0; high += clamp(off * 0.25, 0.0, 1.0); }
  }
  gl_FragColor = vec4(hits / 9.0, high / 9.0, 0.0, 1.0);
}` });
  const soft = new THREE.ShaderMaterial({ ...plain, uniforms: { uMap: { value: null }, uStep: { value: new THREE.Vector2() } }, fragmentShader: `
varying vec2 vUv; uniform sampler2D uMap; uniform vec2 uStep;
void main() { vec2 sum = vec2(0.0); float all = 0.0; for (int i = -7; i < 8; i++) { float t = float(i) / 2.8, w = exp(-0.5 * t * t); sum += texture2D(uMap, vUv + uStep * t).rg * w; all += w; } gl_FragColor = vec4(sum / all, 0.0, 1.0); }` });
  const plane = new THREE.PlaneGeometry(2, 2), first = new THREE.Mesh(plane, take), second = new THREE.Mesh(plane, soft), scene = new THREE.Scene(), eye = new THREE.Camera();
  first.frustumCulled = second.frustumCulled = false; scene.add(first, second);
  const pass = (mesh: THREE.Mesh, to: THREE.WebGLRenderTarget) => { first.visible = mesh === first; second.visible = mesh === second; renderer.setRenderTarget(to); renderer.render(scene, eye); };
  const blur = (from: THREE.WebGLRenderTarget, to: THREE.WebGLRenderTarget, x: number, y: number) => { soft.uniforms.uMap.value = from.texture; (soft.uniforms.uStep.value as THREE.Vector2).set(x, y); pass(second, to); };
  const side = new THREE.Vector3(), up = new THREE.Vector3(), back = new THREE.Vector3(), home = new THREE.Vector3(), hush: Hush = { near: a.texture, far: d.texture, at };
  return {
    hush,
    /** Has its shaders made early, for drawing into a picture and not onto the screen. */
    warm() { renderer.setRenderTarget(a); renderer.compile(scene, eye); renderer.setRenderTarget(null); },
    /** From the shadow map as it was drawn last. */
    run(lamp: THREE.DirectionalLight) {
      const map = lamp.shadow.map; if (!map) return;
      const cam = lamp.shadow.camera, w = cam.right - cam.left, h = cam.top - cam.bottom, long = cam.far - cam.near;
      cam.matrixWorld.extractBasis(side, up, back); home.setFromMatrixPosition(cam.matrixWorld);
      // How deep the white lies in the lamp's own picture, for every spot of it.
      const k = 1 / back.z / long; (take.uniforms.uWall.value as THREE.Vector3).set(side.z * w * k, up.z * h * k, (home.z - (side.z * w + up.z * h) / 2) * k - cam.near / long);
      take.uniforms.uMap.value = map.texture; take.uniforms.uLong.value = long; at.copy(lamp.shadow.matrix);
      pass(first, a); blur(a, b, NEAR / w, 0); blur(b, a, 0, NEAR / h); blur(a, c, FAR / w, 0); blur(c, d, 0, FAR / h); renderer.setRenderTarget(null);
    },
    free() { [a, b, c, d].forEach((t) => t.dispose()); plane.dispose(); take.dispose(); soft.dispose(); },
  };
}
