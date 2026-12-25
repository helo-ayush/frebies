/** Small helpers the clay objects share. */
import * as THREE from "three";
import { cushion, paint, roundedPoly, roundedRect } from "./kit";

export const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };

/** A soft flat piece from corner points [x, y, radius], wherever they are. Its back stands on z = 0. */
export function blob(points: [number, number, number][], depth: number, edge: number, color: string, puff = 0.02) {
  // Outlines must run anticlockwise, or the solid would be inside out.
  if (points.reduce((a, [ax, ay], i) => { const [bx, by] = points[(i + 1) % points.length]; return a + ax * by - bx * ay; }, 0) < 0) points = [...points].reverse();
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]), x = (Math.min(...xs) + Math.max(...xs)) / 2, y = (Math.min(...ys) + Math.max(...ys)) / 2;
  return paint(cushion(roundedPoly(points.map(([a, b, r]) => [a - x, b - y, r] as [number, number, number]), 7), depth, edge, puff, 2, 5).translate(x, y, depth / 2), color);
}

/** A soft rounded tile at x, y with its back on z. */
export const tile = (x: number, y: number, w: number, h: number, r: number, depth: number, edge: number, color: string, z = 0, puff = 0.015) =>
  paint(cushion(roundedRect(w, h, r, 8, 0.4), depth, edge, puff, 2, 5).translate(x, y, z + depth / 2), color);
