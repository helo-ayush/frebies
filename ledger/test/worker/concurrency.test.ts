import { describe, expect, it } from "vitest";
import { World, body, hid, uid } from "./helpers";

describe("concurrency", () => {
  it("100 parallel 1-credit reserves against a balance of 25: exactly 25 succeed", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user); // 10 daily
    await w.fundTopup(user, 15); // + 15 top-up
    expect((await w.balance(user)).balance.total).toBe(25);

    const responses = await Promise.all(Array.from({ length: 100 }, (_, i) => w.reserve(user, `conc:${user}:${i}`, 1)));
    const statuses = responses.map((r) => r.status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(25);
    expect(statuses.filter((s) => s === 402)).toHaveLength(75);
    for (const r of responses.filter((x) => x.status === 402)) {
      expect(await body(r)).toMatchObject({ code: "INSUFFICIENT_CREDITS", required: 1 });
    }
    const a = (await w.account(user))!;
    expect([a.daily_remaining, a.plan_remaining, a.topup_remaining, a.held]).toEqual([0, 0, 0, 25]);
    const audit = await w.audit();
    expect(audit.ok).toBe(true);
  });

  it("the same hold id sent 20 times at once is charged once", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const h = hid();
    const responses = await Promise.all(Array.from({ length: 20 }, () => w.reserve(user, h, 7)));
    expect(responses.every((r) => r.status === 200)).toBe(true);
    const holds = await Promise.all(responses.map((r) => body(r)));
    expect(new Set(holds.map((x) => x.hold.createdAt)).size).toBe(1);
    const a = (await w.account(user))!;
    expect(a.held).toBe(7);
    expect(a.daily_remaining).toBe(3);
  });

  it("racing captures and releases of one hold: exactly one settles it", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    await w.fundTopup(user, 50);
    const h = hid();
    await w.reserve(user, h, 20);
    const responses = await Promise.all([w.capture(h, 5), w.release(h), w.capture(h, 5), w.release(h), w.capture(h, 9)]);
    const bodies = await Promise.all(responses.map((r) => body(r)));
    const finalState = bodies[0]!.hold.state as string;
    for (const b of bodies) expect(b.hold.state).toBe(finalState);
    const a = (await w.account(user))!;
    expect(a.held).toBe(0);
    const spent = 60 - (a.daily_remaining + a.topup_remaining);
    expect([0, 5, 9]).toContain(spent);
    expect((await w.audit()).ok).toBe(true);
  });

  it("parallel reserves for many users stay independent", async () => {
    const w = await World.create();
    const users = Array.from({ length: 8 }, () => uid());
    for (const u of users) await w.signUp(u);
    const responses = await Promise.all(users.flatMap((u) => Array.from({ length: 6 }, (_, i) => w.reserve(u, `multi:${u}:${i}`, 2))));
    expect(responses.filter((r) => r.status === 200)).toHaveLength(8 * 5);
    for (const u of users) expect((await w.account(u))!.held).toBe(10);
    expect((await w.audit()).ok).toBe(true);
  });
});
