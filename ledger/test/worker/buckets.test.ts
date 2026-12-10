import { describe, expect, it } from "vitest";
import { DAY, HOUR, MIN, T0, World, body, hid, uid } from "./helpers";

async function ok(res: Response): Promise<Record<string, any>> {
  if (res.status !== 200) throw new Error(`expected 200, got ${res.status}: ${await res.text()}`);
  return res.json();
}

/** A verified user with 10 daily, 200 plan (Starter) and 100 top-up credits. */
async function fundedUser(w: World): Promise<string> {
  const user = uid();
  await w.signUp(user);
  await w.buy(user, "plan-starter");
  await w.fundTopup(user, 100);
  const b = await w.balance(user);
  expect(b.balance).toEqual({ daily: 10, plan: 200, topup: 100, total: 310, held: 0 });
  return user;
}

describe("buckets", () => {
  it("reserves daily first, then plan, then top-up, and a partial capture keeps the cost in that order", async () => {
    const w = await World.create();
    const user = await fundedUser(w);
    const h = hid();
    const r = await ok(await w.reserve(user, h, 215));
    expect(r.hold.parts).toEqual({ daily: 10, plan: 200, topup: 5 });
    expect(r.balance).toEqual({ daily: 0, plan: 0, topup: 95, total: 95, held: 215 });

    const c = await ok(await w.capture(h, 12));
    expect(c.hold.state).toBe("captured");
    expect(c.hold.captured).toBe(12);
    // 12 = 10 daily + 2 plan; 198 plan and 5 top-up go back where they came from.
    expect(c.balance).toEqual({ daily: 0, plan: 198, topup: 100, total: 298, held: 0 });
    expect((await w.audit()).ok).toBe(true);
  });

  it("a capture that reaches into top-up keeps only that much top-up", async () => {
    const w = await World.create();
    const user = await fundedUser(w);
    const h = hid();
    await ok(await w.reserve(user, h, 215));
    const c = await ok(await w.capture(h, 213));
    expect(c.balance).toEqual({ daily: 0, plan: 0, topup: 97, total: 97, held: 0 });
  });

  it("capture 0 and release return every credit to its own bucket", async () => {
    const w = await World.create();
    const user = await fundedUser(w);
    const a = hid();
    const b = hid();
    await ok(await w.reserve(user, a, 215));
    const r1 = await ok(await w.release(a));
    expect(r1.hold.state).toBe("released");
    expect(r1.balance).toEqual({ daily: 10, plan: 200, topup: 100, total: 310, held: 0 });
    await ok(await w.reserve(user, b, 300));
    const r2 = await ok(await w.capture(b, 0));
    expect(r2.balance).toEqual({ daily: 10, plan: 200, topup: 100, total: 310, held: 0 });
    expect((await w.audit()).ok).toBe(true);
  });

  it("daily credits reset at 00:00 India time, never accumulate, and yesterday's held daily credits do not come back", async () => {
    const w = await World.create();
    w.now = Date.UTC(2026, 11, 10, 18, 29, 0); // 23:59 IST
    const user = uid();
    await w.signUp(user);
    await w.fundTopup(user, 5);
    const h1 = hid();
    const h2 = hid();
    const r = await ok(await w.reserve(user, h1, 4));
    expect(r.hold.parts).toEqual({ daily: 4, plan: 0, topup: 0 });
    await ok(await w.reserve(user, h2, 8)); // 6 daily + 2 top-up
    expect((await w.balance(user)).balance).toEqual({ daily: 0, plan: 0, topup: 3, total: 3, held: 12 });

    w.advance(2 * MIN); // 00:01 IST, a new India day
    const before = await w.balance(user);
    expect(before.balance).toEqual({ daily: 10, plan: 0, topup: 3, total: 13, held: 12 });

    const rel = await ok(await w.release(h1));
    // The 4 daily credits belonged to yesterday: forfeited, today's daily stays at 10.
    expect(rel.balance).toEqual({ daily: 10, plan: 0, topup: 3, total: 13, held: 8 });
    const cap = await ok(await w.capture(h2, 1));
    // Cost 1 comes from the daily part; the other 5 daily are forfeited, the 2 top-up go back.
    expect(cap.balance).toEqual({ daily: 10, plan: 0, topup: 5, total: 15, held: 0 });

    const history = await body(await w.browser("GET", "/v1/history", { userId: user }));
    const kinds = history.items.map((i: { kind: string }) => i.kind);
    expect(kinds.slice(0, 3)).toEqual(["capture", "release", "daily"]);
    expect(history.items[0]).toMatchObject({ kind: "capture", cost: 1, expired: 5, change: 2, held: -8 });
    expect(history.items[1]).toMatchObject({ kind: "release", expired: 4, change: 0, held: -4 });
    expect(history.items[2]).toMatchObject({ kind: "daily", granted: 10, change: 10, expired: 0 });

    // No accumulation over idle days.
    w.advance(3 * DAY);
    const me = await w.me(user);
    expect(me.balance.daily).toBe(10);
    expect((await w.audit()).ok).toBe(true);
  });

  it("stacks plans: credits add up, the end moves to max(current end, now + 30 days), held plan credits survive the top-up", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    await w.buy(user, "plan-starter");
    let a = (await w.account(user))!;
    expect(a.plan_remaining).toBe(200);
    expect(a.plan_expires_at).toBe(T0 + 30 * DAY);
    const startedAt = a.plan_started_at;

    w.advance(10 * DAY);
    const h = hid();
    const r = await ok(await w.reserve(user, h, 50)); // 10 daily (new day) + 40 plan
    expect(r.hold.parts).toEqual({ daily: 10, plan: 40, topup: 0 });
    await w.buy(user, "plan-plus");
    a = (await w.account(user))!;
    expect(a.plan_remaining).toBe(160 + 450);
    expect(a.plan_expires_at).toBe(T0 + 40 * DAY);
    expect(a.plan_id).toBe("plan-plus");
    expect(a.plan_started_at).toBe(startedAt);

    const rel = await ok(await w.release(h));
    expect(rel.balance.plan).toBe(650);
    const me = await w.me(user);
    expect(me.plan).toEqual({ id: "plan-plus", name: "Plus", expiresAt: T0 + 40 * DAY });

    // Buying while active never shortens the end.
    w.advance(1 * DAY);
    await w.buy(user, "plan-starter");
    a = (await w.account(user))!;
    expect(a.plan_expires_at).toBe(T0 + 41 * DAY);
    expect((await w.audit()).ok).toBe(true);
  });

  it("an ended plan drops to zero, and held plan credits are not returned after the plan ended", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    await w.buy(user, "plan-starter");
    await w.fundTopup(user, 30);

    w.now = T0 + 30 * DAY - MIN;
    const h = hid();
    const r = await ok(await w.reserve(user, h, 30)); // 10 daily + 20 plan
    expect(r.hold.parts).toEqual({ daily: 10, plan: 20, topup: 0 });

    w.advance(2 * MIN); // the plan ended one minute ago (same India day)
    const b = await w.balance(user);
    expect(b.balance).toEqual({ daily: 0, plan: 0, topup: 30, total: 30, held: 30 });
    expect(b.planExpiresAt).toBeNull();

    const rel = await ok(await w.release(h));
    expect(rel.balance).toEqual({ daily: 10, plan: 0, topup: 30, total: 40, held: 0 });
    const a = (await w.account(user))!;
    expect(a.plan_expires_at).toBeNull();
    expect(a.plan_id).toBeNull();

    const history = await body(await w.browser("GET", "/v1/history", { userId: user }));
    expect(history.items[0]).toMatchObject({ kind: "release", expired: 20, change: 10 });
    expect(history.items[1]).toMatchObject({ kind: "expire", reason: "plan_ended", expired: 180, change: -180 });

    // Spending after the end comes from top-up; a new plan starts a new period.
    const after = await ok(await w.reserve(user, hid(), 15));
    expect(after.hold.parts).toEqual({ daily: 10, plan: 0, topup: 5 });
    await w.buy(user, "plan-starter");
    const a2 = (await w.account(user))!;
    expect(a2.plan_started_at).toBe(w.now);
    expect(a2.plan_expires_at).toBe(w.now + 30 * DAY);
    expect((await w.audit()).ok).toBe(true);
  });

  it("top-up credits never expire", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    await w.buy(user, "topup-100");
    w.advance(400 * DAY + 5 * HOUR);
    const b = await w.balance(user);
    expect(b.balance.topup).toBe(100);
    expect(b.balance.total).toBe(110);
  });

  it("balance for an account the site has never seen is zero and creates nothing", async () => {
    const w = await World.create();
    const user = uid();
    const b = await w.balance(user);
    expect(b).toMatchObject({ exists: false, balance: { daily: 0, plan: 0, topup: 0, total: 0, held: 0 } });
    const res = await w.reserve(user, hid(), 1);
    expect(res.status).toBe(402);
    expect(await body(res)).toMatchObject({ code: "INSUFFICIENT_CREDITS", required: 1, balance: 0, reason: "no_account" });
    expect(await w.account(user)).toBeNull();
  });
});
