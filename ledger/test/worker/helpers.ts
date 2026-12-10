/**
 * Test world: one app instance with an injected clock, mocked Clerk and Razorpay APIs, signed-request helpers
 * and direct D1 access. Every value below is a test-only constant.
 */
import { env as baseEnv } from "cloudflare:workers";
import { createApp, type App } from "../../src/app";
import { bytesToBase64Url, enc, hmacHex, sha256Hex } from "../../src/crypto";
import type { Env } from "../../src/env";
import { Ledger, type AccountRow, type AuditReport } from "../../src/ledger";
import type { LimitSettings } from "../../src/ratelimit";
import * as Q from "../../src/sql";

export const ORIGIN = "https://frebies.in";
export const HMAC_SECRET = "test-hmac-secret-0123456789abcdef0123456789";
export const HMAC_SECRET_NEXT = "test-hmac-secret-next-0123456789abcdef012345";
export const PEPPER = "test-identity-pepper-0123456789abcdef01234567";
export const RZP_TEST_KEY_ID = "rzp_test_LedgerUnitTest1";
export const RZP_LIVE_KEY_ID = "rzp_live_LedgerUnitTest1";
export const RZP_KEY_SECRET = "rzp-key-secret-for-tests-0123456789";
export const WEBHOOK_SECRET = "rzp-webhook-secret-for-tests-0123456789";
export const ADMIN = "user_admin1";
/** 2026-12-10 06:00 UTC = 11:30 India time. */
export const T0 = Date.UTC(2026, 11, 10, 6, 0, 0);
export const MIN = 60_000;
export const HOUR = 3_600_000;
export const DAY = 86_400_000;

interface KeyPairPem {
  privateKey: CryptoKey;
  pem: string;
}

function pemOf(spki: ArrayBuffer): string {
  const bytes = new Uint8Array(spki);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  const b64 = btoa(bin);
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----`;
}

async function makeKeyPair(): Promise<KeyPairPem> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const spki = (await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer;
  return { privateKey: pair.privateKey, pem: pemOf(spki) };
}

let mainKeys: Promise<KeyPairPem> | null = null;
let otherKeys: Promise<KeyPairPem> | null = null;
export const clerkKeys = () => (mainKeys ??= makeKeyPair());
export const otherClerkKeys = () => (otherKeys ??= makeKeyPair());

export async function signJwt(privateKey: CryptoKey, payload: Record<string, unknown>, header: Record<string, unknown> = { alg: "RS256", typ: "JWT", kid: "ins_test" }): Promise<string> {
  const h = bytesToBase64Url(enc.encode(JSON.stringify(header)));
  const p = bytesToBase64Url(enc.encode(JSON.stringify(payload)));
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", privateKey, enc.encode(`${h}.${p}`));
  return `${h}.${p}.${bytesToBase64Url(new Uint8Array(sig))}`;
}

export interface ClerkFixture {
  email?: string | null;
  verified?: boolean;
  strategy?: string;
  banned?: boolean;
  primary?: boolean;
  external?: Array<{ email: string; verified: boolean }>;
}

export interface RzpPayment {
  id: string;
  order_id: string;
  amount: number;
  currency: string;
  status: string;
  amount_refunded: number;
  /** Razorpay's `captured` flag (stays true after a refund). */
  captured?: boolean;
}

export interface RzpOrder {
  id: string;
  amount: number;
  currency: string;
  receipt: string;
  notes: Record<string, string>;
}

let seq = 0;
export const uid = (prefix = "user_t") => `${prefix}${Date.now().toString(36)}${(++seq).toString(36)}${Math.random().toString(36).slice(2, 6)}`.replace(/[^A-Za-z0-9_]/g, "");
export const hid = (label = "hold") => `${label}:${(++seq).toString(36)}:${Math.random().toString(36).slice(2, 10)}`;

export interface BatchMetric {
  op: string;
  rowsRead: number;
  rowsWritten: number;
}

export class World {
  now = T0;
  logs: Array<Record<string, unknown>> = [];
  batches: BatchMetric[] = [];
  clerk = new Map<string, ClerkFixture>();
  clerkDown = false;
  rzpDown = false;
  rzpOrders = new Map<string, RzpOrder>();
  rzpPayments = new Map<string, RzpPayment>();
  calls: Array<{ method: string; url: string }> = [];
  app: App;
  env: Env;
  ledger: Ledger;

  private constructor(
    readonly keys: KeyPairPem,
    envOverrides: Partial<Env>,
    limits?: Partial<LimitSettings>,
  ) {
    this.env = this.makeEnv(envOverrides);
    this.app = createApp(
      {
        now: () => this.now,
        fetch: (input, init) => this.fetchMock(input, init),
        log: (entry) => {
          this.logs.push(entry);
        },
        onBatch: (op, meta) => {
          this.batches.push({ op, ...meta });
        },
      },
      limits ? { limits } : {},
    );
    this.ledger = new Ledger(this.env.DB, {});
  }

  static async create(envOverrides: Partial<Env> = {}, limits?: Partial<LimitSettings>): Promise<World> {
    return new World(await clerkKeys(), envOverrides, limits);
  }

  private makeEnv(overrides: Partial<Env>): Env {
    return {
      DB: baseEnv.DB,
      PAYMENTS_MODE: "live",
      ALLOWED_ORIGINS: `${ORIGIN},https://www.frebies.in`,
      ADMIN_USER_IDS: ADMIN,
      CLERK_ISSUER: "",
      NEW_ELIGIBLE_PER_IP_PER_DAY: "5",
      // Every test user has an @example.com address; tests of these caps set their own values.
      NEW_ELIGIBLE_PER_DOMAIN_PER_DAY: "1000",
      NEW_ELIGIBLE_PER_DAY: "1000",
      CLERK_JWT_KEY: this.keys.pem,
      CLERK_SECRET_KEY: "sk_test_ledger_unit_tests",
      IDENTITY_PEPPER: PEPPER,
      LEDGER_HMAC_SECRET: HMAC_SECRET,
      RAZORPAY_KEY_ID: RZP_LIVE_KEY_ID,
      RAZORPAY_KEY_SECRET: RZP_KEY_SECRET,
      RAZORPAY_WEBHOOK_SECRET: WEBHOOK_SECRET,
      ...overrides,
    };
  }

  /** Replaces vars/secrets (a new env object, so the cached config is rebuilt). */
  setEnv(overrides: Partial<Env>): void {
    this.env = { ...this.env, ...overrides };
  }

  advance(ms: number): void {
    this.now += ms;
  }

  // ------------------------------------------------------------------------------------------------------
  // Outbound mocks (Clerk Backend API, Razorpay API)

  private async fetchMock(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
    const req = new Request(input as RequestInfo, init);
    const url = new URL(req.url);
    this.calls.push({ method: req.method, url: url.origin + url.pathname });
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

    if (url.origin === "https://api.clerk.com") {
      if (this.clerkDown) return reply(503, { errors: [{ message: "down" }] });
      if (req.headers.get("Authorization") !== `Bearer ${this.env.CLERK_SECRET_KEY}`) return reply(401, { errors: [] });
      const m = /^\/v1\/users\/(user_[A-Za-z0-9]+)$/.exec(url.pathname);
      const f = m ? this.clerk.get(m[1]!) : undefined;
      if (!m || !f) return reply(404, { errors: [{ code: "resource_not_found" }] });
      const emails = f.email
        ? [{ id: "idn_1", email_address: f.email, verification: { status: f.verified === false ? "unverified" : "verified", strategy: f.strategy ?? "email_code" } }]
        : [];
      return reply(200, {
        id: m[1],
        primary_email_address_id: f.email && f.primary !== false ? "idn_1" : null,
        email_addresses: emails,
        external_accounts: (f.external ?? []).map((x) => ({ email_address: x.email, verification: { status: x.verified ? "verified" : "unverified" } })),
        banned: f.banned === true,
        locked: false,
      });
    }

    if (url.origin === "https://api.razorpay.com") {
      if (this.rzpDown) return reply(500, { error: { description: "down" } });
      if (req.headers.get("Authorization") !== `Basic ${btoa(`${this.env.RAZORPAY_KEY_ID}:${this.env.RAZORPAY_KEY_SECRET}`)}`) {
        return reply(401, { error: { description: "auth" } });
      }
      if (req.method === "POST" && url.pathname === "/v1/orders") {
        const body = (await req.json()) as { amount: number; currency: string; receipt: string; notes: Record<string, string> };
        const id = `order_T${(++seq).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        this.rzpOrders.set(id, { id, amount: body.amount, currency: body.currency, receipt: body.receipt, notes: body.notes });
        return reply(200, { id, entity: "order", amount: body.amount, currency: body.currency, receipt: body.receipt, status: "created", notes: body.notes });
      }
      let m = /^\/v1\/payments\/(pay_[A-Za-z0-9]+)$/.exec(url.pathname);
      if (req.method === "GET" && m) {
        const p = this.rzpPayments.get(m[1]!);
        return p ? reply(200, { entity: "payment", ...p }) : reply(400, { error: { description: "not found" } });
      }
      m = /^\/v1\/orders\/(order_[A-Za-z0-9]+)\/payments$/.exec(url.pathname);
      if (req.method === "GET" && m) {
        const items = [...this.rzpPayments.values()].filter((p) => p.order_id === m![1]).map((p) => ({ entity: "payment", ...p }));
        return reply(200, { entity: "collection", count: items.length, items });
      }
      return reply(404, { error: { description: "unknown endpoint" } });
    }
    return reply(599, { error: "unexpected outbound request" });
  }

  // ------------------------------------------------------------------------------------------------------
  // Browser requests

  async token(userId: string, claims: Record<string, unknown> = {}, opts: { key?: CryptoKey; header?: Record<string, unknown> } = {}): Promise<string> {
    const s = Math.floor(this.now / 1000);
    // fva: both factors verified just now (admin routes need a fresh second factor).
    return signJwt(opts.key ?? this.keys.privateKey, { sub: userId, azp: ORIGIN, iat: s - 1, nbf: s - 1, exp: s + 60, sid: "sess_test", v: 2, fva: [0, 0], ...claims }, opts.header);
  }

  async browser(
    method: string,
    path: string,
    opts: { userId?: string; token?: string | null; body?: unknown; rawBody?: string; origin?: string | null; ip?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const headers: Record<string, string> = { "CF-Connecting-IP": opts.ip ?? "198.51.100.7", ...opts.headers };
    const origin = opts.origin === undefined ? ORIGIN : opts.origin;
    if (origin !== null) headers.Origin = origin;
    const token = opts.token !== undefined ? opts.token : opts.userId ? await this.token(opts.userId) : null;
    if (token) headers.Authorization = `Bearer ${token}`;
    let body: string | undefined;
    if (opts.rawBody !== undefined) body = opts.rawBody;
    else if (opts.body !== undefined) body = JSON.stringify(opts.body);
    if (body !== undefined && !headers["content-type"]) headers["content-type"] = "application/json";
    return this.app.fetch(new Request(`https://ledger.test${path}`, { method, headers, body }), this.env);
  }

  async me(userId: string, ip?: string): Promise<Record<string, any>> {
    const res = await this.browser("GET", "/v1/me", { userId, ip });
    if (res.status !== 200) throw new Error(`/v1/me ${res.status} ${await res.text()}`);
    return res.json();
  }

  /**
   * A Clerk user with a verified email, seen once by the site (account created, daily credits granted). Each
   * sign-up comes from its own /24 by default, so the per-network caps do not interfere with other tests.
   */
  async signUp(userId: string, email = `${userId.toLowerCase()}@example.com`, ip = `203.0.${(++seq % 250) + 1}.10`): Promise<Record<string, any>> {
    this.clerk.set(userId, { email });
    return this.me(userId, ip);
  }

  // ------------------------------------------------------------------------------------------------------
  // Worker-to-worker requests

  async signed(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    opts: { secret?: string; ts?: number; sendBody?: string; headers?: Record<string, string> } = {},
  ): Promise<Response> {
    const raw = method === "GET" ? "" : body === undefined ? "" : JSON.stringify(body);
    const ts = String(opts.ts ?? this.now);
    const sig = await hmacHex(opts.secret ?? HMAC_SECRET, `${ts}\n${method}\n${path}\n${await sha256Hex(raw)}`);
    const headers: Record<string, string> = { "x-ledger-ts": ts, "x-ledger-sig": sig, ...opts.headers };
    if (method === "POST") headers["content-type"] = "application/json";
    return this.app.fetch(new Request(`https://ledger.test${path}`, { method, headers, body: method === "POST" ? (opts.sendBody ?? raw) : undefined }), this.env);
  }

  reserve(userId: string, holdId: string, amount: number, extra: Record<string, unknown> = {}): Promise<Response> {
    return this.signed("POST", "/v1/holds", { holdId, userId, amount, tool: "upscale", priceVersion: 1, ttlSec: 900, meta: { test: true }, ...extra });
  }

  capture(holdId: string, amount: number): Promise<Response> {
    return this.signed("POST", `/v1/holds/${holdId}/capture`, { amount });
  }

  release(holdId: string): Promise<Response> {
    return this.signed("POST", `/v1/holds/${holdId}/release`, {});
  }

  extend(ids: string[], ttlSec = 900): Promise<Response> {
    return this.signed("POST", "/v1/holds/extend", { ids, ttlSec });
  }

  async balance(userId: string): Promise<Record<string, any>> {
    const res = await this.signed("GET", `/v1/balance/${userId}`);
    if (res.status !== 200) throw new Error(`balance ${res.status}`);
    return res.json();
  }

  // ------------------------------------------------------------------------------------------------------
  // Payments

  async checkout(userId: string, productId: string): Promise<Response> {
    return this.browser("POST", "/v1/checkout", { userId, body: { productId } });
  }

  /** The customer pays at Razorpay (captured unless told otherwise). Returns the payment. */
  pay(orderId: string, opts: { amount?: number; status?: string; currency?: string } = {}): RzpPayment {
    const order = this.rzpOrders.get(orderId);
    if (!order) throw new Error(`no such razorpay order ${orderId}`);
    const p: RzpPayment = {
      id: `pay_T${(++seq).toString(36)}${Math.random().toString(36).slice(2, 8)}`,
      order_id: orderId,
      amount: opts.amount ?? order.amount,
      currency: opts.currency ?? order.currency,
      status: opts.status ?? "captured",
      amount_refunded: 0,
      captured: (opts.status ?? "captured") === "captured",
    };
    this.rzpPayments.set(p.id, p);
    return p;
  }

  async paymentSignature(orderId: string, paymentId: string, secret = RZP_KEY_SECRET): Promise<string> {
    return hmacHex(secret, `${orderId}|${paymentId}`);
  }

  async webhook(event: string, payload: Record<string, unknown>, opts: { eventId?: string; secret?: string; signature?: string } = {}): Promise<Response> {
    const raw = JSON.stringify({ entity: "event", account_id: "acc_test", event, contains: Object.keys(payload), payload, created_at: Math.floor(this.now / 1000) });
    const signature = opts.signature ?? (await hmacHex(opts.secret ?? WEBHOOK_SECRET, raw));
    return this.app.fetch(
      new Request("https://ledger.test/v1/webhooks/razorpay", {
        method: "POST",
        headers: { "content-type": "application/json", "x-razorpay-signature": signature, "x-razorpay-event-id": opts.eventId ?? `evt_${(++seq).toString(36)}${Math.random().toString(36).slice(2, 8)}` },
        body: raw,
      }),
      this.env,
    );
  }

  paymentPayload(p: RzpPayment): Record<string, unknown> {
    return { payment: { entity: { entity: "payment", ...p } } };
  }

  orderPaidPayload(p: RzpPayment): Record<string, unknown> {
    const o = this.rzpOrders.get(p.order_id)!;
    return { ...this.paymentPayload(p), order: { entity: { entity: "order", id: o.id, amount: o.amount, amount_paid: p.amount, status: "paid", receipt: o.receipt } } };
  }

  /** Checkout, pay and deliver order.paid. Returns the Razorpay order and payment. */
  async buy(userId: string, productId: string): Promise<{ orderId: string; payment: RzpPayment }> {
    const res = await this.checkout(userId, productId);
    if (res.status !== 200) throw new Error(`checkout ${res.status} ${await res.text()}`);
    const { orderId } = (await res.json()) as { orderId: string };
    const payment = this.pay(orderId);
    const hook = await this.webhook("order.paid", this.orderPaidPayload(payment));
    if (hook.status !== 200) throw new Error(`webhook ${hook.status} ${await hook.text()}`);
    return { orderId, payment };
  }

  // ------------------------------------------------------------------------------------------------------
  // Direct database helpers

  /** Adds top-up credits without a purchase (a journaled 'adjust' row), creating the account if needed. */
  async fundTopup(userId: string, credits: number): Promise<void> {
    await this.env.DB.batch([
      this.env.DB.prepare(Q.ENSURE_ACCOUNT).bind(userId, this.now),
      this.env.DB.prepare(Q.ADJUST_ENTRY).bind(userId, credits, `adjust:test:${(++seq).toString(36)}${Math.random().toString(36).slice(2)}`, "test", "fund", this.now),
    ]);
  }

  account(userId: string): Promise<AccountRow | null> {
    return this.ledger.getAccount(userId);
  }

  cron(): Promise<void> {
    return this.app.scheduled(null, this.env);
  }

  /**
   * Runs the cron's incremental audit and the full audit, and fails the check if either one does: every test
   * that audits exercises the incremental checkpoints against the ground truth.
   */
  async audit(): Promise<AuditReport> {
    const incremental = await this.ledger.audit(this.now);
    const full = await this.ledger.auditFull();
    return {
      ...full,
      mismatches: [...incremental.mismatches.map((m) => ({ ...m, audit: "incremental" })), ...full.mismatches],
      holdStateMismatches: Math.max(incremental.holdStateMismatches, full.holdStateMismatches),
      holdsWithoutEntry: Math.max(incremental.holdsWithoutEntry, full.holdsWithoutEntry),
      ok: incremental.ok && full.ok && !incremental.skipped && incremental.behind === 0,
    };
  }

  /** Rows written by batches recorded since `from` (an index into this.batches). */
  rowsWrittenSince(from: number): number {
    return this.batches.slice(from).reduce((n, b) => n + b.rowsWritten, 0);
  }
}

export async function body(res: Response): Promise<Record<string, any>> {
  return (await res.json()) as Record<string, any>;
}
