/** Small clay things that stand in a line of text like letters, and stand beside the coins when a job is picked. About one metre tall, feet on y = 0. */
import * as THREE from "three";
import { INK, ball, clamp, clay, cushion, join, newTint, paint, polar, rim, roundedPoly, roundedRect, slab, Spring, type Tint } from "@/components/clay/kit";

export type MiniKind = "pages" | "picture" | "bars" | "coin" | "screen";
export interface Look {
  /** Cursor in metres from the middle of the thing, and 0 to 1 for how close it is. */
  px: number; py: number; near: number;
  /** -1 to 1: how hard the page is being scrolled. */
  rush: number;
}
export interface Mini {
  root: THREE.Group; tint: Tint; w: number; h: number;
  step(dt: number, look: Look): void;
  settle(): void;
  busy(): boolean;
  /** A push from the side (negative is from the right), or a press from above. */
  shove(force: number): void;
  poke(force?: number): void;
}

export const mesh = (g: THREE.BufferGeometry, m: THREE.Material) => { const o = new THREE.Mesh(g, m); o.castShadow = o.receiveShadow = true; return o; };
const family = () => getComputedStyle(document.querySelector(".ld-h2") ?? document.body).fontFamily;

/** What every one of them does: turn to the cursor, sway on its feet, give when pressed. The rest is up to the thing itself. */
function make(w: number, h: number, yaw: number, build: (body: THREE.Group, tint: Tint) => { springs: Spring[]; step(look: Look, sway: Spring): void; poke(force: number): void }): Mini {
  const root = new THREE.Group(), body = new THREE.Group(), tint = newTint(); root.add(body);
  const turn = new Spring(yaw, 90, 9), nod = new Spring(0, 110, 10), sway = new Spring(0, 130, 5.5), tall = new Spring(1, 260, 9.5);
  const own = build(body, tint), all = [turn, nod, sway, tall, ...own.springs];
  return {
    root, tint, w, h,
    step(dt, look) {
      turn.to = yaw * (1 - look.near * 0.6) + clamp(look.px * 0.42, -0.72, 0.72) * look.near;
      nod.to = clamp(-look.py * 0.16, -0.2, 0.2) * look.near;
      sway.to = clamp(look.px * -0.03, -0.06, 0.06) * look.near + look.rush * 0.1; tall.to = 1 + look.near * 0.05;
      own.step(look, sway); all.forEach((s) => s.step(dt));
      const y = clamp(tall.x, 0.5, 1.5), side = 1 / Math.sqrt(y);
      body.scale.set(side, y, side); body.rotation.set(nod.x, turn.x, sway.x);
    },
    settle() { all.forEach((s) => s.set(s.to)); },
    busy: () => all.some((s) => s.busy),
    shove(force) { sway.v += force * 1.5; turn.v -= force * 2.4; own.poke(Math.abs(force) * 0.4); },
    poke(force = 1) { tall.v -= 6 * force; sway.v += (Math.random() - 0.5) * 2.4 * force; own.poke(force); },
  };
}

/* ---------- PDF: three sheets, the front one with its name on it ---------- */

function pages(): Mini {
  return make(0.98, 1.06, -0.3, (body, tint) => {
    const painted = clay({ painted: true, tint, rough: 0.7 }), W = 0.8, H = 1.04, cut = 0.22;
    const outline = roundedPoly([[-W / 2, 0, 0.09], [W / 2, 0, 0.09], [W / 2, H - cut, 0.04], [W / 2 - cut, H, 0.04], [-W / 2, H, 0.09]], 6, 0.3);
    const sheet = (color: string) => paint(cushion(outline, 0.11, 0.045, 0, 2, 5), color);
    const flap = roundedPoly([[W / 2 - cut + 0.01, H - cut + 0.01, 0.045], [W / 2 - 0.02, H - cut + 0.01, 0.02], [W / 2 - cut + 0.01, H - 0.02, 0.02]], 4, 0.3);
    const pill = (y: number, w: number, color: string) => paint(cushion(roundedRect(w, 0.07, 0.034, 4, 5), 0.05, 0.022, 0, 1, 3, false).translate(-W / 2 + 0.13 + w / 2, y, 0.055), color);
    const front = mesh(join([sheet(INK.paper), paint(cushion(flap, 0.07, 0.028, 0, 1, 3, false).translate(0, 0, 0.065), "#f3d3ab"), pill(0.84, 0.3, "#dcbf9a"), pill(0.27, 0.54, "#dcbf9a"), pill(0.15, 0.38, "#dcbf9a"),
      paint(cushion(roundedRect(0.98, 0.34, 0.1, 7, 0.5), 0.15, 0.06, 0, 1, 5).translate(-0.05, 0.545, 0.075), INK.coral)]), painted);
    // The letters are a picture on the coral tag.
    const c = document.createElement("canvas"); c.width = 384; c.height = 128; const g = c.getContext("2d")!; g.fillStyle = INK.paper; g.textAlign = "center"; g.textBaseline = "middle"; g.font = `600 112px ${family()}`; g.fillText("PDF", 192, 70);
    const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
    const ink = clay({ map, tint, rough: 0.7 }); ink.transparent = true; ink.depthWrite = false;
    const word = new THREE.Mesh(new THREE.PlaneGeometry(0.75, 0.25), ink); word.receiveShadow = true; word.position.set(-0.05, 0.545, 0.1515); front.add(word);
    const back = [mesh(sheet(INK.pine), painted), mesh(sheet(INK.sun), painted)]; body.add(...back, front);
    const fan = new Spring(0.24, 110, 8);
    return {
      springs: [fan],
      step(look) { fan.to = 0.22 + look.near * 0.2; front.rotation.z = -fan.x * 0.42; front.position.z = 0.12; back.forEach((b, i) => { b.rotation.z = fan.x * (i ? 0.35 : 1.1); b.position.set(-0.02 * i, 0, -0.13 * (2 - i) + 0.13); }); },
      poke(f) { fan.v += 5 * f; },
    };
  });
}

/* ---------- Picture: a deep frame with the sun going across it ---------- */

function picture(): Mini {
  return make(1.42, 1.04, -0.34, (body, tint) => {
    const painted = clay({ painted: true, tint, rough: 0.6, emit: 0.06 }), W = 1.36, H = 1.04, iw = W - 0.3, ih = H - 0.3;
    const box = new THREE.Group(); box.position.y = H / 2; body.add(box);
    box.add(mesh(join([
      paint(rim(roundedRect(W - 0.17, H - 0.17, 0.17, 8), 0.17, 0.3, 0.08, 6).translate(0, 0, 0.14), INK.cream),
      ...[INK.sun, INK.cream, INK.sun].map((c, i) => paint(rim(roundedRect(W - 0.2, H - 0.2, 0.18, 7, 5), i % 2 ? 0.12 : 0.17, 0.115, 0.055, 4).translate(0, 0, -0.06 - i * 0.105), c)),
      paint(cushion(roundedRect(W - 0.06, H - 0.06, 0.22, 8, 0.5), 0.13, 0.055, 0, 1, 4).translate(0, 0, -0.38), INK.cream),
      paint(cushion(roundedRect(iw + 0.05, ih + 0.05, 0.1, 6, 0.5), 0.05, 0.015, 0, 1, 2).translate(0, 0, -0.28), "#fbcdb4"),
    ]), painted));
    const sun = mesh(paint(ball(0.19, 28).scale(1, 1, 0.6), INK.sun), painted); box.add(sun);
    const hill = (pts: [number, number][], depth: number, color: string) => {
      const s = new THREE.Shape(); s.moveTo(-iw / 2, -ih / 2); s.lineTo(iw / 2, -ih / 2); s.lineTo(iw / 2, pts[pts.length - 1][1]);
      s.splineThru(pts.slice(0, -1).reverse().map(([x, y]) => new THREE.Vector2(x, y))); s.closePath(); return paint(slab(s, depth, 0.05, 20), color);
    };
    const far = mesh(hill([[-iw / 2, -0.02], [-0.3, 0.1], [0.06, -0.08], [0.32, 0.04], [iw / 2, 0.13]], 0.16, INK.moss), painted), near = mesh(hill([[-iw / 2, -0.16], [-0.26, -0.13], [0.1, -0.25], [0.34, -0.2], [iw / 2, -0.12]], 0.18, INK.pine), painted);
    far.position.z = -0.05; near.position.z = 0.12; box.add(far, near);
    const trunk = new THREE.CylinderGeometry(0.026, 0.036, 0.32, 12); trunk.deleteAttribute("uv");
    const tree = mesh(join([paint(trunk.translate(0, 0.16, 0), "#7c3a22"), paint(ball(0.155, 24).scale(1, 1.14, 1).translate(0, 0.42, 0), INK.moss)]), painted); tree.position.set(-0.56, 0, 0.42); body.add(tree);
    const dawn = new Spring(-0.12, 70, 8), rise = new Spring(0, 130, 7), bend = new Spring(0, 90, 5);
    return {
      springs: [dawn, rise, bend],
      step(look, sway) {
        dawn.to = -0.12 + clamp(look.px * 0.3, -0.28, 0.36) * look.near; bend.to = clamp(look.px * -0.16, -0.2, 0.2) * look.near - sway.v * 0.05;
        sun.position.set(dawn.x, 0.22 - Math.abs(dawn.x) * 0.16 + rise.x * 0.4, -0.17); far.position.y = rise.x * 0.6; near.position.y = -Math.abs(rise.x) * 0.3; tree.rotation.z = bend.x;
      },
      poke(f) { rise.v += 1.5 * f; bend.v += 3 * f; },
    };
  });
}

/* ---------- Sound: five bars that dip under the cursor one after the other ---------- */

function bars(): Mini {
  return make(1.42, 1.06, -0.26, (body, tint) => {
    const painted = clay({ painted: true, tint, rough: 0.5 }), gap = 0.236, wide = 0.206, tall = [0.52, 0.8, 0.64, 0.9, 0.58];
    body.add(mesh(join([paint(cushion(roundedRect(1.4, 0.21, 0.1, 8, 0.6), 0.5, 0.085, 0, 2, 5).translate(0, 0.105, 0), INK.cream), paint(cushion(roundedRect(1.22, 0.06, 0.028, 4, 0.6), 0.53, 0.025, 0, 1, 3).translate(0, 0.105, 0), INK.sun)]), painted));
    const row = tall.map((t, i) => {
      const m = mesh(paint(cushion(roundedRect(wide, t, wide / 2 - 0.002, 8, 0.3), 0.27, 0.09, 0, 1, 6).translate(0, t / 2, 0), ["#ef4a22", "#f77b3b", INK.sun, "#fbcf6c", "#f6a58e"][i]), painted);
      m.position.set((i - 2) * gap, 0.12, 0); body.add(m); return { m, s: new Spring(1, 210, 7) };
    });
    let last = -1;
    return {
      springs: row.map((r) => r.s),
      step(look) {
        const on = look.near > 0.62 && Math.abs(look.px) < 0.8 ? clamp(Math.round(look.px / gap) + 2, 0, 4) : -1;
        if (on !== last && on >= 0) row[on].s.v -= 4.5; last = on;
        row.forEach((r, i) => { const d = look.px - (i - 2) * gap; r.s.to = 1 - (look.near > 0.62 ? 0.2 * Math.exp((-d * d) / 0.05) : 0); r.s.v += ((row[i - 1]?.s.x ?? r.s.x) + (row[i + 1]?.s.x ?? r.s.x) - 2 * r.s.x) * 0.5; r.m.scale.y = clamp(r.s.x, 0.4, 1.4); });
      },
      poke(f) { row.forEach((r, i) => (r.s.v += (i % 2 ? 5 : -5) * f)); },
    };
  });
}

/* ---------- Coin: one credit ---------- */

export const COIN = { r: 0.5, t: 0.22 };
/** Lying flat, middle at the origin. The same mark on both sides. */
export function coinShape(face = "#fbc445", edge: string = INK.sun, mark: string = INK.coral) {
  const { r, t } = COIN, h = t / 2;
  const turned = (pts: [number, number][], color: string) => { const g = new THREE.LatheGeometry(pts.map(([x, y]) => new THREE.Vector2(x, y)), 44); g.deleteAttribute("uv"); return paint(g, color); };
  const lip: [number, number][] = [[r - 0.12, h - 0.035], [r - 0.105, h - 0.008], [r - 0.075, h], [r - 0.045, h - 0.006], [r - 0.014, h - 0.03], [r, h - 0.066]];
  const parts = [turned([...lip.map(([x, y]) => [x, -y] as [number, number]), ...[...lip].reverse()], edge)];
  for (const side of [1, -1]) {
    const disc = new THREE.CircleGeometry(r - 0.115, 44); disc.deleteAttribute("uv"); disc.rotateX((-Math.PI / 2) * side); disc.translate(0, (h - 0.035) * side, 0); parts.push(paint(disc, face));
    // The file with the turned corner and the button in it.
    const s = 0.165, file = new THREE.Shape(); file.moveTo(-s, -s); file.lineTo(s, -s); file.lineTo(s, s * 0.46); file.lineTo(s * 0.46, s); file.lineTo(-s, s); file.closePath();
    const hole = new THREE.Path(); hole.absarc(0, 0, s * 0.44, 0, Math.PI * 2, true); file.holes.push(hole);
    parts.push(paint(slab(file, 0.05, 0.014, 24).rotateX((-Math.PI / 2) * side).translate(0, (h - 0.03) * side, 0), mark));
  }
  return join(parts);
}

function coin(): Mini {
  return make(1.06, 1.04, -0.5, (body, tint) => {
    const g = coinShape().rotateX(Math.PI / 2).scale(1.04, 1.04, 1.25), m = mesh(g, clay({ painted: true, tint, rough: 0.46 })); m.position.y = 0.52; body.add(m);
    const spin = new Spring(0, 46, 6), hop = new Spring(0, 170, 9);
    return { springs: [spin, hop], step() { m.rotation.y = spin.x; m.position.y = 0.52 + Math.max(0, hop.x); }, poke(f) { if (f > 0.7) { spin.x -= Math.round(spin.x / Math.PI) * Math.PI; spin.to = Math.PI; hop.v += 2.6 * f; } } };
  });
}

/* ---------- Screen: somebody speaking, in the next language each time ---------- */

const SAYS = ["Hello", "Hola", "नमस्ते"];
function screen(): Mini {
  return make(1.5, 1.1, -0.28, (body, tint) => {
    const painted = clay({ painted: true, tint, rough: 0.55 }), W = 1.22, H = 0.86, iw = W - 0.26, ih = H - 0.26;
    const plate = new THREE.CylinderGeometry(0.3, 0.33, 0.08, 36); plate.deleteAttribute("uv");
    body.add(mesh(join([paint(plate.scale(1, 1, 0.7).translate(0, 0.04, 0), INK.coral), paint(cushion(roundedRect(0.22, 0.26, 0.06, 5, 0.4), 0.17, 0.05, 0, 1, 4).translate(0, 0.16, -0.02), INK.coral)]), painted));
    const head = new THREE.Group(); head.position.set(-0.06, 0.2 + H / 2, 0); body.add(head);
    head.add(mesh(join([
      paint(cushion(roundedRect(W - 0.04, H - 0.04, 0.2, 8, 0.5), 0.3, 0.1, 0, 2, 5).translate(0, 0, -0.07), INK.pine), paint(rim(roundedRect(W - 0.14, H - 0.14, 0.15, 8, 0.5), 0.14, 0.24, 0.06, 5).translate(0, 0, 0.08), INK.pine),
      paint(cushion(roundedRect(iw + 0.04, ih + 0.04, 0.09, 6, 0.5), 0.06, 0.02, 0, 1, 2).translate(0, 0, 0.08), INK.sun),
    ]), painted));
    const face = new THREE.Group(); face.position.set(-0.1, 0.0, 0.2); head.add(face);
    const sh = new THREE.Shape(), low = -ih / 2 - 0.02; sh.moveTo(-0.31, low); sh.lineTo(0.31, low); sh.bezierCurveTo(0.31, -0.17, 0.2, -0.15, 0.07, -0.14); sh.lineTo(-0.07, -0.14); sh.bezierCurveTo(-0.2, -0.15, -0.31, -0.17, -0.31, low);
    const chest = mesh(paint(slab(sh, 0.16, 0.05, 18).translate(-0.1, 0, 0.17), INK.coral), painted); head.add(chest);
    const skin = "#fbdcbc", hair = "#6b2413";
    face.add(mesh(join([paint(ball(0.185, 28).scale(0.97, 1.04, 0.9).translate(0, 0.04, 0), skin), paint(ball(0.195, 26).scale(1.02, 0.96, 0.9).translate(0, 0.085, -0.045), hair), paint(ball(0.1, 18).scale(1.15, 0.72, 0.8).translate(-0.075, 0.185, 0.075), hair), paint(ball(0.09, 18).scale(1.1, 0.74, 0.8).translate(0.065, 0.195, 0.07), hair)]), painted));
    const grin = new THREE.Shape(); grin.moveTo(-0.062, 0.012); grin.bezierCurveTo(-0.058, -0.078, 0.058, -0.078, 0.062, 0.012); grin.bezierCurveTo(0.03, 0, -0.03, 0, -0.062, 0.012);
    const eyes = mesh(join([-0.066, 0.066].map((x) => paint(ball(0.024, 12).scale(1, 1.3, 0.6).translate(x, 0.05, 0.158), "#3a1a12"))), painted), mouth = mesh(paint(slab(grin, 0.03, 0.009, 14), "#7a2513"), painted); mouth.position.set(0, -0.034, 0.156); mouth.rotation.x = 0.3; eyes.castShadow = mouth.castShadow = false; face.add(eyes, mouth);
    const bubble = new THREE.Group(); head.add(bubble); const bw = 0.43, bh = 0.225;
    const shape = polar((a) => Math.pow(Math.pow(Math.abs(Math.cos(a)) / bw, 3.2) + Math.pow(Math.abs(Math.sin(a)) / bh, 3.2), -1 / 3.2), 80);
    const horn = new THREE.LatheGeometry(Array.from({ length: 12 }, (_, i) => { const t = i / 11; return new THREE.Vector2(i === 11 ? 0 : 0.012 + 0.1 * Math.pow(1 - t, 1.6), t * 0.27); }), 20); horn.deleteAttribute("uv"); horn.scale(1, 1, 0.62).rotateZ(2.4).translate(-0.24, -0.12, 0);
    bubble.add(mesh(join([paint(cushion(shape, 0.17, 0.08, 0, 1, 6), INK.paper), paint(horn, INK.paper)]), painted));
    const c = document.createElement("canvas"); c.width = 384; c.height = 192; const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 4;
    const write = (word: string) => { const g = c.getContext("2d")!; g.clearRect(0, 0, 384, 192); g.fillStyle = "#c23a14"; g.textAlign = "center"; g.textBaseline = "middle"; let size = 118; do { g.font = `600 ${size}px ${family()}`; size -= 4; } while (g.measureText(word).width > 340); g.fillText(word, 192, 104); map.needsUpdate = true; };
    const ink = clay({ map, tint, rough: 0.7 }); ink.transparent = true; ink.depthWrite = false;
    const word = new THREE.Mesh(new THREE.PlaneGeometry(0.66, 0.33), ink); word.receiveShadow = true; word.position.z = 0.087; bubble.add(word); write(SAYS[0]);
    let index = 0, due = false;
    const pop = new Spring(1, 180, 8), float = new Spring(0, 90, 6), jaw = new Spring(0.85, 200, 9);
    return {
      springs: [pop, float, jaw],
      step(look, sway) {
        pop.to = due ? 0 : 1; if (due && pop.x < 0.12) { index = (index + 1) % SAYS.length; write(SAYS[index]); due = false; }
        float.to = clamp(look.px * 0.07, -0.08, 0.08) * look.near - sway.v * 0.03; jaw.to = 0.85 + look.near * 0.4;
        bubble.position.set(0.55 + float.x, 0.4 + Math.abs(float.x) * 0.4, 0.3); bubble.rotation.set(0.05, 0.12, -0.06 + float.x); bubble.scale.setScalar(Math.max(0.001, pop.x));
        face.rotation.set(clamp(-look.py * 0.3, -0.35, 0.35) * look.near, 0.18 + clamp(look.px * 0.5, -0.6, 0.6) * look.near, 0); mouth.scale.y = clamp(jaw.x, 0.3, 1.6);
      },
      poke(f) { jaw.v += 9 * f; if (f > 0.7) due = true; else pop.v += 2 * f; },
    };
  });
}

export const makeMini = (kind: MiniKind): Mini => ({ pages, picture, bars, coin, screen })[kind]();
