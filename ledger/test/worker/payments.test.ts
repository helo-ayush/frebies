import { describe, expect, it } from "vitest";
import { ADMIN, HOUR, MIN, RZP_LIVE_KEY_ID, RZP_TEST_KEY_ID, WEBHOOK_SECRET, World, body, hid, uid } from "./helpers";

async function verify(w: World, user: string, orderId: string, paymentId: string, signature?: string): Promise<Response> {
  return w.browser("POST", "/v1/checkout/verify", {
    userId: user,
    body: { razorpay_order_id: orderId, razorpay_payment_id: paymentId, razorpay_signature: signature ?? (await w.paymentSignature(orderId, paymentId)) },
  });
}

const rzpOrdersCreated = (w: World) => w.calls.filter((c) => c.method === "POST" && c.url === "https://api.razorpay.com/v1/orders").length;

/** A user without daily credits, so balances below are purchases only. */
async function buyer(w: World): Promise<string> {
  const user = uid();
  await w.signUp(user, `${user}@mailinator.com`);
  return user;
}

describe("payment modes", () => {
  it("off: the catalog shows, checkout answers 503 PAYMENTS_OFF", async () => {
    const w = await World.create({ PAYMENTS_MODE: "off" });
    const user = await buyer(w);
    expect((await body(await w.browser("GET", "/v1/catalog"))).paymentsMode).toBe("off");
    expect((await w.me(user)).checkoutAvailable).toBe(false);
    const res = await w.checkout(user, "topup-100");
    expect(res.status).toBe(503);
    expect((await body(res)).code).toBe("PAYMENTS_OFF");
    expect(w.rzpOrders.size).toBe(0);
  });

  it("test: only ADMIN_USER_IDS can check out, and only with rzp_test_ keys", async () => {
    const w = await World.create({ PAYMENTS_MODE: "test", RAZORPAY_KEY_ID: RZP_TEST_KEY_ID });
    const user = await buyer(w);
    const denied = await w.checkout(user, "topup-100");
    expect(denied.status).toBe(503);
    expect((await body(denied)).code).toBe("PAYMENTS_OFF");
    await w.signUp(ADMIN);
    expect((await w.me(ADMIN)).checkoutAvailable).toBe(true);
    const ok = await w.checkout(ADMIN, "topup-100");
    expect(ok.status).toBe(200);
    expect(await body(ok)).toMatchObject({ keyId: RZP_TEST_KEY_ID, amount: 9900, currency: "INR", mode: "test" });

    w.setEnv({ RAZORPAY_KEY_ID: RZP_LIVE_KEY_ID });
    const wrongKeys = await w.checkout(ADMIN, "topup-100");
    expect(wrongKeys.status).toBe(503);
    expect((await body(wrongKeys)).code).toBe("PAYMENTS_MISCONFIGURED");
  });

  it("live: everyone can check out with rzp_live_ keys; test keys are refused", async () => {
    const w = await World.create({ PAYMENTS_MODE: "live" });
    const user = await buyer(w);
    const res = await w.checkout(user, "plan-plus");
    expect(res.status).toBe(200);
    const b = await body(res);
    expect(b).toMatchObject({ keyId: RZP_LIVE_KEY_ID, amount: 29900, currency: "INR", productId: "plan-plus", credits: 450 });
    expect(b.orderId).toMatch(/^order_/);
    const order = w.rzpOrders.get(b.orderId)!;
    expect(order.notes).toEqual({ user_id: user, product_id: "plan-plus" });
    expect(order.receipt).toMatch(/^ord_[0-9a-f]{24}$/);

    w.setEnv({ RAZORPAY_KEY_ID: RZP_TEST_KEY_ID });
    expect((await body(await w.checkout(user, "plan-plus"))).code).toBe("PAYMENTS_MISCONFIGURED");
  });

  it("rejects unknown products and limits checkouts per user", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const bad = await w.checkout(user, "topup-999");
    expect(bad.status).toBe(400);
    expect((await body(bad)).code).toBe("UNKNOWN_PRODUCT");
    // Ten new orders in an hour: six products, then (past the 15 minutes an unpaid order is offered again) four more.
    const products = ["topup-100", "topup-275", "topup-600", "plan-starter", "plan-plus", "plan-pro"];
    for (const p of products) expect((await w.checkout(user, p)).status).toBe(200);
    w.advance(16 * MIN);
    for (const p of products.slice(0, 4)) expect((await w.checkout(user, p)).status).toBe(200);
    const limited = await w.checkout(user, "plan-plus");
    expect(limited.status).toBe(429);
    expect(limited.headers.get("Retry-After")).toBe("600");
    expect(rzpOrdersCreated(w)).toBe(10);
    w.advance(HOUR + MIN);
    expect((await w.checkout(user, "topup-100")).status).toBe(200);
  });

  it("marks the order failed when Razorpay is down", async () => {
    const w = await World.create();
    const user = await buyer(w);
    w.rzpDown = true;
    const res = await w.checkout(user, "topup-100");
    expect(res.status).toBe(502);
    const b = await body(res);
    expect(b.code).toBe("PAYMENT_PROVIDER_ERROR");
    expect(b.errorId).toMatch(/^[0-9a-f]{12}$/);
    const row = await w.env.DB.prepare("SELECT status FROM orders WHERE user_id = ?1").bind(user).first<{ status: string }>();
    expect(row!.status).toBe("failed");
  });
});

describe("checkout verify", () => {
  it("grants on a valid signature and a captured payment of the right amount", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "topup-275"));
    const p = w.pay(orderId);
    const res = await verify(w, user, orderId, p.id);
    expect(res.status).toBe(200);
    expect(await body(res)).toMatchObject({ status: "paid", productId: "topup-275", credits: 275, balance: { topup: 275, total: 275 } });
    const status = await body(await w.browser("GET", `/v1/orders/${orderId}`, { userId: user }));
    expect(status).toMatchObject({ status: "paid", credits: 275 });
  });

  it("refuses a forged signature, another user's order, and grants nothing", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const stranger = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "topup-100"));
    const p = w.pay(orderId);
    const forged = await verify(w, user, orderId, p.id, await w.paymentSignature(orderId, p.id, "not-the-key-secret"));
    expect(forged.status).toBe(400);
    expect((await body(forged)).code).toBe("BAD_SIGNATURE");
    // Even a correctly signed pair is refused when Razorpay says the payment belongs to another order.
    const second = await body(await w.checkout(user, "topup-275"));
    const p2 = w.pay(second.orderId);
    const swapped = await verify(w, user, orderId, p2.id);
    expect(swapped.status).toBe(400);
    expect((await body(swapped)).code).toBe("PAYMENT_MISMATCH");
    const unknown = await verify(w, user, orderId, "pay_DoesNotExist1");
    expect(unknown.status).toBe(400);
    expect((await body(unknown)).code).toBe("PAYMENT_NOT_FOUND");
    const notMine = await verify(w, stranger, orderId, p.id);
    expect(notMine.status).toBe(404);
    expect((await w.balance(user)).balance.total).toBe(0);
    expect((await w.balance(stranger)).balance.total).toBe(0);
  });

  it("a payment for a different amount is recorded, flagged and grants nothing", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "topup-600"));
    const p = w.pay(orderId, { amount: 100 });
    const res = await verify(w, user, orderId, p.id);
    expect(res.status).toBe(409);
    expect(await body(res)).toMatchObject({ code: "PAYMENT_NOT_GRANTED", flag: "amount_mismatch" });
    expect((await w.balance(user)).balance.total).toBe(0);
    expect(w.logs.some((l) => l.event === "payment_needs_refund")).toBe(true);
    const hook = await w.webhook("order.paid", w.orderPaidPayload(p));
    expect(hook.status).toBe(200);
    expect((await w.balance(user)).balance.total).toBe(0);
  });

  it("an authorized-but-not-captured payment is pending until Razorpay captures it", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "topup-100"));
    const p = w.pay(orderId, { status: "authorized" });
    const res = await verify(w, user, orderId, p.id);
    expect(res.status).toBe(202);
    expect((await body(res)).status).toBe("pending");
    expect((await body(await w.browser("GET", `/v1/orders/${orderId}`, { userId: user }))).status).toBe("pending");
    p.status = "captured";
    p.captured = true;
    w.advance(11_000); // order-status polls ask Razorpay at most every 10 s per order
    const done = await body(await w.browser("GET", `/v1/orders/${orderId}`, { userId: user }));
    expect(done).toMatchObject({ status: "paid", balance: { topup: 100 } });
  });
});

describe("webhooks", () => {
  it("rejects a forged or missing signature before reading the event", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "topup-100"));
    const p = w.pay(orderId);
    const wrongSecret = await w.webhook("order.paid", w.orderPaidPayload(p), { secret: "attacker-secret-0123456789abcdef" });
    expect(wrongSecret.status).toBe(400);
    const garbage = await w.webhook("order.paid", w.orderPaidPayload(p), { signature: "00".repeat(32) });
    expect(garbage.status).toBe(400);
    const missing = await w.webhook("order.paid", w.orderPaidPayload(p), { signature: "" });
    expect(missing.status).toBe(400);
    expect((await w.balance(user)).balance.total).toBe(0);
    w.setEnv({ RAZORPAY_WEBHOOK_SECRET: undefined });
    const unconfigured = await w.webhook("order.paid", w.orderPaidPayload(p), { secret: WEBHOOK_SECRET });
    expect(unconfigured.status).toBe(503);
    expect((await w.balance(user)).balance.total).toBe(0);
  });

  it("a second captured payment on a paid order grants nothing more and is flagged for refund", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await w.buy(user, "topup-100");
    const extra = w.pay(orderId);
    await w.webhook("payment.captured", w.paymentPayload(extra));
    expect((await w.balance(user)).balance.topup).toBe(100);
    const row = await w.ledger.payment(extra.id);
    expect(row).toMatchObject({ grants: 0, flag: "extra_payment" });
    expect((await w.audit()).paymentsToRefund).toBe(1);
  });

  it("ignores events for orders this ledger did not create", async () => {
    const w = await World.create();
    const res = await w.webhook("payment.captured", { payment: { entity: { id: "pay_Foreign1", order_id: "order_Foreign1", amount: 100, currency: "INR", status: "captured" } } });
    expect(await body(res)).toMatchObject({ ok: true, status: "ignored" });
  });

  it("refunds reverse the purchase, capped by what is left in its bucket", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-100");
    const h = hid();
    await w.reserve(user, h, 30);
    await w.capture(h, 30);
    const refund = (amount: number, refunded: number, id: string) =>
      w.webhook("refund.processed", {
        refund: { entity: { id, payment_id: payment.id, amount, currency: "INR", status: "processed" } },
        payment: { entity: { ...payment, amount_refunded: refunded, status: "refunded" } },
      });
    expect((await refund(9900, 9900, "rfnd_Full1")).status).toBe(200);
    expect((await w.balance(user)).balance.topup).toBe(0);
    const row = await w.ledger.payment(payment.id);
    expect(row!.refund_status).toBe("full");
    const history = await body(await w.browser("GET", "/v1/history", { userId: user }));
    expect(history.items[0]).toMatchObject({ kind: "reversal", reason: "refund", change: -70 });
    // A replay of the same refund changes nothing.
    await refund(9900, 9900, "rfnd_Full1");
    expect((await w.audit()).ok).toBe(true);
  });

  it("partial refunds reverse the matching share, never more than was granted", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-275"); // 275 credits for 24900 paise
    const refund = (amount: number, refunded: number, id: string) =>
      w.webhook("refund.processed", {
        refund: { entity: { id, payment_id: payment.id, amount, currency: "INR", status: "processed" } },
        payment: { entity: { ...payment, amount_refunded: refunded, status: "captured" } },
      });
    await refund(12450, 12450, "rfnd_Half1");
    expect((await w.balance(user)).balance.topup).toBe(275 - 138);
    expect((await w.ledger.payment(payment.id))!.refund_status).toBe("partial");
    await refund(12450, 24900, "rfnd_Half2");
    expect((await w.balance(user)).balance.topup).toBe(0);
    expect((await w.ledger.payment(payment.id))!.refund_status).toBe("full");
    expect((await w.audit()).ok).toBe(true);
  });

  it("a refund that arrives before the capture event still nets to zero", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "plan-starter"));
    const p = w.pay(orderId);
    await w.webhook("refund.processed", {
      refund: { entity: { id: "rfnd_Early1", payment_id: p.id, amount: 14900, currency: "INR", status: "processed" } },
      payment: { entity: { ...p, amount_refunded: 14900, status: "refunded" } },
    });
    await w.webhook("order.paid", w.orderPaidPayload(p));
    const b = await w.balance(user);
    expect(b.balance.plan).toBe(0);
    expect((await w.audit()).ok).toBe(true);
  });

  it("disputes freeze the account; won unfreezes it; lost reverses what is left and keeps it frozen", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-100");
    const dispute = (event: string, status: string) =>
      w.webhook(event, {
        payment: { entity: { ...payment } },
        dispute: { entity: { id: "disp_Test1", payment_id: payment.id, amount: 9900, currency: "INR", status, phase: "chargeback" } },
      });
    await dispute("payment.dispute.created", "open");
    expect((await w.me(user)).status).toBe("frozen");
    const blocked = await w.reserve(user, hid(), 1);
    expect(blocked.status).toBe(403);
    expect((await body(blocked)).code).toBe("ACCOUNT_FROZEN");
    expect((await w.checkout(user, "topup-100")).status).toBe(403);

    await dispute("payment.dispute.won", "won");
    expect((await w.me(user)).status).toBe("active");
    expect((await w.reserve(user, hid(), 1)).status).toBe(200);

    await dispute("payment.dispute.created", "open");
    await dispute("payment.dispute.lost", "lost");
    const after = (await w.account(user))!;
    expect(after.status).toBe("frozen");
    expect(after.topup_remaining).toBe(0);
    expect(after.held).toBe(1);
    expect((await w.ledger.payment(payment.id))!.dispute_status).toBe("lost");
    expect((await w.audit()).ok).toBe(true);
  });

  it("an admin freeze is not lifted by a won dispute", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-100");
    await w.signUp(ADMIN);
    expect((await w.browser("POST", "/v1/admin/freeze", { userId: ADMIN, body: { userId: user } })).status).toBe(200);
    await w.webhook("payment.dispute.created", { payment: { entity: payment }, dispute: { entity: { id: "disp_Test2", payment_id: payment.id, status: "open" } } });
    await w.webhook("payment.dispute.won", { payment: { entity: payment }, dispute: { entity: { id: "disp_Test2", payment_id: payment.id, status: "won" } } });
    expect((await w.account(user))!).toMatchObject({ status: "frozen", frozen_reason: "admin" });
  });
});

describe("reconciliation cron", () => {
  it("grants a captured payment whose webhook never arrived", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "topup-100"));
    w.pay(orderId);
    w.advance(5 * MIN);
    await w.cron();
    expect((await w.balance(user)).balance.topup).toBe(0);
    w.advance(6 * MIN);
    await w.cron();
    expect((await w.balance(user)).balance.topup).toBe(100);
    const row = await w.ledger.orderByProviderId(orderId);
    expect(row).toMatchObject({ status: "paid", next_check_at: null });
  });

  it("backs off and gives up on an order nobody paid", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { orderId } = await body(await w.checkout(user, "topup-100"));
    const checks: number[] = [];
    for (let i = 0; i < 60 && (await w.ledger.orderByProviderId(orderId))!.status === "created"; i++) {
      w.advance(HOUR);
      const before = w.calls.length;
      await w.cron();
      if (w.calls.length > before) checks.push(i + 1);
    }
    const row = (await w.ledger.orderByProviderId(orderId))!;
    expect(row.status).toBe("failed");
    expect(checks.length).toBeLessThanOrEqual(6);
    // A payment that turns up after we gave up is still honoured.
    const p = w.pay(orderId);
    await w.webhook("order.paid", w.orderPaidPayload(p));
    expect((await w.balance(user)).balance.topup).toBe(100);
    expect((await w.audit()).ok).toBe(true);
  });
});
