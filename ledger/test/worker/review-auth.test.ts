/**
 * Regression tests for the auth findings of the ledger review: Clerk test emails, identity squatting and
 * rebinding, per-network caps, rate limits on every route, and admin hardening.
 */
import { describe, expect, it } from "vitest";
import { ipKey } from "../../src/identity";
import { WindowLimiter } from "../../src/ratelimit";
import { ADMIN, DAY, HMAC_SECRET, World, body, uid } from "./helpers";

const clerkCalls = (w: World, user: string) => w.calls.filter((c) => c.url === `https://api.clerk.com/v1/users/${user}`).length;

describe("F11 Clerk test-mode emails and capped sign-ups cannot claim identities", () => {
  it("a +clerk_test address is never eligible and leaves the real owner's identity free", async () => {
    const w = await World.create();
    const attacker = uid("user_att");
    const r1 = await w.signUp(attacker, "victim.name+clerk_test@gmail.com", "203.0.113.10");
    expect(r1.daily).toMatchObject({ eligible: false, status: "disposable" });
    expect((await w.account(attacker))!.identity_hash).toBeNull();
    expect(w.logs.some((l) => l.event === "clerk_test_email")).toBe(true);
    const victim = uid("user_vic");
    expect((await w.signUp(victim, "victimname@gmail.com", "203.0.113.11")).daily).toMatchObject({ eligible: true, status: "eligible" });
  });

  it("an account refused by the per-IP cap does not store the identity it asked for", async () => {
    const w = await World.create();
    const ip = "203.0.113.20";
    for (let i = 0; i < 5; i++) expect((await w.signUp(uid(), `filler${i}@example.com`, ip)).daily.status).toBe("eligible");
    const squatters: string[] = [];
    for (let i = 0; i < 4; i++) {
      const u = uid("user_sq");
      squatters.push(u);
      expect((await w.signUp(u, `target${i}@gmail.com`, ip)).daily.status).toBe("ip_limit");
    }
    for (const u of squatters) expect((await w.account(u))!.identity_hash).toBeNull();
    for (let i = 0; i < 4; i++) {
      expect((await w.signUp(uid("user_real"), `target${i}@gmail.com`, `198.18.0.${i + 1}`)).daily.status).toBe("eligible");
    }
  });
});

describe("F25 identity bindings follow Clerk: a deleted holder frees the identity", () => {
  it("the identity moves to the new account when its holder no longer exists in Clerk, not before", async () => {
    const w = await World.create();
    const first = uid();
    expect((await w.signUp(first, "same.person@example.com", "192.0.2.61")).daily.eligible).toBe(true);
    const second = uid();
    expect((await w.signUp(second, "same.person@example.com", "192.0.2.62")).daily.status).toBe("identity_reused");

    w.clerk.delete(first); // deleted in Clerk (or an account of the old Clerk instance)
    const third = uid();
    const me = await w.signUp(third, "same.person@example.com", "192.0.2.63");
    expect(me.daily).toMatchObject({ eligible: true, status: "eligible" });
    expect(clerkCalls(w, first)).toBe(3); // its own sign-up, then once for each later claimant of its identity
    expect((await w.account(first))!).toMatchObject({ identity_hash: null, eligibility: "blocked" });
    expect(w.logs.some((l) => l.event === "identity_rebound" && l.from === first)).toBe(true);
  });

  it("admins can release an identity and ask for a recheck", async () => {
    const w = await World.create();
    await w.signUp(ADMIN);
    const holder = uid();
    await w.signUp(holder, "shared.box@example.com", "192.0.2.71");
    const other = uid();
    expect((await w.signUp(other, "shared.box@example.com", "192.0.2.72")).daily.status).toBe("identity_reused");

    const released = await w.browser("POST", "/v1/admin/identity/release", { userId: ADMIN, body: { userId: holder } });
    expect(released.status).toBe(200);
    expect((await body(released)).account.eligibility).toBe("blocked");
    const recheck = await w.browser("POST", "/v1/admin/recheck", { userId: ADMIN, body: { userId: other } });
    expect((await body(recheck)).account.eligibility).toBe("pending");
    expect((await w.me(other, "192.0.2.72")).daily).toMatchObject({ eligible: true, status: "eligible" });
    const actions = (await w.env.DB.prepare("SELECT action FROM admin_log WHERE actor = ?1 ORDER BY id").bind(ADMIN).all<{ action: string }>()).results.map((r) => r.action);
    expect(actions).toEqual(["identity_release", "eligibility_recheck"]);
  });
});

describe("F12/F17 per-network caps and a limiter that cannot be flushed", () => {
  it("many /64s of one /56 or /48 share the network caps", async () => {
    const w = await World.create(); // 5 per address: 10 per /56, 20 per /48, 20 per IPv4 /24
    let sameNet = 0;
    for (let net = 1; net <= 8; net++) {
      for (let host = 1; host <= 5; host++) {
        const u = uid();
        if ((await w.signUp(u, `${u}@example.com`, `2001:db8:abcd:${net.toString(16)}::${host}`)).daily.eligible) sameNet++;
      }
    }
    expect(sameNet).toBe(10); // one /56 (2001:db8:abcd:0000::/56)

    const w2 = await World.create();
    let sameWide = 0;
    for (let net = 1; net <= 6; net++) {
      for (let host = 1; host <= 5; host++) {
        const u = uid();
        if ((await w2.signUp(u, `${u}@example.com`, `2001:db8:beef:${net.toString(16)}00::${host}`)).daily.eligible) sameWide++;
      }
    }
    expect(sameWide).toBe(20); // six /56s of one /48

    const w3 = await World.create();
    let sameV4 = 0;
    for (let host = 1; host <= 25; host++) {
      const u = uid();
      if ((await w3.signUp(u, `${u}@example.com`, `192.0.2.${host}`)).daily.eligible) sameV4++;
    }
    expect(sameV4).toBe(20);
  });

  it("spraying distinct keys does not reset a key that is over its limit", () => {
    const lim = new WindowLimiter(120, 60_000);
    const now = 1_000_000;
    const me = ipKey("2001:db8:ab:1::1");
    let blocked = 0;
    for (let i = 0; i < 125; i++) if (lim.take(me, now) > 0) blocked++;
    expect(blocked).toBe(5);
    for (let i = 0; i < 20_001; i++) lim.take(ipKey(`2001:db8:ab:${(i + 2).toString(16)}::1`), now + 1);
    expect(lim.take(me, now + 2)).toBeGreaterThan(0);
    expect(lim.size).toBeLessThanOrEqual(20_000);
  });

  it("behind Cloudflare's pseudo IPv4 the real IPv6 address is used", async () => {
    const w = await World.create({ NEW_ELIGIBLE_PER_IP_PER_DAY: "1" });
    const viaPseudo = async (user: string, pseudo: string, v6: string) => {
      w.clerk.set(user, { email: `${user}@example.com` });
      const res = await w.browser("GET", "/v1/me", { userId: user, ip: pseudo, headers: { "CF-Connecting-IPv6": v6 } });
      return (await body(res)).daily.status as string;
    };
    expect(await viaPseudo(uid(), "240.0.0.1", "2001:db8:1:2::5")).toBe("eligible");
    expect(await viaPseudo(uid(), "240.0.0.2", "2001:db8:1:2::6")).toBe("ip_limit"); // same /64
  });
});

describe("F13/F16 signed routes, the webhook and preflights are rate limited", () => {
  it("an IP that keeps failing signatures is refused before any signature work", async () => {
    const w = await World.create({}, { authFailuresPerMinute: 5 });
    const user = uid();
    await w.signUp(user);
    const from = { "CF-Connecting-IP": "203.0.113.66" };
    for (let i = 0; i < 6; i++) {
      const forged = await w.signed("GET", `/v1/balance/${user}`, undefined, { secret: "not-the-hmac-secret-0123456789abcdef", headers: from });
      expect(forged.status).toBe(401);
    }
    const blocked = await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: from });
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).toMatch(/^\d+$/);
    // Other addresses are not affected; the IP is let in again after the window.
    expect((await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: { "CF-Connecting-IP": "203.0.113.67" } })).status).toBe(200);
    w.advance(61_000);
    expect((await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: from })).status).toBe(200);
  });

  it("forged webhook signatures count as failures too", async () => {
    const w = await World.create({}, { authFailuresPerMinute: 3 });
    const forged = () =>
      w.app.fetch(
        new Request("https://ledger.test/v1/webhooks/razorpay", {
          method: "POST",
          headers: { "CF-Connecting-IP": "203.0.113.68", "content-type": "application/json", "x-razorpay-signature": "0".repeat(64), "x-razorpay-event-id": "evt_forged1" },
          body: "{}",
        }),
        w.env,
      );
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await forged()).status);
    expect(statuses).toEqual([400, 400, 400, 400, 429, 429]);
  });

  it("signed requests per IP are capped, and so are CORS preflights", async () => {
    const w = await World.create({}, { signedPerIpPerMinute: 5, perIpPerMinute: 10 });
    const user = uid();
    await w.signUp(user);
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: { "CF-Connecting-IP": "198.51.100.30" } })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);

    const preflight = () =>
      w.app.fetch(
        new Request("https://ledger.test/v1/me", {
          method: "OPTIONS",
          headers: { "CF-Connecting-IP": "203.0.113.69", Origin: "https://frebies.in", "Access-Control-Request-Method": "GET" },
        }),
        w.env,
      );
    const pre: number[] = [];
    for (let i = 0; i < 11; i++) pre.push((await preflight()).status);
    expect(pre.slice(0, 10).every((s) => s === 204)).toBe(true);
    expect(pre[10]).toBe(429);
  });

  it("with LEDGER_GATE_TOKEN set, signed routes also need the x-ledger-gate header", async () => {
    const gate = "gate-token-for-tests-0123456789abcdef";
    const w = await World.create({ LEDGER_GATE_TOKEN: gate });
    const user = uid();
    await w.signUp(user);
    const missing = await w.signed("GET", `/v1/balance/${user}`);
    expect(missing.status).toBe(401);
    expect((await body(missing)).code).toBe("BAD_GATE");
    const wrong = await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: { "x-ledger-gate": "nope" } });
    expect(wrong.status).toBe(401);
    expect((await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: { "x-ledger-gate": gate } })).status).toBe(200);
    // The signature is still required with the gate.
    const unsigned = await w.signed("GET", `/v1/balance/${user}`, undefined, { secret: `${HMAC_SECRET}-wrong`, headers: { "x-ledger-gate": gate } });
    expect((await body(unsigned)).code).toBe("BAD_SIGNATURE");
  });
});

describe("F14 admin routes need a fresh second factor and adjustments are capped", () => {
  it("refuses sessions without a recent second factor", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const view = async (claims: Record<string, unknown>) => {
      const token = await w.token(ADMIN, claims);
      const res = await w.browser("GET", `/v1/admin/account/${user}`, { token });
      return { status: res.status, code: (await body(res)).code as string | undefined };
    };
    expect(await view({ fva: [0, -1] })).toEqual({ status: 403, code: "ADMIN_2FA_REQUIRED" });
    expect(await view({ fva: [0, 11] })).toEqual({ status: 403, code: "ADMIN_2FA_REQUIRED" });
    expect(await view({ fva: null })).toEqual({ status: 403, code: "ADMIN_2FA_REQUIRED" });
    expect((await view({ fva: [3, 10] })).status).toBe(200);
    // Non-admin routes do not care.
    expect((await w.browser("GET", "/v1/me", { token: await w.token(user, { fva: [0, -1] }) })).status).toBe(200);
  });

  it("caps one adjustment and the credits one admin may move per 24 hours", async () => {
    const w = await World.create({ ADMIN_ADJUST_PER_DAY: "100" });
    const user = uid();
    await w.signUp(user, `${user}@mailinator.com`);
    const post = (amount: number, key: string) => w.browser("POST", "/v1/admin/adjust", { userId: ADMIN, body: { userId: user, amount, reason: "support", key } });
    expect((await post(10_001, "too-big-0001")).status).toBe(400);
    expect((await post(60, "ticket-a-0001")).status).toBe(200);
    const capped = await post(50, "ticket-b-0001");
    expect(capped.status).toBe(429);
    expect((await body(capped)).code).toBe("ADJUST_DAILY_CAP");
    expect((await post(-40, "ticket-c-0001")).status).toBe(200); // 60 + 40 = 100 moved
    expect((await w.account(user))!.topup_remaining).toBe(20);
    expect(w.logs.some((l) => l.event === "admin_adjust_capped")).toBe(true);
    w.advance(DAY + 1000);
    expect((await post(50, "ticket-b-0001")).status).toBe(200); // same key, next day: applies once
    expect((await w.account(user))!.topup_remaining).toBe(70);
  });
});
