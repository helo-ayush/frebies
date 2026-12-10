import { describe, expect, it } from "vitest";
import { DAY, HOUR, World, body, hid, uid } from "./helpers";

describe("idempotency", () => {
  it("reserve: the same request returns the same hold; a different one with that id is a conflict", async () => {
    const w = await World.create();
    const user = uid();
    const other = uid();
    await w.signUp(user);
    await w.signUp(other);
    const h = hid();
    const first = await body(await w.reserve(user, h, 4));
    w.advance(1000);
    const again = await w.reserve(user, h, 4);
    expect(again.status).toBe(200);
    const second = await body(again);
    expect(second.hold).toEqual(first.hold);
    expect((await w.account(user))!.held).toBe(4);

    for (const res of [await w.reserve(user, h, 5), await w.reserve(other, h, 4), await w.reserve(user, h, 4, { tool: "vocal" })]) {
      expect(res.status).toBe(409);
      expect((await body(res)).code).toBe("HOLD_CONFLICT");
    }
    expect((await w.account(user))!.held).toBe(4);
    expect((await w.account(other))!.held).toBe(0);
  });

  it("capture and release are idempotent, and a settled hold cannot be settled another way", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const a = hid();
    await w.reserve(user, a, 6);
    const c1 = await body(await w.capture(a, 2));
    const c2 = await w.capture(a, 2);
    expect(c2.status).toBe(200);
    expect((await body(c2)).balance).toEqual(c1.balance);
    const mismatch = await w.capture(a, 3);
    expect(mismatch.status).toBe(409);
    expect(await body(mismatch)).toMatchObject({ code: "CAPTURE_MISMATCH", hold: { state: "captured", captured: 2 } });
    const relAfterCapture = await w.release(a);
    expect(relAfterCapture.status).toBe(409);
    expect((await body(relAfterCapture)).code).toBe("HOLD_CLOSED");

    const b = hid();
    await w.reserve(user, b, 3);
    expect((await w.release(b)).status).toBe(200);
    expect((await w.release(b)).status).toBe(200);
    const capAfterRelease = await w.capture(b, 1);
    expect(capAfterRelease.status).toBe(409);
    expect(await body(capAfterRelease)).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "released" } });

    const c = hid();
    await w.reserve(user, c, 2);
    const tooMuch = await w.capture(c, 3);
    expect(tooMuch.status).toBe(400);
    expect((await body(tooMuch)).code).toBe("AMOUNT_EXCEEDS_HOLD");
    expect((await w.capture("no-such-hold-1", 1)).status).toBe(404);
    expect((await w.release("no-such-hold-1")).status).toBe(404);

    // A repeated reserve after settlement does not charge again: 409 HOLD_CLOSED with the settled hold, so a
    // worker cannot mistake it for a fresh reservation.
    const againRes = await w.reserve(user, b, 3);
    expect(againRes.status).toBe(409);
    const again = await body(againRes);
    expect(again.code).toBe("HOLD_CLOSED");
    expect(again.hold.state).toBe("released");
    expect((await w.account(user))!.daily_remaining).toBe(10 - 2 - 2);
    expect((await w.audit()).ok).toBe(true);
  });

  it("an abandoned hold expires on the cron and its credits come back; capture afterwards is refused", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const h = hid();
    const r = await body(await w.reserve(user, h, 5, { ttlSec: 60 }));
    expect(r.hold.expiresAt).toBe(w.now + 60_000);
    w.advance(50_000);
    const ext = await body(await w.extend([h, "missing-hold-1"], 600));
    expect(ext.holds).toEqual([
      { id: h, state: "active", expiresAt: w.now + 600_000 },
      { id: "missing-hold-1", state: "missing", expiresAt: null },
    ]);
    w.advance(601_000);
    // Overdue but not yet swept: heartbeats can no longer revive it.
    const late = await body(await w.extend([h], 600));
    expect(late.holds[0]).toMatchObject({ id: h, state: "expired" });
    await w.cron();
    const a = (await w.account(user))!;
    expect([a.daily_remaining, a.held]).toEqual([10, 0]);
    const cap = await w.capture(h, 5);
    expect(cap.status).toBe(409);
    expect(await body(cap)).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "expired" } });
    expect((await w.release(h)).status).toBe(200);
    expect((await w.audit()).ok).toBe(true);
  });

  it("a reserve expires the user's overdue holds first, without waiting for the cron", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    await w.reserve(user, hid(), 10, { ttlSec: 30 });
    expect((await w.reserve(user, hid(), 1)).status).toBe(402);
    w.advance(31_000);
    expect((await w.reserve(user, hid(), 10)).status).toBe(200);
  });

  it("heartbeats never push a hold past 24 hours from its creation", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const h = hid();
    const r = await body(await w.reserve(user, h, 1, { ttlSec: 3600 }));
    const createdAt = r.hold.createdAt as number;
    for (let i = 0; i < 30; i++) {
      w.advance(50 * 60_000);
      await w.extend([h], 86_400);
    }
    const hold = await w.ledger.getHold(h);
    expect(hold!.expires_at).toBe(createdAt + DAY);
  });

  it("grants a purchase once: replayed, duplicated and concurrent webhooks, plus checkout verify", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const res = await w.checkout(user, "topup-100");
    const { orderId } = await body(res);
    const p = w.pay(orderId);

    const first = await w.webhook("payment.captured", w.paymentPayload(p), { eventId: "evt_same_1" });
    expect(await body(first)).toMatchObject({ ok: true, status: "processed" });
    const replay = await w.webhook("payment.captured", w.paymentPayload(p), { eventId: "evt_same_1" });
    expect(await body(replay)).toMatchObject({ ok: true, duplicate: true });
    await Promise.all([
      ...Array.from({ length: 10 }, () => w.webhook("order.paid", w.orderPaidPayload(p))),
      ...Array.from({ length: 5 }, () => w.webhook("order.paid", w.orderPaidPayload(p), { eventId: "evt_same_2" })),
    ]);
    const verify = await w.browser("POST", "/v1/checkout/verify", {
      userId: user,
      body: { razorpay_order_id: orderId, razorpay_payment_id: p.id, razorpay_signature: await w.paymentSignature(orderId, p.id) },
    });
    expect(verify.status).toBe(200);
    expect(await body(verify)).toMatchObject({ status: "paid", credits: 100, balance: { topup: 100 } });

    expect((await w.balance(user)).balance.topup).toBe(100);
    const n = await w.env.DB.prepare("SELECT COUNT(*) AS n FROM payments WHERE user_id = ?1").bind(user).first<{ n: number }>();
    expect(n!.n).toBe(1);
    const audit = await w.audit();
    expect(audit.ok).toBe(true);
  });

  it("concurrent replays of a plan purchase extend the plan once", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const { orderId } = await body(await w.checkout(user, "plan-pro"));
    const p = w.pay(orderId);
    await Promise.all(Array.from({ length: 12 }, (_, i) => w.webhook(i % 2 ? "order.paid" : "payment.captured", i % 2 ? w.orderPaidPayload(p) : w.paymentPayload(p))));
    const a = (await w.account(user))!;
    expect(a.plan_remaining).toBe(1100);
    expect(a.plan_expires_at).toBe(w.now + 30 * DAY);
    w.advance(HOUR);
    await w.webhook("order.paid", w.orderPaidPayload(p));
    expect((await w.account(user))!.plan_expires_at).toBe(a.plan_expires_at);
  });
});
