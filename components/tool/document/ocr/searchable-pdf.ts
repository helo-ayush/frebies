/**
 * Makes a PDF searchable: the pages stay exactly as they are and every word that was read is written over
 * its place in the picture as text that is never drawn. PDF readers can then find, select and copy it.
 */

import { EncryptedPDFError, PDFDocument, PDFArray, PDFName, PDFString, type PDFContext, type PDFRef } from "pdf-lib";
import { saveToBlob } from "../jobs/save-blob";
import { looksLocked } from "../locked";
import type { PageLine } from "./model";

/** One page's text, with the numbers that turn points on the shown page into the PDF's own. */
export type PageLayer = { page: number; lines: PageLine[]; transform: number[] };

export class SearchableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SearchableError";
  }
}

/**
 * A font made for this: every character is the same empty box, half as wide as it is tall. The text is never
 * drawn, so no real font is needed, and one tiny file covers every language.
 */
const EMPTY_FONT =
  "AAEAAAAKAIAAAwAgT1MvMkUAQ7AAAAEoAAAAYGNtYXAADABzAAABkAAAADRnbHlmAAAAAAAAAcwAAAABaGVhZC29/FIAAACsAAAANmhoZWEDIgEuAAAA5AAAACRobXR4AfQAAAAAAYgAAAAGbG9jYQAAAAAAAAHEAAAABm1heHAAAwACAAABCAAAACBuYW1l9ssctwAAAdAAAAB1cG9zdGZ+eHQAAAJIAAAAKwABAAAAAQAA+z7vUF8PPPUAAwPoAAAAAOdT3bkAAAAA51PduQAAAAAAAAAAAAAAAwACAAAAAAAAAAEAAAMg/zgAAAH0AAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAEAAAACAAAAAAAAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAwH0AZAABQAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAPz8/PwAAACAAIAMg/zgAAAMgAMgAAAAAAAAAAAAAAAAAAAAgAAAB9AAAAAAAAAAAAAIAAAADAAAAFAADAAEAAAAUAAQAIAAAAAQABAABAAAAIP//AAAAIP///+EAAQAAAAAAAAAAAAAAAAAAAAAAAAAGAE4AAQAAAAAAAQAGAAAAAQAAAAAAAgAHAAYAAQAAAAAABgAGAAAAAwABBAkAAQAMAA0AAwABBAkAAgAOABkAAwABBAkABgAMAA1VbnNlZW5SZWd1bGFyAFUAbgBzAGUAZQBuAFIAZQBnAHUAbABhAHIAAAAAAgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACAAABAgR0ZXh0AA==";

/** Says which character each code stands for: the code itself, except the few beyond 16 bits (`extra`). */
function characterMap(extra: Map<string, number>): string {
  const hex = (value: number) => value.toString(16).padStart(4, "0");
  const ranges: string[] = [];
  for (let high = 0; high < 256; high += 1) {
    if (high >= 0xd8 && high <= 0xf8) continue;
    const base = high * 256;
    ranges.push(`<${hex(base)}> <${hex(base + 255)}> <${hex(base)}>`);
  }
  const blocks: string[] = [];
  for (let at = 0; at < ranges.length; at += 100) {
    const part = ranges.slice(at, at + 100);
    blocks.push(`${part.length} beginbfrange\n${part.join("\n")}\nendbfrange`);
  }
  const singles = [...extra].map(([letter, code]) => {
    const units = Array.from({ length: letter.length }, (_, index) => hex(letter.charCodeAt(index))).join("");
    return `<${hex(code)}> <${units}>`;
  });
  for (let at = 0; at < singles.length; at += 100) {
    const part = singles.slice(at, at + 100);
    blocks.push(`${part.length} beginbfchar\n${part.join("\n")}\nendbfchar`);
  }
  return [
    "/CIDInit /ProcSet findresource begin",
    "12 dict begin",
    "begincmap",
    "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
    "/CMapName /Adobe-Identity-UCS def",
    "/CMapType 2 def",
    "1 begincodespacerange",
    "<0000> <ffff>",
    "endcodespacerange",
    ...blocks,
    "endcmap",
    "CMapName currentdict /CMap defineresource pop",
    "end",
    "end",
  ].join("\n");
}

function addFont(context: PDFContext, extra: Map<string, number>): PDFRef {
  const file = Uint8Array.from(atob(EMPTY_FONT), (letter) => letter.charCodeAt(0));
  // Every code uses glyph 1, the empty box.
  const glyphs = new Uint8Array(65536 * 2);
  for (let at = 1; at < glyphs.length; at += 2) glyphs[at] = 1;
  const descriptor = context.register(
    context.obj({
      Type: "FontDescriptor",
      FontName: "Unseen",
      Flags: 5,
      FontBBox: [0, -200, 500, 800],
      ItalicAngle: 0,
      Ascent: 800,
      Descent: -200,
      CapHeight: 800,
      StemV: 80,
      FontFile2: context.register(context.flateStream(file, { Length1: file.length })),
    }),
  );
  const descendant = context.register(
    context.obj({
      Type: "Font",
      Subtype: "CIDFontType2",
      BaseFont: "Unseen",
      CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 },
      FontDescriptor: descriptor,
      DW: 500,
      CIDToGIDMap: context.register(context.flateStream(glyphs)),
    }),
  );
  return context.register(
    context.obj({
      Type: "Font",
      Subtype: "Type0",
      BaseFont: "Unseen",
      Encoding: "Identity-H",
      DescendantFonts: [descendant],
      ToUnicode: context.register(context.flateStream(characterMap(extra))),
    }),
  );
}

const FONT = "FrebiesText";
const short = (value: number) => (Math.round(value * 10000) / 10000).toString().replace(/e.*/, "") || "0";

/** The drawing instructions for one page's hidden text. */
function layerOf({ lines, transform }: PageLayer, codes: (text: string) => { hex: string; count: number }): string {
  const [a, b, c, d, e, f] = transform;
  const area = a * d - b * c;
  const place = (x: number, y: number) => [(d * (x - e) - c * (y - f)) / area, (a * (y - f) - b * (x - e)) / area];
  const out: string[] = ["q", "BT", "3 Tr"];
  for (const line of lines) {
    if (line.words.length === 0) continue;
    const [x0, y0] = place(line.x, line.y);
    const [x1, y1] = place(line.x + line.ux, line.y + line.uy);
    // How long one point of the shown page is in the PDF, and which way the line runs there.
    const unit = Math.hypot(x1 - x0, y1 - y0);
    const cos = (x1 - x0) / unit;
    const sin = (y1 - y0) / unit;
    const size = line.size * unit;
    // On a slightly crooked page the words step along the slope but each stands level: PDF programs only
    // put level words together into lines.
    const level = cos > 0 && Math.abs(sin) < 0.09;
    const turnCos = level ? 1 : cos;
    const turnSin = level ? 0 : sin;
    // The letters' feet stand a fifth of the way up the line.
    const footX = x0 - sin * size * 0.2;
    const footY = y0 + cos * size * 0.2;
    out.push(`/${FONT} ${short(size)} Tf`);
    const write = (text: string, from: number, to: number) => {
      const { hex, count } = codes(text);
      if (count === 0 || to <= from) return;
      const stretch = (((to - from) * unit) / (count * 0.5 * size)) * 100;
      const x = footX + cos * from * unit;
      const y = footY + sin * from * unit;
      out.push(`${short(stretch)} Tz ${short(turnCos)} ${short(turnSin)} ${short(-turnSin)} ${short(turnCos)} ${short(x)} ${short(y)} Tm <${hex}> Tj`);
    };
    line.words.forEach((word, index) => {
      const next = line.words[index + 1];
      const gap = next ? next.from - word.to : 0;
      // The space goes out with its word, sharing its width: a thin space on its own is dropped by some
      // PDF programs, which would glue the words together.
      if (next && gap < line.size * 0.7) write(`${word.text} `, word.from, next.from);
      else {
        // A lone figure in a table is dropped by some programs unless a space follows it.
        const letters = Math.max(1, codes(word.text).count);
        write(`${word.text} `, word.from, word.from + ((word.to - word.from) * (letters + 1)) / letters);
      }
    });
  }
  out.push("ET", "Q");
  return out.join("\n");
}

export async function makeSearchable(
  file: Blob,
  layers: PageLayer[],
  onProgress?: (value: number) => void,
): Promise<Blob> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
  } catch (error) {
    if (error instanceof EncryptedPDFError || (await looksLocked(file))) {
      throw new SearchableError(
        "This PDF is protected against changes, so text cannot be added to it. Remove the protection and try again, or choose Plain text.",
      );
    }
    throw error;
  }
  onProgress?.(0.2);

  // Characters beyond 16 bits (rare signs) borrow a code from the private range.
  const extra = new Map<string, number>();
  const codes = (text: string) => {
    let hex = "";
    let count = 0;
    for (const letter of text) {
      let code = letter.charCodeAt(0);
      if (letter.length > 1) {
        code = extra.get(letter) ?? 0xe000 + extra.size;
        if (code > 0xf8ff) continue;
        extra.set(letter, code);
      }
      hex += code.toString(16).padStart(4, "0");
      count += 1;
    }
    return { hex, count };
  };

  const { context } = doc;
  const written = layers.map((layer) => ({ page: layer.page, content: layerOf(layer, codes) }));
  const font = addFont(context, extra);
  const pages = doc.getPages();
  for (const { page, content } of written) {
    const node = pages[page - 1]?.node;
    if (!node) continue;
    node.setFontDictionary(PDFName.of(FONT), font);
    // First on the page, before anything there has moved or scaled the drawing.
    const stream = context.register(context.flateStream(content));
    const old = node.get(PDFName.of("Contents"));
    const parts = context.lookup(old);
    const rest = parts instanceof PDFArray ? parts.asArray() : old ? [old] : [];
    const contents = context.obj([]) as PDFArray;
    contents.push(stream);
    rest.forEach((part) => contents.push(part));
    node.set(PDFName.of("Contents"), contents);
  }
  onProgress?.(0.5);
  const { blob } = await saveToBlob(doc, { onWrite: (done, total) => onProgress?.(0.5 + (done / total) * 0.5) });
  return blob;
}

/** Which way up a camera saved a JPEG (1 is upright); PDF readers ignore it, browsers do not. */
function jpegTurn(bytes: Uint8Array): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at + 10 < bytes.length && bytes[at] === 0xff) {
    const size = view.getUint16(at + 2);
    if (bytes[at + 1] === 0xe1 && view.getUint32(at + 4) === 0x45786966) {
      const base = at + 10;
      const little = view.getUint16(base) === 0x4949;
      const list = base + view.getUint32(base + 4, little);
      if (list + 2 > bytes.length) return 1;
      const count = view.getUint16(list, little);
      for (let index = 0; index < count; index += 1) {
        const entry = list + 2 + index * 12;
        if (entry + 12 > bytes.length) return 1;
        if (view.getUint16(entry, little) === 0x0112) return view.getUint16(entry + 8, little);
      }
      return 1;
    }
    if (bytes[at + 1] === 0xda) return 1;
    at += 2 + size;
  }
  return 1;
}

/** A photo or screenshot as a one-page PDF, with the picture's own bytes whenever a PDF can hold them. */
export async function pictureToPdf(file: File): Promise<Blob> {
  const doc = await PDFDocument.create();
  let bytes = new Uint8Array(await file.arrayBuffer());
  let kind = bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpg" : bytes[0] === 0x89 && bytes[1] === 0x50 ? "png" : "other";
  let turn = 1;
  try {
    turn = kind === "jpg" ? jpegTurn(bytes) : 1;
  } catch {
    // An odd header: treat the photo as upright.
  }
  const redraw = async () => {
    const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const pen = canvas.getContext("2d");
    if (!pen) throw new RangeError("out of memory");
    pen.fillStyle = "#fff";
    pen.fillRect(0, 0, canvas.width, canvas.height);
    pen.drawImage(bitmap, 0, 0);
    bitmap.close();
    const drawn = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.94));
    canvas.width = canvas.height = 0;
    if (!drawn) throw new RangeError("out of memory");
    bytes = new Uint8Array(await drawn.arrayBuffer());
    kind = "jpg";
  };
  if (kind === "other" || turn > 1) await redraw();
  let picture;
  try {
    picture = kind === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
  } catch {
    await redraw();
    picture = await doc.embedJpg(bytes);
  }
  // The long side of an A4 sheet, whatever the picture's resolution.
  const scale = 842 / Math.max(picture.width, picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  doc.addPage([width, height]).drawImage(picture, { x: 0, y: 0, width, height });
  return (await saveToBlob(doc)).blob;
}
