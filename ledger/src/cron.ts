/**
 * Every 2 minutes: expire holds whose lease ran out, reconcile a few unpaid orders with Razorpay, and once a
 * day (after 21:00 UTC, 02:30 IST) run the incremental consistency audit, prune old webhook deliveries and log
 * the database size. Writes happen only when there is work.
 */
import { razorpayKeys, type Deps, type Env } from "./env";
import type { Ledger, OrderRow } from "./ledger";
import { reconcileOrder } from "./payments";

const EXPIRE_BATCH = 500;
const EXPIRE_ROUNDS = 4;
const RECONCILE_PER_RUN = 5;
/** Wait before the 2nd, 3rd, ... check of an order still "created" (the 1st is 10 min after checkout). */
const RECHECK_DELAYS_MS = [20 * 60_000, 60 * 60_000, 3 * 3_600_000, 12 * 3_600_000, 24 * 3_600_000];
const GIVE_UP_AFTER_MS = 48 * 3_600_000;
const AUDIT_UTC_HOUR = 21;
/** Razorpay retries a webhook for 24 hours; dedupe rows older than this are not needed. */
const WEBHOOK_KEEP_MS = 90 * 86_400_000;
const PRUNE_MAX_ROWS = 5000;
/** D1 Free allows 500 MB per database: warn well before. */
const DB_SIZE_WARN_BYTES = 350 * 1024 * 1024;

export interface CronReport {
  expired: number;
  reconciled: number;
  audit: "skipped" | "ok" | "mismatch";
}

export function nextCheck(order: OrderRow, now: number): { next: number | null; giveUp: boolean } {
  const done = order.checks + 1;
  if (!order.order_id || done > RECHECK_DELAYS_MS.length || now - order.created_at >= GIVE_UP_AFTER_MS) return { next: null, giveUp: true };
  return { next: now + RECHECK_DELAYS_MS[done - 1]!, giveUp: false };
}

export async function runCron(env: Env, ledger: Ledger, deps: Deps, now: number): Promise<CronReport> {
  const report: CronReport = { expired: 0, reconciled: 0, audit: "skipped" };

  for (let round = 0; round < EXPIRE_ROUNDS; round++) {
    const n = await ledger.expireDue(now, EXPIRE_BATCH);
    report.expired += n;
    if (n < EXPIRE_BATCH) break;
  }

  const keys = razorpayKeys(env);
  if (keys) {
    for (const order of await ledger.ordersToReconcile(now, RECONCILE_PER_RUN)) {
      try {
        const { status } = order.order_id ? await reconcileOrder(ledger, keys, deps.fetch, order, now, deps.log) : { status: order.status };
        if (status === "paid") {
          report.reconciled++;
          deps.log({ level: "info", event: "order_reconciled", order: order.id });
          continue;
        }
        const { next, giveUp } = nextCheck(order, now);
        await ledger.orderChecked(order.id, next, giveUp);
      } catch (err) {
        deps.log({ level: "warn", event: "reconcile_failed", order: order.id, message: err instanceof Error ? err.message.slice(0, 200) : "unknown" });
        const { next, giveUp } = nextCheck(order, now);
        await ledger.orderChecked(order.id, next, giveUp);
      }
    }
  }

  const utc = new Date(now);
  if (utc.getUTCHours() >= AUDIT_UTC_HOUR && (await ledger.claimAuditDay(utc.toISOString().slice(0, 10), now))) {
    const audit = await ledger.audit(now);
    report.audit = audit.ok ? "ok" : "mismatch";
    deps.log({
      level: audit.ok ? "info" : "error",
      event: "ledger_audit",
      ok: audit.ok,
      accounts: audit.accounts,
      mismatches: audit.mismatches.slice(0, 20),
      holdStateMismatches: audit.holdStateMismatches,
      holdsWithoutEntry: audit.holdsWithoutEntry,
      grantEntries: audit.grantEntries,
      grantingPayments: audit.grantingPayments,
      paidOrders: audit.paidOrders,
      paymentsToRefund: audit.paymentsToRefund,
      behind: audit.behind,
      skipped: audit.skipped,
    });
    const pruned = await ledger.prune(now, WEBHOOK_KEEP_MS, PRUNE_MAX_ROWS);
    const big = pruned.sizeBytes !== null && pruned.sizeBytes > DB_SIZE_WARN_BYTES;
    deps.log({ level: big ? "error" : "info", event: "ledger_housekeeping", webhookEventsPruned: pruned.webhookEvents, dbBytes: pruned.sizeBytes });
  }
  return report;
}
