/** Turns lines on a page into text you can paste, and reads the text a PDF page already has. */

import type { PDFPageProxy } from "pdfjs-dist";
import type { PageLine } from "./model";

export const lineText = (line: PageLine) => line.words.map((word) => word.text).join(" ");

const middle = (line: PageLine) => (line.box[1] + line.box[3]) / 2;

/** The text already in a PDF page, line by line. */
export async function existingLines(page: PDFPageProxy): Promise<PageLine[]> {
  const [a, b, c, d, e, f] = page.getViewport({ scale: 1 }).transform as number[];
  const content = await page.getTextContent();
  const lines: PageLine[] = [];
  let open: PageLine | null = null;
  for (const item of content.items) {
    if (!("str" in item)) continue;
    const [ta, tb, tc, td, te, tf] = item.transform as number[];
    const x = a * te + c * tf + e;
    const y = b * te + d * tf + f;
    const dx = a * ta + c * tb;
    const dy = b * ta + d * tb;
    const size = Math.hypot(a * tc + c * td, b * tc + d * td) || Math.hypot(dx, dy);
    if (item.str.trim() && size > 0) {
      const run = Math.hypot(dx, dy) || 1;
      const ux = dx / run;
      const uy = dy / run;
      // Same line when it carries on along the same baseline without a wide jump.
      const along: number = open ? (x - open.x) * open.ux + (y - open.y) * open.uy : 0;
      const across: number = open ? -(x - open.x) * open.uy + (y - open.y) * open.ux : 0;
      const end: number = open ? open.words[open.words.length - 1].to : 0;
      const same: boolean =
        open !== null &&
        open.ux * ux + open.uy * uy > 0.99 &&
        Math.abs(across + open.size * 0.2) < open.size * 0.5 &&
        along > end - size * 0.6 &&
        along < end + size * 1.6;
      if (!same || !open) {
        // The bottom of the line sits a fifth of its height below the baseline.
        open = { words: [], x: x - uy * size * 0.2, y: y + ux * size * 0.2, ux, uy, size, box: [0, 0, 0, 0], from: "pdf" };
        lines.push(open);
      }
      const start: number = same ? along : 0;
      const width = item.width || size * 0.5 * item.str.length;
      let at = 0;
      for (const part of item.str.split(/(\s+)/u)) {
        if (part.trim()) {
          const from = start + (at / item.str.length) * width;
          const to = start + ((at + part.length) / item.str.length) * width;
          const last: PageLine["words"][number] | undefined = open.words[open.words.length - 1];
          // Pieces of one word (a change of font, kerning) join up again.
          if (last && at === 0 && from - last.to < size * 0.12) {
            last.text += part;
            last.to = to;
          } else open.words.push({ text: part, from, to });
        }
        at += part.length;
      }
    }
    if (item.hasEOL) open = null;
  }
  for (const line of lines) {
    const length = line.words[line.words.length - 1].to;
    const xs = [line.x, line.x + line.ux * length, line.x + line.uy * line.size, line.x + line.ux * length + line.uy * line.size];
    const ys = [line.y, line.y + line.uy * length, line.y - line.ux * line.size, line.y + line.uy * length - line.ux * line.size];
    line.box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  }
  return lines;
}

type Row = PageLine[];

function toRows(lines: PageLine[]): Row[] {
  const rows: Row[] = [];
  for (const line of [...lines].sort((a, b) => middle(a) - middle(b))) {
    const row = rows[rows.length - 1];
    const centre = row ? row.reduce((sum, item) => sum + middle(item), 0) / row.length : 0;
    const height = line.box[3] - line.box[1];
    const taller = row ? Math.min(height, row[0].box[3] - row[0].box[1]) : 0;
    if (row && Math.abs(middle(line) - centre) < taller * 0.5) row.push(line);
    else rows.push([line]);
  }
  rows.forEach((row) => row.sort((a, b) => a.box[0] - b.box[0]));
  return rows;
}

const halfway = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) / 2)] ?? 0;

/** Splits newspaper columns, so each is read to its end before the next. Tables stay in rows. */
function toBlocks(lines: PageLine[], depth = 0): PageLine[][] {
  if (lines.length < 8 || depth > 3) return [lines];
  const wordy = (list: PageLine[]) => halfway(list.map((line) => lineText(line).length)) >= 18;
  let best: { left: PageLine[]; right: PageLine[]; across: PageLine[]; score: number } | null = null;
  for (const edge of lines) {
    const x = edge.box[2] + 0.5;
    const left = lines.filter((line) => line.box[2] <= x);
    const right = lines.filter((line) => line.box[0] >= x);
    if (left.length < 4 || right.length < 4) continue;
    const across = lines.filter((line) => line.box[2] > x && line.box[0] < x);
    if (across.length > lines.length * 0.35 || !wordy(left) || !wordy(right)) continue;
    const gap = Math.min(...right.map((line) => line.box[0])) - Math.max(...left.map((line) => line.box[2]));
    const size = halfway(lines.map((line) => line.size));
    const overlap =
      Math.min(Math.max(...left.map(middle)), Math.max(...right.map(middle))) -
      Math.max(Math.min(...left.map(middle)), Math.min(...right.map(middle)));
    if (gap < size * 0.5 || overlap < size * 3) continue;
    const score = gap / size - across.length * 4;
    if (!best || score > best.score) best = { left, right, across, score };
  }
  if (!best) return [lines];
  // Headings across the page cut it into bands; the columns are read band by band.
  const { left, right, across } = best;
  const blocks: PageLine[][] = [];
  let from = -Infinity;
  const band = (to: number) => {
    const inside = (line: PageLine) => middle(line) > from && middle(line) <= to;
    for (const side of [left.filter(inside), right.filter(inside)]) if (side.length) blocks.push(...toBlocks(side, depth + 1));
  };
  for (const row of toRows(across)) {
    const at = middle(row[0]);
    band(at);
    blocks.push(row);
    from = at;
  }
  band(Infinity);
  return blocks;
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/u;

/**
 * The page as plain text: columns in order, table cells apart by a tab (so they paste into a spreadsheet),
 * a blank line between paragraphs. With `flow`, lines that only wrapped at the edge run on as one paragraph.
 */
export function pageText(lines: PageLine[], flow: boolean): string {
  const blocks = toBlocks(lines).map((block) => {
    const rows = toRows(block);
    const steps = rows.slice(1).map((row, index) => middle(row[0]) - middle(rows[index][0]));
    // The usual distance between lines; short paragraphs can make the wider steps as common.
    const step = [...steps].sort((a, b) => a - b)[Math.floor(steps.length / 4)] ?? 0;
    const edge = Math.max(...block.map((line) => line.box[2]));
    const start = Math.min(...block.map((line) => line.box[0]));
    let text = "";
    rows.forEach((row, index) => {
      const written = row
        .map((line, cell) => {
          if (cell === 0) return lineText(line);
          return (line.box[0] - row[cell - 1].box[2] > line.size * 1.1 ? "\t" : " ") + lineText(line);
        })
        .join("");
      if (index === 0) {
        text = written;
        return;
      }
      const before = rows[index - 1];
      const size = before[0].size;
      const apart = rows.length > 2 && steps[index - 1] > step * 1.3;
      const resized = Math.max(size, row[0].size) > Math.min(size, row[0].size) * 1.4;
      const ran =
        flow &&
        !apart &&
        !resized &&
        before.length === 1 &&
        row.length === 1 &&
        before[0].box[2] > edge - (edge - start) * 0.14 &&
        !/^([-–•*▪●]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/iu.test(written);
      if (apart || resized) text += "\n\n" + written;
      else if (!ran) text += "\n" + written;
      else if (/\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(written)) text = text.slice(0, -1) + written;
      else text += (CJK.test(text.slice(-1)) && CJK.test(written[0]) ? "" : " ") + written;
    });
    return text;
  });
  return blocks.filter(Boolean).join("\n\n");
}
