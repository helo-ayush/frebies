/** One small clay object for every tool in the list. Those that already live on this page are borrowed; the rest are made here. */
import * as THREE from "three";
import { INK, ball, clamp, clay, cushion, join, mixNum, newTint, paint, polar, rim, roundedPoly, roundedRect, Spring } from "@/components/clay/kit";
import { makeFilm, makePages, makePicture, makeSound, type Thing } from "../../objects/things";
import { FRESH, LEAVES, makeBinder, makeBlock, makeCrop, makeDie, makeSharp, type Feel, type Toy } from "../../objects/toys";
import { lettering, solid } from "./room";

const none = () => {};
const asToy = (t: Thing, yaw: number): Toy => ({ root: t.root, tint: t.tint, size: t.size, yaw, step: (dt, f) => t.step(dt, { ...f, focus: 1, scroll: 0 }), settle: t.settle, busy: t.busy, press: t.press, drag: none, release: t.release, act: t.act });

type Move = (dt: number, f: Feel) => void;
/** A piece of clay that leans to the cursor, plus whatever its own parts do. */
function piece(size: [number, number, number], yaw: number, springs: Spring[], make: (body: THREE.Group, painted: THREE.MeshStandardMaterial, tint: Toy["tint"]) => Move): Toy {
  const tint = newTint(), root = new THREE.Group(), body = new THREE.Group(); root.add(body); body.position.y = size[1] / 2;
  const turn = new Spring(0, 80, 10), tilt = new Spring(0, 80, 10), all = [turn, tilt, ...springs];
  const move = make(body, clay({ painted: true, tint, rough: 0.62 }), tint);
  return {
    root, tint, yaw, size: new THREE.Vector3(...size),
    step(dt, f) { turn.to = clamp(f.px * 0.09, -0.26, 0.26); tilt.to = clamp(-f.py * 0.08, -0.16, 0.16); move(dt, f); all.forEach((s) => s.step(dt)); body.rotation.set(tilt.x, turn.x, 0); },
    settle() { all.forEach((s) => s.set(s.to)); }, busy: () => all.some((s) => s.busy), press: none, drag: none, release: none, act: () => false,
  };
}

const LINE = "#dcbf9a";
const bar = (x: number, y: number, w: number, h: number, c: string, z = 0) => paint(cushion(roundedRect(w, h, Math.min(w, h) / 2 - 0.001, 5, 5), 0.07, 0.03, 0, 1, 3, false).translate(x + w / 2, y, z), c);
/** The page every document object starts from. */
function page(w = 1.62, h = 2.1, color: string = INK.paper, corner: string = INK.coral, depth = 0.2) {
  const cut = w * 0.22;
  return [
    paint(cushion(roundedPoly([[-w / 2, -h / 2, 0.13], [w / 2, -h / 2, 0.13], [w / 2, h / 2 - cut, 0.06], [w / 2 - cut, h / 2, 0.06], [-w / 2, h / 2, 0.13]], 6, 0.6), depth, 0.07, 0, 3, 5), color),
    paint(cushion(roundedPoly([[w / 2 - cut + 0.015, h / 2 - cut + 0.015, 0.06], [w / 2 - 0.02, h / 2 - cut + 0.015, 0.03], [w / 2 - cut + 0.015, h / 2 - 0.02, 0.03]], 4, 0.3), 0.08, 0.035, 0, 2, 3).translate(0, 0, depth / 2 + 0.01), corner),
  ];
}
const rod = (r1: number, r2: number, len: number, y: number, c: string) => { const g = new THREE.CylinderGeometry(r1, r2, len, 24, 1); g.deleteAttribute("uv"); return paint(g.translate(0, y, 0), c); };
const bubble = (bw: number, bh: number) => polar((a) => Math.pow(Math.pow(Math.abs(Math.cos(a)) / bw, 3.4) + Math.pow(Math.abs(Math.sin(a)) / bh, 3.4), -1 / 3.4), 90);
/** The tail of a speech bubble. */
const horn = (x: number, y: number, turn: number) => { const g = new THREE.LatheGeometry(Array.from({ length: 15 }, (_, i) => { const t = i / 14; return new THREE.Vector2(i === 14 ? 0 : 0.03 + 0.22 * Math.pow(1 - t, 1.7), t * 0.6); }), 26); g.deleteAttribute("uv"); return paint(g.scale(1, 1, 0.62).rotateZ(turn).translate(x, y, 0), INK.paper); };

/** Edit PDF: the pencil goes where the cursor goes, and the line it draws is as long as you make it. */
function pencil(): Toy {
  const x = new Spring(0.1, 110, 13), y = new Spring(-0.1, 110, 13), lean = new Spring(0, 90, 8);
  return piece([2.3, 2.3, 0.8], -0.34, [x, y, lean], (body, painted) => {
    body.add(solid(join([...page(), bar(-0.56, 0.66, 0.6, 0.16, INK.coral, 0.1), bar(-0.56, 0.34, 1.12, 0.085, LINE, 0.1), bar(-0.56, -0.42, 1.12, 0.085, LINE, 0.1), bar(-0.56, -0.62, 0.76, 0.085, LINE, 0.1)]), painted));
    const drawn = solid(paint(cushion(roundedRect(1, 0.12, 0.059, 6, 5), 0.08, 0.034, 0, 1, 3, false).translate(0.5, 0, 0), INK.pine), painted); body.add(drawn);
    const p = solid(join([rod(0.13, 0.13, 1.15, 0.92, INK.sun), rod(0.13, 0.025, 0.32, 0.185, "#f3d2a8"), rod(0.045, 0.012, 0.09, 0.035, "#3a1a12"), rod(0.136, 0.136, 0.13, 1.5, INK.cream), rod(0.125, 0.135, 0.2, 1.66, INK.coral), paint(ball(0.125, 20).scale(1, 0.5, 1).translate(0, 1.76, 0), INK.coral)]), painted); body.add(p);
    return (_dt, f) => {
      x.to = clamp(f.px, -0.42, 0.62); y.to = -0.03; lean.to = clamp(-x.v * 0.09, -0.4, 0.4);
      p.position.set(x.x, y.x + 0.03, 0.2); p.rotation.set(0.5, 0, -0.62 + lean.x);
      drawn.position.set(-0.56, y.x, 0.11); drawn.scale.x = Math.max(0.13, x.x + 0.6);
    };
  });
}

/** Split PDF: one pile becomes two. */
function piles(): Toy {
  const open = new Spring(0, 90, 8.5);
  return piece([2.5, 1.7, 0.5], -0.26, [open], (body, painted) => {
    const pages = [INK.paper, INK.coral, INK.paper, INK.pine].map((c, i) => {
      const light = c === INK.paper, m = solid(join([...page(1.2, 1.62, c, light ? INK.coral : INK.cream, 0.13), ...[0.42, 0.2, 0.02, -0.16].map((y, k) => bar(-0.4, y, k ? 0.8 : 0.44, k ? 0.07 : 0.12, k ? (light ? LINE : INK.cream) : light ? INK.coral : INK.cream, 0.065))]), painted);
      body.add(m); return m;
    });
    return (_dt, f) => {
      open.to = 0.35 + f.near * 0.65; const k = open.x;
      pages.forEach((m, i) => { const s = i < 2 ? -1 : 1, j = i % 2; m.position.set(s * (0.72 * k) + j * 0.1 * s, j * 0.05 * k, (i - 1.5) * 0.16); m.rotation.set(0, 0, -s * 0.13 * k - s * j * 0.05); });
    };
  });
}

/** PDF to JPG: the picture steps out of its page. */
function popper(): Toy {
  const out = new Spring(0, 80, 8), wob = new Spring(0, 50, 5);
  return piece([2.2, 2.1, 0.6], -0.4, [out, wob], (body, painted, tint) => {
    body.add(solid(join([...page(), bar(-0.56, 0.68, 0.6, 0.16, INK.coral, 0.1), bar(-0.56, 0.4, 1.12, 0.085, LINE, 0.1), bar(-0.56, 0.2, 0.8, 0.085, LINE, 0.1), paint(cushion(roundedRect(1.18, 0.74, 0.1, 6, 5), 0.03, 0.012, 0, 1, 2, false).translate(0, -0.45, 0.092), "#ecd3b2")]), painted));
    const lit = clay({ painted: true, tint, rough: 0.6, emit: 0.15 }), hill = roundedPoly([[-0.52, -0.31, 0.06], [0.52, -0.31, 0.06], [0.52, 0.02, 0.02], [0.16, 0.12, 0.2], [-0.2, -0.12, 0.2], [-0.52, -0.02, 0.02]], 5, 5);
    const card = solid(join([paint(rim(roundedRect(1.14, 0.72, 0.1, 6, 5), 0.11, 0.17, 0.05, 4), INK.cream), paint(cushion(roundedRect(1.12, 0.7, 0.08, 5, 5), 0.1, 0.03), INK.sun), paint(cushion(hill, 0.08, 0.03, 0, 2, 3).translate(0, 0, 0.06), INK.pine), paint(ball(0.12, 20).scale(1, 1, 0.5).translate(0.28, 0.19, 0.07), INK.paper)]), lit); body.add(card);
    return (_dt, f) => { out.to = 0.35 + f.near * 0.65; wob.to = f.calm ? 0 : Math.sin(f.time * 1.1) * 0.05; const k = out.x; card.position.set(0.52 * k, -0.45 + 0.12 * k + wob.x, 0.12 + 0.85 * k); card.rotation.set(0, 0.16 * k, -0.1 * k + wob.x * 0.5); card.scale.setScalar(1 + 0.22 * k); };
  });
}

/** OCR: a lens that reads whatever it is held over. */
function lens(): Toy {
  const x = new Spring(0.2, 100, 12), y = new Spring(-0.15, 100, 12);
  return piece([2.3, 2.2, 0.9], -0.3, [x, y], (body, painted, tint) => {
    body.add(solid(join([...page(), ...[0.68, 0.46, 0.24, 0.02, -0.2, -0.42, -0.64].map((v, k) => bar(-0.56, v, [0.6, 1.12, 1.12, 0.9, 1.12, 1.12, 0.7][k], 0.1, k ? LINE : INK.coral, 0.1))]), painted));
    const g = new THREE.Group(); body.add(g);
    const ring = { p: Array.from({ length: 44 }, (_, i) => new THREE.Vector2(Math.cos((i / 44) * 6.2832) * 0.52, Math.sin((i / 44) * 6.2832) * 0.52)), n: Array.from({ length: 44 }, (_, i) => new THREE.Vector2(Math.cos((i / 44) * 6.2832), Math.sin((i / 44) * 6.2832))) };
    g.add(solid(join([paint(rim(ring, 0.15, 0.2, 0.07, 5), INK.coral), rod(0.085, 0.1, 0.66, -0.95, INK.pine).rotateZ(0.7), paint(ball(0.1, 18).translate(0, -1.28, 0).rotateZ(0.7), INK.pine)]), painted));
    const glass = new THREE.Mesh(new THREE.CircleGeometry(0.47, 40), clay({ tint, rough: 0.4, emit: 0.2, map: lettering(256, 256, (c, f) => { c.fillStyle = "#fffdf8"; c.fillRect(0, 0, 256, 256); c.fillStyle = "#1f1409"; c.textAlign = "center"; c.textBaseline = "middle"; c.font = `400 132px ${f}`; c.fillText("Aa", 128, 138); }) })); glass.receiveShadow = true; g.add(glass);
    return (_dt, f) => { x.to = clamp(f.px * 0.6, -0.4, 0.5); y.to = clamp(f.py * 0.6, -0.35, 0.45); g.position.set(x.x, y.x, 0.42); g.rotation.set(-y.v * 0.03, x.v * 0.05, 0); };
  });
}

/** AI PDF Editor: a page you talk to. */
function asker(): Toy {
  const up = new Spring(0, 70, 7), dots = [0, 1, 2].map(() => new Spring(0, 150, 9));
  return piece([2.4, 2.1, 0.6], -0.34, [up, ...dots], (body, painted) => {
    const sheet = solid(join([...page(), bar(-0.56, 0.66, 0.6, 0.16, INK.coral, 0.1), ...[0.36, 0.16, -0.04, -0.24, -0.44, -0.64].map((v, k) => bar(-0.56, v, k === 5 ? 0.7 : 1.12, 0.085, LINE, 0.1))]), painted); sheet.position.x = -0.3; body.add(sheet);
    const g = new THREE.Group(); body.add(g); g.add(solid(join([paint(cushion(bubble(0.68, 0.4), 0.3, 0.14, 0, 1, 6), INK.cream), horn(-0.34, -0.2, 2.5)]), painted));
    const balls = dots.map((_, i) => { const m = solid(paint(ball(0.085, 18), i === 1 ? INK.sun : INK.coral), painted); g.add(m); return m; });
    return (_dt, f) => { up.to = f.near * 0.1 + (f.calm ? 0 : Math.sin(f.time) * 0.03); g.position.set(0.66, 0.5 + up.x, 0.48); balls.forEach((m, i) => { dots[i].to = f.calm ? 0 : Math.max(0, Math.sin(f.time * 4 - i * 0.8)) * 0.09; m.position.set((i - 1) * 0.27, dots[i].x, 0.17); }); };
  });
}

const RAMP = ["#ef4a22", "#f56a37", "#f88a3f", "#f8a531", "#f8b62d", "#fac95f", "#fddc9c", "#fbcdb8", "#f6a58e"];
/** Audio Trimmer: two clamps, and what is outside them sinks. */
function clamps(): Toy {
  const tall = [0.7, 1.25, 1.75, 1.1, 1.95, 1.45, 1.8, 1.0, 0.75], bars = tall.map((h) => new Spring(h, 120, 9)), a = new Spring(-0.9, 110, 12), b = new Spring(0.75, 110, 12);
  return piece([3.3, 2.1, 0.7], -0.3, [...bars, a, b], (body, painted) => {
    const sticks = RAMP.map((c, i) => { const m = solid(paint(cushion(roundedRect(0.27, 1, 0.134, 8, 5), 0.34, 0.12, 0, 1, 5), c), painted); m.position.x = (i - 4) * 0.35; body.add(m); return m; });
    const hold = (s: number) => solid(join([paint(cushion(roundedRect(0.15, 2.1, 0.07, 6, 5), 0.5, 0.07), INK.cream), ...[1, -1].map((v) => paint(cushion(roundedRect(0.4, 0.16, 0.075, 6, 5), 0.5, 0.07).translate(s * 0.13, v * 0.98, 0), INK.cream))]), painted);
    const l = hold(1), r = hold(-1); body.add(l, r);
    return (_dt, f) => {
      const at = clamp(f.px, -1, 1); a.to = -0.88 + at * 0.35; b.to = 0.88 + at * 0.35; l.position.x = a.x; r.position.x = b.x;
      bars.forEach((s, i) => { const x = (i - 4) * 0.35, on = x > a.x && x < b.x; s.to = on ? tall[i] * (1 + (f.calm ? 0 : Math.sin(f.time * 3 + i) * 0.04)) : 0.34; sticks[i].scale.y = Math.max(0.3, s.x); });
    };
  });
}

/** Text to Speech: words with a voice in them. */
function talker(): Toy {
  const bars = [0, 1, 2, 3, 4].map(() => new Spring(0.3, 190, 9)), up = new Spring(0, 60, 6);
  return piece([2.7, 2, 0.7], -0.3, [...bars, up], (body, painted) => {
    const g = new THREE.Group(); body.add(g); g.add(solid(join([paint(cushion(bubble(1.22, 0.76), 0.42, 0.19, 0, 1, 7), INK.paper), horn(-0.66, -0.5, 2.6)]), painted));
    const sticks = [INK.coral, "#f88a3f", INK.sun, "#f88a3f", INK.coral].map((c, i) => { const m = solid(paint(cushion(roundedRect(0.18, 1, 0.089, 7, 5), 0.16, 0.075), c), painted); m.position.set((i - 2) * 0.33, 0, 0.24); g.add(m); return m; });
    return (_dt, f) => { up.to = f.calm ? 0 : Math.sin(f.time) * 0.03; g.position.y = 0.12 + up.x; bars.forEach((s, i) => { s.to = [0.36, 0.66, 0.9, 0.6, 0.32][i] * (f.calm ? 1 : 0.72 + 0.4 * Math.sin(f.time * (3.4 + i * 0.35) + i * 1.9)) * (0.7 + f.near * 0.4); sticks[i].scale.y = Math.max(0.2, s.x); }); };
  });
}

/** Speech to Text: a microphone that turns to whoever speaks. */
function mic(): Toy {
  const lean = new Spring(0, 60, 5), nod = new Spring(0, 60, 5);
  return piece([1.7, 2.5, 1], -0.3, [lean, nod], (body, painted) => {
    const plate = new THREE.LatheGeometry([[0, 0], [0.56, 0], [0.63, 0.03], [0.65, 0.08], [0.62, 0.13], [0.5, 0.17], [0, 0.18]].map(([x, y]) => new THREE.Vector2(x, y)), 48); plate.deleteAttribute("uv");
    body.add(solid(join([paint(plate.translate(0, -1.25, 0), INK.coral), rod(0.06, 0.08, 0.5, -0.9, INK.coral)]), painted));
    const head = new THREE.Group(); head.position.y = -0.62; body.add(head);
    const ring = (y: number, r: number, t: number, c: string) => { const g = new THREE.TorusGeometry(r, t, 12, 44); g.deleteAttribute("uv"); return paint(g.rotateX(Math.PI / 2).translate(0, y, 0), c); };
    head.add(solid(join([rod(0.27, 0.17, 0.72, 0.3, INK.cream), ring(0.7, 0.33, 0.085, INK.coral), paint(ball(0.46, 36).scale(1, 1.06, 1).translate(0, 1.16, 0), INK.sun), ...[-0.22, 0, 0.22].map((d) => ring(1.16 + d, Math.sqrt(0.2116 - (d / 1.06) ** 2), 0.026, "#fbd27c")), paint(ball(0.06, 14).scale(1, 1, 0.5).translate(0, 0.36, 0.235), INK.coral)]), painted));
    return (_dt, f) => { lean.to = clamp(-f.px * 0.22, -0.4, 0.4) + (f.calm ? 0 : Math.sin(f.time * 1.3) * 0.03); nod.to = clamp(-f.py * 0.16, -0.25, 0.25) + 0.12; head.rotation.set(nod.x, 0, lean.x); };
  });
}

/** Audio Converter: the images die, with sounds on its faces. */
function soundDie(): Toy {
  const die = makeDie(none, { ...FRESH }), words = ["MP3", "WAV", "M4A", "OGG", "MP3", "WAV"]; let n = 0;
  die.root.traverse((o) => {
    const m = o instanceof THREE.Mesh ? (o.material as THREE.MeshBasicMaterial) : null; if (!m) return;
    if (!m.map) { m.color.set(INK.sun); return; }
    const c = m.map.image as HTMLCanvasElement, g = c.getContext("2d")!; g.clearRect(0, 0, 256, 256); g.fillStyle = "#2a1505"; g.fillText(words[n++ % 6], 128, 134); m.map.needsUpdate = true;
  });
  return die;
}

/** A piece of the painting with the given shape, for one of the small pictures. */
function part(picture: THREE.Texture, shape: number, i: number) {
  const t = picture.clone(), tall = [1, 0.8, 0.7][i], wide = Math.min(1, (tall * shape) / 1.5);
  t.repeat.set(wide, tall); t.offset.set((1 - wide) * [0.5, 0.2, 0.85][i], (1 - tall) * 0.4); t.needsUpdate = true; return t;
}

/** Which object stands for which tool. */
export function makeBit(path: string, picture: THREE.Texture): Toy {
  switch (path) {
    case "/image/convert": return makeDie(none, { ...FRESH });
    case "/image/compress": { const t = makeBlock(picture, none, { ...FRESH }), step = t.step; t.step = (dt, f) => { t.thick(mixNum(0.9, 0.3, f.near)); step.call(t, dt, f); }; return t; }
    case "/image/resize": return makeCrop(picture, { w: 900, h: 600 }, none, { ...FRESH });
    case "/image/to-pdf": return makeBinder(LEAVES.map(([w, h], i) => part(picture, w / h, i)), none, { ...FRESH })
    case "/image/upscaler": return makeSharp(picture, { ...FRESH });
    case "/image/remove-background": { const t = asToy(makePicture(), -0.46); t.size = t.size.clone().setX(t.size.x + 0.9); return t; } // the tree stands outside its frame
    case "/document/edit-pdf": return pencil();
    case "/document/merge-pdf": return asToy(makePages(), -0.3);
    case "/document/split-pdf": return piles();
    case "/document/pdf-to-jpg": return popper();
    case "/document/ocr": return lens();
    case "/document/ai-editor": return asker();
    case "/audio/convert": return soundDie();
    case "/audio/trim": return clamps();
    case "/audio/text-to-speech": return talker();
    case "/audio/speech-to-text": return mic();
    case "/audio/vocal-remover": return asToy(makeSound(none), -0.3);
    default: return asToy(makeFilm(none), -0.34);
  }
}
