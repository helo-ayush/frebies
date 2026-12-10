/**
 * End to end: the real lib/billing/ledger-client.ts (node:crypto signing) talking to the real Worker app.
 * The client runs inside workerd here (nodejs_compat), which is enough to prove both sides agree.
 */
import { describe, expect, it } from "vitest";
import { InsufficientCredits, LedgerClient, LedgerConflict } from "../../../lib/billing/ledger-client";
import { HMAC_SECRET, HMAC_SECRET_NEXT, World, hid, uid } from "./helpers";

function clientFor(w: World, secret = HMAC_SECRET) {
  return new LedgerClient({
    url: "https://ledger.test",
    secret,
    now: () => w.now,
    sleep: async () => undefined,
    fetchImpl: (input, init) => w.app.fetch(new Request(input as RequestInfo, { ...init, redirect: "manual" }), w.env),
  });
}

describe("ledger-client against the Worker", () => {
  it("reserve, heartbeat, capture, release and balance round-trip", async () => {
    const w = await World.create({ LEDGER_HMAC_SECRET_NEXT: HMAC_SECRET_NEXT });
    const user = uid();
    await w.signUp(user);
    const c = clientFor(w);

    const before = await c.getBalance(`user:${user}`);
    expect(before).toMatchObject({ exists: true, status: "active", dailyEligible: true, balance: { daily: 10, total: 10 } });

    const a = hid("job");
    const r = await c.reserve(a, `user:${user}`, 6, "upscale", { mode: "fast" });
    expect(r.hold).toMatchObject({ id: a, userId: user, amount: 6, state: "active", parts: { daily: 6, plan: 0, topup: 0 } });
    const ext = await c.extend([a], 1800);
    expect(ext.holds[0]).toMatchObject({ id: a, state: "active", expiresAt: w.now + 1_800_000 });
    const cap = await c.capture(a, 4);
    expect(cap.balance).toEqual({ daily: 6, plan: 0, topup: 0, total: 6, held: 0 });
    expect((await c.capture(a, 4)).hold.state).toBe("captured");

    const b = hid("job");
    await c.reserve(b, user, 2, "vocal");
    const rel = await c.release(b);
    expect(rel.hold.state).toBe("released");
    await expect(c.capture(b, 1)).rejects.toMatchObject({ code: "HOLD_CLOSED", hold: { state: "released" } });
    await expect(c.capture(b, 1)).rejects.toBeInstanceOf(LedgerConflict);

    const poor = await c.reserve(hid("job"), user, 50, "dub").catch((e: unknown) => e);
    expect(poor).toBeInstanceOf(InsufficientCredits);
    expect(poor).toMatchObject({ required: 50, balance: 6 });

    // Secret rotation: a client still on the next secret keeps working.
    expect((await clientFor(w, HMAC_SECRET_NEXT).getBalance(user)).balance.total).toBe(6);
    // And a client with a wrong secret is refused (401, not retried).
    await expect(clientFor(w, "wrong-secret-wrong-secret-wrong-secret").getBalance(user)).rejects.toMatchObject({ status: 401, code: "BAD_SIGNATURE" });
    expect((await w.audit()).ok).toBe(true);
  });
});
