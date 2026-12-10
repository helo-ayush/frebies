/**
 * ZIP archives made of the files themselves: every entry is stored as it is (PDFs and pictures are
 * compressed already), and the archive is a Blob built from the entries' own Blobs plus small headers,
 * so nothing is copied into memory, however many files or bytes go in. Large archives get ZIP64 records.
 */

export type ZipEntry = {
  name: string;
  blob: Blob;
  /** CRC-32 of the bytes, when it is known already. */
  crc?: number;
};

const TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 of `bytes`, continuing from `crc` (the result of the bytes before them). */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc;
  for (let i = 0; i < bytes.length; i += 1) c = TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

async function crcOfBlob(blob: Blob): Promise<number> {
  const reader = blob.stream().getReader();
  let crc = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return crc;
    crc = crc32(value, crc);
  }
}

const MAX32 = 0xffffffff;
const MAX16 = 0xffff;
/** From these sizes on, the ZIP64 records are needed. */
const FIT32 = MAX32;
const FIT16 = MAX16;

function dosTime(date: Date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

function writer(size: number) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  let at = 0;
  return {
    bytes,
    u16(value: number) {
      view.setUint16(at, value, true);
      at += 2;
    },
    u32(value: number) {
      view.setUint32(at, value >>> 0, true);
      at += 4;
    },
    u64(value: number) {
      view.setUint32(at, value % 0x100000000, true);
      view.setUint32(at + 4, Math.floor(value / 0x100000000), true);
      at += 8;
    },
    put(data: Uint8Array) {
      bytes.set(data, at);
      at += data.length;
    },
  };
}

/** Names that would clash get -1, -2… before their extension, as the old ZIP download did. */
function uniqueNames(entries: readonly ZipEntry[]): string[] {
  const counts = new Map<string, number>();
  return entries.map(({ name }) => {
    const seen = counts.get(name);
    if (seen === undefined) {
      counts.set(name, 0);
      return name;
    }
    counts.set(name, seen + 1);
    const dot = name.lastIndexOf(".");
    return dot > 0 ? `${name.slice(0, dot)}-${seen + 1}${name.slice(dot)}` : `${name}-${seen + 1}`;
  });
}

/**
 * The entries as one ZIP Blob. `onProgress` follows the checksums being worked out; `cancelled` is asked
 * between entries.
 */
export async function zipBlobs(
  entries: readonly ZipEntry[],
  onProgress?: (done: number, total: number) => void,
  cancelled?: () => boolean,
): Promise<Blob> {
  const names = uniqueNames(entries);
  const encoder = new TextEncoder();
  const { time, day } = dosTime(new Date());
  const parts: BlobPart[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (let i = 0; i < entries.length; i += 1) {
    if (cancelled?.()) throw new DOMException("Cancelled", "AbortError");
    const { blob } = entries[i];
    const crc = entries[i].crc ?? (await crcOfBlob(blob));
    const name = encoder.encode(names[i]);
    const size = blob.size;
    const big = size >= FIT32;
    const far = offset >= FIT32;

    // Local header (sizes in a ZIP64 extra field when they do not fit).
    const local = writer(30 + name.length + (big ? 20 : 0));
    local.u32(0x04034b50);
    local.u16(big ? 45 : 20);
    local.u16(0x0800);
    local.u16(0);
    local.u16(time);
    local.u16(day);
    local.u32(crc);
    local.u32(big ? MAX32 : size);
    local.u32(big ? MAX32 : size);
    local.u16(name.length);
    local.u16(big ? 20 : 0);
    local.put(name);
    if (big) {
      local.u16(0x0001);
      local.u16(16);
      local.u64(size);
      local.u64(size);
    }

    // Its central directory record.
    const extra = (big ? 16 : 0) + (far ? 8 : 0);
    const record = writer(46 + name.length + (extra ? 4 + extra : 0));
    record.u32(0x02014b50);
    record.u16(big || far ? 45 : 20);
    record.u16(big || far ? 45 : 20);
    record.u16(0x0800);
    record.u16(0);
    record.u16(time);
    record.u16(day);
    record.u32(crc);
    record.u32(big ? MAX32 : size);
    record.u32(big ? MAX32 : size);
    record.u16(name.length);
    record.u16(extra ? 4 + extra : 0);
    record.u16(0);
    record.u16(0);
    record.u16(0);
    record.u32(0);
    record.u32(far ? MAX32 : offset);
    record.put(name);
    if (extra) {
      record.u16(0x0001);
      record.u16(extra);
      if (big) {
        record.u64(size);
        record.u64(size);
      }
      if (far) record.u64(offset);
    }

    parts.push(local.bytes, blob);
    central.push(record.bytes);
    offset += local.bytes.length + size;
    onProgress?.(i + 1, entries.length);
  }

  const directoryAt = offset;
  const directorySize = central.reduce((sum, record) => sum + record.length, 0);
  const zip64 = entries.length >= FIT16 || directoryAt >= FIT32 || directorySize >= FIT32;
  const tail: Uint8Array[] = [];
  if (zip64) {
    const end64 = writer(56 + 20);
    end64.u32(0x06064b50);
    end64.u64(44);
    end64.u16(45);
    end64.u16(45);
    end64.u32(0);
    end64.u32(0);
    end64.u64(entries.length);
    end64.u64(entries.length);
    end64.u64(directorySize);
    end64.u64(directoryAt);
    // The locator, pointing back at the record above.
    end64.u32(0x07064b50);
    end64.u32(0);
    end64.u64(directoryAt + directorySize);
    end64.u32(1);
    tail.push(end64.bytes);
  }
  const end = writer(22);
  end.u32(0x06054b50);
  end.u16(0);
  end.u16(0);
  end.u16(zip64 ? MAX16 : entries.length);
  end.u16(zip64 ? MAX16 : entries.length);
  end.u32(zip64 ? MAX32 : directorySize);
  end.u32(zip64 ? MAX32 : directoryAt);
  end.u16(0);
  tail.push(end.bytes);

  return new Blob([...parts, ...central, ...tail] as BlobPart[], { type: "application/zip" });
}
