/** Small WebCrypto helpers (no Node APIs, so the same code runs in workerd and in tests). */

export const enc = new TextEncoder();
const dec = new TextDecoder();

export function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  for (let i = 0; i < view.length; i++) out += view[i]!.toString(16).padStart(2, "0");
  return out;
}

/** Lower-case hex of an exact length, or null. */
export function fromHex(hex: string, bytes: number): Uint8Array | null {
  if (typeof hex !== "string" || hex.length !== bytes * 2 || !/^[0-9a-f]+$/.test(hex)) return null;
  const out = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i++) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** WebCrypto wants ArrayBuffer-backed views; every Uint8Array here is one (never a SharedArrayBuffer). */
const view = (bytes: Uint8Array) => bytes as Uint8Array<ArrayBuffer>;

export async function sha256Hex(data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  return toHex(await crypto.subtle.digest("SHA-256", view(bytes)));
}

const hmacKeys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = hmacKeys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    if (hmacKeys.size > 32) hmacKeys.clear();
    hmacKeys.set(secret, key);
  }
  return key;
}

export async function hmacHex(secret: string, data: Uint8Array | string): Promise<string> {
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  return toHex(await crypto.subtle.sign("HMAC", await hmacKey(secret), view(bytes)));
}

/** Checks a hex HMAC-SHA256 in constant time (crypto.subtle.verify). Malformed signatures are simply false. */
export async function hmacVerifyHex(secret: string, data: Uint8Array | string, signatureHex: string): Promise<boolean> {
  const sig = fromHex(typeof signatureHex === "string" ? signatureHex.trim().toLowerCase() : "", 32);
  if (!sig) return false;
  const bytes = typeof data === "string" ? enc.encode(data) : data;
  return crypto.subtle.verify("HMAC", await hmacKey(secret), view(sig), view(bytes));
}

const aesKeys = new Map<string, Promise<CryptoKey>>();

/** An AES-GCM key for one purpose, derived from a secret (HMAC-SHA256(secret, purpose) as the key bytes). */
function aesKey(secret: string, purpose: string): Promise<CryptoKey> {
  const id = `${purpose}\n${secret}`;
  let key = aesKeys.get(id);
  if (!key) {
    key = (async () => {
      const raw = await crypto.subtle.sign("HMAC", await hmacKey(secret), view(enc.encode(purpose)));
      return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
    })();
    if (aesKeys.size > 16) aesKeys.clear();
    aesKeys.set(id, key);
  }
  return key;
}

/**
 * Seals a short text so that only this Worker can read it back: base64url(12-byte IV | AES-GCM ciphertext),
 * bound to `context` (additional data), so a sealed value made for one user does not open for another.
 */
export async function sealText(secret: string, purpose: string, text: string, context: string): Promise<string> {
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv: view(iv), additionalData: view(enc.encode(context)) },
    await aesKey(secret, purpose),
    view(enc.encode(text)),
  );
  const out = new Uint8Array(12 + sealed.byteLength);
  out.set(iv, 0);
  out.set(new Uint8Array(sealed), 12);
  return bytesToBase64Url(out);
}

/** What sealText sealed, or null when the value was changed, sealed with another secret or for another context. */
export async function openText(secret: string, purpose: string, sealed: string, context: string): Promise<string | null> {
  const bytes = base64UrlToBytes(sealed);
  if (!bytes || bytes.length < 12 + 16 + 1) return null;
  try {
    const plain = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: view(bytes.slice(0, 12)), additionalData: view(enc.encode(context)) },
      await aesKey(secret, purpose),
      view(bytes.slice(12)),
    );
    return utf8(new Uint8Array(plain));
  } catch {
    return null;
  }
}

export function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return toHex(buf);
}

export function base64UrlToBytes(value: string): Uint8Array | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  const b64 = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]!);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function base64ToBytes(value: string): Uint8Array | null {
  try {
    const bin = atob(value);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  } catch {
    return null;
  }
}

export function utf8(bytes: Uint8Array): string {
  return dec.decode(bytes);
}
