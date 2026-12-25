/** Clay that can be pulled at one point: the rest follows less the further away it is. */
import * as THREE from "three";

/** xy where it is held, z how local the pull is; and how far it is pulled. */
export interface Pull { grab: { value: THREE.Vector3 }; pull: { value: THREE.Vector3 } }
export const newPull = (reach = 0.44): Pull => ({ grab: { value: new THREE.Vector3(0, 0, 1 / (2 * reach * reach)) }, pull: { value: new THREE.Vector3() } });

const PARS = "#include <common>\nuniform vec3 uGrab; uniform vec3 uPull;";
const MOVED = "vec3 transformed = position + uPull * exp(-dot(position.xy - uGrab.xy, position.xy - uGrab.xy) * uGrab.z);";

export function doughy<M extends THREE.Material>(m: M, p: Pull): M {
  const before = m.onBeforeCompile;
  m.onBeforeCompile = (shader, renderer) => {
    before.call(m, shader, renderer);
    shader.uniforms.uGrab = p.grab; shader.uniforms.uPull = p.pull;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", PARS)
      .replace("#include <beginnormal_vertex>", `vec2 sd = position.xy - uGrab.xy; float sw = exp(-dot(sd, sd) * uGrab.z);
        vec3 sg = vec3(-2.0 * uGrab.z * sw * sd, 0.0); vec3 objectNormal = normalize(normal - sg * dot(uPull, normal) / max(0.3, 1.0 + dot(uPull, sg)));`)
      .replace("#include <begin_vertex>", MOVED);
  };
  m.customProgramCacheKey = () => "sf-dough";
  return m;
}

/** The same shape for the shadow. */
export function doughShadow(p: Pull) {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (shader) => {
    shader.uniforms.uGrab = p.grab; shader.uniforms.uPull = p.pull;
    shader.vertexShader = shader.vertexShader.replace("#include <common>", PARS).replace("#include <begin_vertex>", MOVED);
  };
  m.customProgramCacheKey = () => "sf-dough-shadow";
  return m;
}
