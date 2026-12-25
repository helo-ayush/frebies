/** The huge language name on the wall behind the ring. Two lines take turns: one leaves upwards as the next one arrives. */
import { canvasFont, COUNT, LANGUAGES, wrap } from "./languages";

const NS = "http://www.w3.org/2000/svg", WEIGHT = 300;
interface Ink { up: number; down: number; left: number; right: number }

export function makeWall(host: HTMLElement) {
  const pen = document.createElement("canvas").getContext("2d")!, inks = new Map<number, Ink>();
  const lines = [0, 1].map(() => {
    const box = document.createElement("div"), svg = document.createElementNS(NS, "svg"), word = document.createElementNS(NS, "text"), name = document.createElementNS(NS, "text");
    word.setAttribute("class", "vo-native"); name.setAttribute("class", "vo-label"); word.setAttribute("text-anchor", "middle");
    svg.append(word, name); box.append(svg); box.className = "vo-line"; host.append(box);
    return { box, word, name, is: -1 };
  });
  let W = 1, H = 1, last = NaN;
  /** The real extent of the letters, so that every script fills the same height and sits on the same middle. */
  const inkOf = (i: number) => {
    let k = inks.get(i);
    if (!k) { pen.font = canvasFont(LANGUAGES[i], WEIGHT, 100); pen.textAlign = "center"; const m = pen.measureText(LANGUAGES[i].native); k = { up: m.actualBoundingBoxAscent / 100, down: m.actualBoundingBoxDescent / 100, left: m.actualBoundingBoxLeft / 100, right: m.actualBoundingBoxRight / 100 }; inks.set(i, k); }
    return k;
  };
  const write = (line: (typeof lines)[number], i: number) => {
    const l = LANGUAGES[i], k = inkOf(i), wide = W > 700, side = wide ? 130 : 16;
    const size = Math.min((H * 0.74) / (k.up + k.down), (W - side * 2) / (k.left + k.right), H * 1.02), y = H / 2 + ((k.up - k.down) / 2) * size;
    line.word.textContent = l.native; line.word.setAttribute("lang", l.code); line.word.style.fontFamily = l.font; line.word.style.fontSize = `${size.toFixed(1)}px`;
    line.word.setAttribute("x", String(W / 2)); line.word.setAttribute("y", y.toFixed(1));
    // The English name stands at the foot of the word. On phones there is no room, and the button below says it.
    line.name.textContent = wide && l.native !== l.label ? l.label : "";
    const box = wide ? line.word.getBBox() : null, edge = Math.max(W / 2 + k.right * size, box ? box.x + box.width : 0);
    line.name.setAttribute("x", (edge + 16).toFixed(1)); line.name.setAttribute("y", y.toFixed(1));
    line.is = i;
  };
  const place = (at: number) => {
    last = at;
    lines.forEach((line, n) => {
      const near = 2 * Math.round((at - n) / 2) + n, d = near - at, far = Math.abs(d);
      // It rests while its bubble is in front, and rolls in the short stretch between two bubbles.
      const t = Math.min(1, Math.max(0, (far - 0.28) / 0.44)), roll = Math.sign(d) * t * t * (3 - 2 * t);
      const i = wrap(near); if (line.is !== i && far < 0.99) write(line, i);
      line.box.style.transform = `translate3d(0, ${(roll * 100).toFixed(2)}%, 0)`; line.box.style.opacity = Math.max(0, 1 - Math.abs(roll) * 1.35).toFixed(3); line.box.style.visibility = Math.abs(roll) > 0.74 ? "hidden" : "visible";
    });
  };
  const measure = () => { W = Math.max(1, host.clientWidth); H = Math.max(1, host.clientHeight); lines.forEach((l) => (l.is = -1)); place(Number.isNaN(last) ? 0 : last); };
  const seen = new ResizeObserver(measure); seen.observe(host); measure();
  let ahead: ReturnType<typeof setTimeout> | undefined;
  /** Looks up every script's font before it is needed, one at a time, so that no turn of the ring has to wait for one. */
  const warm = (i = 0) => { clearTimeout(ahead); if (i < COUNT) ahead = setTimeout(() => { inkOf(i); warm(i + 1); }, 12); };
  return { place, warm, free() { clearTimeout(ahead); seen.disconnect(); lines.forEach((l) => l.box.remove()); } };
}
export type Wall = ReturnType<typeof makeWall>;
