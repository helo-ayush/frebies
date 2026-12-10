/**
 * Rate limits, sized for the Workers Free plan: nothing here writes to D1.
 *
 * 1. A fixed-window counter per isolate (always on, free, approximate: Cloudflare runs many isolates).
 * 2. The Workers Rate Limiting bindings RATE_LIMIT_IP / RATE_LIMIT_USER when configured (per location).
 * Browser routes (CORS preflights included) count per client IP and per user. Signed worker routes and the
 * webhook count per client IP with a higher limit, and an IP that keeps failing signatures is refused before
 * any signature work (admin-signed requests from the admin command line have their own, stricter failure limit). Costly actions have their own limits derived from rows the ledger writes anyway (orders
 * per user and IP, new eligible accounts per network and day). A zone WAF rate-limiting rule in front of the
 * Worker is the only thing that stops a flood before it counts against the 100k requests/day; see README.
 */
import { tooMany } from "./http";
import type { IpKeys } from "./identity";

export interface LimitSettings {
  /** Browser requests per client IP (IPv4 address or IPv6 /64). An IPv6 /48 gets 8 times this. */
  perIpPerMinute: number;
  perUserPerMinute: number;
  /** Signed worker requests and webhook deliveries per client IP. */
  signedPerIpPerMinute: number;
  /** Failed signatures per client IP; past this, signed routes refuse the IP until the window ends. */
  authFailuresPerMinute: number;
  /** Failed admin signatures (admin command line) per client IP; past this, admin-signed requests are refused. */
  adminAuthFailuresPerMinute: number;
}

export const DEFAULT_LIMITS: LimitSettings = {
  perIpPerMinute: 120,
  perUserPerMinute: 60,
  signedPerIpPerMinute: 3000,
  authFailuresPerMinute: 60,
  adminAuthFailuresPerMinute: 10,
};

/** IPv6 /48 (one site's allocation) shares this many times the per-IP limit. */
export const WIDE_LIMIT_FACTOR = 8;

const MAX_KEYS = 20_000;

export class WindowLimiter {
  private readonly hits = new Map<string, { count: number; resetAt: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly maxKeys = MAX_KEYS,
  ) {}

  /** Counts one hit; returns seconds to wait when over the limit, else 0. */
  take(key: string, now: number): number {
    let entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now) {
      this.hits.delete(key);
      entry = { count: 0, resetAt: now + this.windowMs };
      this.hits.set(key, entry);
    }
    entry.count++;
    if (this.hits.size > this.maxKeys) this.prune(now);
    return entry.count <= this.limit ? 0 : Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  }

  /** Seconds to wait when the key is already over the limit, else 0. Counts nothing. */
  peek(key: string, now: number): number {
    const entry = this.hits.get(key);
    if (!entry || entry.resetAt <= now || entry.count <= this.limit) return 0;
    return Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
  }

  /** Number of tracked keys (tests). */
  get size(): number {
    return this.hits.size;
  }

  /**
   * Keeps the map bounded without forgetting who is over the limit: drops expired windows, then the oldest
   * windows still under their limit (forgetting those only lets their owner start a fresh count). Only when
   * nearly every tracked key is over its limit are the oldest of those dropped too.
   */
  private prune(now: number): void {
    for (const [k, v] of this.hits) if (v.resetAt <= now) this.hits.delete(k);
    const target = Math.floor(this.maxKeys * 0.9);
    if (this.hits.size <= target) return;
    for (const [k, v] of this.hits) {
      if (this.hits.size <= target) return;
      if (v.count <= this.limit) this.hits.delete(k);
    }
    for (const k of this.hits.keys()) {
      if (this.hits.size <= target) return;
      this.hits.delete(k);
    }
  }
}

export class Limiters {
  private readonly ip: WindowLimiter;
  private readonly wide: WindowLimiter;
  private readonly user: WindowLimiter;
  private readonly signed: WindowLimiter;
  private readonly failures: WindowLimiter;
  private readonly adminFailures: WindowLimiter;

  constructor(settings: Partial<LimitSettings> = {}) {
    const s = { ...DEFAULT_LIMITS, ...settings };
    this.ip = new WindowLimiter(s.perIpPerMinute, 60_000);
    this.wide = new WindowLimiter(s.perIpPerMinute * WIDE_LIMIT_FACTOR, 60_000);
    this.user = new WindowLimiter(s.perUserPerMinute, 60_000);
    this.signed = new WindowLimiter(s.signedPerIpPerMinute, 60_000);
    this.failures = new WindowLimiter(s.authFailuresPerMinute, 60_000);
    this.adminFailures = new WindowLimiter(s.adminAuthFailuresPerMinute, 60_000);
  }

  async checkIp(keys: IpKeys, now: number, binding?: RateLimit): Promise<void> {
    const wait = Math.max(this.ip.take(keys.host, now), keys.wide ? this.wide.take(keys.wide, now) : 0);
    if (wait > 0) throw tooMany(wait);
    if (binding) {
      const { success } = await binding.limit({ key: `ip:${keys.host}` });
      if (!success) throw tooMany(60);
    }
  }

  async checkUser(userId: string, now: number, binding?: RateLimit): Promise<void> {
    const wait = this.user.take(userId, now);
    if (wait > 0) throw tooMany(wait);
    if (binding) {
      const { success } = await binding.limit({ key: `user:${userId}` });
      if (!success) throw tooMany(60);
    }
  }

  /** Signed worker routes and the webhook: refuses an IP that keeps failing signatures, then counts the request. */
  checkSigned(keys: IpKeys, now: number): void {
    const blocked = this.failures.peek(keys.host, now);
    if (blocked > 0) throw tooMany(blocked);
    const wait = this.signed.take(keys.host, now);
    if (wait > 0) throw tooMany(wait);
  }

  /** A signed request from this IP failed authentication. */
  noteAuthFailure(keys: IpKeys, now: number): void {
    this.failures.take(keys.host, now);
  }

  /** Admin-signed requests: refuses an IP that keeps sending bad admin signatures, before any signature work. */
  checkAdminSigner(keys: IpKeys, now: number): void {
    const blocked = this.adminFailures.peek(keys.host, now);
    if (blocked > 0) throw tooMany(blocked);
  }

  /** An admin-signed request from this IP failed authentication. */
  noteAdminAuthFailure(keys: IpKeys, now: number): void {
    this.adminFailures.take(keys.host, now);
  }
}
