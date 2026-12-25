/**
 * The waveform: chunky bars with round ends on a canvas. Each bar is a small weight on a spring. It swells and leans
 * towards the cursor, bounces with the sound around the playhead, and sinks when it is cut away or turned down.
 * Bars are stretched from a few small pictures made for the exact pixel size, so they are sharp at any zoom, and
 * nothing is drawn while nothing moves.
 */

export type Head = {
  /** Where the sound is, 0 to 1 across the width. */
  at: number;
  playing: boolean;
  /** How loud it is there, 0 to 1. */
  level: number;
};

/** The part of the sound that stays, and its fades, as shares of the width. */
export type Keep = { from: number; to: number; fadeIn: number; fadeOut: number };

export type BarSize = "big" | "track" | "small";

type Look = {
  bar: number;
  gap: number;
  /** Shaded like clay with a soft shadow, or flat. */
  clay: boolean;
  /** Room round the bars for shadows and bounces. */
  pad: number;
  /** How much of the height the loudest bar takes at rest. */
  fill: number;
  /** How far the cursor reaches. */
  reach: number;
};

function lookFor(size: BarSize, width: number): Look {
  if (size === "small") return { bar: 4, gap: 3, clay: false, pad: 4, fill: 0.9, reach: 22 };
  const narrow = width < 520;
  if (size === "track") return { bar: narrow ? 8 : 11, gap: narrow ? 5 : 6, clay: true, pad: 22, fill: 0.8, reach: 46 };
  return { bar: narrow ? 9 : 15, gap: narrow ? 5 : 8, clay: true, pad: 30, fill: 0.82, reach: narrow ? 44 : 64 };
}

const clamp = (value: number, low = 0, high = 1) => Math.min(high, Math.max(low, value));

/** How loud the fade lets the sound be, `share` of the way in. The same curve the export uses. */
export function fadeAt(share: number) {
  return share >= 1 ? 1 : share <= 0 ? 0 : (1 - Math.cos(Math.PI * share)) / 2;
}

/** How loud the sound is at a moment, from its measured waveform. */
export function levelAt(peaks: readonly number[], share: number) {
  if (peaks.length === 0) return 0;
  const at = clamp(share) * (peaks.length - 1);
  const from = Math.floor(at);
  const here = peaks[from] ?? 0;
  return here + ((peaks[from + 1] ?? here) - here) * (at - from);
}

/* ---------- Pictures of a bar ---------- */

type Rgb = [number, number, number];

let probe: CanvasRenderingContext2D | null = null;
/** Any CSS colour as numbers. */
function rgbOf(colour: string): Rgb {
  probe ??= Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
  if (!probe) return [0, 0, 0];
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = colour;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b] = probe.getImageData(0, 0, 1, 1).data;
  return [r, g, b];
}

/** A top end, one stretchable row and a bottom end. */
type Slices = { image: HTMLCanvasElement; end: number };

/** A bar of clay `w` pixels wide: flat in front, round at the rim, lit from the upper left. */
function clayBar(w: number, colour: Rgb, shaded: boolean): Slices {
  const end = Math.ceil(w / 2);
  const image = document.createElement("canvas");
  image.width = w;
  image.height = end * 2 + 1;
  const ctx = image.getContext("2d")!;
  const data = ctx.createImageData(w, image.height);
  const r = w / 2;
  const light = [-0.46, -0.66, 0.6];
  for (let y = 0; y < image.height; y += 1) {
    const dy = y < end ? (y + 0.5 - end) / r : y === end ? 0 : (y - end - 0.5) / r;
    for (let x = 0; x < w; x += 1) {
      const dx = (x + 0.5 - r) / r;
      const d = Math.hypot(dx, dy);
      const rim = Math.min(0.97, Math.pow(Math.min(1, d), 2.1));
      const nx = d > 0 ? (dx / d) * rim : 0;
      const ny = d > 0 ? (dy / d) * rim : 0;
      const turned = nx * light[0] + ny * light[1] + Math.sqrt(1 - rim * rim) * light[2] - light[2];
      const at = (y * w + x) * 4;
      for (let c = 0; c < 3; c += 1) {
        const base = colour[c];
        const lit = turned > 0 ? base + (255 - base) * Math.min(0.55, turned * 0.9) : base * (1 + turned * (c === 0 ? 0.3 : c === 1 ? 0.38 : 0.46));
        data.data[at + c] = shaded ? lit : base;
      }
      data.data[at + 3] = 255 * clamp((1 - d) * r + 0.5);
    }
  }
  ctx.putImageData(data, 0, 0);
  return { image, end };
}

/** The soft shadow of the same bar. */
function shadowBar(w: number, blur: number, colour: Rgb, alpha: number): Slices {
  const end = Math.ceil(w / 2 + blur);
  const image = document.createElement("canvas");
  image.width = w + blur * 2;
  image.height = end * 2 + 1;
  const ctx = image.getContext("2d")!;
  // Drawn outside the picture, so only its shadow lands in it.
  ctx.shadowColor = `rgb(${colour.join(" ")} / ${alpha})`;
  ctx.shadowBlur = blur * 1.15;
  ctx.shadowOffsetX = 4000;
  ctx.beginPath();
  ctx.roundRect(blur - 4000, blur, w, image.height - blur * 2, w / 2);
  ctx.fill();
  return { image, end };
}

/* ---------- The bars ---------- */

/** How bright the clay bars still to come are while a sound plays. */
const AHEAD = 0.36;
/** Sound rings remembered while playing: about a second. */
const RINGS = 64;

export class Bars {
  private ctx: CanvasRenderingContext2D;
  private look: Look = lookFor("big", 1000);
  private ratio = 1;
  private w = 0;
  private h = 0;
  private count = 0;
  private left = 0;
  /** Bar and step in canvas pixels. */
  private bar = 0;
  private step = 0;

  private values = new Float32Array(0);
  private high = new Float32Array(0);
  private highV = new Float32Array(0);
  private lean = new Float32Array(0);
  private leanV = new Float32Array(0);
  private lit = new Float32Array(0);
  private cheered = new Uint8Array(0);

  private peaks: readonly number[] = [];
  private top = 1;
  private view: [number, number] = [0, 1];
  private shown: [number, number] = [0, 1];
  private shownV: [number, number] = [0, 0];
  private keep: Keep | null = null;
  private gain = 1;
  private job: number | null = null;
  private pointer: { x: number; y: number } | null = null;
  private rings = new Float32Array(RINGS);
  private ringAt = 0;
  private average = 0;
  private grownAt = -1;
  private cheerAt = -1;

  private pictures: { full: Slices; low: Slices; shadow: Slices | null; blur: number } | null = null;
  private headColour = "";
  private raf = 0;
  private last = 0;
  private gone = false;
  private observer: ResizeObserver;
  private theme: MutationObserver;
  private calm = matchMedia("(prefers-reduced-motion: reduce)");

  constructor(
    private canvas: HTMLCanvasElement,
    private size: BarSize,
    private head: () => Head,
    /** Bars wait in the quiet colour until they have been played. */
    private quietRest: boolean,
  ) {
    this.ctx = canvas.getContext("2d")!;
    // The box around it says how big to be; the canvas itself also changes when the page is zoomed.
    this.observer = new ResizeObserver(() => this.measure());
    this.observer.observe(canvas.parentElement!);
    try {
      this.observer.observe(canvas, { box: "device-pixel-content-box" });
    } catch {
      this.observer.observe(canvas);
    }
    this.theme = new MutationObserver(() => {
      this.pictures = null;
      this.wake();
    });
    this.theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-app"] });
    this.measure();
  }

  free() {
    this.gone = true;
    cancelAnimationFrame(this.raf);
    this.observer.disconnect();
    this.theme.disconnect();
  }

  /* ---------- What it is told ---------- */

  setPeaks(peaks: readonly number[]) {
    if (peaks === this.peaks) return;
    const first = this.peaks.length === 0 && peaks.length > 0;
    this.peaks = peaks;
    if (first) this.grownAt = performance.now();
    this.build(true);
    this.wake();
  }
  /** Which part of the sound fills the width. It glides there. */
  setView(from: number, to: number) {
    if (this.view[0] === from && this.view[1] === to) return;
    this.view = [from, to];
    this.wake();
  }
  setKeep(keep: Keep | null) {
    this.keep = keep;
    this.wake();
  }
  setGain(gain: number) {
    if (this.gain === gain) return;
    this.gain = gain;
    this.wake();
  }
  setJob(job: number | null) {
    if (this.job === job) return;
    this.job = job;
    this.wake();
  }
  point(at: { x: number; y: number } | null) {
    this.pointer = at;
    this.wake();
  }
  /** A press: the bars under the finger dip and come back. */
  poke(x: number) {
    if (this.calm.matches) return;
    for (let i = 0; i < this.count; i += 1) {
      const far = (this.xOf(i) - x) / (this.look.reach * 0.8);
      this.highV[i] -= 5.5 * Math.exp(-far * far) * Math.max(0.12, this.high[i]);
    }
    this.wake();
  }
  /** Done: a wave runs through the bars once. */
  cheer() {
    if (this.calm.matches) return;
    this.cheerAt = performance.now();
    this.cheered.fill(0);
    this.wake();
  }
  wake() {
    if (this.raf || this.gone) return;
    this.last = 0;
    this.raf = requestAnimationFrame(this.frame);
  }

  /* ---------- Size and values ---------- */

  private measure() {
    const box = this.canvas.parentElement?.getBoundingClientRect();
    if (!box || box.width === 0 || box.height === 0) return;
    const w = this.canvas.parentElement!.clientWidth;
    const h = this.canvas.parentElement!.clientHeight;
    const ratio = Math.min(4, window.devicePixelRatio || 1);
    if (w === this.w && h === this.h && ratio === this.ratio) return;
    this.w = w;
    this.h = h;
    this.look = lookFor(this.size, w);
    const { pad, bar, gap } = this.look;
    this.canvas.style.inset = `${-pad}px`;
    this.canvas.style.width = `${w + pad * 2}px`;
    this.canvas.style.height = `${h + pad * 2}px`;
    this.canvas.width = Math.round((w + pad * 2) * ratio);
    this.canvas.height = Math.round((h + pad * 2) * ratio);
    if (ratio !== this.ratio || this.bar !== Math.round(bar * ratio)) this.pictures = null;
    this.ratio = ratio;
    this.bar = Math.round(bar * ratio);
    this.step = this.bar + Math.round(gap * ratio);
    const count = Math.max(4, Math.floor((w * ratio + this.step - this.bar) / this.step));
    this.left = Math.round(pad * ratio + (w * ratio - (count * this.step - (this.step - this.bar))) / 2);
    if (count !== this.count) this.resize(count);
    this.build(true);
    // Straight away: a canvas that changed size is empty until it is drawn.
    this.draw(false);
    this.wake();
  }

  /** Keeps every bar's height when there are suddenly more or fewer of them. */
  private resize(count: number) {
    const old = this.count;
    const carry = (from: Float32Array) => Float32Array.from({ length: count }, (_, i) => (old ? from[Math.min(old - 1, Math.floor((i / count) * old))] : 0));
    this.high = carry(this.high);
    this.lit = carry(this.lit);
    this.highV = new Float32Array(count);
    this.lean = new Float32Array(count);
    this.leanV = new Float32Array(count);
    this.values = new Float32Array(count);
    this.cheered = new Uint8Array(count).fill(1);
    this.count = count;
  }

  /** The middle of a bar, in page pixels from the left of the track. */
  private xOf(i: number) {
    return (this.left + i * this.step + this.bar / 2) / this.ratio - this.look.pad;
  }

  /** The loudness each bar stands for: mostly the average of its slice, so music keeps its shape. */
  private slice(from: number, to: number) {
    const { peaks } = this;
    const a = clamp(from) * peaks.length;
    const b = clamp(to) * peaks.length;
    if (b - a < 1.5) return levelAt(peaks, (a + b) / 2 / peaks.length);
    let sum = 0;
    let most = 0;
    let n = 0;
    for (let k = Math.floor(a); k < Math.max(Math.floor(a) + 1, Math.floor(b)); k += 1) {
      const value = peaks[k] ?? 0;
      sum += value;
      if (value > most) most = value;
      n += 1;
    }
    return n ? (sum / n) * 0.7 + most * 0.3 : 0;
  }

  private build(whole: boolean) {
    const { count, w, look } = this;
    if (!count) return;
    if (this.peaks.length === 0) {
      this.values.fill(0);
      return;
    }
    const half = (look.bar + look.gap) / 2;
    if (whole) {
      let top = 0;
      for (let i = 0; i < count; i += 1) top = Math.max(top, this.slice((this.xOf(i) - half) / w, (this.xOf(i) + half) / w));
      // Nothing above the lowest value: the file is silent, so every bar stays a dot.
      this.top = top < 0.065 ? 1 : top;
    }
    const [a, b] = this.shown;
    for (let i = 0; i < count; i += 1) {
      const x = this.xOf(i);
      const value = this.slice(a + ((x - half) / w) * (b - a), a + ((x + half) / w) * (b - a)) / this.top;
      // The measured waveform never goes under 0.06, so that is silence: a round dot.
      this.values[i] = Math.pow(clamp((value - 0.065) / 0.935), 1.3);
    }
  }

  /* ---------- Movement ---------- */

  private frame = (now: number) => {
    this.raf = 0;
    if (this.gone) return;
    const dt = this.last ? Math.min(0.034, (now - this.last) / 1000) : 1 / 60;
    this.last = now;
    const moving = this.move(dt, now);
    this.draw(moving);
    if (moving) this.raf = requestAnimationFrame(this.frame);
  };

  private move(dt: number, now: number) {
    const { count, w, h, look, keep, job, pointer } = this;
    const calm = this.calm.matches;
    const head = this.head();
    let moving = head.playing;

    // The view glides.
    for (const k of [0, 1] as const) {
      const gap = this.view[k] - this.shown[k];
      if (gap === 0 && this.shownV[k] === 0) continue;
      this.shownV[k] += (gap * 130 - this.shownV[k] * 21) * dt;
      this.shown[k] += this.shownV[k] * dt;
      if (calm || (Math.abs(this.view[k] - this.shown[k]) < 0.0002 && Math.abs(this.shownV[k]) < 0.002)) {
        this.shown[k] = this.view[k];
        this.shownV[k] = 0;
      }
      moving = true;
      if (k === 1) this.build(false);
    }
    if (moving && (this.shownV[0] !== 0 || this.shownV[1] !== 0)) this.build(false);

    // Each beat above the average travels outwards from the playhead.
    if (head.playing) {
      this.average += (head.level - this.average) * Math.min(1, dt * 1.6);
      this.ringAt = (this.ringAt + 1) % RINGS;
      this.rings[this.ringAt] = clamp(head.level * 0.3 + Math.max(0, head.level - this.average) * 3.2);
    } else if (this.rings[this.ringAt] !== 0) {
      this.rings.fill(0);
    }

    const begun = head.playing || head.at > 0.0005;
    const headX = head.at * w;
    for (let i = 0; i < count; i += 1) {
      const x = this.xOf(i);
      const u = x / w;
      let to = this.values[i];
      let lit = 1;
      if (this.grownAt >= 0 && now < this.grownAt + i * 5) {
        to = 0;
        moving = true;
      }
      if (job !== null) {
        lit = u <= job ? 1 : 0;
        const near = ((u - job) * w) / 30;
        if (!calm) to *= 0.9 + 0.3 * Math.exp(-near * near);
      } else if (keep) {
        const inside = Math.min(clamp((x - keep.from * w) / look.bar + 0.5), clamp((keep.to * w - x) / look.bar + 0.5));
        const fade = Math.min(keep.fadeIn > 0 ? fadeAt((u - keep.from) / keep.fadeIn) : 1, keep.fadeOut > 0 ? fadeAt((keep.to - u) / keep.fadeOut) : 1);
        to *= inside * fade + (1 - inside) * 0.3;
        lit = inside;
      } else if (begun) lit = x <= headX ? 1 : look.clay ? AHEAD : 0;
      else if (this.quietRest) lit = 0;
      if (this.gain !== 1) {
        to *= this.gain;
        if (this.gain === 0) lit = 0;
      }

      let shift = 0;
      if (pointer && !calm) {
        const far = (x - pointer.x) / look.reach;
        const near = Math.exp(-far * far);
        to = to * (1 + 0.2 * near) + 0.025 * near;
        shift = clamp((pointer.y - h / 2) * 0.09, -h * 0.05, h * 0.05) * near;
      }
      if (head.playing && !calm && this.gain > 0) {
        const far = Math.abs(x - headX);
        const ring = this.rings[(this.ringAt - Math.min(RINGS - 1, Math.round(far / 13)) + RINGS) % RINGS];
        to *= 1 + 0.34 * ring * Math.exp(-far / (look.reach * 2.4));
      }
      to = Math.min(1.22, to);

      if (calm) {
        this.high[i] = to;
        this.lit[i] = lit;
        this.lean[i] = 0;
        continue;
      }
      if (this.cheerAt >= 0 && !this.cheered[i] && now >= this.cheerAt + i * 7) {
        this.cheered[i] = 1;
        this.highV[i] += 2.6 + this.high[i] * 2.2;
      }
      // Two small steps keep the springs steady when a frame comes late.
      for (let s = 0; s < 2; s += 1) {
        const t = dt / 2;
        this.highV[i] += ((to - this.high[i]) * 330 - this.highV[i] * 21) * t;
        this.high[i] += this.highV[i] * t;
        this.leanV[i] += ((shift - this.lean[i]) * 260 - this.leanV[i] * 20) * t;
        this.lean[i] += this.leanV[i] * t;
      }
      this.lit[i] += (lit - this.lit[i]) * Math.min(1, dt * 16);
      if (Math.abs(lit - this.lit[i]) < 0.02) this.lit[i] = lit;
      if (
        Math.abs(to - this.high[i]) > 0.0012 || Math.abs(this.highV[i]) > 0.012 ||
        Math.abs(shift - this.lean[i]) > 0.08 || Math.abs(this.leanV[i]) > 0.6 || this.lit[i] !== lit
      ) moving = true;
      else {
        this.high[i] = to;
        this.highV[i] = 0;
        this.lean[i] = shift;
        this.leanV[i] = 0;
      }
    }
    if (this.grownAt >= 0 && now > this.grownAt + count * 5) this.grownAt = -1;
    if (this.cheerAt >= 0) {
      if (now > this.cheerAt + count * 7) this.cheerAt = -1;
      else moving = true;
    }
    return moving;
  }

  /* ---------- Drawing ---------- */

  private paint() {
    const style = getComputedStyle(this.canvas);
    const blur = Math.round(9 * this.ratio);
    this.headColour = style.columnRuleColor;
    this.pictures = {
      full: clayBar(this.bar, rgbOf(style.color), this.look.clay),
      low: clayBar(this.bar, rgbOf(style.caretColor), this.look.clay),
      shadow: this.look.clay ? shadowBar(this.bar, blur, rgbOf(style.textDecorationColor), 0.5) : null,
      blur,
    };
    return this.pictures;
  }

  /** Stretches a picture to `high`, its round ends untouched. `part` draws only that share of its width. */
  private stretch({ image, end }: Slices, x: number, y: number, high: number, part = 1) {
    const { ctx } = this;
    const w = image.width * part;
    const middle = high - end * 2;
    ctx.drawImage(image, 0, 0, w, end, x, y, w, end);
    if (middle > 0) ctx.drawImage(image, 0, end, w, 1, x, y + end, w, middle);
    ctx.drawImage(image, 0, end + 1, w, end, x, y + end + Math.max(0, middle), w, end);
  }

  private draw(moving: boolean) {
    const { ctx, canvas, ratio, look, count, bar, h, w } = this;
    if (!count) return;
    const { full, low, shadow, blur } = this.pictures ?? this.paint();
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const middle = (look.pad + h / 2) * ratio;
    const tall = h * look.fill * ratio;
    const smallest = full.end * 2;
    // At rest every edge sits on a whole pixel.
    const snap = moving ? (v: number) => v : Math.round;
    const high = (i: number) => {
      const v = snap(Math.max(smallest, this.high[i] * tall));
      return moving ? v : v + ((v - smallest) % 2);
    };

    if (shadow) {
      const dx = 2.5 * ratio;
      const dy = 6 * ratio;
      for (let i = 0; i < count; i += 1) {
        const tallNow = high(i);
        ctx.globalAlpha = 0.45 + 0.55 * this.lit[i];
        this.stretch(shadow, this.left + i * this.step - blur + dx, snap(middle - tallNow / 2 + this.lean[i] * ratio) - blur + dy, tallNow + blur * 2);
      }
      ctx.globalAlpha = 1;
    }

    const head = this.head();
    const plain = this.job === null && !this.keep && (head.playing || head.at > 0.0005) && this.gain > 0;
    const headX = (look.pad + head.at * w) * ratio;
    for (let i = 0; i < count; i += 1) {
      const x = this.left + i * this.step;
      const tallNow = high(i);
      const y = snap(middle - tallNow / 2 + this.lean[i] * ratio);
      const lit = this.lit[i];
      // The bar being played fills from its left side.
      const part = plain && headX > x && headX < x + bar ? Math.max(1, Math.round(headX - x)) / bar : 1;
      if (lit < 1 || part < 1) this.stretch(low, x, y, tallNow);
      const whole = part === 1 ? lit : look.clay ? AHEAD : 0;
      if (whole > 0) {
        ctx.globalAlpha = whole;
        this.stretch(full, x, y, tallNow);
        ctx.globalAlpha = 1;
      }
      if (part < 1) this.stretch(full, x, y, tallNow, part);
    }

    // The playhead: a thin round-ended line.
    if (this.size !== "track" && (head.playing || head.at > 0.0005)) {
      const thick = Math.max(2, Math.round((look.clay ? 4 : 2) * ratio));
      const over = look.clay ? 8 * ratio : 0;
      const x = Math.round(headX - thick / 2);
      ctx.fillStyle = this.headColour;
      if (look.clay) {
        ctx.shadowColor = "rgb(0 0 0 / 0.35)";
        ctx.shadowBlur = 7 * ratio;
        ctx.shadowOffsetY = 3 * ratio;
      }
      ctx.beginPath();
      ctx.roundRect(x, look.pad * ratio - over, thick, h * ratio + over * 2, thick / 2);
      ctx.fill();
      ctx.shadowColor = "transparent";
      ctx.shadowBlur = ctx.shadowOffsetY = 0;
    }
  }
}
