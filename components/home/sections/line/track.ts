/**
 * Where everything is at every point of the scroll. No three.js here, so the words can use it too.
 * q is how far the section has been scrolled: below 0 while it is still coming up the window, 0 when it sticks, 1 when it lets go.
 */

/** The four machines along the belt, the end of the belt, and the tray, in metres. */
export const STOPS = [0, 7.9, 15.8, 23.7] as const;
export const END = 27.3;
export const TRAY = 29.75;

/** The sample picture, and the square that gets cut out of it, in pixels. */
export const PICTURE = { w: 1800, h: 1200 };
export const CUT = { x: 435, y: 60, w: 1080, h: 1080 };

/** A smooth line through points that never overshoots them: flat stays flat, and there are no stops in between. */
export function curve(keys: [number, number][]) {
  const n = keys.length, d: number[] = [], m: number[] = [];
  for (let i = 0; i < n - 1; i++) d.push((keys[i + 1][1] - keys[i][1]) / (keys[i + 1][0] - keys[i][0]));
  m.push(0);
  for (let i = 1; i < n - 1; i++) m.push(d[i - 1] * d[i] <= 0 ? 0 : (2 * d[i - 1] * d[i]) / (d[i - 1] + d[i]));
  m.push(0);
  return (q: number) => {
    if (q <= keys[0][0]) return keys[0][1];
    if (q >= keys[n - 1][0]) return keys[n - 1][1];
    let i = 0; while (q > keys[i + 1][0]) i++;
    const h = keys[i + 1][0] - keys[i][0], t = (q - keys[i][0]) / h, a = t * t * (3 - 2 * t), b = t * (1 - t) * (1 - t) * h, c = -t * t * (1 - t) * h;
    return keys[i][1] * (1 - a) + keys[i + 1][1] * a + m[i] * b + m[i + 1] * c;
  };
}

const [P, C, R, B] = STOPS;

/** How far the picture has ridden. The belt under it moves by exactly as much. */
export const ride = curve([[-0.45, -17], [0, -8.4], [0.05, -5.8], [0.098, -4.05], [0.155, P], [0.262, P], [0.36, C], [0.452, C], [0.555, R], [0.672, R], [0.735, B - 3.3], [0.775, B - 0.9], [0.79, B], [0.862, B], [0.91, END - 0.35], [0.925, END + 0.35]]);
/** What the camera is beside. It runs ahead, so the next machine is awake before the picture gets there. */
export const look = curve([[-0.45, -12], [0, -8.4], [0.02, -8], [0.1, P], [0.262, P], [0.335, C], [0.452, C], [0.53, R], [0.668, R], [0.75, B], [0.868, B], [0.955, TRAY], [1.4, TRAY + 0.25]]);

/** 1 when a machine stands up, 0 when it sits on the belt asleep. */
export const awake = [
  curve([[0.076, 0], [0.112, 1], [0.27, 1], [0.32, 0]]),
  curve([[0.31, 0], [0.348, 1], [0.47, 1], [0.52, 0]]),
  curve([[0.503, 0], [0.542, 1], [0.69, 1], [0.73, 0]]),
  curve([[0.715, 0], [0.758, 1], [0.885, 1], [0.92, 0]]),
];
/** 1 when a machine is all the way down on the picture. */
export const down = [
  curve([[0.158, 0], [0.183, 1], [0.225, 1], [0.252, 0]]),
  curve([[0.383, 0], [0.4, 1], [0.415, 1], [0.442, 0]]),
  curve([[0.572, 0], [0.592, 1], [0.612, 1], [0.642, 0]]),
  curve([[0.8, 0], [0.822, 1], [0.838, 1], [0.858, 0]]),
];
/** The moments something really changes. */
export const HIT = [0.183, 0.4, 0.592, 0.822];
/** How much of the squashing is done. */
export const squash = curve([[0.183, 0], [0.224, 1]]);
/** The arm on the side of the converter, pulled just before it stamps. */
export const pull = curve([[0.36, 0], [0.382, 1], [0.41, 1], [0.44, 0]]);
/** The offcuts, from the blade to the floor. */
export const tumble = curve([[0.598, 0], [0.664, 1]]);
/** Off the end of the belt and into the tray. */
export const drop = curve([[0.905, 0], [0.955, 1]]);

/** Which words belong to this moment: 0 the opening, 1 to 4 the machines, 5 the end. */
export const TURNS = [0.04, 0.3, 0.49, 0.705, 0.93];
export const beatAt = (q: number) => TURNS.reduce((n, t) => n + (q >= t ? 1 : 0), 0);
/** While the camera glides on, the next machine passes under the words, so the small ones step aside. */
export const passing = (q: number) => { const x = look(q); return [...STOPS, TRAY].some((s, i) => s - x > 0.35 && s - x < (i === 4 ? 5.6 : 7.4)); };
/** How many of the four jobs are done by now. */
export const doneAt = (q: number) => HIT.reduce((n, t) => n + (q >= t ? 1 : 0), 0);
/** Where to scroll to see each machine just after it has done its job. */
export const SEE = [0.252, 0.446, 0.667, 0.862];
