import type { Point } from "./matrix";
import { ellipsePath, type Cmd } from "./shapes";

/**
 * What a pen leaves on paper: thick where the hand was slow or came down, thin where it flew, and pointed where it
 * was lifted. The speed comes from the points themselves: the farther apart, the faster the hand.
 */

/** The nib is cut at an angle, so a stroke's width also follows its direction. */
const CUT = -0.7;

type Spot = Point & { half: number };

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/** A tremble of the hand, taken out. The ends stay where they are. */
function calm(points: Point[]): Point[] {
  return points.map((p, i) => {
    if (i === 0 || i === points.length - 1) return p;
    const a = points[i - 1];
    const b = points[i + 1];
    return { x: (a.x + 2 * p.x + b.x) / 4, y: (a.y + 2 * p.y + b.y) / 4 };
  });
}

/** The way of the pen in even steps, with half its width at every one. */
function written(points: readonly number[], w: number, h: number, width: number): Spot[] {
  let line: Point[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) line.push({ x: points[i] * w, y: points[i + 1] * h });
  line = calm(calm(line));
  const count = line.length;
  const gaps = line.map((p, i) => (i === 0 ? 0 : Math.hypot(p.x - line[i - 1].x, p.y - line[i - 1].y)));
  const length = gaps.reduce((sum, gap) => sum + gap, 0);
  if (length < width * 0.6) return [];
  gaps[0] = gaps[1];
  // The hand speeds up and slows down gently.
  for (let i = 1; i < count; i += 1) gaps[i] = mix(gaps[i - 1], gaps[i], 0.3);
  for (let i = count - 2; i >= 0; i -= 1) gaps[i] = mix(gaps[i + 1], gaps[i], 0.3);
  const usual = length / Math.max(1, count - 1);

  const step = Math.max(width * 0.7, length / 900);
  const spots: (Point & { fast: number; at: number })[] = [];
  let gone = 0;
  for (let i = 0; i < count - 1; i += 1) {
    const [a, b, c, d] = [line[Math.max(0, i - 1)], line[i], line[i + 1], line[Math.min(count - 1, i + 2)]];
    const long = Math.hypot(c.x - b.x, c.y - b.y);
    const parts = Math.max(1, Math.round(long / step));
    for (let part = 0; part < parts; part += 1) {
      const t = part / parts;
      const last = spots[spots.length - 1];
      const curve = (k: "x" | "y") =>
        0.5 *
        (2 * b[k] + (c[k] - a[k]) * t + (2 * a[k] - 5 * b[k] + 4 * c[k] - d[k]) * t * t + (3 * b[k] - a[k] - 3 * c[k] + d[k]) * t * t * t);
      const x = curve("x");
      const y = curve("y");
      if (last && Math.hypot(x - last.x, y - last.y) < step * 0.5) continue;
      spots.push({ x, y, fast: mix(gaps[i], gaps[i + 1], t) / usual, at: gone + long * t });
    }
    gone += long;
  }
  const end = line[count - 1];
  spots.push({ x: end.x, y: end.y, fast: gaps[count - 1] / usual, at: length });

  const come = Math.min(width * 3, length / 4);
  const go = Math.min(width * 7, length / 3);
  return spots.map((spot, i) => {
    const a = spots[Math.max(0, i - 1)];
    const b = spots[Math.min(spots.length - 1, i + 1)];
    const way = Math.atan2(b.y - a.y, b.x - a.x);
    const speed = Math.max(0.55, Math.min(1.3, 1.34 - 0.36 * spot.fast));
    const turn = 0.84 + 0.32 * Math.abs(Math.sin(way - CUT));
    const start = mix(0.5, 1, Math.min(1, spot.at / come));
    const finish = mix(0.24, 1, Math.min(1, (length - spot.at) / go) ** 0.7);
    return { x: spot.x, y: spot.y, half: (width / 2) * speed * turn * Math.min(start, finish) };
  });
}

/** One stroke of the pen as an outline to fill. Points are x,y pairs, 0 to 1 of the box. */
export function nibPath(points: readonly number[], w: number, h: number, width: number): Cmd[] {
  const spots = written(points, w, h, width);
  if (spots.length < 2) {
    const r = width * 0.56;
    return ellipsePath(points[0] * w - r, points[1] * h - r, r * 2, r * 2);
  }
  const left: Point[] = [];
  const right: Point[] = [];
  const bends: Cmd[] = [];
  const way = spots.map((_, i) => {
    const a = spots[Math.max(0, i - 1)];
    const b = spots[Math.min(spots.length - 1, i + 1)];
    const long = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / long, y: (b.y - a.y) / long };
  });
  spots.forEach(({ x, y, half }, i) => {
    const t = way[i];
    left.push({ x: x + t.y * half, y: y - t.x * half });
    right.push({ x: x - t.y * half, y: y + t.x * half });
    // In a tight bend the outline folds over itself: a drop of ink fills it.
    const next = way[i + 1];
    if (next && t.x * next.x + t.y * next.y < 0.72) bends.push(...ellipsePath(x - half, y - half, half * 2, half * 2));
  });
  const first = spots[0];
  const last = spots[spots.length - 1];
  const tip = { x: last.x + way[spots.length - 1].x * last.half, y: last.y + way[spots.length - 1].y * last.half };
  const tail = { x: first.x - way[0].x * first.half, y: first.y - way[0].y * first.half };
  const ring = [...left, tip, ...right.reverse(), tail];
  const half = (a: Point, b: Point) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
  let from = half(ring[ring.length - 1], ring[0]);
  const path: Cmd[] = [["M", from.x, from.y]];
  ring.forEach((q, i) => {
    const to = half(q, ring[(i + 1) % ring.length]);
    path.push([
      "C",
      from.x + (2 / 3) * (q.x - from.x),
      from.y + (2 / 3) * (q.y - from.y),
      to.x + (2 / 3) * (q.x - to.x),
      to.y + (2 / 3) * (q.y - to.y),
      to.x,
      to.y,
    ]);
    from = to;
  });
  path.push(["Z"]);
  return [...path, ...bends];
}
