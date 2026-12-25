/**
 * Reads one page picture: finds the lines of text, straightens a crooked, sideways or upside-down page, and
 * reads each line together with where every word sits, so the words can be laid back over the page. Plain
 * maths over pixels and two small models (PaddleOCR, Apache-2.0); no DOM, so it runs in a worker.
 */

type Ort = typeof import("onnxruntime-web/wasm");
type Session = import("onnxruntime-web/wasm").InferenceSession;

export type Pixels = { data: Uint8ClampedArray; width: number; height: number };

export type Reader = {
  model: ArrayBuffer;
  /** The characters it knows, in its own order. */
  letters: string[];
  /** Longest piece of a line read in one go, as a multiple of its height. */
  reach: number;
};

export type Box = [number, number, number, number];

/** The page seen straight: a frame laid over the picture at the angle the text runs. */
export type Frame = { ox: number; oy: number; cos: number; sin: number; width: number; height: number };

/** Where the lines are, from top to bottom. */
export type Layout = { frame: Frame; boxes: Box[] };

/** A word and where it starts and ends along its line. */
export type FoundWord = { text: string; from: number; to: number };

export type FoundLine = {
  words: FoundWord[];
  /** Bottom left corner of the line as you read it, in the picture's pixels. */
  x: number;
  y: number;
  /** The direction the line runs in, one pixel long. */
  ux: number;
  uy: number;
  /** Height of the line. */
  size: number;
  /** The line on the straightened page: left, top, right, bottom. */
  box: Box;
  /** How sure the reader is, 0 to 1. */
  sure: number;
};

export type PageReader = {
  find(picture: Pixels): Promise<Layout>;
  /** Reads one line; `careful` uses the sharper reader. Null when there is nothing readable. */
  line(picture: Pixels, frame: Frame, box: Box, careful?: boolean): Promise<FoundLine | null>;
  /** Hands over the sharper reader, once a page turns out to need it. */
  addCareful(reader: Reader): Promise<void>;
};

const FIND_SIDE = 1440;
const LINE_HEIGHT = 48;
const WIDEST = 3200;

let ortModule: Ort | null = null;
export async function loadOrt(): Promise<Ort> {
  if (!ortModule) {
    ortModule = await import("onnxruntime-web/wasm");
    // The CPU-only build: it needs just ort-wasm-simd-threaded.{mjs,wasm} (14 MB), not the 28 MB WebGPU files.
    ortModule.env.wasm.wasmPaths = "/ort-wasm/";
    ortModule.env.logLevel = "error";
  }
  return ortModule;
}

function frameAt(picture: Pixels, angle: number): Frame {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const width = Math.abs(picture.width * cos) + Math.abs(picture.height * sin);
  const height = Math.abs(picture.width * sin) + Math.abs(picture.height * cos);
  return {
    ox: picture.width / 2 - (width / 2) * cos + (height / 2) * sin,
    oy: picture.height / 2 - (width / 2) * sin - (height / 2) * cos,
    cos,
    sin,
    width,
    height,
  };
}

/**
 * Draws part of the straightened page into a small colour plane (blue, green, red), averaging enough
 * samples that shrinking never loses thin strokes. Beyond the picture's edge its border colour carries on.
 */
function draw(
  picture: Pixels,
  frame: Frame,
  box: Box,
  width: number,
  height: number,
  shift: readonly number[],
  scale: readonly number[],
): Float32Array {
  const { data, width: w, height: h } = picture;
  const out = new Float32Array(3 * width * height);
  const stepU = (box[2] - box[0]) / width;
  const stepV = (box[3] - box[1]) / height;
  const nu = Math.max(1, Math.min(6, Math.round(stepU)));
  const nv = Math.max(1, Math.min(6, Math.round(stepV)));
  const share = 1 / (nu * nv);
  const plane = width * height;
  for (let j = 0; j < height; j += 1) {
    for (let i = 0; i < width; i += 1) {
      let red = 0;
      let green = 0;
      let blue = 0;
      for (let q = 0; q < nv; q += 1) {
        const v = box[1] + (j + (q + 0.5) / nv) * stepV;
        for (let p = 0; p < nu; p += 1) {
          const u = box[0] + (i + (p + 0.5) / nu) * stepU;
          const x = Math.min(w - 1.001, Math.max(0, frame.ox + u * frame.cos - v * frame.sin - 0.5));
          const y = Math.min(h - 1.001, Math.max(0, frame.oy + u * frame.sin + v * frame.cos - 0.5));
          const x0 = x | 0;
          const y0 = y | 0;
          const fx = x - x0;
          const fy = y - y0;
          const a = (y0 * w + x0) * 4;
          const right = x0 + 1 < w ? 4 : 0;
          const below = y0 + 1 < h ? w * 4 : 0;
          const wa = (1 - fx) * (1 - fy);
          const wb = fx * (1 - fy);
          const wc = (1 - fx) * fy;
          const wd = fx * fy;
          red += data[a] * wa + data[a + right] * wb + data[a + below] * wc + data[a + below + right] * wd;
          green += data[a + 1] * wa + data[a + right + 1] * wb + data[a + below + 1] * wc + data[a + below + right + 1] * wd;
          blue += data[a + 2] * wa + data[a + right + 2] * wb + data[a + below + 2] * wc + data[a + below + right + 2] * wd;
        }
      }
      const at = j * width + i;
      out[at] = ((blue * share) / 255 - shift[0]) * scale[0];
      out[at + plane] = ((green * share) / 255 - shift[1]) * scale[1];
      out[at + 2 * plane] = ((red * share) / 255 - shift[2]) * scale[2];
    }
  }
  return out;
}

const FIND_SHIFT = [0.485, 0.456, 0.406];
const FIND_SCALE = [1 / 0.229, 1 / 0.224, 1 / 0.225];
const READ_SHIFT = [0.5, 0.5, 0.5];
const READ_SCALE = [2, 2, 2];

type Found = { box: Box; /** Direction and pull of the shape, for the page's tilt. */ angle: number; pull: number; /** Its points, kept to measure it again at the page's tilt. */ points: Int32Array };

/** The finder marks the heart of each line; this grows it back to the whole line. */
function grown(x0: number, y0: number, x1: number, y1: number, frame: Frame): Box {
  const width = x1 - x0;
  const height = y1 - y0;
  const more = (width * height * 1.4) / (2 * (width + height));
  return [
    Math.max(0, x0 - more),
    Math.max(0, y0 - more),
    Math.min(frame.width, x1 + more),
    Math.min(frame.height, y1 + more),
  ];
}

/** The same shapes measured on a frame turned a little from the one they were found on. */
function remeasure(found: Found[], from: Frame, to: Frame, mw: number, mh: number): Box[] {
  const toX = from.width / mw;
  const toY = from.height / mh;
  return found.map(({ points }) => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (const at of points) {
      const u = ((at % mw) + 0.5) * toX;
      const v = (Math.floor(at / mw) + 0.5) * toY;
      const x = from.ox + u * from.cos - v * from.sin - to.ox;
      const y = from.oy + u * from.sin + v * from.cos - to.oy;
      const a = x * to.cos + y * to.sin;
      const b = -x * to.sin + y * to.cos;
      if (a < x0) x0 = a;
      if (a > x1) x1 = a;
      if (b < y0) y0 = b;
      if (b > y1) y1 = b;
    }
    return grown(x0 - toX / 2, y0 - toY / 2, x1 + toX / 2, y1 + toY / 2, to);
  });
}

/** The text shapes in the finder's map, as boxes on the frame. */
function shapes(map: Float32Array, mw: number, mh: number, frame: Frame): Found[] {
  const seen = new Uint8Array(mw * mh);
  const stack = new Int32Array(mw * mh);
  const found: Found[] = [];
  const order = new Int32Array(mw * mh);
  let ordered = 0;
  for (let start = 0; start < map.length; start += 1) {
    if (seen[start] || map[start] <= 0.2) continue;
    let top = 0;
    stack[top++] = start;
    seen[start] = 1;
    const first = ordered;
    let count = 0;
    let sum = 0;
    let x0 = mw;
    let y0 = mh;
    let x1 = 0;
    let y1 = 0;
    let sx = 0;
    let sy = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    while (top > 0) {
      const at = stack[--top];
      order[ordered++] = at;
      const x = at % mw;
      const y = (at - x) / mw;
      count += 1;
      sum += map[at];
      sx += x;
      sy += y;
      sxx += x * x;
      syy += y * y;
      sxy += x * y;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
      if (x > 0 && !seen[at - 1] && map[at - 1] > 0.2) (seen[at - 1] = 1), (stack[top++] = at - 1);
      if (x < mw - 1 && !seen[at + 1] && map[at + 1] > 0.2) (seen[at + 1] = 1), (stack[top++] = at + 1);
      if (y > 0 && !seen[at - mw] && map[at - mw] > 0.2) (seen[at - mw] = 1), (stack[top++] = at - mw);
      if (y < mh - 1 && !seen[at + mw] && map[at + mw] > 0.2) (seen[at + mw] = 1), (stack[top++] = at + mw);
    }
    if (count < 8 || sum / count < 0.45) continue;

    const toX = frame.width / mw;
    const toY = frame.height / mh;
    const mx = sx / count;
    const my = sy / count;
    const vxx = (sxx / count - mx * mx) * toX * toX;
    const vyy = (syy / count - my * my) * toY * toY;
    const vxy = (sxy / count - mx * my) * toX * toY;
    const spread = Math.sqrt(((vxx - vyy) / 2) ** 2 + vxy * vxy);
    const long = (vxx + vyy) / 2 + spread;
    const short = (vxx + vyy) / 2 - spread;
    found.push({
      box: grown(x0 * toX, y0 * toY, (x1 + 1) * toX, (y1 + 1) * toY, frame),
      angle: 0.5 * Math.atan2(2 * vxy, vxx - vyy),
      pull: long > 16 * Math.max(short, 1) ? Math.sqrt(long) : 0,
      points: order.subarray(first, ordered),
    });
  }
  return found;
}

/** The angle most of the text runs at, long lines counting for more. */
function tiltOf(found: Found[]): number {
  let flat = 0;
  let upright = 0;
  for (const { angle, pull } of found) {
    if (Math.abs(angle) > Math.PI / 4) upright += pull;
    else flat += pull;
  }
  if (flat + upright === 0) return 0;
  const sideways = upright > flat * 1.5;
  const votes = found
    .filter(({ angle, pull }) => pull > 0 && Math.abs(angle) > Math.PI / 4 === sideways)
    .map(({ angle, pull }) => ({ angle: sideways && angle < 0 ? angle + Math.PI : angle, pull }))
    .sort((a, b) => a.angle - b.angle);
  const half = votes.reduce((sum, vote) => sum + vote.pull, 0) / 2;
  let run = 0;
  for (const vote of votes) {
    run += vote.pull;
    if (run >= half) return vote.angle;
  }
  return 0;
}

type Mark = { letter: string; at: number };
type Gap = { size: number; at: number };

const HANGUL = /[\uac00-\ud7a3]/u;

type Open = { session: Session; letters: string[]; reach: number };

export async function createPageReader(finderModel: ArrayBuffer, quick: Reader): Promise<PageReader> {
  const ort = await loadOrt();
  const options = { executionProviders: ["wasm"] };
  const open = async ({ model, letters, reach }: Reader): Promise<Open> => ({
    session: await ort.InferenceSession.create(model, options),
    letters,
    reach,
  });
  const finder: Session = await ort.InferenceSession.create(finderModel, options);
  const quickly = await open(quick);
  let carefully: Open | null = null;

  async function look(picture: Pixels, frame: Frame) {
    const fit = Math.min(1, FIND_SIDE / Math.max(frame.width, frame.height));
    const width = Math.max(32, Math.round((frame.width * fit) / 32) * 32);
    const height = Math.max(32, Math.round((frame.height * fit) / 32) * 32);
    const input = new ort.Tensor(
      "float32",
      draw(picture, frame, [0, 0, frame.width, frame.height], width, height, FIND_SHIFT, FIND_SCALE),
      [1, 3, height, width],
    );
    const result = (await finder.run({ [finder.inputNames[0]]: input }))[finder.outputNames[0]];
    const [mh, mw] = result.dims.slice(-2);
    return { found: shapes(result.data as Float32Array, mw, mh, frame), mw, mh };
  }

  /** Reads columns `from` to `to` of a drawn line. */
  async function readPiece({ session, letters }: Open, line: Float32Array, width: number, from: number, to: number) {
    const span = to - from;
    let piece = line;
    if (from > 0 || to < width) {
      piece = new Float32Array(3 * LINE_HEIGHT * span);
      for (let row = 0; row < 3 * LINE_HEIGHT; row += 1) {
        piece.set(line.subarray(row * width + from, row * width + to), row * span);
      }
    }
    const input = new ort.Tensor("float32", piece, [1, 3, LINE_HEIGHT, span]);
    const result = (await session.run({ [session.inputNames[0]]: input }))[session.outputNames[0]];
    const steps = result.dims[1];
    const kinds = result.dims[2];
    const data = result.data as Float32Array;
    const marks: Mark[] = [];
    let sum = 0;
    let last = 0;
    for (let step = 0; step < steps; step += 1) {
      const base = step * kinds;
      let best = 0;
      let most = data[base];
      for (let kind = 1; kind < kinds; kind += 1) {
        if (data[base + kind] > most) {
          most = data[base + kind];
          best = kind;
        }
      }
      if (best !== 0 && best !== last) {
        marks.push({ letter: letters[best - 1] ?? " ", at: from + ((step + 0.5) / steps) * span });
        sum += most;
      }
      last = best;
    }
    return { marks, sum };
  }

  /** The empty stretches between the letters of a drawn line. */
  function gapsOf(line: Float32Array, width: number): Gap[] {
    const sorted = Float32Array.from(line.subarray(0, LINE_HEIGHT * width)).sort();
    const paper = sorted[sorted.length >> 1];
    const gaps: Gap[] = [];
    let open = -1;
    for (let x = 0; x < width; x += 1) {
      let ink = 0;
      for (let y = 0; y < LINE_HEIGHT; y += 1) if (Math.abs(line[y * width + x] - paper) > 0.35) ink += 1;
      if (ink <= 1) {
        if (open < 0) open = x;
      } else if (open >= 0) {
        gaps.push({ size: x - open, at: (x + open) >> 1 });
        open = -1;
      }
    }
    return gaps;
  }

  /** Where to cut a long line: in the widest gap within reach. */
  function cuts(gaps: Gap[], width: number, reach: number): number[] {
    const longest = reach * LINE_HEIGHT;
    const edges = [0];
    let from = 0;
    while (width - from > longest * 1.25) {
      let best: Gap | null = null;
      for (const gap of gaps) {
        if (gap.at < from + longest * 0.55 || gap.at > from + longest * 1.1 || gap.size < 6) continue;
        if (!best || gap.size > best.size) best = gap;
      }
      if (!best) break;
      from = best.at;
      edges.push(from);
    }
    edges.push(width);
    return edges;
  }

  /** Puts back spaces the reader dropped where the page clearly has one: wide gaps, Korean, after punctuation. */
  function spaced(marks: Mark[], gaps: Gap[]): Mark[] {
    const out: Mark[] = [];
    marks.forEach((mark, index) => {
      const before = marks[index - 1];
      if (before) {
        const likely =
          HANGUL.test(mark.letter) ||
          HANGUL.test(before.letter) ||
          (/[:;,]/.test(before.letter) && /\p{L}/u.test(mark.letter));
        const gap = gaps.find(({ at, size }) => size >= (likely ? 8 : 30) && at > before.at && at < mark.at);
        if (gap && before.letter !== " " && mark.letter !== " ") out.push({ letter: " ", at: gap.at });
      }
      out.push(mark);
    });
    return out;
  }

  async function readLine(reader: Open, picture: Pixels, frame: Frame, box: Box): Promise<FoundLine | null> {
    const high = box[3] - box[1];
    const wide = box[2] - box[0];
    const width = Math.max(16, Math.min(WIDEST, Math.round((wide / high) * LINE_HEIGHT)));
    const line = draw(picture, frame, box, width, LINE_HEIGHT, READ_SHIFT, READ_SCALE);
    const gaps = gapsOf(line, width);
    const edges = cuts(gaps, width, reader.reach);
    let marks: Mark[] = [];
    let sum = 0;
    let count = 0;
    for (let index = 0; index + 1 < edges.length; index += 1) {
      const piece = await readPiece(reader, line, width, edges[index], edges[index + 1]);
      if (index > 0) marks.push({ letter: " ", at: edges[index] });
      marks.push(...piece.marks);
      sum += piece.sum;
      count += piece.marks.length;
    }
    if (count === 0) return null;

    marks = spaced(marks, gaps);

    const groups: Mark[][] = [];
    let group: Mark[] = [];
    for (const mark of marks) {
      if (/^\s*$/u.test(mark.letter)) {
        if (group.length) groups.push(group);
        group = [];
      } else group.push(mark);
    }
    if (group.length) groups.push(group);
    if (groups.length === 0) return null;

    // A mark sits on the middle of its letter: a word runs half a letter further each way.
    let steps = 0;
    let span = 0;
    for (const word of groups) {
      steps += word.length - 1;
      span += word[word.length - 1].at - word[0].at;
    }
    const usual = steps > 0 ? span / steps : LINE_HEIGHT * 0.5;
    const toPage = wide / width;
    const words: FoundWord[] = groups.map((word) => {
      const own = word.length > 2 ? (word[word.length - 1].at - word[0].at) / (word.length - 1) : usual;
      return {
        text: word.map((mark) => mark.letter).join(""),
        from: Math.max(0, word[0].at - own * 0.55),
        to: Math.min(width, word[word.length - 1].at + own * 0.55),
      };
    });
    // Better still, the white between two words on the page says exactly where they end and start.
    for (let index = 1; index < words.length; index += 1) {
      const before = words[index - 1];
      const after = words[index];
      const left = groups[index - 1][groups[index - 1].length - 1].at;
      const right = groups[index][0].at;
      let white: Gap | null = null;
      for (const gap of gaps) if (gap.at > left && gap.at < right && (!white || gap.size > white.size)) white = gap;
      if (white && white.size >= 4) {
        before.to = white.at - white.size / 2;
        after.from = white.at + white.size / 2;
      } else if (before.to > after.from) before.to = after.from = (before.to + after.from) / 2;
    }
    const lead = gaps[0];
    if (lead && lead.at - lead.size / 2 <= 1 && lead.at < groups[0][0].at) words[0].from = lead.size;
    for (const word of words) {
      word.from *= toPage;
      word.to *= toPage;
    }

    return {
      words,
      x: frame.ox + box[0] * frame.cos - box[3] * frame.sin,
      y: frame.oy + box[0] * frame.sin + box[3] * frame.cos,
      ux: frame.cos,
      uy: frame.sin,
      size: high,
      box,
      sure: sum / count,
    };
  }

  return {
    async addCareful(reader) {
      carefully ??= await open(reader);
    },

    async line(picture, frame, box, careful) {
      const line = await readLine((careful && carefully) || quickly, picture, frame, box);
      const length = line?.words.reduce((sum, word) => sum + word.text.length, 0) ?? 0;
      return line && line.sure >= (length < 3 ? 0.7 : 0.5) ? line : null;
    },

    async find(picture) {
      let frame = frameAt(picture, 0);
      let { found, mw, mh } = await look(picture, frame);
      let boxes = found.map((item) => item.box);
      const angle = tiltOf(found);
      if (Math.abs(angle) > 0.05) {
        // Well off straight: look again, with the page turned.
        frame = frameAt(picture, angle);
        ({ found, mw, mh } = await look(picture, frame));
        boxes = found.map((item) => item.box);
      } else if (Math.abs(angle) > 0.0015) {
        const turned = frameAt(picture, angle);
        boxes = remeasure(found, frame, turned, mw, mh);
        frame = turned;
      }
      boxes = boxes.filter((box) => box[2] - box[0] > 4 && box[3] - box[1] > 4);

      // Upside down? The longest lines then read badly this way up and well the other.
      const longest = [...boxes].sort((a, b) => b[2] - b[0] - (a[2] - a[0])).slice(0, 3);
      const sureness = async (at: Frame, list: Box[]) => {
        let sum = 0;
        for (const box of list) sum += (await readLine(quickly, picture, at, box))?.sure ?? 0;
        return list.length ? sum / list.length : 0;
      };
      const upright = await sureness(frame, longest);
      if (longest.length && upright < 0.82) {
        const { width, height } = frame;
        const turn = (box: Box): Box => [width - box[2], height - box[3], width - box[0], height - box[1]];
        const turned = frameAt(picture, Math.atan2(frame.sin, frame.cos) + Math.PI);
        if ((await sureness(turned, longest.map(turn))) > upright + 0.08) {
          boxes = boxes.map(turn);
          frame = turned;
        }
      }

      boxes.sort((a, b) => a[1] + a[3] - (b[1] + b[3]));
      return { frame, boxes };
    },
  };
}
