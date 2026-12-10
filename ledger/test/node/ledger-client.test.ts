import { describe, expect, it, vi } from "vitest";
import {
  InsufficientCredits,
  LedgerClient,
  LedgerConflict,
  LedgerRequestError,
  LedgerUnavailable,
  signLedgerRequest,
  toLedgerUserId,
  type LedgerClientOptions,
} from "../../../lib/billing/ledger-client";
import { hmacHex, hmacVerifyHex, sha256Hex } from "../../src/crypto";

const SECRET = "client-test-secret-0123456789abcdef012345";
const NOW = 1_765_000_000_000;

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: string;
}

function fakeFetch(responses: Array<(call: Call) => Response | Promise<Response>>) {
  const calls: Call[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    const call = { url: String(input), method: init?.method ?? "GET", headers, body: typeof init?.body === "string" ? init.body : "" };
    calls.push(call);
    const next = responses[Math.min(calls.length - 1, responses.length - 1)]!;
    return next(call);
  }) as typeof fetch;
  return { calls, fetchImpl };
}

const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const HOLD = {
  id: "job-1:0001",
  userId: "user_abc",
  amount: 4,
  state: "active",
  captured: null,
  tool: "upscale",
  priceVersion: 1,
  parts: { daily: 4, plan: 0, topup: 0 },
  createdAt: NOW,
  expiresAt: NOW + 900_000,
  closedAt: null,
};
const BALANCE = { daily: 6, plan: 0, topup: 0, total: 6, held: 4 };

function client(fetchImpl: typeof fetch, extra: Partial<LedgerClientOptions> = {}) {
  return new LedgerClient({ url: "https://ledger.frebies.in", secret: SECRET, fetchImpl, now: () => NOW, sleep: async () => undefined, ...extra });
}

describe("request signing", () => {
  it("matches the Worker's WebCrypto verifier byte for byte", async () => {
    const body = JSON.stringify({ holdId: "job-1:0001", userId: "user_abc", amount: 4 });
    const sig = signLedgerRequest(SECRET, String(NOW), "post", "/v1/holds", body);
    const signed = `${NOW}\nPOST\n/v1/holds\n${await sha256Hex(body)}`;
    expect(sig).toBe(await hmacHex(SECRET, signed));
    expect(await hmacVerifyHex(SECRET, signed, sig)).toBe(true);
    expect(await hmacVerifyHex(SECRET, signed.replace("POST", "GET"), sig)).toBe(false);
    // Pinned vector: changing the format on either side must break this test.
    expect(signLedgerRequest("k".repeat(32), "1700000000000", "GET", "/v1/balance/user_x", "")).toBe(
      await hmacHex("k".repeat(32), `1700000000000\nGET\n/v1/balance/user_x\n${await sha256Hex("")}`),
    );
  });

  it("maps HF worker owner ids to ledger user ids", () => {
    expect(toLedgerUserId("user:user_2abcDEF")).toBe("user_2abcDEF");
    expect(toLedgerUserId("user_2abcDEF")).toBe("user_2abcDEF");
    expect(toLedgerUserId("guest:123")).toBeNull();
    expect(toLedgerUserId("user:")).toBeNull();
    expect(toLedgerUserId(undefined)).toBeNull();
  });
});

describe("LedgerClient", () => {
  it("signs every request and sends the hold body", async () => {
    const { calls, fetchImpl } = fakeFetch([json(200, { hold: HOLD, balance: BALANCE })]);
    const res = await client(fetchImpl).reserve("job-1:0001", "user:user_abc", 4, "upscale", { w: 2048 });
    expect(res.hold.parts).toEqual({ daily: 4, plan: 0, topup: 0 });
    expect(res.balance.total).toBe(6);
    const call = calls[0]!;
    expect(call.url).toBe("https://ledger.frebies.in/v1/holds");
    expect(JSON.parse(call.body)).toEqual({ holdId: "job-1:0001", userId: "user_abc", amount: 4, tool: "upscale", priceVersion: 2, ttlSec: 900, meta: { w: 2048 } });
    expect(call.headers["x-ledger-ts"]).toBe(String(NOW));
    expect(call.headers["x-ledger-sig"]).toBe(signLedgerRequest(SECRET, String(NOW), "POST", "/v1/holds", call.body));
    expect(call.headers.authorization).toBeUndefined();
  });

  it("retries 5xx, 429 and network errors with the same body, then gives up with LedgerUnavailable", async () => {
    let t = NOW;
    const { calls, fetchImpl } = fakeFetch([
      json(503, { error: "busy", code: "LEDGER_UNAVAILABLE" }),
      () => {
        throw new TypeError("fetch failed");
      },
      json(200, { hold: { ...HOLD, state: "captured", captured: 3 }, balance: BALANCE }),
    ]);
    const c = client(fetchImpl, { now: () => (t += 1000) });
    const res = await c.capture("job-1:0001", 3);
    expect(res.hold.captured).toBe(3);
    expect(calls).toHaveLength(3);
    expect(new Set(calls.map((x) => x.body)).size).toBe(1);
    expect(new Set(calls.map((x) => x.headers["x-ledger-ts"])).size).toBe(3);

    const down = fakeFetch([json(500, { error: "x", code: "INTERNAL", errorId: "abc123" })]);
    const err = await client(down.fetchImpl).release("job-1:0001").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect(down.calls).toHaveLength(3);
  });

  it("times out a hanging request", async () => {
    const fetchImpl = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    const err = await client(fetchImpl, { timeoutMs: 20, maxAttempts: 2 }).getBalance("user_abc").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect((err as Error).message).toContain("20 ms");
  });

  it("turns 402, 409 and other 4xx answers into typed errors without retrying", async () => {
    const poor = fakeFetch([json(402, { error: "no", code: "INSUFFICIENT_CREDITS", required: 9, balance: 4 })]);
    const e402 = await client(poor.fetchImpl).reserve("job-2:0001", "user_abc", 9, "upscale").catch((e: unknown) => e);
    expect(e402).toBeInstanceOf(InsufficientCredits);
    expect(e402).toMatchObject({ required: 9, balance: 4, status: 402 });
    expect(poor.calls).toHaveLength(1);

    const closed = fakeFetch([json(409, { error: "closed", code: "HOLD_CLOSED", hold: { ...HOLD, state: "expired" } })]);
    const e409 = await client(closed.fetchImpl).capture("job-1:0001", 2).catch((e: unknown) => e);
    expect(e409).toBeInstanceOf(LedgerConflict);
    expect(e409).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "expired" } });

    const missing = fakeFetch([json(404, { error: "No such hold.", code: "HOLD_NOT_FOUND" })]);
    const e404 = await client(missing.fetchImpl).release("job-9:0001").catch((e: unknown) => e);
    expect(e404).toBeInstanceOf(LedgerRequestError);
    expect(e404).toMatchObject({ code: "HOLD_NOT_FOUND", status: 404 });
    expect(missing.calls).toHaveLength(1);
  });

  it("validates input locally and refuses to run unconfigured", async () => {
    const { calls, fetchImpl } = fakeFetch([json(200, {})]);
    const c = client(fetchImpl);
    const bad = [
      () => c.reserve("short", "user_abc", 1, "upscale"),
      () => c.reserve("job-1:0001", "guest:1", 1, "upscale"),
      () => c.reserve("job-1:0001", "user_abc", 0, "upscale"),
      () => c.reserve("job-1:0001", "user_abc", 1.5, "upscale"),
      () => c.reserve("job-1:0001", "user_abc", 1, "Up Scale"),
      () => c.reserve("job-1:0001", "user_abc", 1, "upscale", { pad: "x".repeat(3000) }),
      () => c.capture("job-1:0001", -1),
      () => c.extend(Array.from({ length: 101 }, (_, i) => `job-${i}:0001`)),
    ];
    for (const fn of bad) await expect(fn()).rejects.toBeInstanceOf(LedgerRequestError);
    expect(await c.extend([])).toEqual({ holds: [] });
    expect(calls).toHaveLength(0);

    for (const opts of [{ url: "http://ledger.frebies.in" }, { url: "https://ledger.frebies.in/v1" }, { secret: "too-short" }]) {
      const unconfigured = client(fetchImpl, opts);
      expect(unconfigured.isConfigured()).toBe(false);
      await expect(unconfigured.getBalance("user_abc")).rejects.toBeInstanceOf(LedgerUnavailable);
    }
    expect(client(fetchImpl, { url: "http://localhost:8787" }).isConfigured()).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe("LedgerClient review fixes", () => {
  it("never takes a settled hold for a fresh reservation (HOLD_CLOSED), and refuses a malformed hold", async () => {
    // The ledger answers a replayed reserve of a settled hold with 409 HOLD_CLOSED and the hold.
    const closed = fakeFetch([json(409, { error: "This hold is already released.", code: "HOLD_CLOSED", hold: { ...HOLD, state: "released" }, balance: BALANCE })]);
    const e409 = await client(closed.fetchImpl).reserve("job-1:0001", "user_abc", 4, "upscale").catch((e: unknown) => e);
    expect(e409).toBeInstanceOf(LedgerConflict);
    expect(e409).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "released" } });

    // An older ledger (or a proxy) answering 200 with a settled hold is refused the same way.
    const old = fakeFetch([json(200, { hold: { ...HOLD, state: "captured", captured: 4 }, balance: BALANCE })]);
    const e200 = await client(old.fetchImpl).reserve("job-1:0001", "user_abc", 4, "upscale").catch((e: unknown) => e);
    expect(e200).toBeInstanceOf(LedgerConflict);
    expect(e200).toMatchObject({ code: "HOLD_CLOSED", hold: { state: "captured" } });

    // A hold with another amount is not this request's hold.
    const other = fakeFetch([json(200, { hold: { ...HOLD, amount: 5 }, balance: BALANCE })]);
    expect(await client(other.fetchImpl).reserve("job-1:0001", "user_abc", 4, "upscale").catch((e: unknown) => e)).toMatchObject({ code: "HOLD_CONFLICT" });

    // A hold without a state is not assumed to be active.
    const { state: _state, ...noState } = HOLD;
    const malformed = fakeFetch([json(200, { hold: noState, balance: BALANCE })]);
    const bad = await client(malformed.fetchImpl).reserve("job-1:0001", "user_abc", 4, "upscale").catch((e: unknown) => e);
    expect(bad).toBeInstanceOf(LedgerUnavailable);
    expect((bad as Error).message).toContain("malformed hold");
  });

  it("keeps the 402 reason", async () => {
    const poor = fakeFetch([json(402, { error: "no", code: "INSUFFICIENT_CREDITS", required: 5, balance: 0, reason: "no_account" })]);
    const err = await client(poor.fetchImpl).reserve("job-3:0001", "user_abc", 5, "upscale").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(InsufficientCredits);
    expect(err).toMatchObject({ required: 5, balance: 0, reason: "no_account" });
  });

  it("releases the hold id once when every reserve answer was lost", async () => {
    const { calls, fetchImpl } = fakeFetch([
      json(503, { error: "busy", code: "LEDGER_UNAVAILABLE" }),
      json(503, { error: "busy", code: "LEDGER_UNAVAILABLE" }),
      json(503, { error: "busy", code: "LEDGER_UNAVAILABLE" }),
      json(200, { hold: { ...HOLD, state: "released" }, balance: BALANCE }),
    ]);
    const err = await client(fetchImpl).reserve("job-4:0001", "user_abc", 4, "upscale").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect(calls.map((c) => c.url.replace("https://ledger.frebies.in", ""))).toEqual(["/v1/holds", "/v1/holds", "/v1/holds", "/v1/holds/job-4:0001/release"]);

    // The release is best effort: when it fails too, the caller still gets the reserve's error.
    const down = fakeFetch([
      () => {
        throw new TypeError("fetch failed");
      },
    ]);
    const err2 = await client(down.fetchImpl).reserve("job-5:0001", "user_abc", 4, "upscale").catch((e: unknown) => e);
    expect(err2).toBeInstanceOf(LedgerUnavailable);
    expect(down.calls).toHaveLength(4);
  });

  it("honours Retry-After within the time budget, and gives up at once when it asks for longer", async () => {
    const sleeps: number[] = [];
    const sleep = async (ms: number) => {
      sleeps.push(ms);
    };
    const limited = (seconds: string) => () =>
      new Response(JSON.stringify({ error: "slow down", code: "RATE_LIMITED" }), { status: 429, headers: { "content-type": "application/json", "retry-after": seconds } });
    const ok = fakeFetch([limited("2"), json(200, { hold: { ...HOLD, state: "captured", captured: 3 }, balance: BALANCE })]);
    await client(ok.fetchImpl, { sleep }).capture("job-1:0001", 3);
    expect(sleeps).toHaveLength(1);
    expect(sleeps[0]).toBeGreaterThanOrEqual(2000);

    sleeps.length = 0;
    const long = fakeFetch([limited("30")]);
    const err = await client(long.fetchImpl, { sleep, maxTotalMs: 12_000 }).capture("job-1:0001", 3).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect(err).toMatchObject({ status: 429, retryAfterMs: 30_000 });
    expect(long.calls).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it("stops retrying when the total time budget is spent", async () => {
    let t = NOW;
    const slow = fakeFetch([
      () => {
        t += 7000; // each failed attempt takes 7 s
        return json(503, { error: "busy", code: "LEDGER_UNAVAILABLE" })();
      },
    ]);
    const err = await client(slow.fetchImpl, { now: () => t, maxAttempts: 6, maxTotalMs: 12_000 }).release("job-1:0001").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect(slow.calls).toHaveLength(2);
  });

  it("sends x-ledger-gate only when a gate token is configured", async () => {
    const gated = fakeFetch([json(200, { hold: HOLD, balance: BALANCE })]);
    await client(gated.fetchImpl, { gateToken: "gate-token-for-tests-0123456789" }).reserve("job-1:0001", "user_abc", 4, "upscale");
    expect(gated.calls[0]!.headers["x-ledger-gate"]).toBe("gate-token-for-tests-0123456789");
    const plain = fakeFetch([json(200, { hold: HOLD, balance: BALANCE })]);
    await client(plain.fetchImpl, { gateToken: "" }).reserve("job-1:0001", "user_abc", 4, "upscale");
    expect(plain.calls[0]!.headers["x-ledger-gate"]).toBeUndefined();
  });

  it("refuses hold meta over 256 JSON characters, like the ledger", async () => {
    const { calls, fetchImpl } = fakeFetch([json(200, { hold: HOLD, balance: BALANCE })]);
    await expect(client(fetchImpl).reserve("job-1:0001", "user_abc", 4, "upscale", { pad: "x".repeat(300) })).rejects.toBeInstanceOf(LedgerRequestError);
    expect(calls).toHaveLength(0);
  });

  // Review finding: a refused reserve (429) was sent three times and then released, so accounts with no credits
  // could push the one worker address over the ledger's rate limit.
  it("does not retry a reserve refused with 429, and releases nothing after it", async () => {
    const limited = () =>
      new Response(JSON.stringify({ error: "slow down", code: "RATE_LIMITED" }), { status: 429, headers: { "content-type": "application/json", "retry-after": "2" } });
    const { calls, fetchImpl } = fakeFetch([limited, json(200, { hold: HOLD, balance: BALANCE })]);
    const err = await client(fetchImpl).reserve("job-6:0001", "user_abc", 4, "upscale").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(LedgerUnavailable);
    expect(err).toMatchObject({ status: 429, retryAfterMs: 2000 });
    expect(calls.map((c) => c.url.replace("https://ledger.frebies.in", ""))).toEqual(["/v1/holds"]);
    // Settling calls still ride out a short 429 (a capture is for a delivered result).
    const settle = fakeFetch([limited, json(200, { hold: { ...HOLD, state: "captured", captured: 4 }, balance: BALANCE })]);
    await client(settle.fetchImpl).capture("job-6:0001", 4);
    expect(settle.calls).toHaveLength(2);
  });

  it("a quick balance read is one attempt of at most 3 seconds", async () => {
    const down = fakeFetch([json(503, { error: "busy", code: "LEDGER_UNAVAILABLE" })]);
    await expect(client(down.fetchImpl).getBalance("user_abc", { quick: true })).rejects.toBeInstanceOf(LedgerUnavailable);
    expect(down.calls).toHaveLength(1);
    // A ledger that never answers: the one attempt is cut at 3 s (fake timers, so no real waiting), not at 8 s.
    let attempts = 0;
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) => {
      attempts += 1;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }) as typeof fetch;
    vi.useFakeTimers();
    try {
      const pending = client(hanging, { timeoutMs: 8000 }).getBalance("user_abc", { quick: true }).catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(2999);
      let settled = false;
      void pending.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      const err = await pending;
      expect(err).toBeInstanceOf(LedgerUnavailable);
      expect((err as Error).message).toContain("3000 ms");
      expect(attempts).toBe(1);
    } finally {
      vi.useRealTimers();
    }
    const ok = fakeFetch([json(200, { userId: "user_abc", exists: true, status: "active", balance: BALANCE, dailyEligible: true, dailyResetAt: NOW, planExpiresAt: null })]);
    const b = await client(ok.fetchImpl).getBalance("user_abc", { quick: true });
    expect(b).toMatchObject({ exists: true, status: "active", balance: { total: 6 } });
  });
});
