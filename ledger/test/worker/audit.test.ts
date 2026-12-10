import { describe, expect, it } from "vitest";
import { DAY, HOUR, MIN, World, body, uid } from "./helpers";

/** Small seeded PRNG so a failing run can be replayed. */
function mulberry32(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Totals {
  daily_in: number;
  bought: number;
  adjusted: number;
  forfeited: number;
  spent: number;
  reversed: number;
}

async function conservation(w: World) {
  const t = (await w.env.DB.prepare(
    `SELECT
       IFNULL(SUM(CASE WHEN kind = 'daily' THEN json_extract(meta, '$.granted') ELSE 0 END), 0) AS daily_in,
       IFNULL(SUM(CASE WHEN kind IN ('topup', 'plan') THEN d_plan + d_topup ELSE 0 END), 0) AS bought,
       IFNULL(SUM(CASE WHEN kind = 'adjust' THEN d_topup ELSE 0 END), 0) AS adjusted,
       IFNULL(SUM(forfeited), 0) AS forfeited,
       IFNULL(SUM(CASE WHEN kind = 'capture' THEN json_extract(meta, '$.cost') ELSE 0 END), 0) AS spent,
       IFNULL(SUM(CASE WHEN kind = 'reversal' THEN -(d_plan + d_topup) ELSE 0 END), 0) AS reversed
     FROM entries`,
  ).first<Totals>())!;
  const held = (await w.env.DB.prepare("SELECT IFNULL(SUM(daily_remaining + plan_remaining + topup_remaining + held), 0) AS n FROM accounts").first<{ n: number }>())!.n;
  const captured = (await w.env.DB.prepare("SELECT IFNULL(SUM(captured), 0) AS n FROM holds WHERE state = 'captured'").first<{ n: number }>())!.n;
  return { t, held, captured };
}

describe("consistency audit after randomised operations", () => {
  for (const seed of [20261210, 777]) {
    it(`seed ${seed}: buckets match the journal, holds match their close rows, credits are conserved`, async () => {
      const w = await World.create({}, { perIpPerMinute: 1_000_000, perUserPerMinute: 1_000_000 });
      const rnd = mulberry32(seed);
      const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
      const users: string[] = [];
      for (let i = 0; i < 8; i++) {
        const u = uid();
        users.push(u);
        await w.signUp(u, i % 3 === 2 ? `${u}@mailinator.com` : undefined);
      }
      const holds: Array<{ id: string; user: string; amount: number }> = [];
      const payments: Array<{ user: string; id: string; amount: number; refunded: number }> = [];
      const statuses: Record<string, number> = {};
      const count = (k: string) => (statuses[k] = (statuses[k] ?? 0) + 1);
      let refundSeq = 0;
      let disputeSeq = 0;

      for (let step = 0; step < 500; step++) {
        const r = rnd();
        if (r < 0.3) {
          const user = pick(users);
          const amount = 1 + Math.floor(rnd() * 25);
          const id = `fz:${seed}:${step}`;
          const res = await w.reserve(user, id, amount, { ttlSec: pick([30, 60, 600, 3600]) });
          count(`reserve ${res.status}`);
          expect([200, 402, 403]).toContain(res.status);
          if (res.status === 200) holds.push({ id, user, amount });
        } else if (r < 0.45 && holds.length) {
          const h = pick(holds);
          const res = await w.capture(h.id, Math.floor(rnd() * (h.amount + 1)));
          count(`capture ${res.status}`);
          expect([200, 409]).toContain(res.status);
        } else if (r < 0.55 && holds.length) {
          const res = await w.release(pick(holds).id);
          count(`release ${res.status}`);
          expect([200, 409]).toContain(res.status);
        } else if (r < 0.6 && holds.length) {
          const res = await w.extend([pick(holds).id, pick(holds).id], pick([60, 900, 86_400]));
          expect(res.status).toBe(200);
        } else if (r < 0.7) {
          w.advance(pick([10_000, 5 * MIN, HOUR, 7 * HOUR, DAY]));
        } else if (r < 0.75) {
          await w.cron();
        } else if (r < 0.81) {
          const user = pick(users);
          const res = await w.checkout(user, pick(["topup-100", "topup-275", "plan-starter", "plan-plus"]));
          count(`checkout ${res.status}`);
          if (res.status === 200) {
            const { orderId } = await body(res);
            const p = w.pay(orderId, rnd() < 0.1 ? { amount: 100 } : {});
            const hook = await w.webhook(rnd() < 0.5 ? "order.paid" : "payment.captured", w.orderPaidPayload(p));
            expect(hook.status).toBe(200);
            if (rnd() < 0.3) await w.webhook("order.paid", w.orderPaidPayload(p)); // duplicate delivery
            payments.push({ user, id: p.id, amount: p.amount, refunded: 0 });
          }
        } else if (r < 0.85 && payments.length) {
          const p = pick(payments);
          if (p.refunded < p.amount) {
            const amount = rnd() < 0.5 ? p.amount - p.refunded : Math.max(1, Math.floor((p.amount - p.refunded) / 2));
            p.refunded += amount;
            const payment = w.rzpPayments.get(p.id)!;
            const res = await w.webhook("refund.processed", {
              refund: { entity: { id: `rfnd_F${seed}x${++refundSeq}`, payment_id: p.id, amount, currency: "INR", status: "processed" } },
              payment: { entity: { ...payment, amount_refunded: p.refunded } },
            });
            expect(res.status).toBe(200);
          }
        } else if (r < 0.9) {
          await w.me(pick(users));
        } else if (r < 0.94 && holds.length) {
          const h = pick(holds); // replay of an earlier reserve: never charges twice (409 once it was settled)
          const res = await w.reserve(h.user, h.id, h.amount);
          expect([200, 403, 409]).toContain(res.status);
        } else if (r < 0.97) {
          await w.fundTopup(pick(users), 1 + Math.floor(rnd() * 40));
        } else if (payments.length) {
          const p = pick(payments);
          const payment = w.rzpPayments.get(p.id)!;
          const id = `disp_F${seed}x${++disputeSeq}`;
          const dispute = (event: string, status: string) =>
            w.webhook(event, { payment: { entity: payment }, dispute: { entity: { id, payment_id: p.id, status } } });
          await dispute("payment.dispute.created", "open");
          const won = rnd() < 0.7;
          await dispute(won ? "payment.dispute.won" : "payment.dispute.lost", won ? "won" : "lost");
        }

        if (step % 50 === 49) {
          const audit = await w.audit();
          expect(audit.mismatches, `step ${step}`).toEqual([]);
          expect(audit.ok, `step ${step}`).toBe(true);
        }
      }

      // Let every lease run out and sweep.
      w.advance(2 * DAY);
      await w.cron();
      const audit = await w.audit();
      expect(audit.ok).toBe(true);
      const active = await w.env.DB.prepare("SELECT COUNT(*) AS n FROM holds WHERE state = 'active'").first<{ n: number }>();
      expect(active!.n).toBe(0);

      const { t, held, captured } = await conservation(w);
      expect(t.spent).toBe(captured);
      expect(t.daily_in + t.bought + t.adjusted - t.forfeited - t.spent - t.reversed).toBe(held);
      // Enough of each path ran to make the run meaningful.
      expect((statuses["reserve 200"] ?? 0) > 30).toBe(true);
      expect((statuses["capture 200"] ?? 0) > 5).toBe(true);
      expect((statuses["reserve 402"] ?? 0) > 0).toBe(true);
      console.log(`fuzz seed ${seed}:`, JSON.stringify({ ...statuses, totals: t, balancesPlusHeld: held }));
    });
  }
});
