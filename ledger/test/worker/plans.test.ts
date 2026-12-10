/**
 * Every statement on a request or cron path must reach rows through an index, so D1 rows read stay flat as
 * the tables grow (Free plan: 5M rows read per day). Only the full audit (tests and manual checks) scans.
 */
import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import * as Q from "../../src/sql";

const FULL_AUDIT = new Set(["AUDIT_FULL_ACCOUNTS", "AUDIT_FULL_TOTALS"]);
// INSERT ... SELECT into a parent table compiles SQLite's parent-side foreign-key check (entries.hold_id ->
// holds, payments.order_row -> orders); it only runs when the statement already has an FK violation outstanding
// (OP_FkIfZero), which never happens here.
const FK_GUARD = new Map([
  ["RESERVE_HOLD", ["SCAN entries"]],
  ["INSERT_ORDER", ["SCAN payments"]],
]);
// The daily audit may walk the active holds, the granting payments and the paid orders, each through a partial
// index: bounded by live jobs and purchases, not by the journal. Exact plan lines, so a full table scan fails.
const AUDIT_BOUNDED = new Set([
  "SCAN holds USING INDEX holds_active_expiry",
  "SCAN holds USING INDEX holds_user_active",
  "SCAN payments USING COVERING INDEX payments_one_grant_per_order",
  "SCAN orders USING COVERING INDEX orders_paid",
]);
const AUDIT_INCREMENTAL = new Set(["AUDIT_MISMATCHES", "AUDIT_CHECKS", "AUDIT_ADVANCE", "AUDIT_MARK_SET"]);

describe("query plans", () => {
  it("no request-path or cron statement scans a growing table", async () => {
    const problems: string[] = [];
    for (const [name, sql] of Object.entries(Q)) {
      if (typeof sql !== "string" || FULL_AUDIT.has(name)) continue;
      const params = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])));
      const plan = await env.DB.prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...Array.from({ length: params }, () => null))
        .all<{ detail: string }>();
      // CTEs and subqueries this plan builds first: scanning their (already narrowed) rows is fine, and their own
      // lines are checked like any other.
      const built = new Set(plan.results.map((r) => /^(?:MATERIALIZE|CO-ROUTINE) (.+)$/.exec(r.detail)?.[1]).filter(Boolean));
      for (const { detail } of plan.results) {
        if (!/^SCAN /.test(detail)) continue;
        // Constant rows and JSON arrays of ids.
        if (/^SCAN (CONSTANT ROW|json_each)/.test(detail)) continue;
        if (built.has(detail.slice("SCAN ".length))) continue;
        if (FK_GUARD.get(name)?.includes(detail)) continue;
        if (AUDIT_INCREMENTAL.has(name) && AUDIT_BOUNDED.has(detail)) continue;
        problems.push(`${name}: ${detail}`);
      }
    }
    expect(problems).toEqual([]);
  });
});
