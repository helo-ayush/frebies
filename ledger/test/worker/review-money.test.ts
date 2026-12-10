/**
 * Regression tests for the money findings of the ledger review (refunds, disputes, holds, plans, admin adjust).
 * Each test is the review's probe with the expectation turned the right way round.
 */
import { describe, expect, it } from "vitest";
import { ADMIN, DAY, MIN, T0, World, body, hid, uid, type RzpPayment } from "./helpers";

/** A user without daily credits (disposable email), so balances below are purchases only. */
async function buyer(w: World): Promise<string> {
  const user = uid();
  await w.signUp(user, `${user}@mailinator.com`);
  return user;
}

function refund(w: World, payment: RzpPayment, id: string, amount: number, refunded: number, extra: Record<string, unknown> = {}) {
  return w.webhook("refund.processed", {
    refund: { entity: { id, payment_id: payment.id, amount, currency: "INR", status: "processed" } },
    payment: { entity: { ...payment, amount_refunded: refunded, status: refunded >= payment.amount ? "refunded" : "captured", ...extra } },
  });
}

function dispute(w: World, payment: RzpPayment, id: string, event: string, status: string) {
  return w.webhook(event, { payment: { entity: { ...payment } }, dispute: { entity: { id, payment_id: payment.id, status } } });
}

async function claims(w: World, user: string) {
  const rows = await w.env.DB.prepare("SELECT hold_id, plan, topup, settled FROM hold_claims WHERE user_id = ?1 ORDER BY created_at, hold_id")
    .bind(user)
    .all<{ hold_id: string; plan: number; topup: number; settled: number }>();
  return rows.results;
}

describe("F1 refunds and lost disputes also reach credits that sit in active holds", () => {
  it("top-up refunded while every credit is held: the release does not give the credits back", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-600");
    const h = hid();
    expect((await w.reserve(user, h, 600)).status).toBe(200);
    expect((await refund(w, payment, "rfnd_Hold1", 49900, 49900)).status).toBe(200);
    expect(await claims(w, user)).toEqual([{ hold_id: h, plan: 0, topup: 600, settled: 0 }]);
    expect((await w.release(h)).status).toBe(200);
    expect((await w.balance(user)).balance).toMatchObject({ topup: 0, held: 0, total: 0 });
    expect(await claims(w, user)).toEqual([{ hold_id: h, plan: 0, topup: 600, settled: 1 }]);
    const history = await body(await w.browser("GET", "/v1/history", { userId: user }));
    expect(history.items[0]).toMatchObject({ kind: "reversal", reason: "refund", change: -600 });
    expect((await w.audit()).ok).toBe(true);
  });

  it("a capture after the refund keeps what the job used and nothing else", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-275");
    const h = hid();
    await w.reserve(user, h, 275);
    await refund(w, payment, "rfnd_Cap1", 24900, 24900);
    w.advance(MIN);
    expect((await w.capture(h, 5)).status).toBe(200);
    expect((await w.balance(user)).balance.topup).toBe(0);
    expect((await w.audit()).ok).toBe(true);
  });

  it("a partial refund takes what is free first and claims only the rest", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-275"); // 275 credits for 24900 paise
    const h = hid();
    await w.reserve(user, h, 200); // 75 left in the bucket
    await refund(w, payment, "rfnd_Part1", 12450, 12450); // half: 138 credits
    expect((await w.account(user))!.topup_remaining).toBe(0);
    expect(await claims(w, user)).toEqual([{ hold_id: h, plan: 0, topup: 63, settled: 0 }]);
    await w.release(h);
    expect((await w.balance(user)).balance.topup).toBe(275 - 138);
    expect((await w.audit()).ok).toBe(true);
  });

  it("claims are spread over several holds, oldest first, and each is taken when its hold closes", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-600");
    const a = hid("a");
    const b = hid("b");
    await w.reserve(user, a, 300);
    w.advance(1000);
    await w.reserve(user, b, 300);
    await refund(w, payment, "rfnd_Two1", 49900, 49900);
    expect((await claims(w, user)).map((c) => [c.hold_id, c.topup])).toEqual([
      [a, 300],
      [b, 300],
    ]);
    await w.release(a);
    expect((await w.balance(user)).balance).toMatchObject({ topup: 0, held: 300 });
    await w.capture(b, 100);
    expect((await w.balance(user)).balance).toMatchObject({ topup: 0, held: 0 });
    expect((await w.audit()).ok).toBe(true);
  });

  it("holds that run out are covered too: on the cron sweep and on the user's next reserve", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-600");
    await w.reserve(user, hid(), 600, { ttlSec: 60 });
    await refund(w, payment, "rfnd_Exp1", 49900, 49900);
    w.advance(2 * MIN);
    await w.cron();
    expect((await w.balance(user)).balance).toMatchObject({ topup: 0, held: 0 });

    const other = await buyer(w);
    const { payment: p2 } = await w.buy(other, "topup-600");
    await w.reserve(other, hid(), 600, { ttlSec: 60 });
    await refund(w, p2, "rfnd_Exp2", 49900, 49900);
    w.advance(2 * MIN);
    await w.fundTopup(other, 10);
    expect((await w.reserve(other, hid(), 5)).status).toBe(200); // expires the old hold in the same batch
    expect((await w.balance(other)).balance).toMatchObject({ topup: 5, held: 5 });
    expect((await w.audit()).ok).toBe(true);
  });

  it("a plan refunded in full while its credits are held ends the plan, and the release returns nothing", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "plan-pro");
    const h = hid();
    expect((await w.reserve(user, h, 1100)).status).toBe(200);
    await refund(w, payment, "rfnd_Plan2", 69900, 69900);
    w.advance(10 * MIN);
    expect((await w.release(h)).status).toBe(200);
    const b = await w.balance(user);
    expect(b.balance.plan).toBe(0);
    expect(b.planExpiresAt).toBeNull();
    expect((await w.audit()).ok).toBe(true);
  });

  it("a dispute lost while the credits are held: the release does not refill the frozen account", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-275");
    const h = hid();
    await w.reserve(user, h, 275);
    await dispute(w, payment, "disp_Hold1", "payment.dispute.created", "open");
    await dispute(w, payment, "disp_Hold1", "payment.dispute.lost", "lost");
    await w.release(h);
    expect((await w.account(user))!).toMatchObject({ status: "frozen", topup_remaining: 0, held: 0 });
    const reason = await w.env.DB.prepare("SELECT json_extract(meta, '$.reason') AS r FROM entries WHERE idem_key = ?1").bind(`claim:${h}`).first<{ r: string }>();
    expect(reason!.r).toBe("dispute_lost");
    expect((await w.audit()).ok).toBe(true);
  });
});

describe("F2 a hold id that was already settled is not a new reservation", () => {
  it("reserve after capture or release answers 409 HOLD_CLOSED and charges nothing", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const id = "tts_job_7:0";
    expect((await w.reserve(user, id, 4)).status).toBe(200);
    expect((await w.capture(id, 4)).status).toBe(200);
    const again = await w.reserve(user, id, 4);
    expect(again.status).toBe(409);
    expect(await body(again)).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "captured", captured: 4 } });
    // A replayed capture of the same amount stays an idempotent 200; nothing is charged twice.
    expect((await w.capture(id, 4)).status).toBe(200);
    expect((await w.balance(user)).balance).toMatchObject({ total: 6, held: 0 });

    const released = "tts_job_8:0";
    await w.reserve(user, released, 3);
    await w.release(released);
    const r = await w.reserve(user, released, 3);
    expect(r.status).toBe(409);
    expect(await body(r)).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "released" } });
    expect((await w.balance(user)).balance).toMatchObject({ total: 6, held: 0 });

    const expired = "dub_job_9:0";
    await w.reserve(user, expired, 4, { ttlSec: 30 });
    w.advance(31_000);
    await w.cron();
    expect(await body(await w.reserve(user, expired, 4))).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "expired" } });
  });
});

describe("F3 daily credits never pile up across India midnight", () => {
  it("a release that lands after the account moved to the next day forfeits the old day's credits", async () => {
    const w = await World.create();
    w.now = Date.UTC(2026, 11, 10, 18, 29, 59, 0); // 23:59:59.000 IST on 2026-12-10
    const user = uid();
    await w.signUp(user);
    const h = hid();
    expect((await w.reserve(user, h, 10)).status).toBe(200);
    w.now = Date.UTC(2026, 11, 10, 18, 30, 0, 200); // 00:00:00.200 IST: a visit moves the account to the new day
    await w.me(user);
    expect((await w.account(user))!).toMatchObject({ daily_remaining: 10, daily_day: "2026-12-11", held: 10 });
    w.now = Date.UTC(2026, 11, 10, 18, 29, 59, 900); // the release carries a request clock from the old day
    expect((await w.release(h)).status).toBe(200);
    expect((await w.account(user))!).toMatchObject({ daily_day: "2026-12-11", daily_remaining: 10, held: 0 });
    w.now = Date.UTC(2026, 11, 10, 18, 31, 0);
    expect((await w.audit()).ok).toBe(true);
  });

  it("the audit flags a daily bucket above one day's grant", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    await w.env.DB.prepare("INSERT INTO entries (user_id, kind, d_daily, idem_key, created_at) VALUES (?1, 'bonus', 5, 'test:bonus:1', ?2)").bind(user, w.now).run();
    const audit = await w.audit();
    expect(audit.ok).toBe(false);
    expect(audit.mismatches.map((m) => m.user_id)).toContain(user);
  });
});

describe("F4 a payment Razorpay never captured grants nothing", () => {
  it("the auto-refund of a late authorisation is ignored, and the real payment still grants the order", async () => {
    const w = await World.create();
    const user = await buyer(w);
    await w.buy(user, "plan-starter");
    w.advance(25 * DAY);
    const { orderId } = await body(await w.checkout(user, "plan-pro"));
    const real = w.pay(orderId);
    const late = w.pay(orderId, { status: "refunded" }); // never captured
    const res = await refund(w, late, "rfnd_Auto1", 69900, 69900, { captured: false, status: "refunded" });
    expect(await body(res)).toMatchObject({ status: "ignored" });
    expect(await w.ledger.payment(late.id)).toBeNull();
    expect((await w.ledger.orderByProviderId(orderId))!.status).toBe("created");
    expect((await w.account(user))!).toMatchObject({ plan_remaining: 200, plan_expires_at: T0 + 30 * DAY });

    await w.webhook("order.paid", w.orderPaidPayload(real));
    expect(await w.ledger.payment(real.id)).toMatchObject({ grants: 1, flag: null });
    expect((await w.account(user))!.plan_remaining).toBe(200 + 1100);
    // A dispute about the never-captured payment is ignored the same way.
    const d = await dispute(w, { ...late, captured: false }, "disp_Auto1", "payment.dispute.created", "open");
    expect(await body(d)).toMatchObject({ status: "ignored" });
    expect((await w.account(user))!.status).toBe("active");
  });
});

describe("F5 disputes: a won dispute does not lift another one's freeze, and late events do not refreeze", () => {
  it("one chargeback lost, another won: the account stays frozen", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment: p1 } = await w.buy(user, "topup-100");
    const { payment: p2 } = await w.buy(user, "topup-100");
    await dispute(w, p1, "disp_A1", "payment.dispute.created", "open");
    await dispute(w, p2, "disp_B1", "payment.dispute.created", "open");
    await dispute(w, p1, "disp_A1", "payment.dispute.lost", "lost");
    await dispute(w, p2, "disp_B1", "payment.dispute.won", "won");
    expect((await w.account(user))!).toMatchObject({ status: "frozen", frozen_reason: "dispute" });
    expect((await w.ledger.payment(p1.id))!.dispute_status).toBe("lost");
    expect((await w.ledger.payment(p2.id))!.dispute_status).toBe("won");
  });

  it("a won event for another dispute of a lost payment changes nothing", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-100");
    await dispute(w, payment, "disp_C1", "payment.dispute.created", "open");
    await dispute(w, payment, "disp_C1", "payment.dispute.lost", "lost");
    await dispute(w, payment, "disp_C2", "payment.dispute.won", "won");
    expect((await w.account(user))!.status).toBe("frozen");
    expect((await w.ledger.payment(payment.id))!.dispute_status).toBe("lost");
  });

  it("a created event delivered after won does not freeze the account again", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-100");
    await dispute(w, payment, "disp_D1", "payment.dispute.won", "won");
    await dispute(w, payment, "disp_D1", "payment.dispute.created", "open");
    expect((await w.account(user))!.status).toBe("active");
    expect((await w.ledger.payment(payment.id))!.dispute_status).toBe("won");
    // And a lost event after won still applies (lost is final).
    await dispute(w, payment, "disp_D1", "payment.dispute.lost", "lost");
    expect((await w.account(user))!).toMatchObject({ status: "frozen", topup_remaining: 0 });
  });
});

describe("F6 refunding an ended plan does not take a newer plan's credits", () => {
  it("plan A ended, plan B running: a refund of A leaves B alone and is logged as short", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment: a } = await w.buy(user, "plan-starter");
    w.advance(31 * DAY);
    await w.buy(user, "plan-plus");
    await refund(w, a, "rfnd_OldPlan1", 14900, 14900);
    expect((await w.balance(user)).balance.plan).toBe(450);
    expect(w.logs.find((l) => l.event === "reversal_short")).toMatchObject({ reason: "refund", target: 200, reversed: 0, short: 200 });
    expect((await w.audit()).ok).toBe(true);
  });
});

describe("F7 an admin unfreeze does not lift a chargeback freeze", () => {
  it("only clearDisputes, an explicit admin decision, lifts it", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-600");
    await w.signUp(ADMIN);
    expect((await w.browser("POST", "/v1/admin/freeze", { userId: ADMIN, body: { userId: user } })).status).toBe(200);
    await dispute(w, payment, "disp_Adm1", "payment.dispute.created", "open");
    expect((await w.account(user))!).toMatchObject({ status: "frozen", frozen_reason: "admin" });

    const unfrozen = await body(await w.browser("POST", "/v1/admin/unfreeze", { userId: ADMIN, body: { userId: user } }));
    expect(unfrozen.account).toMatchObject({ status: "frozen", frozenReason: "dispute", adminFrozen: false });
    expect((await w.reserve(user, hid(), 600)).status).toBe(403);

    const view = await body(await w.browser("GET", `/v1/admin/account/${user}`, { userId: ADMIN }));
    expect(view.disputes).toEqual([expect.objectContaining({ id: "disp_Adm1", status: "open", cleared: 0 })]);

    const cleared = await w.browser("POST", "/v1/admin/unfreeze", { userId: ADMIN, body: { userId: user, clearDisputes: true } });
    expect((await body(cleared)).account).toMatchObject({ status: "active", frozenReason: null });
    expect((await w.reserve(user, hid(), 600)).status).toBe(200);
    const actions = (await w.env.DB.prepare("SELECT action FROM admin_log WHERE target_user = ?1 ORDER BY id").bind(user).all<{ action: string }>()).results.map((r) => r.action);
    expect(actions).toEqual(["freeze", "dispute_open", "unfreeze", "unfreeze_override"]);
  });
});

describe("F8 a dispute closed without a decision no longer leaves the account frozen", () => {
  it("closed (e.g. a retrieval request) resolves it; closed with a lost result reverses like lost", async () => {
    const w = await World.create();
    const user = await buyer(w);
    const { payment } = await w.buy(user, "topup-100");
    await dispute(w, payment, "disp_Ret1", "payment.dispute.created", "open");
    expect((await w.account(user))!.status).toBe("frozen");
    const res = await dispute(w, payment, "disp_Ret1", "payment.dispute.closed", "closed");
    expect(await body(res)).toMatchObject({ status: "processed" });
    expect((await w.account(user))!.status).toBe("active");
    expect((await w.ledger.payment(payment.id))!.dispute_status).toBe("won");

    const { payment: p2 } = await w.buy(user, "topup-275");
    await dispute(w, p2, "disp_Ret2", "payment.dispute.created", "open");
    await dispute(w, p2, "disp_Ret2", "payment.dispute.closed", "lost");
    expect((await w.account(user))!).toMatchObject({ status: "frozen", topup_remaining: 100 });
    expect((await w.ledger.payment(p2.id))!.dispute_status).toBe("lost");
    expect((await w.audit()).ok).toBe(true);
  });
});

describe("F9 a reversed plan purchase gives its end-date extension back", () => {
  it("full refund of a renewal: the plan ends when the earlier purchase said", async () => {
    const w = await World.create();
    const user = await buyer(w);
    await w.buy(user, "plan-starter"); // ends T0 + 30 d
    w.advance(25 * DAY);
    const { payment } = await w.buy(user, "plan-starter");
    expect((await w.account(user))!).toMatchObject({ plan_remaining: 400, plan_expires_at: w.now + 30 * DAY });
    await refund(w, payment, "rfnd_Plan1", 14900, 14900);
    expect((await w.account(user))!).toMatchObject({ plan_remaining: 200, plan_expires_at: T0 + 30 * DAY, plan_id: "plan-starter" });
    expect((await w.audit()).ok).toBe(true);
  });

  it("a partial refund keeps the end date; a lost dispute restores the previous plan", async () => {
    const w = await World.create();
    const user = await buyer(w);
    await w.buy(user, "plan-starter");
    w.advance(10 * DAY);
    const { payment } = await w.buy(user, "plan-plus");
    const end = (await w.account(user))!.plan_expires_at;
    await refund(w, payment, "rfnd_PlusHalf", 14950, 14950);
    expect((await w.account(user))!).toMatchObject({ plan_expires_at: end, plan_id: "plan-plus" });
    await dispute(w, payment, "disp_Plus1", "payment.dispute.lost", "lost");
    expect((await w.account(user))!).toMatchObject({ plan_remaining: 200, plan_expires_at: T0 + 30 * DAY, plan_id: "plan-starter" });
    expect((await w.audit()).ok).toBe(true);
  });
});

describe("F10 admin adjustments are logged once, only when applied, and need a key", () => {
  it("a clashing key is refused without a log row; a missing key is refused; a replay logs nothing new", async () => {
    const w = await World.create();
    const user = await buyer(w);
    await w.signUp(ADMIN);
    const post = (b: Record<string, unknown>) => w.browser("POST", "/v1/admin/adjust", { userId: ADMIN, body: b });
    expect((await post({ userId: user, amount: 50, reason: "goodwill", key: "support-ticket-1" })).status).toBe(200);
    expect((await post({ userId: user, amount: 50, reason: "goodwill", key: "support-ticket-1" })).status).toBe(200);
    expect((await post({ userId: user, amount: 500, reason: "goodwill", key: "support-ticket-1" })).status).toBe(409);
    const noKey = await post({ userId: user, amount: 20, reason: "refund credit" });
    expect(noKey.status).toBe(400);
    expect(await body(noKey)).toMatchObject({ code: "BAD_FIELD", field: "key" });
    expect((await w.account(user))!.topup_remaining).toBe(50);
    const logs = await w.env.DB.prepare("SELECT detail FROM admin_log WHERE target_user = ?1 AND action = 'adjust' ORDER BY id").bind(user).all<{ detail: string }>();
    expect(logs.results.map((r) => JSON.parse(r.detail))).toEqual([{ amount: 50, reason: "goodwill", idemKey: "adjust:support-ticket-1", sid: "sess_test" }]);
  });
});
