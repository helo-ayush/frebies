/**
 * The admin command line's way in (scripts/admin.mjs): admin routes signed with LEDGER_ADMIN_SECRET instead of a
 * Clerk session. Its own secret, headers and context line, so the worker's secret never opens an admin route and
 * the admin secret never opens a worker route; idempotency keys make every retry of a change a no-op.
 */
import { describe, expect, it } from "vitest";
import { ADMIN_SIG_CONTEXT, CLI_ACTOR } from "../../src/app";
import { hmacHex, sha256Hex } from "../../src/crypto";
import { ADMIN, DAY, HMAC_SECRET, MIN, World, body, hid, uid } from "./helpers";

const ADMIN_SECRET = "test-admin-secret-0123456789abcdef0123456789";
const ADMIN_SECRET_NEXT = "test-admin-secret-next-0123456789abcdef01234";
const OWNER_IP = "198.51.100.9";

interface SignOpts {
  secret?: string;
  ts?: number;
  /** Sent instead of the signed body (tampering). */
  sendBody?: string;
  /** Sent to this path instead of the signed one. */
  sendPath?: string;
  /** The first line of the signed string (the worker's scheme has none). */
  context?: string | null;
  headers?: Record<string, string>;
  ip?: string;
}

/** A request signed the way scripts/admin.mjs signs it. */
async function admin(w: World, method: "GET" | "POST", path: string, payload?: unknown, opts: SignOpts = {}): Promise<Response> {
  const raw = method === "GET" || payload === undefined ? "" : JSON.stringify(payload);
  const ts = String(opts.ts ?? w.now);
  const context = opts.context === undefined ? ADMIN_SIG_CONTEXT : opts.context;
  const lines = [ts, method, path, await sha256Hex(raw)];
  const sig = await hmacHex(opts.secret ?? ADMIN_SECRET, (context === null ? lines : [context, ...lines]).join("\n"));
  const headers: Record<string, string> = { "CF-Connecting-IP": opts.ip ?? OWNER_IP, "x-admin-ts": ts, "x-admin-sig": sig, ...opts.headers };
  if (method === "POST") headers["content-type"] = "application/json";
  const body = method === "POST" ? (opts.sendBody ?? raw) : undefined;
  return w.app.fetch(new Request(`https://ledger.test${opts.sendPath ?? path}`, { method, headers, body }), w.env);
}

const code = async (res: Response) => ((await body(res)).code as string | undefined) ?? null;

async function adminLog(w: World, user: string) {
  const rows = await w.env.DB.prepare("SELECT actor, action, detail, idem_key FROM admin_log WHERE target_user = ?1 ORDER BY id").bind(user).all<{
    actor: string;
    action: string;
    detail: string | null;
    idem_key: string | null;
  }>();
  return rows.results;
}

describe("admin signatures (the admin command line)", () => {
  it("a valid signature opens every admin route and acts as 'cli'", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET });
    const user = uid();
    await w.signUp(user);

    const view = await admin(w, "GET", `/v1/admin/account/${user}`);
    expect(view.status).toBe(200);
    expect((await body(view)).account).toMatchObject({ userId: user, status: "active" });

    const add = await admin(w, "POST", "/v1/admin/adjust", { userId: user, amount: 7, reason: "broken upscale result", key: "cli-add-00000001" });
    expect(add.status).toBe(200);
    expect(await body(add)).toMatchObject({ amount: 7, replayed: false, account: { stored: { topup: 7 } } });
    const entry = await w.env.DB.prepare("SELECT ref, meta FROM entries WHERE idem_key = 'adjust:cli-add-00000001'").first<{ ref: string; meta: string }>();
    expect(entry).toMatchObject({ ref: CLI_ACTOR });
    expect(JSON.parse(entry!.meta)).toEqual({ reason: "broken upscale result" });

    const freeze = await admin(w, "POST", "/v1/admin/freeze", { userId: user, reason: "abuse of free credits", key: "cli-frz-00000001" });
    expect(freeze.status).toBe(200);
    expect((await body(freeze)).account).toMatchObject({ status: "frozen", frozenReason: "admin" });
    expect((await admin(w, "POST", "/v1/admin/unfreeze", { userId: user, key: "cli-unf-00000001" })).status).toBe(200);
    expect((await admin(w, "POST", "/v1/admin/identity/release", { userId: user, key: "cli-rel-00000001" })).status).toBe(200);
    const recheck = await admin(w, "POST", "/v1/admin/recheck", { userId: user, key: "cli-rck-00000001" });
    expect(recheck.status).toBe(200);
    expect((await body(recheck)).account.eligibility).toBe("pending");

    const log = await adminLog(w, user);
    expect(log.map((r) => [r.actor, r.action])).toEqual([
      ["cli", "adjust"],
      ["cli", "freeze"],
      ["cli", "unfreeze"],
      ["cli", "identity_release"],
      ["cli", "eligibility_recheck"],
    ]);
    expect(JSON.parse(log[1]!.detail!)).toMatchObject({ reason: "abuse of free credits" });
    // GET with a query: the query is part of what is signed.
    const short = await admin(w, "GET", `/v1/admin/account/${user}?entries=2`);
    expect(short.status).toBe(200);
    expect((await body(short)).entries).toHaveLength(2);
    expect(w.logs.some((l) => l.event === "admin_adjust" && l.actor === "cli")).toBe(true);
  });

  it("refuses expired, future, wrong-secret, tampered and malformed signatures", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET });
    const user = uid();
    await w.signUp(user);
    const adjust = { userId: user, amount: 5, reason: "support", key: "cli-tamper-0001" };
    const cases: Array<[string, Response, string]> = [
      ["expired", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { ts: w.now - 61_000 }), "STALE_REQUEST"],
      ["future", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { ts: w.now + 61_000 }), "STALE_REQUEST"],
      ["wrong secret", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { secret: "another-admin-secret-0123456789abcdef" }), "BAD_SIGNATURE"],
      ["tampered body", await admin(w, "POST", "/v1/admin/adjust", adjust, { sendBody: JSON.stringify({ ...adjust, amount: 5000 }) }), "BAD_SIGNATURE"],
      ["other path", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { sendPath: `/v1/admin/account/${uid()}` }), "BAD_SIGNATURE"],
      ["other query", await admin(w, "GET", `/v1/admin/account/${user}?entries=2`, undefined, { sendPath: `/v1/admin/account/${user}?entries=200` }), "BAD_SIGNATURE"],
      ["no context line", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { context: null }), "BAD_SIGNATURE"],
      ["malformed", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { headers: { "x-admin-sig": "xyz" } }), "BAD_SIGNATURE"],
      ["no timestamp", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { headers: { "x-admin-ts": "" } }), "BAD_SIGNATURE"],
      ["with a session token too", await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { headers: { Authorization: `Bearer ${await w.token(ADMIN)}` } }), "WRONG_AUTH"],
    ];
    for (const [name, res, expected] of cases) {
      expect(res.status, name).toBe(401);
      expect(await code(res), name).toBe(expected);
    }
    expect((await w.account(user))!.topup_remaining).toBe(0);
    expect(w.logs.some((l) => l.event === "admin_sig_rejected")).toBe(true);
    // Still fine with a fresh, correct signature (one minute later, so the bad tries above don't count).
    w.advance(MIN);
    expect((await admin(w, "GET", `/v1/admin/account/${user}`)).status).toBe(200);
  });

  it("the worker's secret never opens an admin route", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET });
    const user = uid();
    await w.signUp(user);
    // Admin headers signed with the worker's secret.
    const withWorkerSecret = await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { secret: HMAC_SECRET });
    expect(withWorkerSecret.status).toBe(401);
    expect(await code(withWorkerSecret)).toBe("BAD_SIGNATURE");
    // The worker's own headers and scheme on an admin route.
    const workerStyle = await w.signed("GET", `/v1/admin/account/${user}`);
    expect(workerStyle.status).toBe(401);
    expect(await code(workerStyle)).toBe("WRONG_AUTH");
    const workerAdjust = await w.signed("POST", "/v1/admin/adjust", { userId: user, amount: 50, reason: "x-x-x", key: "wrk-adjust-0001" });
    expect(workerAdjust.status).toBe(401);
    expect((await w.account(user))!.topup_remaining).toBe(0);

    // An admin secret set to the worker's value is ignored: the signature path is then simply off.
    w.setEnv({ LEDGER_ADMIN_SECRET: HMAC_SECRET });
    w.advance(MIN);
    const same = await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { secret: HMAC_SECRET });
    expect(same.status).toBe(401);
    expect(await code(same)).toBe("ADMIN_SIG_OFF");
    expect(w.logs.some((l) => l.event === "admin_sig_off" && String(l.problem).includes("worker secret"))).toBe(true);
  });

  it("the admin secret never opens a worker route or a signed-in user's route", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET });
    const user = uid();
    await w.signUp(user);
    const hold = { holdId: hid(), userId: user, amount: 1, tool: "upscale", priceVersion: 1, ttlSec: 900 };
    // The worker's headers and scheme, signed with the admin secret.
    const reserve = await w.signed("POST", "/v1/holds", hold, { secret: ADMIN_SECRET });
    expect(reserve.status).toBe(401);
    expect(await code(reserve)).toBe("BAD_SIGNATURE");
    expect((await w.signed("GET", `/v1/balance/${user}`, undefined, { secret: ADMIN_SECRET })).status).toBe(401);
    // Admin headers on worker routes.
    const adminHeaders = await admin(w, "POST", "/v1/holds", hold);
    expect(adminHeaders.status).toBe(401);
    expect(await code(adminHeaders)).toBe("WRONG_AUTH");
    expect((await admin(w, "GET", `/v1/balance/${user}`)).status).toBe(401);
    expect((await admin(w, "POST", `/v1/holds/${hold.holdId}/release`, {})).status).toBe(401);
    // ... and on Clerk routes, with or without a session token.
    const me = await admin(w, "GET", "/v1/me");
    expect(me.status).toBe(401);
    expect(await code(me)).toBe("WRONG_AUTH");
    expect((await admin(w, "GET", "/v1/me", undefined, { headers: { Authorization: `Bearer ${await w.token(user)}` } })).status).toBe(401);
    expect((await w.account(user))!.held).toBe(0);
    // The worker still gets through with its own secret.
    expect((await w.reserve(user, hid(), 1)).status).toBe(200);
  });

  it("is off when no admin secret is set (or it is too short); Clerk admins still work", async () => {
    const w = await World.create();
    const user = uid();
    await w.signUp(user);
    const off = await admin(w, "GET", `/v1/admin/account/${user}`);
    expect(off.status).toBe(401);
    expect(await code(off)).toBe("ADMIN_SIG_OFF");
    w.setEnv({ LEDGER_ADMIN_SECRET: "too-short-secret" });
    expect(await code(await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { secret: "too-short-secret" }))).toBe("ADMIN_SIG_OFF");
    expect((await w.browser("GET", `/v1/admin/account/${user}`, { userId: ADMIN })).status).toBe(200);
  });

  it("accepts the next secret during a rotation, and only the new one after it", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET, LEDGER_ADMIN_SECRET_NEXT: ADMIN_SECRET_NEXT });
    const user = uid();
    await w.signUp(user);
    expect((await admin(w, "GET", `/v1/admin/account/${user}`)).status).toBe(200);
    expect((await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { secret: ADMIN_SECRET_NEXT })).status).toBe(200);
    // Rotation done: the new value is the secret, _NEXT is gone (whitespace around it is ignored).
    w.setEnv({ LEDGER_ADMIN_SECRET: `${ADMIN_SECRET_NEXT}\n`, LEDGER_ADMIN_SECRET_NEXT: undefined });
    expect((await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { secret: ADMIN_SECRET_NEXT })).status).toBe(200);
    const old = await admin(w, "GET", `/v1/admin/account/${user}`);
    expect(old.status).toBe(401);
    expect(await code(old)).toBe("BAD_SIGNATURE");
  });

  it("add and remove: a retry with the same key applies once; another change with that key is refused", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET });
    const user = uid();
    await w.signUp(user);
    const add = { userId: user, amount: 25, reason: "credits back for a broken dub", key: "cli-add-retry-0001" };
    const first = await admin(w, "POST", "/v1/admin/adjust", add);
    expect(await body(first)).toMatchObject({ replayed: false, account: { stored: { topup: 25 } } });
    w.advance(5_000);
    const retry = await admin(w, "POST", "/v1/admin/adjust", add);
    expect(retry.status).toBe(200);
    expect(await body(retry)).toMatchObject({ replayed: true, account: { stored: { topup: 25 } } });
    const changed = await admin(w, "POST", "/v1/admin/adjust", { ...add, amount: 26 });
    expect(changed.status).toBe(409);
    expect(await code(changed)).toBe("ADJUST_CONFLICT");

    const remove = { userId: user, amount: -10, reason: "duplicate give-back", key: "cli-remove-retry-0001" };
    expect(await body(await admin(w, "POST", "/v1/admin/adjust", remove))).toMatchObject({ replayed: false, account: { stored: { topup: 15 } } });
    w.advance(5_000);
    expect(await body(await admin(w, "POST", "/v1/admin/adjust", remove))).toMatchObject({ replayed: true, account: { stored: { topup: 15 } } });
    // Removing more than the top-up bucket holds is refused and changes nothing.
    const tooMuch = await admin(w, "POST", "/v1/admin/adjust", { userId: user, amount: -16, reason: "too much", key: "cli-remove-big-0001" });
    expect(tooMuch.status).toBe(409);
    expect(await code(tooMuch)).toBe("INSUFFICIENT_TOPUP");

    expect((await w.account(user))!.topup_remaining).toBe(15);
    const rows = await w.env.DB.prepare("SELECT d_topup FROM entries WHERE user_id = ?1 AND kind = 'adjust' ORDER BY id").bind(user).all<{ d_topup: number }>();
    expect(rows.results.map((r) => r.d_topup)).toEqual([25, -10]);
    expect((await adminLog(w, user)).filter((r) => r.action === "adjust")).toHaveLength(2);
    expect((await w.audit()).ok).toBe(true);
  });

  it("freeze, unfreeze, release and recheck with a key apply once; a late retry can't undo a later change", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET });
    const user = uid();
    await w.signUp(user);
    const freeze = { userId: user, reason: "chargeback abuse", key: "cli-freeze-late-0001" };
    expect((await body(await admin(w, "POST", "/v1/admin/freeze", freeze))).account.status).toBe("frozen");
    expect((await body(await admin(w, "POST", "/v1/admin/unfreeze", { userId: user, key: "cli-unfreeze-0001" }))).account.status).toBe("active");
    // The first freeze arrives again (a retry that was still on its way): nothing changes.
    w.advance(20_000);
    const late = await admin(w, "POST", "/v1/admin/freeze", freeze);
    expect(late.status).toBe(200);
    expect(await body(late)).toMatchObject({ replayed: true, account: { status: "active" } });
    expect((await w.reserve(user, hid(), 1)).status).toBe(200);
    // The same key for someone else is a conflict.
    const other = uid();
    await w.signUp(other);
    const conflict = await admin(w, "POST", "/v1/admin/freeze", { ...freeze, userId: other });
    expect(conflict.status).toBe(409);
    expect(await code(conflict)).toBe("KEY_CONFLICT");
    expect((await w.account(other))!.status).toBe("active");

    const release = { userId: user, key: "cli-release-0001" };
    expect((await body(await admin(w, "POST", "/v1/admin/identity/release", release))).replayed).toBe(false);
    const recheck = { userId: user, key: "cli-recheck-0001" };
    expect((await body(await admin(w, "POST", "/v1/admin/recheck", recheck))).account.eligibility).toBe("pending");
    // The user comes back and is checked again; a late retry of the release must not block them again.
    await w.me(user, "203.0.113.77");
    const eligibility = (await w.account(user))!.eligibility;
    expect(await body(await admin(w, "POST", "/v1/admin/identity/release", release))).toMatchObject({ replayed: true, account: { eligibility } });
    expect(await body(await admin(w, "POST", "/v1/admin/recheck", recheck))).toMatchObject({ replayed: true, account: { eligibility } });

    expect((await adminLog(w, user)).map((r) => r.action)).toEqual(["freeze", "unfreeze", "identity_release", "eligibility_recheck"]);
    // Without a key (the Clerk admin path may leave it out) each call applies.
    expect((await body(await w.browser("POST", "/v1/admin/freeze", { userId: ADMIN, body: { userId: user } }))).account.status).toBe("frozen");
  });

  it("refuses an IP that keeps sending bad admin signatures, before any signature work", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET }, { adminAuthFailuresPerMinute: 3 });
    const user = uid();
    await w.signUp(user);
    for (let i = 0; i < 4; i++) {
      expect((await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { secret: `wrong-admin-secret-${i}-0123456789abcdef` })).status).toBe(401);
    }
    const blocked = await admin(w, "GET", `/v1/admin/account/${user}`);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get("Retry-After")).not.toBeNull();
    // Another address is not affected; the blocked one is let in again after the minute.
    expect((await admin(w, "GET", `/v1/admin/account/${user}`, undefined, { ip: "203.0.113.200" })).status).toBe(200);
    w.advance(MIN + 1000);
    expect((await admin(w, "GET", `/v1/admin/account/${user}`)).status).toBe(200);
  });

  it("checks fields: entries in range, reasons 3 to 200 characters, keys well formed", async () => {
    const w = await World.create({ LEDGER_ADMIN_SECRET: ADMIN_SECRET });
    const user = uid();
    await w.signUp(user);
    expect((await admin(w, "GET", `/v1/admin/account/${user}?entries=0`)).status).toBe(400);
    expect((await admin(w, "GET", `/v1/admin/account/${user}?entries=201`)).status).toBe(400);
    expect((await admin(w, "GET", `/v1/admin/account/${user}?entries=200`)).status).toBe(200);
    expect((await admin(w, "POST", "/v1/admin/freeze", { userId: user, reason: "x" })).status).toBe(400);
    expect((await admin(w, "POST", "/v1/admin/freeze", { userId: user, key: "short" })).status).toBe(400);
    expect((await admin(w, "POST", "/v1/admin/recheck", { userId: uid(), key: "cli-nobody-0001" })).status).toBe(404);
    expect((await w.account(user))!.status).toBe("active");
    // The 24-hour adjustment cap counts the command line on its own.
    w.setEnv({ ADMIN_ADJUST_PER_DAY: "30" });
    expect((await admin(w, "POST", "/v1/admin/adjust", { userId: user, amount: 30, reason: "cap test", key: "cli-cap-0001" })).status).toBe(200);
    const capped = await admin(w, "POST", "/v1/admin/adjust", { userId: user, amount: 1, reason: "cap test", key: "cli-cap-0002" });
    expect(capped.status).toBe(429);
    expect(await code(capped)).toBe("ADJUST_DAILY_CAP");
    w.advance(DAY + 1000);
    expect((await admin(w, "POST", "/v1/admin/adjust", { userId: user, amount: 1, reason: "cap test", key: "cli-cap-0002" })).status).toBe(200);
  });
});
