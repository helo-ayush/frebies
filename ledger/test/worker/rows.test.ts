/**
 * Measures D1 rows read/written per operation (local D1 metrics; Cloudflare bills the same counters).
 * Prints a table and checks generous upper bounds so a regression in write volume fails loudly.
 */
import { describe, expect, it } from "vitest";
import { Ledger } from "../../src/ledger";
import * as Q from "../../src/sql";
import { DAY, World, body, hid, uid } from "./helpers";

interface Meter {
  read: number;
  written: number;
}

function meteredDb(db: D1Database, m: Meter): D1Database {
  const real = new WeakMap<object, D1PreparedStatement>();
  const add = (r: D1Result) => {
    m.read += r.meta?.rows_read ?? 0;
    m.written += r.meta?.rows_written ?? 0;
  };
  const wrap = (stmt: D1PreparedStatement): D1PreparedStatement => {
    const proxy = new Proxy(stmt, {
      get(target, prop) {
        if (prop === "bind") return (...args: unknown[]) => wrap(target.bind(...args));
        if (prop === "first") {
          return async (col?: string) => {
            const r = await target.all<Record<string, unknown>>();
            add(r);
            const row = r.results[0] ?? null;
            return col ? (row?.[col] ?? null) : row;
          };
        }
        if (prop === "all" || prop === "run") {
          return async () => {
            const r = await (target[prop] as () => Promise<D1Result>).call(target);
            add(r);
            return r;
          };
        }
        const v = Reflect.get(target, prop, target) as unknown;
        return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
      },
    });
    real.set(proxy, stmt);
    return proxy;
  };
  return new Proxy(db, {
    get(target, prop) {
      if (prop === "prepare") return (sql: string) => wrap(target.prepare(sql));
      if (prop === "batch") {
        return async (stmts: D1PreparedStatement[]) => {
          const res = await target.batch(stmts.map((s) => real.get(s) ?? s));
          res.forEach(add);
          return res;
        };
      }
      const v = Reflect.get(target, prop, target) as unknown;
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(target) : v;
    },
  });
}

describe("D1 rows per operation", () => {
  it("stays small for every hot path", async () => {
    const w = await World.create();
    const m: Meter = { read: 0, written: 0 };
    w.setEnv({ DB: meteredDb(w.env.DB, m) });
    const rows: Array<{ op: string; read: number; written: number }> = [];
    const measure = async <T>(op: string, fn: () => Promise<T>): Promise<T> => {
      m.read = 0;
      m.written = 0;
      const out = await fn();
      rows.push({ op, read: m.read, written: m.written });
      return out;
    };

    // Some background data so reads are not measured on empty tables.
    const background: string[] = [];
    for (let i = 0; i < 20; i++) {
      const u = uid();
      background.push(u);
      await w.signUp(u);
      await w.reserve(u, hid(), 3);
    }

    const user = uid();
    await measure("GET /v1/me, first visit (account, eligibility, IP slot, daily grant)", () => w.signUp(user));
    await measure("GET /v1/me, again the same day", () => w.me(user));
    await measure("GET /v1/balance (worker pre-check)", () => w.balance(user));
    const h = hid();
    await measure("POST /v1/holds (reserve)", () => w.reserve(user, h, 4));
    w.advance(5 * 60_000);
    await measure("POST /v1/holds/extend (1 hold, 5 min after reserve)", () => w.extend([h], 900));
    await measure("POST /v1/holds/:id/capture", () => w.capture(h, 3));
    const h2 = hid();
    await w.reserve(user, h2, 2);
    await measure("POST /v1/holds/:id/release", () => w.release(h2));
    await measure("repeat capture (idempotent no-op)", () => w.capture(h, 3));
    const checkout = await measure("POST /v1/checkout", () => w.checkout(user, "topup-100"));
    const { orderId } = await body(checkout);
    const p = w.pay(orderId);
    await measure("webhook order.paid (grant + event row)", () => w.webhook("order.paid", w.orderPaidPayload(p)));
    await measure("webhook replay, new event id (no grant)", () => w.webhook("order.paid", w.orderPaidPayload(p)));
    await measure("POST /v1/checkout/verify after the grant", async () =>
      w.browser("POST", "/v1/checkout/verify", {
        userId: user,
        body: { razorpay_order_id: orderId, razorpay_payment_id: p.id, razorpay_signature: await w.paymentSignature(orderId, p.id) },
      }),
    );
    await measure("GET /v1/history (50 rows max)", () => w.browser("GET", "/v1/history", { userId: user }));
    await measure("cron run, nothing due", () => w.cron());
    await w.reserve(user, hid(), 1, { ttlSec: 30 });
    w.advance(60_000);
    await measure("cron run, 1 hold expired", () => w.cron());
    w.advance(DAY);
    await measure("GET /v1/me, first visit of a new India day", () => w.me(user));
    const metered = new Ledger(w.env.DB, {});
    await measure("daily audit, first run (every row so far)", () => metered.audit(w.now));
    const tenNewRows = async () => {
      for (let i = 0; i < 5; i++) {
        const hh = hid();
        await w.reserve(user, hh, 1);
        await w.capture(hh, 1);
      }
    };
    await tenNewRows();
    await measure("daily audit, next run (10 new rows)", () => metered.audit(w.now));
    // Ten times more history must not make the next run cost more.
    await w.env.DB.batch(
      Array.from({ length: 400 }, (_, i) => w.env.DB.prepare(Q.ADJUST_ENTRY).bind(background[i % 20], 1, `grow:${i}`, "test", "history", w.now)),
    );
    await metered.audit(w.now);
    await tenNewRows();
    await measure("daily audit, next run after 400 more old rows (10 new)", () => metered.audit(w.now));
    await measure("full audit (tests only, re-reads everything)", () => metered.auditFull());

    console.log(
      "\nD1 rows per operation (local D1 metrics):\n" +
        rows.map((r) => `  ${r.op.padEnd(70)} read ${String(r.read).padStart(4)}  written ${String(r.written).padStart(3)}`).join("\n"),
    );
    const by = Object.fromEntries(rows.map((r) => [r.op, r]));
    expect(by["GET /v1/me, again the same day"]!.written).toBe(0);
    expect(by["GET /v1/balance (worker pre-check)"]!.written).toBe(0);
    expect(by["GET /v1/history (50 rows max)"]!.written).toBe(0);
    expect(by["cron run, nothing due"]!.written).toBe(0);
    expect(by["repeat capture (idempotent no-op)"]!.written).toBe(0);
    for (const r of rows) if (!r.op.includes("audit")) expect(r.written, r.op).toBeLessThanOrEqual(16);
    // The audit writes one checkpoint per account that moved, plus its mark.
    expect(by["daily audit, first run (every row so far)"]!.written).toBeLessThanOrEqual(21 + 2);
    expect(by["daily audit, next run (10 new rows)"]!.written).toBeLessThanOrEqual(1 + 2);
    const before = by["daily audit, next run (10 new rows)"]!.read;
    const after = by["daily audit, next run after 400 more old rows (10 new)"]!.read;
    expect(after).toBeLessThanOrEqual(before + 5);
    expect(by["full audit (tests only, re-reads everything)"]!.read).toBeGreaterThan(3 * after);
  });
});
