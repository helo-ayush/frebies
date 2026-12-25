import * as THREE from "three";
import { GROUND_FRAG, GROUND_VERT, KNOB_VERT, SHEET_FRAG, SHEET_VERT, SOLID_FRAG } from "./glsl";
import { Sheets, Spring } from "./kit";
import type { Rect } from "./plan";

export const PX = 100;
export const FULL_RECT: Rect = { x0: 0, y0: 0, x1: 1, y1: 1 };
export const GREEN = new THREE.Color().setRGB(0.075, 0.250, 0.192, THREE.LinearSRGBColorSpace), CORAL = new THREE.Color().setRGB(0.949, 0.325, 0.165, THREE.LinearSRGBColorSpace), CREAM = new THREE.Color().setRGB(0.965, 0.900, 0.790, THREE.LinearSRGBColorSpace);

/** One card's own small set: a floor with soft shadows, a camera, and whatever stands on it. */
export abstract class Set {
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(30, 1, 0.5, 40);
  w = 2.3; h = 1.8; left = 0; top = 0; on = false; unit = PX;
  enter = new Spring(0, 30, 6.4);
  px = new Spring(0, 60, 13); py = new Spring(0, 60, 13); near = new Spring(0, 60, 14);
  floor = -0.9;
  spots = Array.from({ length: 6 }, () => new THREE.Vector4()); turns = Array.from({ length: 6 }, () => new THREE.Vector4(1, 0, 0, 0));
  protected junk: { dispose(): void }[] = [];
  protected key = { value: new THREE.Vector3(-0.5, 0.62, 0.6).normalize() };
  protected ground: THREE.Mesh;
  protected wide = { value: 9 };
  constructor(tint = new THREE.Vector3(0.18, 0.12, 0.09)) {
    const g = new THREE.PlaneGeometry(14, 6).rotateX(-Math.PI / 2); const m = new THREE.ShaderMaterial({ vertexShader: GROUND_VERT, fragmentShader: GROUND_FRAG, transparent: true, depthWrite: false, uniforms: { uSpot: { value: this.spots }, uSpotTurn: { value: this.turns }, uTint: { value: tint }, uWide: this.wide } });
    this.ground = new THREE.Mesh(g, m); this.ground.renderOrder = -1; this.scene.add(this.ground); this.junk.push(g, m);
  }
  protected sheets(count: number, before: THREE.Texture, after: THREE.Texture, back: THREE.Texture, blocks = 0, round = 0.035) {
    const s = new Sheets(count);
    const u = { uBefore: { value: before }, uAfter: { value: after }, uBack: { value: back }, uCut: { value: -1 }, uCutOn: { value: 0 }, uBlocks: { value: blocks }, uSheet: { value: 0.05 }, uShelf: { value: -99 }, uRound: { value: round }, uKey: this.key };
    const m = new THREE.ShaderMaterial({ vertexShader: SHEET_VERT, fragmentShader: SHEET_FRAG, uniforms: u });
    const mesh = new THREE.Mesh(s.geometry, m); mesh.frustumCulled = false; this.scene.add(mesh); this.junk.push(s.geometry, m);
    return { s, u };
  }
  protected solid(geometry: THREE.BufferGeometry, color: THREE.Color, shine = 1, label?: { map: THREE.Texture; box: THREE.Vector4 }) {
    const m = new THREE.ShaderMaterial({ vertexShader: KNOB_VERT, fragmentShader: SOLID_FRAG, uniforms: { uKey: this.key, uColor: { value: color }, uShine: { value: shine }, uFloor2: { value: -99 }, uLabel: { value: label?.map ?? null }, uLabelBox: { value: label?.box ?? new THREE.Vector4() } } });
    const mesh = new THREE.Mesh(geometry, m); this.scene.add(mesh); this.junk.push(geometry, m); return mesh;
  }
  protected shade(i: number, x: number, z: number, hw: number, hd: number, yaw: number, lift: number, strength: number) { this.spots[i].set(x, z, hw, hd); this.turns[i].set(Math.cos(yaw), Math.sin(yaw), Math.max(0, lift), strength); }
  base(dt: number) { this.enter.step(dt); this.px.step(dt); this.py.step(dt); this.near.step(dt); }
  get busy() { return this.enter.busy || this.px.busy || this.py.busy || this.near.busy; }
  abstract step(dt: number, time: number): void;
  abstract pose(time: number): void;
  resize() { this.floor = -this.h / 2 + 0.34; this.wide.value = this.w / 2; }
  dispose() { this.junk.forEach((x) => x.dispose()); }
}
