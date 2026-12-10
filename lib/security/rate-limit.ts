/**
 * In-memory abuse limits for the media worker: token buckets keyed by owner or client IP, and caps on
 * how many things one owner (or everyone) can have running at once.
 *
 * The worker is a single process, so memory is the right place for these. They reset when it restarts,
 * which only ever makes them more forgiving.
 */
import type { IncomingMessage } from "node:http";
import net from "node:net";

export type LimitCheck = { ok: true } | { ok: false; retryAfterSec: number };

type Bucket = { tokens: number; at: number };

/**
 * One token bucket per key. A bucket holds up to `capacity` tokens and refills `capacity` tokens every
 * `windowMs`, so `new TokenBucketLimiter(12, 60_000)` allows a burst of 12 and then one more every 5 s.
 */
export class TokenBucketLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private readonly refillPerMs: number;

  constructor(
    readonly capacity: number,
    readonly windowMs: number,
    private readonly maxKeys = 50_000,
  ) {
    this.refillPerMs = capacity / windowMs;
  }

  private level(key: string, now: number): number {
    const bucket = this.buckets.get(key);
    if (!bucket) return this.capacity;
    return Math.min(this.capacity, bucket.tokens + Math.max(0, now - bucket.at) * this.refillPerMs);
  }

  /** Says whether `cost` tokens are there, without taking them. */
  check(key: string, cost = 1, now = Date.now()): LimitCheck {
    const tokens = this.level(key, now);
    if (tokens >= cost) return { ok: true };
    return { ok: false, retryAfterSec: Math.max(1, Math.ceil((cost - tokens) / this.refillPerMs / 1000)) };
  }

  /** Takes `cost` tokens, or takes nothing and says how long to wait. */
  take(key: string, cost = 1, now = Date.now()): LimitCheck {
    const result = this.check(key, cost, now);
    if (!result.ok) return result;
    const tokens = this.level(key, now) - cost;
    // Re-insert so the map stays in least-recently-used order for pruning.
    this.buckets.delete(key);
    this.buckets.set(key, { tokens, at: now });
    if (this.buckets.size > this.maxKeys) this.prune(now);
    return result;
  }

  /** Forgets buckets that have refilled; if that is not enough, the least recently used ones. */
  private prune(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (bucket.tokens + (now - bucket.at) * this.refillPerMs >= this.capacity) this.buckets.delete(key);
    }
    const target = Math.floor(this.maxKeys * 0.9);
    for (const key of this.buckets.keys()) {
      if (this.buckets.size <= target) break;
      this.buckets.delete(key);
    }
  }
}

/**
 * Caps how many of something run at once, per key and in total. `tryAcquire` returns a release function
 * (safe to call more than once), or null when a cap is reached.
 */
export class ConcurrencyLimiter {
  private readonly active = new Map<string, number>();
  private total = 0;

  constructor(
    readonly maxPerKey: number,
    readonly maxTotal = Number.POSITIVE_INFINITY,
  ) {}

  tryAcquire(key: string): (() => void) | null {
    const current = this.active.get(key) ?? 0;
    if (current >= this.maxPerKey || this.total >= this.maxTotal) return null;
    this.active.set(key, current + 1);
    this.total += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total -= 1;
      const left = (this.active.get(key) ?? 1) - 1;
      if (left <= 0) this.active.delete(key);
      else this.active.set(key, left);
    };
  }

  inUse(key?: string): number {
    return key === undefined ? this.total : (this.active.get(key) ?? 0);
  }
}

// ---------------------------------------------------------------------------------------------------------
// Client IP
//
// The worker runs behind Hugging Face's proxy, which appends the address that connected to it to
// X-Forwarded-For. Everything to the left of that entry came from the client and can be forged, so the
// leftmost value is never used. By default the client is the rightmost entry that is a public address:
// hops inside HF's own network (private, loopback, link-local, CGNAT or unique-local addresses) are skipped,
// and anything a client prepends sits further left and is ignored. If HF's chain is ever known exactly, set
// TRUSTED_PROXY_HOPS=n to take the entry n places from the right instead. With no usable header the socket
// address is used. IPv6 clients are grouped by /64, since one subscriber usually holds a whole /64.
//
// /api/session is limited by IP, and so is how many new accounts start paid runs from one public address;
// everything else is limited by the signed-in owner.
// ---------------------------------------------------------------------------------------------------------

const INTERNAL_RANGES = (() => {
  const list = new net.BlockList();
  list.addSubnet("0.0.0.0", 8, "ipv4");
  list.addSubnet("10.0.0.0", 8, "ipv4");
  list.addSubnet("100.64.0.0", 10, "ipv4");
  list.addSubnet("127.0.0.0", 8, "ipv4");
  list.addSubnet("169.254.0.0", 16, "ipv4");
  list.addSubnet("172.16.0.0", 12, "ipv4");
  list.addSubnet("192.168.0.0", 16, "ipv4");
  list.addAddress("::", "ipv6");
  list.addAddress("::1", "ipv6");
  list.addSubnet("fc00::", 7, "ipv6");
  list.addSubnet("fe80::", 10, "ipv6");
  return list;
})();

/** A bare IP from one X-Forwarded-For entry ("1.2.3.4", "1.2.3.4:5678", "[2001:db8::1]:443"), or null. */
function cleanAddress(raw: string): string | null {
  let value = raw.trim();
  if (!value) return null;
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(value);
  if (bracketed) value = bracketed[1];
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(value)) value = value.slice(0, value.lastIndexOf(":"));
  value = value.split("%")[0].toLowerCase();
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(value);
  if (mapped) value = mapped[1];
  return net.isIP(value) ? value : null;
}

function isInternal(address: string): boolean {
  return INTERNAL_RANGES.check(address, net.isIPv6(address) ? "ipv6" : "ipv4");
}

/** The client's IP address, chosen as described above. */
export function clientIp(req: IncomingMessage): string {
  const header = req.headers["x-forwarded-for"];
  const raw = (Array.isArray(header) ? header.join(",") : header || "").split(",");
  const hops = Number.parseInt(process.env.TRUSTED_PROXY_HOPS || "", 10);
  if (Number.isInteger(hops) && hops > 0 && raw.length >= hops) {
    const picked = cleanAddress(raw[raw.length - hops]);
    if (picked) return picked;
  } else {
    for (let i = raw.length - 1; i >= 0; i -= 1) {
      const address = cleanAddress(raw[i]);
      if (address && !isInternal(address)) return address;
    }
  }
  return cleanAddress(req.socket.remoteAddress || "") || "unknown";
}

function ipv6Groups(address: string): number[] {
  const [head, tail] = address.split("::");
  const parse = (part: string | undefined): number[] => {
    if (!part) return [];
    const out: number[] = [];
    for (const group of part.split(":")) {
      if (group.includes(".")) {
        const [a, b, c, d] = group.split(".").map(Number);
        out.push((a << 8) | b, (c << 8) | d);
      } else {
        out.push(Number.parseInt(group, 16) || 0);
      }
    }
    return out;
  };
  const front = parse(head);
  const back = tail === undefined ? [] : parse(tail);
  const gap = tail === undefined ? 0 : Math.max(0, 8 - front.length - back.length);
  return [...front, ...new Array<number>(gap).fill(0), ...back];
}

/** The key one client is limited under: its IPv4 address, or its IPv6 /64. */
export function clientIpKey(req: IncomingMessage): string {
  const address = clientIp(req);
  if (!net.isIPv6(address)) return address;
  return `${ipv6Groups(address)
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(":")}::/64`;
}

/**
 * The key clientIpKey gives, or null when the request carries no public address (a local run, or a proxy
 * that sent none): limits keyed by it then skip the request rather than lump every client together.
 */
export function publicClientIpKey(req: IncomingMessage): string | null {
  const address = clientIp(req);
  if (!net.isIP(address) || isInternal(address)) return null;
  return clientIpKey(req);
}
