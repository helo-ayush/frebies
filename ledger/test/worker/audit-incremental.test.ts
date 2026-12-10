/**
 * The cron's daily audit is incremental: it reads only journal rows added since its last run. These tests check
 * that it still catches what the full audit catches, never raises false alarms while catching up, and never
 * counts rows twice when two runs overlap.
 */
import { describe, expect, it } from "vitest";
import { DAY, HOUR, World, hid, uid } from "./helpers";

async function busy(w: World, users: string[], rounds: number): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    for (const u of users) {
      const h = hid();
      expect((await w.reserve(u, h, 2)).status).toBe(200);
      expect((i % 2 === 0 ? await w.capture(h, 1) : await w.release(h)).status).toBe(200);
    }
  }
}

/** Accounts whose audit checkpoint differs from the balance (should be none once the audit has caught up). */
async function checkpointDrift(w: World): Promise<number> {
  const row = await w.env.DB.prepare(
    `SELECT COUNT(*) AS n FROM accounts WHERE audit_daily != daily_remaining OR audit_plan != plan_remaining
       OR audit_topup != topup_remaining OR audit_held != held`,
  ).first<{ n: number }>();
  return row!.n;
}

describe("incremental daily audit", () => {
  it("reads only new rows and catches balances or holds changed outside the journal", async () => {
    const w = await World.create();
    const users = [uid(), uid(), uid()];
    for (const u of users) await w.signUp(u);
    await busy(w, users, 4);
    expect(await w.ledger.audit(w.now)).toMatchObject({ ok: true, accounts: 3, behind: 0, skipped: false, mismatches: [] });
    expect(await w.ledger.audit(w.now)).toMatchObject({ ok: true, accounts: 0, mismatches: [] });
    expect(await checkpointDrift(w)).toBe(0);

    const [a, b, c] = users as [string, string, string];
    // Someone edits a balance by hand; the account moves again later.
    await w.env.DB.prepare("UPDATE accounts SET topup_remaining = topup_remaining + 5 WHERE user_id = ?1").bind(a).run();
    await w.fundTopup(a, 10);
    // Someone closes a hold by hand, without its close row.
    const h = hid();
    expect((await w.reserve(b, h, 1)).status).toBe(200);
    await w.env.DB.prepare("DROP TRIGGER holds_close_once").run();
    await w.env.DB.prepare("UPDATE holds SET state = 'released', closed_at = ?2 WHERE id = ?1").bind(h, w.now).run();

    const caught = await w.ledger.audit(w.now);
    expect(caught.ok).toBe(false);
    expect(caught.mismatches.map((m) => m.user_id).sort()).toEqual([a, b].sort());
    expect(caught.mismatches.find((m) => m.user_id === a)).toMatchObject({ topup_remaining: 15 + (caught.mismatches.find((m) => m.user_id === a)!.j_topup as number) - 10 });
    expect(caught.holdStateMismatches).toBe(1);
    expect(caught.mismatches.some((m) => m.user_id === c)).toBe(false);
    expect((await w.ledger.auditFull()).ok).toBe(false);

    // The edited account is flagged again whenever it moves, until someone fixes it.
    await w.fundTopup(a, 1);
    expect((await w.ledger.audit(w.now)).mismatches.map((m) => m.user_id)).toEqual([a]);
  });

  it("spreads a backlog over several runs without false alarms", async () => {
    const w = await World.create();
    const users = [uid(), uid()];
    for (const u of users) await w.signUp(u);
    await busy(w, users, 5);
    const runs = [];
    for (let i = 0; i < 60; i++) {
      const r = await w.ledger.audit(w.now, 3);
      runs.push(r);
      expect(r.mismatches, `run ${i}`).toEqual([]);
      expect(r.ok, `run ${i}`).toBe(true);
      if (r.behind === 0) break;
    }
    expect(runs.length).toBeGreaterThan(5);
    expect(runs[0]!.behind).toBeGreaterThan(runs[1]!.behind);
    expect(runs.at(-1)!.behind).toBe(0);
    expect(await checkpointDrift(w)).toBe(0);
    expect((await w.ledger.auditFull()).ok).toBe(true);
  });

  it("a run that started from a stale mark changes nothing", async () => {
    const w = await World.create();
    const users = [uid(), uid()];
    for (const u of users) await w.signUp(u);
    await busy(w, users, 2);
    const stale = await w.ledger.getState("audit_mark");
    expect((await w.ledger.audit(w.now)).ok).toBe(true);
    await busy(w, users, 2);

    const getState = w.ledger.getState.bind(w.ledger);
    w.ledger.getState = async (key: string) => (key === "audit_mark" ? stale : getState(key));
    const late = await w.ledger.audit(w.now);
    w.ledger.getState = getState;
    expect(late).toMatchObject({ skipped: true, mismatches: [] });

    expect(await w.audit()).toMatchObject({ ok: true, mismatches: [] });
    expect(await checkpointDrift(w)).toBe(0);
  });

  it("the cron audits once per UTC day, after 21:00", async () => {
    const w = await World.create();
    await w.signUp(uid());
    const audits = () => w.logs.filter((l) => l.event === "ledger_audit");
    await w.cron(); // 06:00 UTC
    expect(audits()).toHaveLength(0);
    w.advance(15 * HOUR); // 21:00 UTC
    await w.cron();
    await w.cron();
    expect(audits()).toHaveLength(1);
    expect(audits()[0]).toMatchObject({ level: "info", ok: true, accounts: 1, behind: 0, skipped: false });
    w.advance(DAY);
    await w.cron();
    expect(audits()).toHaveLength(2);
    expect(audits()[1]).toMatchObject({ ok: true, accounts: 0 });
  });
});
