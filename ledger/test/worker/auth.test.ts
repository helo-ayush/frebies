import { describe, expect, it } from "vitest";
import { hmacHex, sha256Hex } from "../../src/crypto";
import { ADMIN, HMAC_SECRET, HMAC_SECRET_NEXT, ORIGIN, World, body, hid, otherClerkKeys, signJwt, uid } from "./helpers";

describe("worker-to-worker HMAC", () => {
  it("accepts a fresh signature with the current or the next secret", async () => {
    const w = await World.create({ LEDGER_HMAC_SECRET_NEXT: HMAC_SECRET_NEXT });
    const user = uid();
    await w.signUp(user);
    expect((await w.signed("GET", `/v1/balance/${user}`)).status).toBe(200);
    expect((await w.signed("GET", `/v1/balance/${user}`, undefined, { secret: HMAC_SECRET_NEXT })).status).toBe(200);
    expect((await w.signed("GET", `/v1/balance/${user}`, undefined, { ts: w.now - 59_000 })).status).toBe(200);
  });

  it("rejects bad signatures, stale or future timestamps, wrong secrets and tampered bodies", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const holdBody = { holdId: hid(), userId: user, amount: 1, tool: "upscale", priceVersion: 1, ttlSec: 900 };
    const cases: Array<[string, Response]> = [
      ["wrong secret", await w.signed("POST", "/v1/holds", holdBody, { secret: "another-secret-that-is-long-enough-0123" })],
      ["stale", await w.signed("POST", "/v1/holds", holdBody, { ts: w.now - 61_000 })],
      ["future", await w.signed("POST", "/v1/holds", holdBody, { ts: w.now + 61_000 })],
      ["tampered body", await w.signed("POST", "/v1/holds", holdBody, { sendBody: JSON.stringify({ ...holdBody, amount: 100 }) })],
      ["bad signature", await w.signed("POST", "/v1/holds", holdBody, { headers: { "x-ledger-sig": "ab".repeat(32) } })],
      ["malformed signature", await w.signed("POST", "/v1/holds", holdBody, { headers: { "x-ledger-sig": "xyz" } })],
      ["missing ts", await w.signed("POST", "/v1/holds", holdBody, { headers: { "x-ledger-ts": "" } })],
    ];
    for (const [name, res] of cases) {
      expect(res.status, name).toBe(401);
      expect(["BAD_SIGNATURE", "STALE_REQUEST"], name).toContain((await body(res)).code);
    }
    // A signature for one path (or method) does not work on another.
    const ts = String(w.now);
    const sigForA = await hmacHex(HMAC_SECRET, `${ts}
GET
/v1/balance/${user}
${await sha256Hex("")}`);
    const send = (path: string, method = "GET") =>
      w.app.fetch(new Request(`https://ledger.test${path}`, { method, headers: { "x-ledger-ts": ts, "x-ledger-sig": sigForA } }), w.env);
    expect((await send(`/v1/balance/${user}`)).status).toBe(200);
    expect((await send(`/v1/balance/${uid()}`)).status).toBe(401);
    expect((await send(`/v1/holds/${hid()}/release`, "POST")).status).toBe(401);
    expect((await w.account(user))!.held).toBe(0);
  });

  it("refuses a too-short configured secret, Clerk tokens on worker routes, and never sends CORS headers", async () => {
    const w = await World.create({ LEDGER_HMAC_SECRET: "short-secret" });
    const user = uid();
    const weak = await w.signed("GET", `/v1/balance/${user}`, undefined, { secret: "short-secret" });
    expect(weak.status).toBe(401);
    w.setEnv({ LEDGER_HMAC_SECRET: HMAC_SECRET });
    const withToken = await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: { Authorization: `Bearer ${await w.token(user)}` } });
    expect(withToken.status).toBe(401);
    expect((await body(withToken)).code).toBe("WRONG_AUTH");
    const fromBrowser = await w.signed("GET", `/v1/balance/${user}`, undefined, { headers: { Origin: ORIGIN } });
    expect(fromBrowser.status).toBe(200);
    expect(fromBrowser.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const preflight = await w.app.fetch(new Request("https://ledger.test/v1/holds", { method: "OPTIONS", headers: { Origin: ORIGIN } }), w.env);
    expect(preflight.status).toBe(405);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("caps request bodies at 16 KB", async () => {
    const w = await World.create();
    const big = { holdId: hid(), userId: uid(), amount: 1, tool: "upscale", priceVersion: 1, meta: { pad: "x".repeat(17_000) } };
    const res = await w.signed("POST", "/v1/holds", big);
    expect(res.status).toBe(413);
  });
});

describe("browser routes (Clerk session tokens)", () => {
  it("rejects missing, expired, not-yet-valid, wrong-azp, wrong-key, tampered and unsigned tokens", async () => {
    const w = await World.create();
    const user = uid();
    w.clerk.set(user, { email: `${user}@example.com` });
    const s = Math.floor(w.now / 1000);
    const other = await otherClerkKeys();
    const good = await w.token(user);
    const [h, p] = good.split(".") as [string, string];
    const tamperedPayload = btoa(JSON.stringify({ sub: "user_victim", azp: ORIGIN, exp: s + 60 })).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const cases: Array<[string, string | null, number, string]> = [
      ["missing", null, 401, "MISSING_TOKEN"],
      ["expired", await w.token(user, { exp: s - 10 }), 401, "INVALID_TOKEN"],
      ["not yet valid", await w.token(user, { nbf: s + 30 }), 401, "INVALID_TOKEN"],
      ["wrong azp", await w.token(user, { azp: "https://evil.example" }), 401, "INVALID_TOKEN"],
      ["no azp", await w.token(user, { azp: undefined }), 401, "INVALID_TOKEN"],
      ["wrong key", await w.token(user, {}, { key: other.privateKey }), 401, "INVALID_TOKEN"],
      ["tampered", `${h}.${tamperedPayload}.${good.split(".")[2]}`, 401, "INVALID_TOKEN"],
      ["alg none", `${btoa(JSON.stringify({ alg: "none" })).replace(/=+$/, "")}.${p}.`, 401, "INVALID_TOKEN"],
      ["pending session", await w.token(user, { sts: "pending" }), 401, "INVALID_TOKEN"],
      ["bad subject", await w.token("org_123"), 401, "INVALID_TOKEN"],
      ["garbage", "not-a-token", 401, "INVALID_TOKEN"],
    ];
    for (const [name, token, status, code] of cases) {
      const res = await w.browser("GET", "/v1/me", { token });
      expect(res.status, name).toBe(status);
      expect((await body(res)).code, name).toBe(code);
    }
    expect(await w.account(user)).toBeNull();
    expect((await w.browser("GET", "/v1/me", { token: good })).status).toBe(200);
  });

  it("checks the issuer when CLERK_ISSUER is set", async () => {
    const w = await World.create({ CLERK_ISSUER: "https://clerk.frebies.in" });
    const user = uid();
    w.clerk.set(user, { email: `${user}@example.com` });
    expect((await w.browser("GET", "/v1/me", { token: await w.token(user, { iss: "https://evil.clerk.accounts.dev" }) })).status).toBe(401);
    expect((await w.browser("GET", "/v1/me", { token: await w.token(user, { iss: "https://clerk.frebies.in" }) })).status).toBe(200);
  });

  it("refuses HMAC headers on browser routes", async () => {
    const w = await World.create();
    const user = uid();
    const res = await w.browser("GET", "/v1/me", { userId: user, headers: { "x-ledger-sig": "ab".repeat(32), "x-ledger-ts": String(w.now) } });
    expect(res.status).toBe(401);
    expect((await body(res)).code).toBe("WRONG_AUTH");
  });

  it("answers CORS preflights for allowed origins only", async () => {
    const w = await World.create();
    const pre = await w.app.fetch(
      new Request("https://ledger.test/v1/checkout", { method: "OPTIONS", headers: { Origin: "https://www.frebies.in", "Access-Control-Request-Method": "POST" } }),
      w.env,
    );
    expect(pre.status).toBe(204);
    expect(pre.headers.get("Access-Control-Allow-Origin")).toBe("https://www.frebies.in");
    expect(pre.headers.get("Access-Control-Allow-Methods")).toBe("POST");
    expect(pre.headers.get("Access-Control-Allow-Headers")).toBe("authorization, content-type");
    expect(pre.headers.get("Access-Control-Max-Age")).toBe("7200");
    expect(pre.headers.get("Vary")).toContain("Origin");

    const evilPre = await w.app.fetch(new Request("https://ledger.test/v1/me", { method: "OPTIONS", headers: { Origin: "https://evil.example" } }), w.env);
    expect(evilPre.status).toBe(403);
    expect(evilPre.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const user = uid();
    w.clerk.set(user, { email: `${user}@example.com` });
    const evil = await w.browser("GET", "/v1/me", { userId: user, origin: "https://evil.example" });
    expect(evil.status).toBe(403);
    expect(evil.headers.get("Access-Control-Allow-Origin")).toBeNull();
    const noOrigin = await w.browser("GET", "/v1/me", { userId: user, origin: null });
    expect(noOrigin.status).toBe(200);
    expect(noOrigin.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("puts security headers on every response, including errors, and hides internal errors", async () => {
    const w = await World.create();
    const responses = [
      await w.browser("GET", "/v1/nothing-here"),
      await w.browser("GET", "/v1/me", { token: null }),
      await w.browser("POST", "/v1/me", { userId: uid() }),
    ];
    expect(responses.map((r) => r.status)).toEqual([404, 401, 405]);
    for (const r of responses) {
      expect(r.headers.get("X-Frame-Options")).toBe("DENY");
      expect(r.headers.get("Strict-Transport-Security")).toContain("max-age=");
      expect(r.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(r.headers.get("Cache-Control")).toBe("no-store");
    }
    const broken = {
      prepare() {
        throw new Error("D1_ERROR: SQLITE_CORRUPT internal detail /secret/path");
      },
      batch() {
        throw new Error("D1_ERROR: SQLITE_CORRUPT internal detail /secret/path");
      },
    } as unknown as D1Database;
    w.setEnv({ DB: broken });
    const res = await w.signed("GET", `/v1/balance/${uid()}`);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(text).not.toContain("SQLITE");
    expect(text).not.toContain("secret");
    const b = JSON.parse(text);
    expect(b.errorId).toMatch(/^[0-9a-f]{12}$/);
    expect(w.logs.find((l) => l.errorId === b.errorId)?.message).toContain("SQLITE_CORRUPT");
  });

  it("rate-limits per IP and per user", async () => {
    const w = await World.create({}, { perIpPerMinute: 3, perUserPerMinute: 1000 });
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await w.browser("GET", "/v1/catalog", { ip: "192.0.2.99" })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    expect((await w.browser("GET", "/v1/catalog", { ip: "192.0.2.100" })).status).toBe(200);
    w.advance(61_000);
    expect((await w.browser("GET", "/v1/catalog", { ip: "192.0.2.99" })).status).toBe(200);

    const u = await World.create({}, { perIpPerMinute: 1000, perUserPerMinute: 2 });
    const user = uid();
    u.clerk.set(user, { email: `${user}@example.com` });
    const userStatuses = [];
    for (let i = 0; i < 3; i++) userStatuses.push((await u.browser("GET", "/v1/me", { userId: user, ip: `192.0.2.${110 + i}` })).status);
    expect(userStatuses).toEqual([200, 200, 429]);
  });
});

describe("admin", () => {
  it("only ADMIN_USER_IDS can adjust, freeze and inspect; every change is journaled", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const notAdmin = await w.browser("POST", "/v1/admin/adjust", { userId: user, body: { userId: user, amount: 50, reason: "testing" } });
    expect(notAdmin.status).toBe(403);
    expect((await body(notAdmin)).code).toBe("NOT_ADMIN");

    await w.signUp(ADMIN);
    const adj = await w.browser("POST", "/v1/admin/adjust", { userId: ADMIN, body: { userId: user, amount: 50, reason: "goodwill credit", key: "ticket-0001" } });
    expect(adj.status).toBe(200);
    expect((await body(adj)).account.balance.topup).toBe(50);
    const replay = await w.browser("POST", "/v1/admin/adjust", { userId: ADMIN, body: { userId: user, amount: 50, reason: "goodwill credit", key: "ticket-0001" } });
    expect((await body(replay)).account.balance.topup).toBe(50);
    const clash = await w.browser("POST", "/v1/admin/adjust", { userId: ADMIN, body: { userId: user, amount: 60, reason: "goodwill credit", key: "ticket-0001" } });
    expect(clash.status).toBe(409);
    const overdraw = await w.browser("POST", "/v1/admin/adjust", { userId: ADMIN, body: { userId: user, amount: -51, reason: "fix mistake", key: "ticket-0002" } });
    expect(overdraw.status).toBe(409);
    expect((await body(overdraw)).code).toBe("INSUFFICIENT_TOPUP");

    expect((await w.browser("POST", "/v1/admin/freeze", { userId: ADMIN, body: { userId: user } })).status).toBe(200);
    expect((await w.reserve(user, hid(), 1)).status).toBe(403);
    expect((await w.browser("POST", "/v1/admin/unfreeze", { userId: ADMIN, body: { userId: user } })).status).toBe(200);
    expect((await w.reserve(user, hid(), 1)).status).toBe(200);

    const view = await body(await w.browser("GET", `/v1/admin/account/${user}`, { userId: ADMIN }));
    expect(view.account.userId).toBe(user);
    expect(JSON.stringify(view)).not.toContain("identity_hash");
    expect(view.log.map((l: { action: string }) => l.action)).toEqual(expect.arrayContaining(["adjust", "freeze", "unfreeze"]));
    expect((await w.audit()).ok).toBe(true);
  });

  it("a token for an admin id signed by another key is refused", async () => {
    const w = await World.create();
    const token = await signJwt((await otherClerkKeys()).privateKey, { sub: ADMIN, azp: ORIGIN, exp: Math.floor(w.now / 1000) + 60 });
    expect((await w.browser("GET", `/v1/admin/account/${ADMIN}`, { token })).status).toBe(401);
  });
});
