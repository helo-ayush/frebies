/**
 * Regression tests for the ledger findings of the billing review: unpaid orders that cost nothing to make or
 * poll (site-wide checkout cap, Razorpay traffic) and the history cursor that carried the journal row id.
 */
import { describe, expect, it } from "vitest";
import { base64UrlToBytes, utf8 } from "../../src/crypto";
import { MIN, World, body, hid, uid } from "./helpers";

const rzpCalls = (w: World) => w.calls.filter((c) => c.url.startsWith("https://api.razorpay.com/")).length;
const rzpOrdersCreated = (w: World) => w.calls.filter((c) => c.method === "POST" && c.url === "https://api.razorpay.com/v1/orders").length;
const NO_LIMITS = { perIpPerMinute: 100_000, perUserPerMinute: 100_000 };

async function checkoutFrom(w: World, userId: string, ip: string, productId = "topup-100"): Promise<Response> {
  return w.browser("POST", "/v1/checkout", { userId, ip, body: { productId } });
}

describe("unpaid orders are offered again instead of piling up", () => {
  it("the same product within 15 minutes gets the same Razorpay order and counts once", async () => {
    const w = await World.create({ CHECKOUTS_PER_IP_PER_DAY: "2" }, NO_LIMITS);
    const u = uid();
    await w.signUp(u);
    const first = await body(await w.checkout(u, "topup-100"));
    for (let i = 0; i < 20; i++) {
      const again = await w.checkout(u, "topup-100");
      expect(again.status).toBe(200);
      expect(await body(again)).toMatchObject({ orderId: first.orderId, amount: 9_900, productId: "topup-100", credits: 100 });
    }
    expect(rzpOrdersCreated(w)).toBe(1);
    const rows = await w.env.DB.prepare("SELECT COUNT(*) AS n FROM orders WHERE user_id = ?1").bind(u).first<{ n: number }>();
    expect(rows!.n).toBe(1);
    // Another product is a new order (and the per-IP cap of 2 a day is now full).
    expect((await w.checkout(u, "topup-275")).status).toBe(200);
    expect((await w.checkout(u, "topup-600")).status).toBe(429);
    // Past the 15 minutes a new checkout of the same product is a new order again (here refused by the full IP cap).
    w.advance(16 * MIN);
    expect((await w.checkout(u, "topup-100")).status).toBe(429);
    w.setEnv({ CHECKOUTS_PER_IP_PER_DAY: "60" });
    const later = await body(await w.checkout(u, "topup-100"));
    expect(later.orderId).not.toBe(first.orderId);
    expect(rzpOrdersCreated(w)).toBe(3);
  });
});

describe("checkout caps cover networks, not only single addresses", () => {
  it("IPv6 /64s of one /56 and one /48 share their caps; an IPv4 /24 shares one too", async () => {
    // Per IP 2 a day: so 4 per IPv6 /56, 8 per IPv6 /48 and 8 per IPv4 /24.
    const w = await World.create({ CHECKOUTS_PER_IP_PER_DAY: "2" }, NO_LIMITS);
    const statuses: number[] = [];
    const buyAt = async (ip: string) => {
      const u = uid();
      await w.signUp(u);
      const res = await checkoutFrom(w, u, ip);
      statuses.push(res.status);
      return res;
    };
    // Five /64s in 2001:db8:ab:00xx::/56.
    for (let i = 0; i < 5; i++) await buyAt(`2001:db8:ab:${(0x10 + i).toString(16)}::1`);
    expect(statuses).toEqual([200, 200, 200, 200, 429]);
    expect(w.logs.find((l) => l.event === "checkout_capped")).toMatchObject({ netDay: 4 });
    // Another /56 of the same /48 takes it to the /48's 8, and a third /56 is refused.
    statuses.length = 0;
    for (let i = 0; i < 4; i++) await buyAt(`2001:db8:ab:${(0x100 + i).toString(16)}::1`);
    await buyAt("2001:db8:ab:200::1");
    expect(statuses).toEqual([200, 200, 200, 200, 429]);
    // A different /48 is unaffected.
    statuses.length = 0;
    await buyAt("2001:db8:cd:10::1");
    expect(statuses).toEqual([200]);

    statuses.length = 0;
    for (let i = 1; i <= 9; i++) await buyAt(`198.18.7.${i}`);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 200, 200, 429]);
    expect((await checkoutFrom(w, (await w.signUp(uid())).userId, "198.18.8.1")).status).toBe(200);
  });
});

describe("the site-wide checkout cap", () => {
  it("warns at half and at 80 %, and never holds back someone who has paid before", async () => {
    const w = await World.create({ CHECKOUTS_PER_DAY: "10" }, NO_LIMITS);
    const payer = uid();
    await w.signUp(payer);
    await w.buy(payer, "topup-100");
    for (let i = 0; i < 9; i++) {
      const u = uid();
      await w.signUp(u);
      expect((await checkoutFrom(w, u, `192.0.2.${i + 1}`)).status).toBe(200);
    }
    const near = w.logs.filter((l) => l.event === "checkout_day_cap_near");
    expect(near.map((l) => [l.level, l.checkoutsToday])).toEqual([
      ["warn", 5],
      ["error", 8],
    ]);
    // Full: a new buyer is turned away...
    const stranger = uid();
    await w.signUp(stranger);
    const busy = await checkoutFrom(w, stranger, "192.0.2.77");
    expect(busy.status).toBe(503);
    expect((await body(busy)).code).toBe("CHECKOUT_BUSY");
    // ...but the earlier buyer can still buy.
    const again = await checkoutFrom(w, payer, "192.0.2.78", "topup-275");
    expect(again.status).toBe(200);
  });
});

describe("order polling asks Razorpay only near a real payment attempt", () => {
  it("not after 15 minutes, again after a signed payment reached verify, and at most every 10 s per user", async () => {
    const w = await World.create({}, NO_LIMITS);
    const u = uid();
    await w.signUp(u);
    const a = (await body(await w.checkout(u, "topup-100"))).orderId as string;
    const b = (await body(await w.checkout(u, "topup-275"))).orderId as string;
    const poll = (orderId: string) => w.browser("GET", `/v1/orders/${orderId}`, { userId: u });

    // Two open orders of one user: one Razorpay call per 10 s for the user, not one per order.
    let before = rzpCalls(w);
    for (let i = 0; i < 10; i++) {
      expect((await poll(a)).status).toBe(200);
      expect((await poll(b)).status).toBe(200);
    }
    expect(rzpCalls(w) - before).toBe(1);
    w.advance(10_001);
    before = rzpCalls(w);
    await poll(b);
    await poll(a);
    expect(rzpCalls(w) - before).toBe(1);

    // 16 minutes later the orders are left to the webhook and the cron...
    w.advance(16 * MIN);
    before = rzpCalls(w);
    for (let i = 0; i < 5; i++) await poll(a);
    expect(rzpCalls(w) - before).toBe(0);
    // ...until a payment signed by Razorpay reaches checkout/verify (here: authorized, not yet captured).
    const p = w.pay(a, { status: "authorized" });
    const verify = await w.browser("POST", "/v1/checkout/verify", {
      userId: u,
      body: { razorpay_order_id: a, razorpay_payment_id: p.id, razorpay_signature: await w.paymentSignature(a, p.id) },
    });
    expect(verify.status).toBe(202);
    w.advance(10_001);
    p.status = "captured";
    p.captured = true;
    expect(await body(await poll(a))).toMatchObject({ status: "paid", credits: 100 });
    // A forged signature opens no window.
    const forged = await w.browser("POST", "/v1/checkout/verify", {
      userId: u,
      body: { razorpay_order_id: b, razorpay_payment_id: "pay_Forged0001", razorpay_signature: "0".repeat(64) },
    });
    expect(forged.status).toBe(400);
    w.advance(10_001);
    before = rzpCalls(w);
    await poll(b);
    expect(rzpCalls(w) - before).toBe(0);
  });
});

describe("the history cursor", () => {
  it("is opaque, works only for its own user, and still pages through every row", async () => {
    const w = await World.create({}, NO_LIMITS);
    const u = uid();
    await w.signUp(u);
    await w.fundTopup(u, 500);
    for (let i = 0; i < 60; i++) {
      const h = hid();
      await w.reserve(u, h, 1);
      await w.capture(h, 1);
    }
    const page1 = await body(await w.browser("GET", "/v1/history", { userId: u }));
    expect(page1.items).toHaveLength(50);
    const cursor = page1.nextCursor as string;
    expect(typeof cursor).toBe("string");
    // It no longer decodes to "h<journal row id>".
    const raw = base64UrlToBytes(cursor);
    expect(raw).not.toBeNull();
    expect(utf8(raw!)).not.toMatch(/^h\d+$/);
    const page2 = await body(await w.browser("GET", `/v1/history?cursor=${cursor}`, { userId: u }));
    const all = [...page1.items, ...page2.items];
    // daily grant + funding + 60 x (hold, capture) = 122 rows; the second page ends without a cursor.
    expect(page2.items.length).toBeGreaterThan(0);
    const page3 = page2.nextCursor ? await body(await w.browser("GET", `/v1/history?cursor=${page2.nextCursor}`, { userId: u })) : { items: [], nextCursor: null };
    expect(all.length + page3.items.length).toBe(122);
    expect(page3.nextCursor).toBeNull();
    // Another user's cursor, a changed one and the old plain format are refused.
    const other = uid();
    await w.signUp(other);
    expect((await w.browser("GET", `/v1/history?cursor=${cursor}`, { userId: other })).status).toBe(400);
    const flipped = `${cursor.slice(0, -2)}${cursor.endsWith("AA") ? "AB" : "AA"}`;
    expect((await w.browser("GET", `/v1/history?cursor=${flipped}`, { userId: u })).status).toBe(400);
    expect((await w.browser("GET", "/v1/history?cursor=aDEyMw", { userId: u })).status).toBe(400);
  });
});
