/**
 * Regression tests for the abuse findings of the ledger review: farming daily credits, checkout spam, Razorpay
 * polling, storage growth, audit reads and the worker-side client.
 */
import { describe, expect, it } from "vitest";
import { InsufficientCredits, LedgerClient, LedgerConflict, LedgerUnavailable } from "../../../lib/billing/ledger-client";
import { domainCapKey, ipKeys, isClerkTestEmail, isDisposableDomain, normaliseEmail } from "../../src/identity";
import { Ledger } from "../../src/ledger";
import { MAX_META_CHARS } from "../../src/routes/holds";
import * as Q from "../../src/sql";
import { DAY, HMAC_SECRET, HOUR, World, body, hid, uid } from "./helpers";

const clerkCalls = (w: World, user: string) => w.calls.filter((c) => c.url === `https://api.clerk.com/v1/users/${user}`).length;
const rzpCalls = (w: World) => w.calls.filter((c) => c.url.startsWith("https://api.razorpay.com/")).length;
const rzpOrdersCreated = (w: World) => w.calls.filter((c) => c.method === "POST" && c.url === "https://api.razorpay.com/v1/orders").length;
const NO_LIMITS = { perIpPerMinute: 100_000, perUserPerMinute: 100_000 };

describe("F15 relay addresses, aliases and catch-all domains", () => {
  it("relay services are disposable; Proton, iCloud and Yahoo aliases fold into one identity", () => {
    for (const d of ["duck.com", "mozmail.com", "simplelogin.com", "simplelogin.fr", "aleeas.com", "slmail.me", "passmail.net", "addy.io", "anonaddy.com", "privaterelay.appleid.com", "relay.firefox.com"]) {
      expect(isDisposableDomain(d), d).toBe(true);
    }
    expect(isDisposableDomain("gmail.com")).toBe(false);
    expect(normaliseEmail("John.Doe_1@protonmail.com")!.address).toBe("johndoe1@proton.me");
    expect(normaliseEmail("john-doe1+shop@pm.me")!.address).toBe("johndoe1@proton.me");
    expect(normaliseEmail("someone@me.com")!.address).toBe("someone@icloud.com");
    expect(normaliseEmail("someone@mac.com")!.address).toBe("someone@icloud.com");
    expect(normaliseEmail("base-shopping@yahoo.co.in")!.address).toBe("base@yahoo.co.in");
    expect(isClerkTestEmail("someone+clerk_test@example.com")).toBe(true);
    expect(domainCapKey("gmail.com")).toBeNull();
    expect(domainCapKey("mail.catchall.example")).toBe("catchall.example");
    expect(domainCapKey("a.firm.co.in")).toBe("firm.co.in");
    expect(ipKeys("2001:db8:abcd:12ff::1")).toEqual({ host: "2001:0db8:abcd:12ff::/64", net: "2001:0db8:abcd:1200::/56", wide: "2001:0db8:abcd::/48", v6: true });
    expect(ipKeys("::ffff:192.0.2.7")).toEqual({ host: "192.0.2.7", net: "192.0.2.0/24", wide: null, v6: false });
    expect(ipKeys("not an ip").host).toBe("unknown");
  });

  it("a duck.com alias gets no daily credits", async () => {
    const w = await World.create();
    expect((await w.signUp(uid(), "random-words-1@duck.com")).daily).toMatchObject({ eligible: false, status: "disposable" });
  });

  it("one custom domain gets a few new eligible accounts a day; big webmail providers are not capped", async () => {
    const w = await World.create({ NEW_ELIGIBLE_PER_DOMAIN_PER_DAY: "3" });
    const custom: string[] = [];
    for (let i = 0; i < 5; i++) custom.push((await w.signUp(uid(), `buyer${i}@${i % 2 ? "mx." : ""}catchall-example.org`)).daily.status);
    expect(custom).toEqual(["eligible", "eligible", "eligible", "ip_limit", "ip_limit"]);
    const webmail: string[] = [];
    for (let i = 0; i < 5; i++) webmail.push((await w.signUp(uid(), `real.person${i}@gmail.com`)).daily.status);
    expect(webmail).toEqual(Array(5).fill("eligible"));
    expect(w.logs.filter((l) => l.event === "eligibility_capped")).toHaveLength(2);
  });

  it("the site-wide cap on new eligible accounts per day holds and logs an error", async () => {
    const w = await World.create({ NEW_ELIGIBLE_PER_DAY: "3" });
    const out: string[] = [];
    for (let i = 0; i < 5; i++) out.push((await w.signUp(uid())).daily.status);
    expect(out).toEqual(["eligible", "eligible", "eligible", "ip_limit", "ip_limit"]);
    expect(w.logs.find((l) => l.event === "eligibility_day_cap_reached")).toMatchObject({ level: "error", claimsToday: 3 });
  });
});

describe("F20 the first eligibility check is single-flight", () => {
  it("30 concurrent first visits of a new account ask Clerk once", async () => {
    const w = await World.create();
    const u = uid();
    w.clerk.set(u, { email: `${u}@example.com` });
    const res = await Promise.all(Array.from({ length: 30 }, () => w.browser("GET", "/v1/me", { userId: u, ip: "192.0.2.150" })));
    expect(res.map((r) => r.status)).toEqual(Array(30).fill(200));
    expect(clerkCalls(w, u)).toBe(1);
    expect((await w.me(u, "192.0.2.150")).daily).toMatchObject({ eligible: true, status: "eligible" });
    expect(clerkCalls(w, u)).toBe(1);
  });

  it("the per-IP cap still holds under concurrency", async () => {
    const w = await World.create();
    const users = Array.from({ length: 20 }, () => uid());
    for (const u of users) w.clerk.set(u, { email: `${u}@example.com` });
    const out = await Promise.all(users.map((u) => w.browser("GET", "/v1/me", { userId: u, ip: "192.0.2.151" })));
    const bodies = await Promise.all(out.map((r) => r.json() as Promise<Record<string, any>>));
    expect(bodies.filter((b) => b.daily?.eligible).length).toBe(5);
  });
});

describe("F18 checkout caps cannot be raced and also cover the IP and the whole site", () => {
  it("50 concurrent checkouts from one user create at most 10 orders, each with one Razorpay order", async () => {
    const w = await World.create({}, NO_LIMITS);
    const u = uid();
    await w.signUp(u);
    // Several products at once: a repeat of one that already has an open order may be offered that order again.
    const products = ["topup-100", "topup-275", "topup-600", "plan-starter", "plan-plus", "plan-pro"];
    const res = await Promise.all(Array.from({ length: 50 }, (_, i) => w.checkout(u, products[i % products.length]!)));
    const statuses = res.map((r) => r.status);
    expect(statuses.every((s) => s === 200 || s === 429)).toBe(true);
    const n = await w.env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE user_id = ?1").bind(u).first<{ n: number }>();
    expect(n!.n).toBeLessThanOrEqual(10);
    expect(rzpOrdersCreated(w)).toBe(n!.n);
    const limited = res.find((r) => r.status === 429);
    if (limited) expect(limited.headers.get("Retry-After")).toBe("600");
    // Answered 200 always means an order that exists (a new one, or an open one offered again).
    const ids = new Set(await Promise.all(res.filter((r) => r.status === 200).map(async (r) => (await body(r)).orderId as string)));
    for (const id of ids) expect(w.rzpOrders.has(id)).toBe(true);
  });

  it("accounts behind one IP share its daily checkout cap", async () => {
    const w = await World.create({ CHECKOUTS_PER_IP_PER_DAY: "3" });
    const statuses: number[] = [];
    let last: Response | null = null;
    for (let i = 0; i < 5; i++) {
      const u = uid();
      await w.signUp(u);
      last = await w.browser("POST", "/v1/checkout", { userId: u, ip: "192.0.2.80", body: { productId: "topup-100" } });
      statuses.push(last.status);
    }
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(last!.headers.get("Retry-After")).toBe("3600");
    expect(w.logs.find((l) => l.event === "checkout_capped")).toMatchObject({ ipDay: 3 });
    const other = uid();
    await w.signUp(other);
    expect((await w.browser("POST", "/v1/checkout", { userId: other, ip: "192.0.2.81", body: { productId: "topup-100" } })).status).toBe(200);
  });

  it("the site-wide daily checkout cap answers 503 CHECKOUT_BUSY and logs an error, then resets the next day", async () => {
    const w = await World.create({ CHECKOUTS_PER_DAY: "2" });
    const res: Response[] = [];
    for (let i = 0; i < 3; i++) {
      const u = uid();
      await w.signUp(u);
      res.push(await w.checkout(u, "topup-100"));
    }
    expect(res.map((r) => r.status)).toEqual([200, 200, 503]);
    expect((await body(res[2]!)).code).toBe("CHECKOUT_BUSY");
    expect(w.logs.find((l) => l.event === "checkout_day_cap_reached")).toMatchObject({ level: "error", checkoutsToday: 2 });
    expect(rzpOrdersCreated(w)).toBe(2);
    w.advance(DAY);
    const u = uid();
    await w.signUp(u);
    expect((await w.checkout(u, "topup-100")).status).toBe(200);
  });
});

describe("F19 order polling asks Razorpay at most every 10 seconds, and only for recent unpaid orders", () => {
  it("a burst of polls makes one Razorpay call; old and failed orders make none", async () => {
    const w = await World.create({}, NO_LIMITS);
    const u = uid();
    await w.signUp(u);
    const { orderId } = await body(await w.checkout(u, "topup-100"));
    const poll = async () => {
      const res = await w.browser("GET", `/v1/orders/${orderId}`, { userId: u });
      expect(res.status).toBe(200);
      return body(res);
    };
    let before = rzpCalls(w);
    for (let i = 0; i < 50; i++) expect((await poll()).status).toBe("pending");
    expect(rzpCalls(w) - before).toBe(1);

    w.advance(10_001);
    before = rzpCalls(w);
    await poll();
    await poll();
    expect(rzpCalls(w) - before).toBe(1);

    // Paid meanwhile: the next allowed poll finds the payment and grants it.
    w.pay(orderId);
    w.advance(10_001);
    expect(await poll()).toMatchObject({ status: "paid", credits: 100 });
    before = rzpCalls(w);
    await poll();
    expect(rzpCalls(w) - before).toBe(0);

    // An order older than an hour, or one that failed, is left to the cron and the webhook.
    const { orderId: old } = await body(await w.checkout(u, "topup-275"));
    w.advance(HOUR + 1000);
    before = rzpCalls(w);
    for (let i = 0; i < 5; i++) expect((await w.browser("GET", `/v1/orders/${old}`, { userId: u })).status).toBe(200);
    expect(rzpCalls(w) - before).toBe(0);
    const { orderId: failed } = await body(await w.checkout(u, "topup-600"));
    await w.env.DB.prepare("UPDATE orders SET status = 'failed', next_check_at = NULL WHERE order_id = ?1").bind(failed).run();
    before = rzpCalls(w);
    const res = await w.browser("GET", `/v1/orders/${failed}`, { userId: u });
    expect(await body(res)).toMatchObject({ status: "failed" });
    expect(rzpCalls(w) - before).toBe(0);
  });
});

describe("F21 storage stays bounded", () => {
  it("hold meta above 256 JSON characters is refused", async () => {
    const w = await World.create();
    const u = uid();
    await w.signUp(u);
    const big = await w.reserve(u, hid(), 1, { meta: { f: "x".repeat(MAX_META_CHARS) } });
    expect(big.status).toBe(400);
    expect((await body(big)).code).toBe("BAD_META");
    expect((await w.reserve(u, hid(), 1, { meta: { f: "x".repeat(200) } })).status).toBe(200);
  });

  it("the daily cron prunes webhook deliveries older than 90 days and logs the database size", async () => {
    const w = await World.create();
    const old = Date.UTC(2026, 8, 1);
    await w.env.DB.batch([
      ...[0, 1, 2].map((i) => w.env.DB.prepare(Q.WEBHOOK_RECORD).bind(`evt_old${i}`, "order.paid", "processed", null, old + i)),
      w.env.DB.prepare(Q.WEBHOOK_RECORD).bind("evt_recent1", "order.paid", "processed", null, w.now - DAY),
    ]);
    await w.cron(); // 06:00 UTC: not the daily run
    expect(w.logs.some((l) => l.event === "ledger_housekeeping")).toBe(false);
    w.now = Date.UTC(2026, 11, 10, 21, 5, 0);
    await w.cron();
    const ids = (await w.env.DB.prepare("SELECT id FROM webhook_events ORDER BY id").all<{ id: string }>()).results.map((r) => r.id);
    expect(ids).toEqual(["evt_recent1"]);
    const hk = w.logs.find((l) => l.event === "ledger_housekeeping");
    expect(hk).toMatchObject({ level: "info", webhookEventsPruned: 3 });
    expect(hk!.dbBytes).toBeGreaterThan(0);
  });
});

describe("F23 the daily audit reads paid orders only", () => {
  it("2,000 abandoned orders add nothing to what the incremental audit reads", async () => {
    const w = await World.create();
    const u = uid();
    await w.signUp(u);
    await w.buy(u, "topup-100");
    let read = 0;
    const ledger = new Ledger(w.env.DB, { onBatch: (op, m) => (op === "audit" ? (read = m.rowsRead) : undefined) });
    await ledger.audit(w.now);
    await ledger.audit(w.now + 1);
    const quiet = read;
    await w.env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
       INSERT INTO orders (id, user_id, product_id, kind, amount_paise, currency, credits, days, mode, catalog_version, status, created_at)
       SELECT 'ord_spam_' || printf('%06d', i), ?1, 'topup-100', 'topup', 9900, 'INR', 100, NULL, 'live', 1, 'failed', ?2 FROM n`,
    )
      .bind(u, w.now - 3 * DAY)
      .run();
    const orders = await w.env.DB.prepare("SELECT COUNT(*) AS n FROM orders").first<{ n: number }>();
    expect(orders!.n).toBe(2001);
    const report = await ledger.audit(w.now + 2);
    expect(quiet).toBeGreaterThan(0);
    expect(read - quiet).toBeLessThan(20);
    expect(report).toMatchObject({ ok: true, paidOrders: 1, grantingPayments: 1, grantEntries: 1 });
  });
});

function clientFor(w: World, fetchImpl?: typeof fetch) {
  return new LedgerClient({
    url: "https://ledger.test",
    secret: HMAC_SECRET,
    now: () => w.now,
    sleep: async () => undefined,
    fetchImpl: fetchImpl ?? ((input, init) => w.app.fetch(new Request(input as RequestInfo, { ...init, redirect: "manual" }), w.env)),
  });
}

describe("F22 the ledger client against the Worker", () => {
  it("reserving a settled hold id again fails with HOLD_CLOSED instead of looking like a new hold", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const c = clientFor(w);
    const id = "tts_abc123:1";
    await c.reserve(id, user, 3, "tts");
    await c.release(id);
    const err = await c.reserve(id, user, 3, "tts").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerConflict);
    expect(err).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "released" } });
    expect((await w.balance(user)).balance).toMatchObject({ total: 10, held: 0 });
  });

  it("when every answer is lost the client releases the hold it may have created", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    let attempts = 0;
    const lossy: typeof fetch = async (input, init) => {
      attempts++;
      await w.app.fetch(new Request(input as RequestInfo, { ...init, redirect: "manual" }), w.env); // the ledger commits...
      throw new TypeError("socket hang up"); // ...but the answer never arrives
    };
    const err = await clientFor(w, lossy).reserve("dub_q1:1", user, 10, "dub").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect(attempts).toBe(4); // three reserve attempts, then one release
    expect((await w.balance(user)).balance).toMatchObject({ total: 10, held: 0 });
  });

  it("a 402 for a user who never opened the site says so", async () => {
    const w = await World.create();
    const err = await clientFor(w).reserve("ups_new1:1", uid(), 2, "upscale").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InsufficientCredits);
    expect(err).toMatchObject({ required: 2, balance: 0, reason: "no_account" });
  });
});
