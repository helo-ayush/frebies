/** The five things in the PDF bento. Each stands on y = 0, faces +z and does its own tool's job. */
import * as THREE from "three";
import { INK, ball, clamp, clay, cushion, faceUV, join, newTint, paint, rim, roundedPoly, roundedRect, slab, Spring, type Tint } from "@/components/clay/kit";
import { BILL, DOCS, PANELS, type ScanPlan } from "./plan";

export interface Feel { px: number; py: number; near: number; time: number; scroll: number; calm: boolean; pitch: number }
export interface Prop {
  root: THREE.Group; tint: Tint; size: THREE.Vector3; yaw: number;
  step(dt: number, f: Feel): void; settle(): void; busy(): boolean;
  press(x: number, y: number): void; drag(x: number, y: number, dx: number): void; release(): void;
  /** A flat element of the page laid exactly over part of the object. */
  skin?: { on: THREE.Object3D; w: number; h: number; metre: number };
}

const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };
const font = (q: string) => getComputedStyle(document.querySelector(q) ?? document.body).fontFamily;
/** `read`: it will be saved as a file, so it is kept where the page can get at it without waiting for the graphics card. */
export const board = (w: number, h: number, read = false) => { const c = document.createElement("canvas"); c.width = Math.round(w); c.height = Math.round(h); return [c, c.getContext("2d", { willReadFrequently: read })!] as const; };
export const skinOf = (c: HTMLCanvasElement) => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.generateMipmaps = true; t.minFilter = THREE.LinearMipmapLinearFilter; return t; };
const newMix = (a: number, b: number, t: number) => a + (b - a) * t;
const bump = (x: number, y: number, z: number, w: number, h: number, color: string, r = Math.min(w, h) / 2 - 0.001, d = 0.06) => paint(cushion(roundedRect(w, h, r, 4, 1), d, d * 0.44, 0, 1, 3, false).translate(x, y, z), color);
const word = (text: string, size: number, color: string, w: number, h: number, weight = 500) => {
  const k = 160, [c, x] = board(w * k, h * k); x.font = `${weight} ${size * k}px ${font(".ld-h2")}`; x.textAlign = "center"; x.textBaseline = "middle"; x.fillStyle = color; x.fillText(text, c.width / 2, c.height * 0.54);
  return new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: skinOf(c), transparent: true, depthWrite: false, toneMapped: false }));
};
const dog = (w: number, h: number, cut: number, r = 0.08) => roundedPoly([[-w / 2, -h / 2, r], [w / 2, -h / 2, r], [w / 2, h / 2 - cut, 0.035], [w / 2 - cut, h / 2, 0.035], [-w / 2, h / 2, r]], 5, 0.4);
const flap = (w: number, h: number, cut: number, z: number, color: string) => paint(cushion(roundedPoly([[w / 2 - cut + 0.01, h / 2 - cut + 0.01, cut * 0.16], [w / 2 - 0.012, h / 2 - cut + 0.01, 0.02], [w / 2 - cut + 0.01, h / 2 - 0.012, 0.02]], 4, 0.4), 0.05, 0.02, 0, 1, 2, false).translate(0, 0, z), color);

/* ---------- Edit PDF: an invoice in a clay frame. The words on it are real fields, laid over the paper ---------- */

export function makeBill(): Prop & { pick(line: number): void; tap(): void } {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const M = BILL.metre, W = BILL.w / M, H = BILL.h / M, FW = W + 0.4, FH = H + 0.4, painted = clay({ painted: true, tint, rough: 0.6 });
  const at = (px: number, py: number): [number, number] => [px / M - W / 2, H / 2 - py / M];
  const rule = (y: number) => { const [, v] = at(0, y); return bump(0, v, 0.05, W - 0.42, 0.028, "#ead2ae", 0.013, 0.03); };
  const [lx, ly] = at(326, 62), [tx, ty] = at(BILL.w / 2, 357);
  body.add(mesh(join([
    paint(rim(roundedRect(W + 0.16, H + 0.16, 0.24, 9, 0.5), 0.26, 0.42, 0.12, 6), INK.sun),
    paint(cushion(roundedRect(W + 0.08, H + 0.08, 0.17, 7, 0.6), 0.12, 0.03, 0, 1, 3).translate(0, 0, -0.02), INK.paper),
    rule(206), rule(258), rule(310), bump(tx, ty, 0.045, W - 0.3, 0.44, INK.coral, 0.13, 0.12),
    paint(ball(0.2, 24).scale(1, 1, 0.5).translate(lx, ly, 0.05), INK.pine), paint(ball(0.1, 18).scale(1, 1, 0.5).translate(lx + 0.17, ly - 0.13, 0.12), INK.coral),
  ]), painted));
  const plateMaterial = clay({ color: "#ffffff", tint, rough: 0.6, emit: 0.06 });
  const plate = mesh(cushion(roundedRect(W - 0.2, 0.34, 0.1, 6, 1), 0.09, 0.035, 0, 1, 4), plateMaterial); body.add(plate);
  // A clip that rides the frame and stops at the line you are changing.
  const rider = mesh(join([paint(cushion(roundedRect(0.44, 0.34, 0.13, 6, 1), 0.6, 0.12, 0, 1, 5), INK.coral), paint(ball(0.075, 16).scale(1, 1, 0.5).translate(0.02, 0, 0.3), INK.paper)]), painted); body.add(rider);
  const yaw = new Spring(0, 70, 11), tilt = new Spring(0, 70, 11), y = new Spring(at(0, BILL.lines[2])[1], 150, 14), out = new Spring(0, 170, 13), nod = new Spring(0, 260, 11), tall = new Spring(1, 150, 14), all = [yaw, tilt, y, out, nod, tall];
  let line = -1;
  return {
    root, tint, size: new THREE.Vector3(FW, FH, 0.5), yaw: 0,
    step(dt, f) {
      // Left alone it stands a little turned away; when you come to write on it, it faces you.
      const face = line >= 0 ? 1 : clamp(f.near * 1.6); yaw.to = f.calm ? 0 : (1 - face) * (-0.2 - f.scroll * 0.14); tilt.to = 0;
      if (Math.abs(yaw.x) < 0.0015 && Math.abs(yaw.v) < 0.01 && yaw.to === 0) yaw.set(0);
      out.to = line >= 0 ? 1 : 0; if (line >= 0) y.to = at(0, BILL.lines[line])[1]; tall.to = line === 0 || line === 5 ? 1.25 : 1;
      all.forEach((s) => s.step(dt));
      body.position.y = FH / 2; body.rotation.set(-f.pitch + tilt.x, yaw.x, 0);
      const k = clamp(out.x, 0, 1.2); plate.visible = k > 0.02 && line !== 5; plate.position.set(line < 2 ? -0.36 : 0, y.x, 0.03 + k * 0.06); plate.scale.set((line < 2 ? 0.71 : 1) + nod.x * 0.02, Math.max(0.01, k) * tall.x * (1 - nod.x * 0.12), 1);
      rider.position.set(-FW / 2 - 0.02 - nod.x * 0.05, y.x, 0); rider.rotation.z = clamp(y.v * -0.05, -0.3, 0.3) + nod.x * 0.12; rider.scale.set(1 + nod.x * 0.1, 1 - nod.x * 0.1 - Math.min(0.2, Math.abs(y.v) * 0.02), 1);
    },
    settle() { all.forEach((s) => s.set(s.to)); }, busy: () => all.some((s) => s.busy),
    press() { nod.v += 2; }, drag() {}, release() {},
    pick(i) { line = i; if (i >= 0) nod.v += 2.5; }, tap() { nod.v += 3.2; },
    skin: { on: body, w: BILL.w, h: BILL.h, metre: BILL.metre },
  };
}

/* ---------- Merge: the row on the tray is the finished PDF. Pick a document up and put it somewhere else ---------- */

export function makeTray(onOrder: (order: number[]) => void): Prop & { next(): void } {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const S = 1.02, PW = 0.94, PH = 1.26, T = 0.1, painted = clay({ painted: true, tint, rough: 0.66 }), colors = [INK.coral, INK.pine, INK.sun], pale = ["#ffd9c8", "#8fc4ad", "#ffe9ba"];
  const slot = (k: number) => (k - 2.5) * S;
  const make = (doc: number, n: number) => {
    const c = colors[doc], l = pale[doc], z = T / 2, parts = [paint(cushion(dog(PW, PH, 0.2), T, 0.04, 0, 2, 4), c), flap(PW, PH, 0.2, z, l)];
    if (doc === 0) parts.push(bump(-0.13, 0.36, z, 0.42, 0.11, l), ...[0.12, -0.04, -0.2, -0.36].map((y, i) => bump(i === 3 ? -0.14 : 0, y, z, i === 3 ? 0.4 : 0.68, 0.055, l)));
    else if (doc === 1) { if (n === 1) parts.push(...[0.24, 0.42, 0.34, 0.62].map((h, i) => bump(-0.255 + i * 0.17, -0.44 + h / 2, z, 0.12, h, l, 0.04)), bump(-0.16, 0.42, z, 0.36, 0.055, l)); else parts.push(bump(-0.16, 0.42, z, 0.36, 0.1, l), ...[0.2, 0.05, -0.1, -0.25, -0.4].map((y, i) => bump(i === 4 ? -0.1 : 0, y, z, i === 4 ? 0.48 : 0.68, 0.055, l))); }
    else {
      const m = new THREE.Shape(); m.moveTo(-0.33, -0.44); m.lineTo(0.33, -0.44); m.lineTo(0.33, -0.1); m.splineThru([new THREE.Vector2(0.12, n ? 0.02 : -0.12), new THREE.Vector2(-0.1, n ? -0.16 : 0.04), new THREE.Vector2(-0.33, -0.2)]); m.closePath();
      parts.push(paint(slab(m, 0.06, 0.018, 10).translate(0, 0, z + 0.012), n ? INK.coral : INK.moss), paint(ball(0.1, 16).scale(1, 1, 0.4).translate(n ? -0.14 : 0.12, 0.2, z), INK.paper));
    }
    return mesh(join(parts), painted);
  };
  const leaves = DOCS.flatMap((d, doc) => Array.from({ length: d.pages }, (_, n) => { const m = make(doc, n); body.add(m); return { m, doc, n, x: new Spring(0, 120 - n * 14, 13), y: new Spring(0, 190, 13), r: new Spring(0, 110, 8), z: new Spring(0, 150, 14) }; }));
  const TW = 6.5, tray = mesh(join([paint(cushion(roundedRect(TW, 0.26, 0.11, 6, 1), 0.86, 0.09, 0, 1, 5).translate(0, 0.13, 0), INK.paper), paint(cushion(roundedRect(TW - 0.3, 0.05, 0.02, 3, 1), 0.2, 0.02, 0, 1, 2).translate(0, 0.262, 0), "#e3c9a4")]), painted); body.add(tray);
  for (let k = 0; k < 6; k++) { const n = word(String(k + 1), 0.19, "#6a4a22", 0.3, 0.26); n.position.set(slot(k), 0.125, 0.437); body.add(n); }
  const yaw = new Spring(0, 80, 12), bob = new Spring(0, 200, 11), all = [yaw, bob, ...leaves.flatMap((l) => [l.x, l.y, l.r, l.z])];
  let order = [0, 1, 2], held = -1, grab = 0, moved = 0, hover = -1, walk = 0;
  const first = (doc: number) => { let k = 0; for (const d of order) { if (d === doc) return k; k += DOCS[d].pages; } return 0; };
  const middle = (doc: number) => slot(first(doc) + (DOCS[doc].pages - 1) / 2);
  const swap = (i: number) => { const n = [...order]; [n[i], n[i + 1]] = [n[i + 1], n[i]]; order = n; onOrder(n); };
  leaves.forEach((l) => l.x.set(slot(first(l.doc) + l.n)));
  return {
    root, tint, size: new THREE.Vector3(TW, PH + 0.3, 0.9), yaw: -0.2,
    step(dt, f) {
      hover = -1; if (f.near > 0.75 && held < 0 && !f.calm) { const k = clamp(Math.round(f.px / S + 2.5), 0, 5); let c = 0; for (const d of order) { if (k >= c && k < c + DOCS[d].pages) hover = d; c += DOCS[d].pages; } }
      yaw.to = clamp(f.px * 0.02, -0.06, 0.06) * f.near - f.scroll * 0.12; bob.to = 0; yaw.step(dt); bob.step(dt);
      for (const l of leaves) {
        const mine = l.doc === held; l.x.to = slot(first(l.doc) + l.n); if (mine) l.x.to = clamp(middle(held) + grab, -TW / 2 + DOCS[held].pages * 0.46, TW / 2 - DOCS[held].pages * 0.46) + (l.n - (DOCS[held].pages - 1) / 2) * S * 0.8;
        // The neighbours lift their feet when a document slides past.
        const busy = Math.min(1, Math.abs(l.x.x - l.x.to)); l.y.to = mine ? 0.34 : l.doc === hover ? 0.09 : busy * 0.16; l.z.to = mine ? 0.42 : 0; l.r.to = clamp(-l.x.v * 0.035, -0.32, 0.32);
        l.x.step(dt); l.y.step(dt); l.z.step(dt); l.r.step(dt);
        l.m.position.set(l.x.x, 0.24 + PH / 2 + Math.max(-0.05, l.y.x), l.z.x - 0.02 + l.n * 0.004); l.m.rotation.set(-0.1 - bob.x * 0.2, 0, l.r.x);
      }
      body.rotation.y = yaw.x; body.position.y = -Math.abs(bob.x) * 0.05;
    },
    settle() { all.forEach((s) => s.set(s.to)); }, busy: () => all.some((s) => s.busy),
    press(x) { const k = clamp(Math.round(x / S + 2.5), 0, 5); let c = 0; for (const d of order) { if (k >= c && k < c + DOCS[d].pages) held = d; c += DOCS[d].pages; } grab = 0; moved = 0; },
    drag(x, _y, dx) {
      if (held < 0) return; grab = clamp(grab + dx, -6, 6); moved += Math.abs(dx); void x;
      for (let turn = 0; turn < 2; turn++) {
        const i = order.indexOf(held), here = middle(held) + grab, left = order[i - 1], right = order[i + 1], mine = DOCS[held].pages;
        if (right !== undefined && here > middle(held) + (DOCS[right].pages * S) / 2 + 0.05) { grab -= DOCS[right].pages * S; swap(i); } else if (left !== undefined && here < middle(held) - (DOCS[left].pages * S) / 2 - 0.05) { grab += DOCS[left].pages * S; swap(i - 1); } void mine;
      }
    },
    release() { if (held >= 0 && moved < 0.08) { const i = order.indexOf(held); swap(i < 2 ? i : 1); } held = -1; grab = 0; bob.v += 2; },
    next() { swap(walk % 2); walk++; bob.v += 1.2; },
  };
}

/* ---------- Split: one long folded sheet. Cut it at any fold ---------- */

export function makeStrip(): Prop & { cut(cuts: boolean[]): void; hint(fold: number): void; foldAt(i: number, out: THREE.Vector3): THREE.Vector3 } {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const PW = 0.72, PH = 1.36, T = 0.07, painted = clay({ painted: true, tint, rough: 0.7 });
  const panels = Array.from({ length: PANELS }, (_, i) => {
    const g = new THREE.Group(), c = i % 2 ? "#ffeccb" : INK.paper;
    g.add(mesh(join([paint(cushion(roundedRect(PW, PH, 0.05, 4, 0.5), T, 0.03, 0, 1, 3), c), bump(0, -0.3, T / 2, 0.44, 0.05, "#e3c79f", undefined, 0.04), bump(-0.05, -0.44, T / 2, 0.34, 0.05, "#e3c79f", undefined, 0.04)]), painted));
    const n = word(String(i + 1), 0.5, i % 2 ? "#7a4a10" : "#2a1c10", 0.6, 0.7, 350); n.position.set(0, 0.2, T / 2 + 0.004); g.add(n); body.add(g);
    return { g, x: new Spring(0, 110, 11), y: new Spring(0, 200, 11), r: new Spring(0, 120, 9) };
  });
  const stick = mesh(cushion(roundedRect(0.085, PH + 0.5, 0.042, 5, 1), 0.085, 0.04, 0, 1, 4), clay({ color: INK.coral, tint, rough: 0.45 })); body.add(stick);
  const fold = new Spring(0.5, 80, 8), sx = new Spring(0, 260, 22), show = new Spring(0, 220, 15), yaw = new Spring(0, 80, 12), all = [fold, sx, show, yaw, ...panels.flatMap((p) => [p.x, p.y, p.r])];
  let cuts = Array<boolean>(PANELS - 1).fill(false), hot = -1, held = false;
  const at = (angle: number) => { const w = PW * Math.cos(angle), n = cuts.filter(Boolean).length, gap = Math.min(0.34, 0.86 / Math.max(1, n)), total = PANELS * w + n * gap; let x = -total / 2; return panels.map((_, i) => { const c = x + w / 2; x += w + (cuts[i] ? gap : 0); return c; }); };
  const edge = (i: number, angle: number) => { const xs = at(angle); return (xs[i] + xs[i + 1]) / 2; };
  return {
    root, tint, size: new THREE.Vector3(4.6, PH + 0.1, 0.7), yaw: -0.16,
    step(dt, f) {
      fold.to = held ? 0.95 : 0.5 + f.near * 0.08 + (f.calm ? 0 : f.scroll * 0.16 + Math.sin(f.time * 0.7) * 0.012); yaw.to = clamp(f.px * 0.02, -0.07, 0.07) * f.near - f.scroll * 0.14;
      if (hot >= 0) sx.to = edge(hot, 0.5); show.to = hot >= 0 ? 1 : 0; [fold, sx, show, yaw].forEach((s) => s.step(dt));
      const xs = at(clamp(fold.x, 0.05, 1.3)); let piece = 0;
      panels.forEach((p, i) => { p.x.to = xs[i]; p.y.to = 0; p.r.to = 0; p.x.step(dt); p.y.step(dt); p.r.step(dt); const a = (i % 2 ? -1 : 1) * fold.x; p.g.position.set(p.x.x, PH / 2 + Math.max(0, p.y.x), 0); p.g.rotation.set(-0.05, a + p.r.x, p.x.v * -0.015); if (cuts[i]) piece++; }); void piece;
      stick.visible = show.x > 0.02; stick.position.set(sx.x, PH / 2 + (1 - show.x) * 1.4, 0.3); stick.scale.setScalar(clamp(show.x, 0.01, 1.1)); body.rotation.y = yaw.x;
    },
    settle() { all.forEach((s) => s.set(s.to)); }, busy: () => all.some((s) => s.busy),
    press() { held = true; fold.v += 3; }, drag() {}, release() { held = false; },
    cut(next) { next.forEach((c, i) => { if (c !== cuts[i]) { const s = c ? 1 : -1; panels[i].x.v -= s * 2.4; panels[i + 1].x.v += s * 2.4; panels[i].y.v += 1.3; panels[i + 1].y.v += 1.3; panels[i].r.v -= s * 3; panels[i + 1].r.v += s * 3; } }); cuts = [...next]; },
    hint(i) { if (i >= 0 && hot < 0) sx.set(edge(i, 0.5)); hot = i; },
    foldAt(i, out) { return out.set(edge(i, 0.5), PH / 2, 0); },
  };
}

/* ---------- PDF to JPG: the page turns over and is a framed picture ---------- */

export function makePrint(front: THREE.Texture, back: THREE.Texture, onTurn: (on: boolean) => void): Prop & { flip(): void } {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const W = 1.5, H = 2.12, card = new THREE.Group(); body.add(card);
  const g = cushion(dog(W, H, 0.3, 0.1), 0.09, 0.035, 0, 2, 4); faceUV(g, W, H); card.add(mesh(g, clay({ map: front, tint, rough: 0.75, emit: 0.05 })));
  const bend = mesh(join([flap(W, H, 0.3, 0.05, "#f0d5b0")]), clay({ painted: true, tint, rough: 0.7 })); card.add(bend);
  const pic = new THREE.Group(); pic.rotation.y = Math.PI; pic.position.z = -0.1; card.add(pic);
  const frame = mesh(paint(rim(roundedRect(W + 0.12, H + 0.12, 0.15, 8, 0.6), 0.2, 0.26, 0.085, 6), INK.coral), clay({ painted: true, tint, rough: 0.5 })); pic.add(frame);
  const p = cushion(roundedRect(W, H, 0.08, 5, 0.8), 0.08, 0.02, 0, 1, 2); faceUV(p, W, H); pic.add(mesh(p, clay({ map: back, tint, rough: 0.3, emit: 0.06 })));
  const turn = new Spring(0, 46, 7.6), hop = new Spring(0, 130, 11), yaw = new Spring(0, 80, 11), tilt = new Spring(0, 80, 11), sq = new Spring(1, 240, 12), grown = new Spring(0, 190, 12), all = [turn, hop, yaw, tilt, sq, grown];
  let on = false, moved = 0, by = 0;
  const flip = () => { on = !on; hop.v += 5.2; sq.v -= 1.2; onTurn(on); };
  return {
    root, tint, size: new THREE.Vector3(W + 0.2, H + 0.1, 0.4), yaw: -0.36,
    step(dt, f) {
      turn.to = (on ? Math.PI : 0) + by; yaw.to = clamp(f.px * 0.16, -0.24, 0.24) * f.near - f.scroll * 0.3; tilt.to = clamp(-f.py * 0.08, -0.12, 0.12) * f.near - 0.03; grown.to = Math.cos(turn.x) < 0 ? 1 : 0; all.forEach((s) => s.step(dt));
      if (hop.x < 0) { if (hop.v < -0.8) sq.v -= 1.1; hop.x = 0; hop.v = Math.max(0, -hop.v * 0.2); }
      body.position.y = H / 2 + 0.06 + Math.max(0, hop.x); body.scale.set(1 + (1 - sq.x) * 0.3, sq.x, 1); body.rotation.set(tilt.x, yaw.x, 0); card.rotation.y = turn.x; // Only once it shows its other side does the frame spring out round it.
      frame.visible = grown.x > 0.03; frame.scale.set(newMix(0.78, 1, grown.x), newMix(0.84, 1, grown.x), clamp(grown.x, 0.05, 1.3)); card.rotation.z = clamp(turn.v * 0.018, -0.14, 0.14);
    },
    settle() { all.forEach((s) => s.set(s.to)); hop.set(0); }, busy: () => all.some((s) => s.busy),
    press() { moved = 0; by = 0; sq.v -= 0.9; }, drag(_x, _y, dx) { moved += Math.abs(dx); by = clamp(by + dx * 1.1, -2.4, 2.4); }, release() { if (moved < 0.1 || Math.abs(by) > 1.1) flip(); by = 0; }, flip,
  };
}

/* ---------- OCR: a scan in a dark room, and a lamp that turns what it passes into words ---------- */


export function makeScan(plan: ScanPlan, onSlide: (at: number) => void): Prop & { to(at: number, soft?: boolean): void; now(): number } {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body);
  const M = plan.metre, W = plan.w / M, H = plan.h / M, K = 2, [n, x] = board(plan.w * K, plan.h * K);
  x.fillStyle = "#e9dcc2"; x.fillRect(0, 0, n.width, n.height); x.save(); x.translate(n.width / 2, n.height / 2); x.rotate(-0.012); x.translate(-n.width / 2, -n.height / 2); x.scale(K, K);
  x.fillStyle = "#3f2f1c"; x.font = `400 ${plan.size}px ${font(".ld")}`; x.textBaseline = "alphabetic"; plan.lines.forEach((l, i) => x.fillText(l, plan.left, plan.first + i * plan.step)); x.restore();
  let small = n; for (const k of [2, 4, 7]) { const [c, y] = board(n.width / k, n.height / k); y.imageSmoothingQuality = "high"; y.drawImage(small, 0, 0, c.width, c.height); small = c; }
  const [blurred, z] = board(n.width, n.height); z.imageSmoothingQuality = "high"; z.drawImage(small, 0, 0, n.width, n.height); z.globalAlpha = 0.4; z.drawImage(small, 7, 4, n.width, n.height); z.globalAlpha = 1;
  let seed = 5; const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647; for (let i = 0; i < 420; i++) { z.fillStyle = rnd() > 0.5 ? `rgba(80,56,28,${rnd() * 0.3})` : `rgba(255,250,238,${rnd() * 0.5})`; const r = 1 + rnd() * rnd() * 4; z.fillRect(rnd() * n.width, rnd() * n.height, r * 1.6, r); }
  const map = skinOf(blurred), bar = { value: 0 }, sheet = clay({ map, tint, rough: 0.76 }), base = sheet.onBeforeCompile;
  // Dim until the lamp has been there; then plain bright paper, and the page itself lays its real words on top.
  sheet.onBeforeCompile = (s, r) => { base.call(sheet, s, r); s.uniforms.uBar = bar; s.fragmentShader = s.fragmentShader.replace("#include <common>", "#include <common>\nuniform float uBar;").replace("#include <color_fragment>", "#include <color_fragment>\nfloat past = 1.0 - smoothstep(-0.002, 0.002, vMapUv.x - uBar); diffuseColor.rgb = mix(diffuseColor.rgb * vec3(0.17, 0.15, 0.13), vec3(1.0, 0.957, 0.88), past);").replace("#include <opaque_fragment>", "float d = vMapUv.x - uBar; outgoingLight += texture2D(map, vMapUv).rgb * vec3(1.0, 0.74, 0.36) * (exp(-pow(max(0.0, d) / 0.05, 1.4)) * 0.85 + exp(-pow(d / 0.17, 2.0)) * 0.2) * (1.0 - past);\n#include <opaque_fragment>"); };
  sheet.customProgramCacheKey = () => "pg-scan-card";
  const g = cushion(roundedRect(W, H, 0.12, 6, 0.6), 0.1, 0.04, 0, 2, 4); faceUV(g, W, H); body.add(mesh(g, sheet));
  const lamp = new THREE.Group(), LH = H + 0.2, painted = clay({ painted: true, tint, rough: 0.5 }); body.add(lamp);
  const cap = (y: number, h: number) => paint(cushion(roundedRect(0.36, h, h / 2 - 0.005, 6, 1), 0.34, 0.1, 0, 1, 5).translate(0, y, 0), INK.sun);
  lamp.add(mesh(join([paint(cushion(roundedRect(0.2, LH, 0.09, 6, 0.8), 0.24, 0.08, 0, 1, 5), INK.coral), cap(LH / 2, 0.22), cap(-LH / 2, 0.3)]), painted));
  lamp.add(new THREE.Mesh(new THREE.CapsuleGeometry(0.05, LH - 0.34, 4, 10).translate(0.11, 0, -0.03), new THREE.MeshBasicMaterial({ color: "#fff3cf", toneMapped: false })));
  const x0 = new Spring(0, 170, 21), lean = new Spring(0, 120, 9), yaw = new Spring(0, 60, 11), all = [x0, lean, yaw]; let grabbed = false, last = -1;
  return {
    root, tint, size: new THREE.Vector3(W, H, 0.5), yaw: 0,
    step(dt, f) {
      lean.to = clamp(-x0.v * 0.16, -0.28, 0.28); yaw.to = 0; all.forEach((s) => s.step(dt));
      const u = clamp(x0.x, -0.02, 1.02); bar.value = u; body.position.y = H / 2; body.rotation.set(-f.pitch, yaw.x, 0);
      lamp.position.set((u - 0.5) * W - 0.07, 0, 0.24 + (grabbed ? 0.05 : 0)); lamp.rotation.set(0, 0, lean.x * 0.5); lamp.scale.setScalar(grabbed ? 1.03 : 1);
      const q = clamp(u); if (Math.abs(q - last) > 0.0004) { last = q; onSlide(q); }
    },
    settle() { all.forEach((s) => s.set(s.to)); }, busy: () => all.some((s) => s.busy),
    press() { grabbed = true; }, drag() {}, release() { grabbed = false; },
    to(v, soft) { x0.k = soft ? 26 : 170; x0.c = soft ? 9.5 : 21; x0.to = clamp(v); }, now: () => x0.x,
    skin: { on: body, w: plan.w, h: plan.h, metre: plan.metre },
  };
}
