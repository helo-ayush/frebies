import { describe, expect, it } from "vitest";
import { DAY, MIN, World, body, hid, uid } from "./helpers";

const clerkCalls = (w: World, user: string) => w.calls.filter((c) => c.url === `https://api.clerk.com/v1/users/${user}`).length;

describe("daily-credit eligibility (Clerk mocked)", () => {
  it("a verified primary email is eligible; the check runs once and later visits the same day write nothing", async () => {
    const w = await World.create();
    const user = uid();
    const me = await w.signUp(user, "Someone@Example.com");
    expect(me.daily).toMatchObject({ eligible: true, status: "eligible", perDay: 10 });
    expect(me.balance.daily).toBe(10);
    const mark = w.batches.length;
    const again = await w.me(user);
    expect(again.balance.daily).toBe(10);
    expect(clerkCalls(w, user)).toBe(1);
    expect(w.rowsWrittenSince(mark)).toBe(0);
  });

  it("an unverified email gets no daily credits but can still buy, and becomes eligible after verifying", async () => {
    const w = await World.create();
    const user = uid();
    w.clerk.set(user, { email: `${user}@example.com`, verified: false });
    const me = await w.me(user, "192.0.2.10");
    expect(me.daily).toMatchObject({ eligible: false, status: "unverified" });
    expect(me.balance.total).toBe(0);
    expect(me.checkoutAvailable).toBe(true);
    await w.buy(user, "topup-100");
    expect((await w.balance(user)).balance).toMatchObject({ daily: 0, topup: 100, total: 100 });
    expect((await w.reserve(user, hid(), 5)).status).toBe(200);

    // Re-checked at most hourly.
    w.clerk.set(user, { email: `${user}@example.com`, verified: true });
    w.advance(30 * MIN);
    expect((await w.me(user, "192.0.2.10")).daily.status).toBe("unverified");
    w.advance(31 * MIN);
    const later = await w.me(user, "192.0.2.10");
    expect(later.daily.status).toBe("eligible");
    expect(later.balance.daily).toBe(10);
    expect(clerkCalls(w, user)).toBe(2);
  });

  it("accepts a verified OAuth email; an external account's profile email alone is not enough", async () => {
    const w = await World.create();
    const a = uid();
    w.clerk.set(a, { email: `${a}@example.org`, strategy: "from_oauth_google", primary: false });
    expect((await w.me(a, "192.0.2.21")).daily.eligible).toBe(true);
    // Only Clerk's own email_addresses count (a GitHub profile email, say, proves no inbox).
    const b = uid();
    w.clerk.set(b, { email: null, external: [{ email: `${b}@example.net`, verified: true }] });
    expect((await w.me(b, "192.0.2.22")).daily.status).toBe("unverified");
    const c = uid();
    w.clerk.set(c, { email: null, external: [{ email: `${c}@example.net`, verified: false }] });
    expect((await w.me(c, "192.0.2.23")).daily.status).toBe("unverified");
  });

  it("one identity, one daily allowance: Gmail dots, +tags, case and googlemail.com fold together", async () => {
    const w = await World.create();
    const first = uid();
    const second = uid();
    const third = uid();
    expect((await w.signUp(first, "John.Doe+promo@Gmail.com")).daily.eligible).toBe(true);
    const me2 = await w.signUp(second, "johndoe@googlemail.com");
    expect(me2.daily).toMatchObject({ eligible: false, status: "identity_reused" });
    expect(me2.balance.daily).toBe(0);
    // Dots matter outside Gmail.
    expect((await w.signUp(third, "john.doe@example.com")).daily.eligible).toBe(true);
    expect((await w.signUp(uid(), "johndoe@example.com")).daily.eligible).toBe(true);
    expect((await w.signUp(uid(), "JOHN.DOE+x@example.com")).daily.status).toBe("identity_reused");
  });

  it("refuses disposable domains (and their subdomains) and banned users", async () => {
    const w = await World.create();
    expect((await w.signUp(uid(), "x@mailinator.com")).daily.status).toBe("disposable");
    expect((await w.signUp(uid(), "y@inbox.yopmail.com")).daily.status).toBe("disposable");
    const banned = uid();
    w.clerk.set(banned, { email: `${banned}@example.com`, banned: true });
    expect((await w.me(banned, "192.0.2.30")).daily.status).toBe("blocked");
  });

  it("caps new eligible accounts per IP per India day, and lets a capped account in on a later day", async () => {
    const w = await World.create();
    const ip = "192.0.2.77";
    const users = Array.from({ length: 6 }, () => uid());
    const results = [];
    for (const u of users) results.push(await w.signUp(u, `${u}@example.com`, ip));
    expect(results.slice(0, 5).every((m) => m.daily.eligible)).toBe(true);
    expect(results[5]!.daily).toMatchObject({ eligible: false, status: "ip_limit" });
    expect(results[5]!.balance.daily).toBe(0);
    // Same day: no retry.
    expect((await w.me(users[5]!, "192.0.2.78")).daily.status).toBe("ip_limit");

    w.advance(DAY);
    const later = await w.me(users[5]!, ip);
    expect(later.daily.status).toBe("eligible");
    expect(later.balance.daily).toBe(10);
    // A capped account stores no identity (it cannot squat one), so the later day asks Clerk again.
    expect(clerkCalls(w, users[5]!)).toBe(2);
  });

  it("counts an IPv6 /64 as one address", async () => {
    const w = await World.create({ NEW_ELIGIBLE_PER_IP_PER_DAY: "1" });
    expect((await w.signUp(uid(), undefined, "2001:db8:1:2::a")).daily.eligible).toBe(true);
    expect((await w.signUp(uid(), undefined, "2001:DB8:1:2:ffff::1")).daily.status).toBe("ip_limit");
    expect((await w.signUp(uid(), undefined, "2001:db8:1:3::1")).daily.eligible).toBe(true);
    expect((await w.signUp(uid(), undefined, "::ffff:192.0.2.200")).daily.eligible).toBe(true);
    expect((await w.signUp(uid(), undefined, "192.0.2.200")).daily.status).toBe("ip_limit");
  });

  it("when Clerk is down the account stays pending and is retried after 10 minutes", async () => {
    const w = await World.create();
    const user = uid();
    w.clerk.set(user, { email: `${user}@example.com` });
    w.clerkDown = true;
    const me = await w.me(user, "192.0.2.40");
    expect(me.daily.status).toBe("pending");
    expect(me.balance.total).toBe(0);
    expect(w.logs.some((l) => l.event === "clerk_unavailable")).toBe(true);
    w.clerkDown = false;
    w.advance(5 * MIN);
    expect((await w.me(user, "192.0.2.40")).daily.status).toBe("pending");
    expect(clerkCalls(w, user)).toBe(1);
    w.advance(6 * MIN);
    expect((await w.me(user, "192.0.2.40")).daily.status).toBe("eligible");
  });

  it("without IDENTITY_PEPPER nobody becomes eligible (and nothing is hashed with a weak key)", async () => {
    const w = await World.create({ IDENTITY_PEPPER: "short" });
    const user = uid();
    expect((await w.signUp(user)).daily.status).toBe("pending");
    expect(w.logs.some((l) => l.event === "eligibility_not_configured")).toBe(true);
    expect(clerkCalls(w, user)).toBe(0);
  });

  it("paid credits do not depend on eligibility", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user, "z@mailinator.com");
    await w.buy(user, "plan-starter");
    const b = await body(await w.reserve(user, hid(), 150));
    expect(b.hold.parts).toEqual({ daily: 0, plan: 150, topup: 0 });
  });
});
