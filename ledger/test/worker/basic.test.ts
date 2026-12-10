import { describe, expect, it } from "vitest";
import { ORIGIN, World, body, hid, uid } from "./helpers";

describe("basics", () => {
  it("serves the public catalog with caching and security headers", async () => {
    const w = await World.create();
    const res = await w.browser("GET", "/v1/catalog");
    expect(res.status).toBe(200);
    expect(res.headers.get("Cache-Control")).toBe("public, max-age=300");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe(ORIGIN);
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
    const b = await body(res);
    expect(b.dailyFreeCredits).toBe(10);
    expect(b.topups.map((p: { id: string }) => p.id)).toEqual(["topup-100", "topup-275", "topup-600"]);
    expect(b.plans.map((p: { id: string; credits: number }) => [p.id, p.credits])).toEqual([
      ["plan-starter", 200],
      ["plan-plus", 450],
      ["plan-pro", 1100],
    ]);
    expect(b.paymentsMode).toBe("live");
  });

  it("creates the account on /v1/me and grants 10 daily credits to a verified user", async () => {
    const w = await World.create();
    const user = uid();
    const me = await w.signUp(user);
    expect(me.userId).toBe(user);
    expect(me.balance).toEqual({ daily: 10, plan: 0, topup: 0, total: 10, held: 0 });
    expect(me.daily.eligible).toBe(true);
    expect(me.daily.resetAt).toBe(Date.UTC(2026, 11, 10, 18, 30, 0));
    expect(me.checkoutAvailable).toBe(true);

    const res = await w.reserve(user, hid(), 3);
    expect(res.status).toBe(200);
    const r = await body(res);
    expect(r.hold.parts).toEqual({ daily: 3, plan: 0, topup: 0 });
    expect(r.balance).toEqual({ daily: 7, plan: 0, topup: 0, total: 7, held: 3 });
    expect((await w.audit()).ok).toBe(true);
  });
});
