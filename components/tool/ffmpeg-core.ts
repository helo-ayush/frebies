"use client";

/**
 * The ffmpeg core (JS + wasm) comes from a public CDN, so it is pinned to one release and checked
 * byte for byte (SHA-384) before it is allowed to run. A CDN that serves anything else is skipped.
 *
 * The hashes are of @ffmpeg/core@0.12.10 dist/esm, taken from the npm tarball (whose sha512 matches
 * the registry's integrity field) and identical on unpkg and jsDelivr. To move to another release,
 * hash both files of that release again and change all three constants together.
 */
export const FFMPEG_CORE_VERSION = "0.12.10";

const CORE_BASES = [
  `https://unpkg.com/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm`,
  `https://cdn.jsdelivr.net/npm/@ffmpeg/core@${FFMPEG_CORE_VERSION}/dist/esm`,
];

const CORE_FILES = {
  js: {
    name: "ffmpeg-core.js",
    type: "text/javascript",
    bytes: 111_804,
    sha384: "9KlAmgHu5wDqdgQvFhQGZOtKdCwGcMppDhM/kBkUpZ5LS7KGuAHbE+NgtJQEf84i",
  },
  wasm: {
    name: "ffmpeg-core.wasm",
    type: "application/wasm",
    bytes: 32_232_419,
    sha384: "U1VDhkPYrM3wTCT4/vjSpSsKqG/UjljYrYCI4hBSJ02svbCkxuCi6U6u/peg5vpW",
  },
} as const;

type CoreFile = (typeof CORE_FILES)[keyof typeof CORE_FILES];

function toBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

async function download(url: string, onProgress?: (value: number) => void, expectedBytes = 0): Promise<ArrayBuffer> {
  const response = await fetch(url, { credentials: "omit", referrerPolicy: "no-referrer" });
  if (!response.ok) throw new Error(`Download failed (${response.status}) for ${url}`);
  if (!response.body || !onProgress) return response.arrayBuffer();
  const total = Number(response.headers.get("content-length")) || expectedBytes;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.length;
      if (total > 0) onProgress(Math.min(1, received / total));
    }
  }
  const out = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out.buffer;
}

/** The file as a blob: URL, only if its bytes are exactly the pinned ones. */
async function verifiedBlobUrl(base: string, file: CoreFile, onProgress?: (value: number) => void): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("This browser cannot check the engine download (it needs HTTPS).");
  const buffer = await download(`${base}/${file.name}`, onProgress, file.bytes);
  const digest = toBase64(await subtle.digest("SHA-384", buffer));
  if (buffer.byteLength !== file.bytes || digest !== file.sha384) {
    throw new Error(`The downloaded ${file.name} did not match the expected file.`);
  }
  return URL.createObjectURL(new Blob([buffer], { type: file.type }));
}

/**
 * Downloads and checks the ffmpeg core, trying each CDN in turn. Resolves with blob: URLs for
 * `FFmpeg.load({ coreURL, wasmURL })`. `onWasmProgress` gets 0..1 while the wasm downloads.
 */
export async function loadVerifiedFfmpegCore(
  onWasmProgress?: (value: number) => void,
): Promise<{ coreURL: string; wasmURL: string }> {
  let lastError: unknown = null;
  for (const base of CORE_BASES) {
    let coreURL: string | null = null;
    try {
      coreURL = await verifiedBlobUrl(base, CORE_FILES.js);
      const wasmURL = await verifiedBlobUrl(base, CORE_FILES.wasm, onWasmProgress);
      return { coreURL, wasmURL };
    } catch (error) {
      if (coreURL) URL.revokeObjectURL(coreURL);
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("The media engine could not be downloaded.");
}
