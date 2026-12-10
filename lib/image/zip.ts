/**
 * A ZIP built from the files' own Blobs.
 *
 * The finished archive is a Blob made of small headers and the original Blobs,
 * so the pictures are never copied into page memory: each file is read once, a
 * chunk at a time, only to work out its checksum. That keeps a batch of any
 * size light, where a library that loads every file into memory runs out of
 * room on big batches.
 *
 * Pictures that are already compressed (JPG, PNG, WebP, AVIF, GIF, ICO, PDF)
 * are stored as they are; packing them again only costs time. Raw formats
 * (BMP, TIFF, TGA, EPS, SVG) are deflated with the browser's CompressionStream
 * when it has one. ZIP64 records are written only when a size, an offset or
 * the file count needs them.
 */

export type ZipFile = { name: string; blob: Blob };

export type ZipOptions = {
  /** Called after each file is packed. */
  onProgress?: (done: number, total: number) => void;
  /** Stops between files; the promise then rejects with an AbortError. */
  signal?: AbortSignal;
};

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;

/** Already compressed: storing them as they are is as small and far quicker. */
const STORED = new Set([
  "jpg", "jpeg", "png", "webp", "avif", "gif", "ico", "heic", "heif", "pdf", "zip",
  "mp3", "m4a", "aac", "ogg", "opus", "mp4", "webm", "mov", "mkv",
]);

let table: Uint32Array | null = null;

function crcTable(): Uint32Array {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

function abortError(): Error {
  return typeof DOMException !== "undefined"
    ? new DOMException("Stopped.", "AbortError")
    : Object.assign(new Error("Stopped."), { name: "AbortError" });
}

async function crc32(blob: Blob, signal?: AbortSignal): Promise<number> {
  const lookup = crcTable();
  const reader = blob.stream().getReader();
  let crc = MAX32;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (let i = 0; i < value.length; i += 1) crc = lookup[(crc ^ value[i]) & 0xff] ^ (crc >>> 8);
      if (signal?.aborted) throw abortError();
    }
  } finally {
    reader.releaseLock();
  }
  return (crc ^ MAX32) >>> 0;
}

async function deflateRaw(blob: Blob): Promise<Blob | null> {
  if (typeof CompressionStream === "undefined" || blob.size === 0) return null;
  try {
    const stream = blob.stream().pipeThrough(new CompressionStream("deflate-raw"));
    return await new Response(stream).blob();
  } catch {
    return null;
  }
}

function setUint64(view: DataView, offset: number, value: number) {
  view.setUint32(offset, value % 0x100000000, true);
  view.setUint32(offset + 4, Math.floor(value / 0x100000000), true);
}

function dosTime(date: Date): { time: number; day: number } {
  const year = Math.min(2107, Math.max(1980, date.getFullYear()));
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    day: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Same rule as before: a second "photo.jpg" becomes "photo-1.jpg". */
function uniqueNames(files: ZipFile[]): string[] {
  const counts: Record<string, number> = {};
  return files.map(({ name }) => {
    if (counts[name] === undefined) {
      counts[name] = 0;
      return name;
    }
    counts[name] += 1;
    const dot = name.lastIndexOf(".");
    return dot > 0 ? `${name.slice(0, dot)}-${counts[name]}${name.slice(dot)}` : `${name}-${counts[name]}`;
  });
}

type Entry = {
  name: Uint8Array;
  method: 0 | 8;
  crc: number;
  size: number;
  packedSize: number;
  offset: number;
};

function localHeader(entry: Entry, stamp: { time: number; day: number }): Uint8Array {
  const zip64 = entry.size >= MAX32 || entry.packedSize >= MAX32;
  const extra = zip64 ? 20 : 0;
  const out = new Uint8Array(30 + entry.name.length + extra);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, zip64 ? 45 : 20, true);
  view.setUint16(6, 0x0800, true); // names are UTF-8
  view.setUint16(8, entry.method, true);
  view.setUint16(10, stamp.time, true);
  view.setUint16(12, stamp.day, true);
  view.setUint32(14, entry.crc, true);
  view.setUint32(18, zip64 ? MAX32 : entry.packedSize, true);
  view.setUint32(22, zip64 ? MAX32 : entry.size, true);
  view.setUint16(26, entry.name.length, true);
  view.setUint16(28, extra, true);
  out.set(entry.name, 30);
  if (zip64) {
    const at = 30 + entry.name.length;
    view.setUint16(at, 0x0001, true);
    view.setUint16(at + 2, 16, true);
    setUint64(view, at + 4, entry.size);
    setUint64(view, at + 12, entry.packedSize);
  }
  return out;
}

function centralHeader(entry: Entry, stamp: { time: number; day: number }): Uint8Array {
  const bigSizes = entry.size >= MAX32 || entry.packedSize >= MAX32;
  const bigOffset = entry.offset >= MAX32;
  const data = (bigSizes ? 16 : 0) + (bigOffset ? 8 : 0);
  const extra = data ? 4 + data : 0;
  const version = data ? 45 : 20;
  const out = new Uint8Array(46 + entry.name.length + extra);
  const view = new DataView(out.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, version, true);
  view.setUint16(6, version, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, entry.method, true);
  view.setUint16(12, stamp.time, true);
  view.setUint16(14, stamp.day, true);
  view.setUint32(16, entry.crc, true);
  view.setUint32(20, bigSizes ? MAX32 : entry.packedSize, true);
  view.setUint32(24, bigSizes ? MAX32 : entry.size, true);
  view.setUint16(28, entry.name.length, true);
  view.setUint16(30, extra, true);
  view.setUint32(42, bigOffset ? MAX32 : entry.offset, true);
  out.set(entry.name, 46);
  if (data) {
    let at = 46 + entry.name.length;
    view.setUint16(at, 0x0001, true);
    view.setUint16(at + 2, data, true);
    at += 4;
    if (bigSizes) {
      setUint64(view, at, entry.size);
      setUint64(view, at + 8, entry.packedSize);
      at += 16;
    }
    if (bigOffset) setUint64(view, at, entry.offset);
  }
  return out;
}

function endRecords(count: number, directorySize: number, directoryOffset: number): Uint8Array[] {
  const zip64 = count >= MAX16 || directorySize >= MAX32 || directoryOffset >= MAX32;
  const parts: Uint8Array[] = [];
  if (zip64) {
    const record = new Uint8Array(56);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x06064b50, true);
    setUint64(view, 4, 44);
    view.setUint16(12, 45, true);
    view.setUint16(14, 45, true);
    setUint64(view, 24, count);
    setUint64(view, 32, count);
    setUint64(view, 40, directorySize);
    setUint64(view, 48, directoryOffset);
    const locator = new Uint8Array(20);
    const at = new DataView(locator.buffer);
    at.setUint32(0, 0x07064b50, true);
    setUint64(at, 8, directoryOffset + directorySize);
    at.setUint32(16, 1, true);
    parts.push(record, locator);
  }
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, zip64 ? MAX16 : count, true);
  view.setUint16(10, zip64 ? MAX16 : count, true);
  view.setUint32(12, zip64 ? MAX32 : directorySize, true);
  view.setUint32(16, zip64 ? MAX32 : directoryOffset, true);
  parts.push(end);
  return parts;
}

/** One ZIP Blob holding every file, in order. */
export async function zipFiles(files: ZipFile[], options: ZipOptions = {}): Promise<Blob> {
  const encoder = new TextEncoder();
  const stamp = dosTime(new Date());
  const names = uniqueNames(files);
  const body: BlobPart[] = [];
  const entries: Entry[] = [];
  let offset = 0;

  for (let index = 0; index < files.length; index += 1) {
    if (options.signal?.aborted) throw abortError();
    const { blob } = files[index];
    const name = names[index];
    const ext = name.slice(name.lastIndexOf(".") + 1).toLowerCase();

    const crc = await crc32(blob, options.signal);
    const packed = STORED.has(ext) ? null : await deflateRaw(blob);
    const useDeflate = packed !== null && packed.size < blob.size;
    const entry: Entry = {
      name: encoder.encode(name),
      method: useDeflate ? 8 : 0,
      crc,
      size: blob.size,
      packedSize: useDeflate ? packed.size : blob.size,
      offset,
    };
    const header = localHeader(entry, stamp);
    body.push(header, useDeflate ? packed : blob);
    offset += header.length + entry.packedSize;
    entries.push(entry);
    options.onProgress?.(index + 1, files.length);
  }

  const directory = entries.map((entry) => centralHeader(entry, stamp));
  const directorySize = directory.reduce((sum, part) => sum + part.length, 0);
  return new Blob([...body, ...directory, ...endRecords(entries.length, directorySize, offset)], {
    type: "application/zip",
  });
}
