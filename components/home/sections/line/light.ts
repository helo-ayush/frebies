/** The light of a studio with three big soft lamps, worked out once as nine numbers instead of a picture of the room: the same glow on the clay for a fraction of the work per pixel. */
import * as THREE from "three";

const WALL = [0.42, 0.4, 0.38];
/** Where each lamp hangs, how wide and tall it is, and how strong. */
const LAMPS = [[-6, 5, 6, 6, 5, 7], [8, 3, 3, 3, 7, 3.4], [0, 6.5, -4, 10, 3, 4]].map(([x, y, z, w, h, power]) => {
  const away = new THREE.Vector3(x, y, z), far = away.length(), n = away.clone().normalize(), side = new THREE.Vector3(0, 1, 0).cross(n).normalize();
  return { n, far, side, up: n.clone().cross(side), w: w / 2, h: h / 2, tone: [power, power * 0.97, power * 0.92] };
});

export function studioGlow(strength: number) {
  const sh = new THREE.SphericalHarmonics3(), d = new THREE.Vector3(), p = new THREE.Vector3(), basis = new Array<number>(9).fill(0), N = 3000;
  for (let i = 0; i < N; i++) {
    const y = 1 - (2 * (i + 0.5)) / N, r = Math.sqrt(1 - y * y), a = i * 2.399963; d.set(Math.cos(a) * r, y, Math.sin(a) * r);
    let tone = WALL;
    for (const l of LAMPS) { const c = d.dot(l.n); if (c < 0.05) continue; p.copy(d).multiplyScalar(l.far / c); if (Math.abs(p.dot(l.side)) < l.w && Math.abs(p.dot(l.up)) < l.h) { tone = l.tone; break; } }
    THREE.SphericalHarmonics3.getBasisAt(d, basis);
    sh.coefficients.forEach((c, k) => { const s = (basis[k] * 4 * Math.PI) / N; c.x += tone[0] * s; c.y += tone[1] * s; c.z += tone[2] * s; });
  }
  return new THREE.LightProbe(sh, strength);
}
