/** Every D1 batch the ledger runs, with typed rows. One method = one batch = one transaction. */
import { DAILY_FREE_CREDITS, indiaDayOf, nextDailyResetAt } from "../../lib/billing/catalog";
import type { Deps } from "./env";
import * as Q from "./sql";

export const DAY_MS = 86_400_000;
/** A hold can live at most 24 h from creation, however often it is extended. */
export const MAX_HOLD_LIFETIME_MS = DAY_MS;

export type Eligibility = "pending" | "eligible" | "unverified" | "disposable" | "identity_reused" | "ip_limit" | "blocked";

export interface AccountRow {
  user_id: string;
  status: "active" | "frozen";
  frozen_reason: "admin" | "dispute" | null;
  /** An admin froze the account (a dispute freeze is tracked in `disputes`). */
  admin_frozen: number;
  daily_remaining: number;
  daily_day: string | null;
  plan_remaining: number;
  plan_expires_at: number | null;
  plan_started_at: number | null;
  plan_id: string | null;
  topup_remaining: number;
  held: number;
  eligibility: Eligibility;
  email_verified: number | null;
  identity_hash: string | null;
  checked_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface HoldRow {
  id: string;
  user_id: string;
  amount: number;
  from_daily: number;
  from_plan: number;
  from_topup: number;
  daily_day: string | null;
  plan_expires_at: number | null;
  plan_started_at: number | null;
  state: "active" | "captured" | "released" | "expired";
  captured: number | null;
  tool: string;
  price_version: number;
  meta: string | null;
  created_at: number;
  expires_at: number;
  closed_at: number | null;
}

export interface OrderRow {
  id: string;
  provider: "razorpay";
  order_id: string | null;
  user_id: string;
  product_id: string;
  kind: "topup" | "plan";
  amount_paise: number;
  currency: string;
  credits: number;
  days: number | null;
  mode: "test" | "live";
  catalog_version: number;
  status: "created" | "paid" | "failed";
  created_at: number;
  paid_at: number | null;
  checks: number;
  next_check_at: number | null;
  ip_hash: string | null;
  polled_at: number | null;
  net_hash: string | null;
  wide_hash: string | null;
  verify_at: number | null;
}

export interface PaymentRow {
  provider: "razorpay";
  payment_id: string;
  order_row: string;
  user_id: string;
  amount_paise: number;
  currency: string;
  grants: number;
  credits: number;
  flag: "extra_payment" | "amount_mismatch" | null;
  refund_status: "partial" | "full" | null;
  dispute_status: "open" | "won" | "lost" | null;
  created_at: number;
  updated_at: number;
}

export interface EntryRow {
  id: number;
  user_id: string;
  kind: string;
  idem_key?: string;
  d_daily: number;
  d_plan: number;
  d_topup: number;
  d_held: number;
  forfeited: number;
  tool: string | null;
  ref: string | null;
  meta: string | null;
  created_at: number;
}

export interface Balance {
  daily: number;
  plan: number;
  topup: number;
  total: number;
  held: number;
}

/** What the account can spend right now, applying the lazy rules without writing anything. */
export function effectiveBalance(a: AccountRow | null | undefined, now: number): Balance {
  if (!a) return { daily: 0, plan: 0, topup: 0, total: 0, held: 0 };
  const today = indiaDayOf(now);
  const daily = a.daily_day === today ? a.daily_remaining : a.eligibility === "eligible" ? DAILY_FREE_CREDITS : 0;
  const plan = a.plan_expires_at !== null && a.plan_expires_at > now ? a.plan_remaining : 0;
  return { daily, plan, topup: a.topup_remaining, total: daily + plan + a.topup_remaining, held: a.held };
}

export function holdJson(h: HoldRow) {
  return {
    id: h.id,
    userId: h.user_id,
    amount: h.amount,
    state: h.state,
    captured: h.captured,
    tool: h.tool,
    priceVersion: h.price_version,
    parts: { daily: h.from_daily, plan: h.from_plan, topup: h.from_topup },
    createdAt: h.created_at,
    expiresAt: h.expires_at,
    closedAt: h.closed_at,
  };
}

export function dailyResetAt(now: number): number {
  return nextDailyResetAt(now);
}

export type ReserveOutcome =
  | { kind: "ok"; hold: HoldRow; account: AccountRow }
  /** The same request again after the hold was settled: nothing is charged, the caller learns how it ended. */
  | { kind: "closed"; hold: HoldRow; account: AccountRow }
  | { kind: "conflict" }
  | { kind: "insufficient"; account: AccountRow | null; balance: number }
  | { kind: "frozen"; account: AccountRow };

export type SettleOutcome = { kind: "missing" } | { kind: "done"; hold: HoldRow; account: AccountRow };

/** Caps a new eligible account must fit under (all per India day). */
export interface EligibilitySlot {
  ipHash: string;
  ipCap: number;
  netHash: string;
  netCap: number;
  wideHash: string | null;
  wideCap: number;
  domainHash: string | null;
  domainCap: number;
  dayCap: number;
}

export interface CheckoutCaps {
  ipHash: string | null;
  /** The client's network (IPv4 /24 or IPv6 /56); null when the address is unknown. */
  netHash: string | null;
  /** The client's IPv6 /48; null for IPv4 or an unknown address. */
  wideHash: string | null;
  perUserHour: number;
  perUserDay: number;
  perIpDay: number;
  perNetDay: number;
  perWideDay: number;
  perDay: number;
}

export interface CheckoutCounts {
  userHour: number;
  userDay: number;
  ipDay: number;
  netDay: number;
  wideDay: number;
  /** The user has a paid order: the site-wide cap does not apply to them. */
  paidBefore: boolean;
  allDay: number;
}

/** What a refund or lost dispute did, from the reversal row's meta. */
export interface ReversalResult {
  target: number;
  reversed: number;
  claimed: number;
  short: number;
}

export type DisputeStatus = "open" | "won" | "lost" | "closed";

export interface GrantOutcome {
  payment: PaymentRow | null;
  order: OrderRow;
  account: AccountRow;
}

export interface AuditReport {
  /** Accounts covered: with rows since the last audit (incremental) or all of them (full). */
  accounts: number;
  mismatches: Array<Record<string, unknown>>;
  holdStateMismatches: number;
  holdsWithoutEntry: number;
  grantEntries: number;
  grantingPayments: number;
  paidOrders: number;
  paymentsToRefund: number;
  /** Journal rows left for later runs (incremental audit catching up after a long gap). */
  behind: number;
  /** Another audit moved the mark first; this run changed nothing. */
  skipped: boolean;
  ok: boolean;
}

/** Most journal rows one daily audit reads; a backlog beyond this is spread over the following days. */
export const AUDIT_MAX_ENTRIES = 250_000;

function parseAuditMark(raw: string | null): { entry: number; hold: number } {
  try {
    const v = raw ? (JSON.parse(raw) as { entry?: unknown; hold?: unknown }) : {};
    const n = (x: unknown) => (typeof x === "number" && Number.isSafeInteger(x) && x >= 0 ? x : 0);
    return { entry: n(v.entry), hold: n(v.hold) };
  } catch {
    return { entry: 0, hold: 0 };
  }
}

/** The admin_log row an idempotency key was first used for (ADMIN_LOG_BY_IDEM). */
export interface AdminLogKeyRow {
  action: string;
  target_user: string | null;
  created_at: number;
}

export class InsufficientForAdjust extends Error {
  constructor() {
    super("adjust would overdraw the top-up bucket");
    this.name = "InsufficientForAdjust";
  }
}

function first<T>(result: D1Result | undefined): T | null {
  const row = result?.results?.[0];
  return row ? (row as T) : null;
}

function reversalOf(entry: EntryRow | null): ReversalResult | null {
  if (!entry || entry.kind !== "reversal" || !entry.meta) return null;
  try {
    const m = JSON.parse(entry.meta) as Record<string, unknown>;
    const n = (v: unknown) => (typeof v === "number" ? v : 0);
    return { target: n(m.target), reversed: n(m.reversed), claimed: n(m.claimed), short: n(m.short) };
  } catch {
    return null;
  }
}

export class Ledger {
  constructor(
    private readonly db: D1Database,
    private readonly deps: Pick<Deps, "onBatch">,
  ) {}

  private s(sql: string, ...params: unknown[]): D1PreparedStatement {
    return this.db.prepare(sql).bind(...params);
  }

  private async batch(op: string, statements: D1PreparedStatement[]): Promise<D1Result[]> {
    const results = await this.db.batch(statements);
    if (this.deps.onBatch) {
      let rowsRead = 0;
      let rowsWritten = 0;
      for (const r of results) {
        rowsRead += r.meta?.rows_read ?? 0;
        rowsWritten += r.meta?.rows_written ?? 0;
      }
      this.deps.onBatch(op, { rowsRead, rowsWritten });
    }
    return results;
  }

  private normaliseUser(userId: string, now: number, plan = true): D1PreparedStatement[] {
    const today = indiaDayOf(now);
    const out = [this.s(Q.NORM_DAILY_USER, userId, today, DAILY_FREE_CREDITS, now)];
    if (plan) out.push(this.s(Q.NORM_PLAN_USER, userId, now));
    return out;
  }

  async getAccount(userId: string): Promise<AccountRow | null> {
    return (await this.db.prepare(Q.SELECT_ACCOUNT).bind(userId).first<AccountRow>()) ?? null;
  }

  async getHold(holdId: string): Promise<HoldRow | null> {
    return (await this.db.prepare(Q.SELECT_HOLD).bind(holdId).first<HoldRow>()) ?? null;
  }

  /** GET /v1/me when nothing else is needed: the lazy daily grant only (plan expiry waits for a POST). */
  async normaliseDaily(userId: string, now: number): Promise<AccountRow | null> {
    const res = await this.batch("me_daily", [...this.normaliseUser(userId, now, false), this.s(Q.SELECT_ACCOUNT, userId)]);
    return first<AccountRow>(res[1]);
  }

  async reserve(
    input: { holdId: string; userId: string; amount: number; tool: string; priceVersion: number; metaJson: string | null; ttlMs: number },
    now: number,
  ): Promise<ReserveOutcome> {
    const { holdId, userId, amount, tool } = input;
    const res = await this.batch("reserve", [
      ...this.normaliseUser(userId, now),
      this.s(Q.EXPIRE_USER_ENTRIES, now, userId),
      this.s(Q.CLAIM_TAKE_USER, userId, now),
      this.s(Q.CLAIM_SETTLE_USER, userId, now),
      this.s(Q.EXPIRE_USER_HOLDS, now, userId),
      this.s(Q.RESERVE_HOLD, holdId, userId, amount, tool, input.priceVersion, input.metaJson, now, input.ttlMs),
      this.s(Q.RESERVE_ENTRY, holdId, now),
      this.s(Q.SELECT_HOLD, holdId),
      this.s(Q.SELECT_ACCOUNT, userId),
    ]);
    const hold = first<HoldRow>(res[8]);
    const account = first<AccountRow>(res[9]);
    if (hold) {
      if (hold.user_id !== userId || hold.amount !== amount || hold.tool !== tool || !account) return { kind: "conflict" };
      return hold.state === "active" ? { kind: "ok", hold, account } : { kind: "closed", hold, account };
    }
    if (!account) return { kind: "insufficient", account: null, balance: 0 };
    if (account.status !== "active") return { kind: "frozen", account };
    return { kind: "insufficient", account, balance: effectiveBalance(account, now).total };
  }

  async capture(holdId: string, cost: number, now: number): Promise<SettleOutcome> {
    const today = indiaDayOf(now);
    const res = await this.batch("capture", [
      this.s(Q.NORM_DAILY_HOLD, holdId, today, DAILY_FREE_CREDITS, now),
      this.s(Q.NORM_PLAN_HOLD, holdId, now),
      this.s(Q.CAPTURE_ENTRY, holdId, cost, now),
      this.s(Q.CAPTURE_HOLD, holdId, cost, now),
      this.s(Q.CLAIM_TAKE_HOLD, holdId, now),
      this.s(Q.CLAIM_SETTLE_HOLD, holdId),
      this.s(Q.SELECT_HOLD, holdId),
      this.s(Q.SELECT_ACCOUNT_BY_HOLD, holdId),
    ]);
    const hold = first<HoldRow>(res[6]);
    const account = first<AccountRow>(res[7]);
    return hold && account ? { kind: "done", hold, account } : { kind: "missing" };
  }

  async release(holdId: string, now: number): Promise<SettleOutcome> {
    const today = indiaDayOf(now);
    const res = await this.batch("release", [
      this.s(Q.NORM_DAILY_HOLD, holdId, today, DAILY_FREE_CREDITS, now),
      this.s(Q.NORM_PLAN_HOLD, holdId, now),
      this.s(Q.RELEASE_ENTRY, holdId, now),
      this.s(Q.RELEASE_HOLD, holdId, now),
      this.s(Q.CLAIM_TAKE_HOLD, holdId, now),
      this.s(Q.CLAIM_SETTLE_HOLD, holdId),
      this.s(Q.SELECT_HOLD, holdId),
      this.s(Q.SELECT_ACCOUNT_BY_HOLD, holdId),
    ]);
    const hold = first<HoldRow>(res[6]);
    const account = first<AccountRow>(res[7]);
    return hold && account ? { kind: "done", hold, account } : { kind: "missing" };
  }

  /** Heartbeat. Never shortens a lease, never revives a hold whose lease already ran out. */
  async extend(ids: string[], ttlMs: number, now: number): Promise<Array<{ id: string; state: string; expiresAt: number | null }>> {
    const idsJson = JSON.stringify(ids);
    const res = await this.batch("extend", [
      this.s(Q.EXTEND_HOLDS, idsJson, now, ttlMs, MAX_HOLD_LIFETIME_MS),
      this.s(Q.SELECT_HOLDS_BY_IDS, idsJson),
    ]);
    const rows = new Map<string, { state: string; expires_at: number }>();
    for (const r of (res[1]?.results ?? []) as Array<{ id: string; state: string; expires_at: number }>) rows.set(r.id, r);
    return ids.map((id) => {
      const r = rows.get(id);
      if (!r) return { id, state: "missing", expiresAt: null };
      const state = r.state === "active" && r.expires_at <= now ? "expired" : r.state;
      return { id, state, expiresAt: r.expires_at };
    });
  }

  /** Cron: closes up to `limit` holds whose lease ran out and returns their credits. Returns how many. */
  async expireDue(now: number, limit: number): Promise<number> {
    const today = indiaDayOf(now);
    const res = await this.batch("expire_sweep", [
      this.s(Q.NORM_DAILY_OVERDUE, now, today, DAILY_FREE_CREDITS, now),
      this.s(Q.NORM_PLAN_OVERDUE, now, now),
      this.s(Q.EXPIRE_ENTRIES, now, limit),
      this.s(Q.CLAIM_TAKE_OVERDUE, now, now),
      this.s(Q.CLAIM_SETTLE_OVERDUE, now),
      this.s(Q.EXPIRE_HOLDS, now),
    ]);
    return res[5]?.meta?.changes ?? 0;
  }

  // ------------------------------------------------------------------------------------------------------
  // Accounts and eligibility

  async accountByIdentity(identityHash: string): Promise<string | null> {
    const row = await this.db.prepare(Q.ACCOUNT_BY_IDENTITY).bind(identityHash).first<{ user_id: string }>();
    return row?.user_id ?? null;
  }

  /**
   * Single flight for the eligibility check, across isolates: creates the account if needed and moves its
   * checked_at from the value this request read to now. Only the request whose move applied (`mine`) asks Clerk;
   * the others answer with the stored state.
   */
  async claimEligibilityCheck(userId: string, seen: AccountRow | null, now: number): Promise<{ mine: boolean; account: AccountRow }> {
    const res = await this.batch("eligibility_check", [
      this.s(Q.ENSURE_ACCOUNT, userId, now),
      this.s(Q.CLAIM_CHECK, userId, now, seen?.checked_at ?? null, seen?.eligibility ?? "pending"),
      this.s(Q.SELECT_ACCOUNT, userId),
    ]);
    const account = first<AccountRow>(res[2]);
    if (!account) throw new Error("account missing after eligibility check claim");
    return { mine: (res[1]?.meta?.changes ?? 0) > 0, account };
  }

  /**
   * Records an ineligible (or still pending) result and grants today's daily if due. `checkedAt` starts the retry
   * clock of pending and unverified accounts (later than now after Clerk answered 429).
   */
  async recordEligibility(userId: string, eligibility: Eligibility, emailVerified: 0 | 1 | null, checkedAt: number, now: number): Promise<AccountRow> {
    const res = await this.batch("eligibility", [
      this.s(Q.ENSURE_ACCOUNT, userId, now),
      this.s(Q.SET_ELIGIBILITY, userId, eligibility, emailVerified, checkedAt, now),
      ...this.normaliseUser(userId, now, false),
      this.s(Q.SELECT_ACCOUNT, userId),
    ]);
    const account = first<AccountRow>(res[3]);
    if (!account) throw new Error("account missing after eligibility batch");
    return account;
  }

  /**
   * Verified, non-disposable email with an identity no other account holds: claims a slot for today (under the
   * IP, network, domain and daily caps) and becomes eligible, or `ip_limit` when a cap is full (the identity is then
   * not stored). `releaseFrom` is a former holder of the identity that no longer exists in Clerk: the identity
   * moves over, but only together with a granted slot. Also returns today's claim count (for the daily-cap log).
   * Throws a UNIQUE error if another account claimed the identity concurrently.
   */
  async claimEligibility(
    userId: string,
    identityHash: string,
    slot: EligibilitySlot,
    now: number,
    releaseFrom: string | null = null,
  ): Promise<{ account: AccountRow; claimsToday: number }> {
    const today = indiaDayOf(now);
    const res = await this.batch("eligibility_claim", [
      this.s(Q.ENSURE_ACCOUNT, userId, now),
      this.s(
        Q.CLAIM_IP,
        userId,
        slot.ipHash,
        today,
        now,
        slot.ipCap,
        slot.netHash,
        slot.netCap,
        slot.wideHash,
        slot.wideCap,
        slot.domainHash,
        slot.domainCap,
        slot.dayCap,
      ),
      this.s(Q.RELEASE_IDENTITY_OF_GONE, releaseFrom ?? "", identityHash, userId, now),
      this.s(Q.SET_VERIFIED_IDENTITY, userId, identityHash, now),
      ...this.normaliseUser(userId, now, false),
      this.s(Q.CLAIMS_TODAY, today),
      this.s(Q.SELECT_ACCOUNT, userId),
    ]);
    const account = first<AccountRow>(res[6]);
    if (!account) throw new Error("account missing after eligibility batch");
    return { account, claimsToday: first<{ n: number }>(res[5])?.n ?? 0 };
  }

  async ensureAccount(userId: string, now: number): Promise<void> {
    await this.batch("ensure_account", [this.s(Q.ENSURE_ACCOUNT, userId, now)]);
  }

  // ------------------------------------------------------------------------------------------------------
  // Orders and payments

  /**
   * Writes the order only while the user, the client (IP, network, IPv6 /48) and the whole site are under their
   * checkout caps (one statement, so concurrent checkouts cannot overshoot). `created` is false when a cap refused
   * it; `checkoutsToday` is the site's count of checkouts this India day after it.
   */
  async createOrder(
    order: Omit<
      OrderRow,
      "provider" | "order_id" | "status" | "paid_at" | "checks" | "next_check_at" | "ip_hash" | "polled_at" | "net_hash" | "wide_hash" | "verify_at"
    >,
    firstCheckAt: number,
    caps: CheckoutCaps,
  ): Promise<{ created: boolean; checkoutsToday: number }> {
    const day = indiaDayOf(order.created_at);
    const res = await this.batch("order_create", [
      this.s(Q.ENSURE_ACCOUNT, order.user_id, order.created_at),
      this.s(
        Q.INSERT_ORDER,
        order.id,
        order.user_id,
        order.product_id,
        order.kind,
        order.amount_paise,
        order.currency,
        order.credits,
        order.days,
        order.mode,
        order.catalog_version,
        order.created_at,
        firstCheckAt,
        caps.ipHash,
        caps.perUserHour,
        caps.perUserDay,
        caps.perIpDay,
        day,
        caps.perDay,
        caps.netHash,
        caps.perNetDay,
        caps.wideHash,
        caps.perWideDay,
      ),
      this.s(Q.COUNT_CHECKOUT, order.id, day, order.created_at),
      this.s(Q.CHECKOUTS_TODAY, day),
    ]);
    return { created: (res[1]?.meta?.changes ?? 0) > 0, checkoutsToday: first<{ n: number }>(res[3])?.n ?? 0 };
  }

  /** The checkout counts behind a refused createOrder (read-only). */
  async checkoutCounts(userId: string, caps: Pick<CheckoutCaps, "ipHash" | "netHash" | "wideHash">, now: number): Promise<CheckoutCounts> {
    const row = await this.db
      .prepare(Q.CHECKOUT_COUNTS)
      .bind(userId, now, caps.ipHash, indiaDayOf(now), caps.netHash, caps.wideHash)
      .first<{ user_hour: number; user_day: number; ip_day: number; net_day: number; wide_day: number; paid_before: number; all_day: number }>();
    return {
      userHour: row?.user_hour ?? 0,
      userDay: row?.user_day ?? 0,
      ipDay: row?.ip_day ?? 0,
      netDay: row?.net_day ?? 0,
      wideDay: row?.wide_day ?? 0,
      paidBefore: (row?.paid_before ?? 0) === 1,
      allDay: row?.all_day ?? 0,
    };
  }

  /** The user's recent unpaid order of this product at today's price, to offer again (read-only; see OPEN_ORDER). */
  async openOrder(
    userId: string,
    product: { id: string; pricePaise: number },
    mode: "test" | "live",
    catalogVersion: number,
    madeAfter: number,
  ): Promise<OrderRow | null> {
    return (
      (await this.db
        .prepare(Q.OPEN_ORDER)
        .bind(userId, product.id, mode, product.pricePaise, catalogVersion, madeAfter)
        .first<OrderRow>()) ?? null
    );
  }

  /** True for the one order-status request that may ask Razorpay now (see CLAIM_ORDER_POLL). */
  async claimOrderPoll(orderRowId: string, now: number, minIntervalMs: number, windowMs: number): Promise<boolean> {
    const res = await this.batch("order_poll", [this.s(Q.CLAIM_ORDER_POLL, orderRowId, now, minIntervalMs, windowMs)]);
    return (res[0]?.meta?.changes ?? 0) > 0;
  }

  /** Records that a valid payment of the order reached checkout/verify (order-status polls may ask Razorpay again). */
  async markOrderVerify(orderRowId: string, now: number): Promise<void> {
    await this.batch("order_verify", [this.s(Q.SET_ORDER_VERIFY_AT, orderRowId, now)]);
  }

  async setOrderProviderId(id: string, providerOrderId: string): Promise<void> {
    await this.batch("order_link", [this.s(Q.SET_ORDER_PROVIDER_ID, id, providerOrderId)]);
  }

  async failOrder(id: string): Promise<void> {
    await this.batch("order_fail", [this.s(Q.FAIL_ORDER, id)]);
  }

  async orderByProviderId(providerOrderId: string): Promise<OrderRow | null> {
    return (await this.db.prepare(Q.ORDER_BY_PROVIDER_ID).bind(providerOrderId).first<OrderRow>()) ?? null;
  }

  async orderById(id: string): Promise<OrderRow | null> {
    return (await this.db.prepare(Q.ORDER_BY_ID).bind(id).first<OrderRow>()) ?? null;
  }

  async payment(paymentId: string): Promise<PaymentRow | null> {
    return (await this.db.prepare(Q.SELECT_PAYMENT).bind(paymentId).first<PaymentRow>()) ?? null;
  }

  /**
   * Records a captured payment for `order` and grants the order's credits once (idempotent by order). A
   * payment whose amount or currency differs, or a second captured payment on the same order, is recorded
   * with a flag and grants nothing.
   */
  async grantPayment(order: OrderRow, payment: { id: string; amount: number; currency: string }, now: number): Promise<GrantOutcome> {
    const res = await this.batch("grant", [
      ...this.normaliseUser(order.user_id, now),
      this.s(Q.RECORD_PAYMENT, payment.id, order.id, payment.amount, payment.currency, now),
      this.s(Q.GRANT_ENTRY, payment.id, now, DAY_MS),
      this.s(Q.MARK_ORDER_PAID, order.id, now),
      this.s(Q.SELECT_PAYMENT, payment.id),
      this.s(Q.ORDER_BY_ID, order.id),
      this.s(Q.SELECT_ACCOUNT, order.user_id),
    ]);
    const paymentRow = first<PaymentRow>(res[5]);
    const orderRow = first<OrderRow>(res[6]);
    const account = first<AccountRow>(res[7]);
    if (!orderRow || !account) throw new Error("order or account missing after grant batch");
    return { payment: paymentRow && paymentRow.order_row === order.id ? paymentRow : null, order: orderRow, account };
  }

  /**
   * Money refunded by Razorpay: reverse the matching share of the purchase from its bucket; what the bucket cannot
   * cover is claimed on the user's active holds and taken when they close. Returns what the reversal row recorded
   * (null when there was nothing to reverse, e.g. a payment that granted nothing).
   */
  async reverseForRefund(payment: PaymentRow, refundId: string, refundAmountPaise: number, fullyRefunded: boolean, now: number): Promise<ReversalResult | null> {
    const idem = `reversal:refund:${refundId}`;
    const res = await this.batch("refund", [
      ...this.normaliseUser(payment.user_id, now),
      this.s(Q.REVERSAL_ENTRY, payment.payment_id, refundAmountPaise, idem, "refund", now, fullyRefunded ? 1 : 0),
      this.s(Q.CLAIM_HOLDS, idem, now),
      this.s(Q.SET_REFUND_STATUS, payment.payment_id, fullyRefunded ? "full" : "partial", now),
      this.s(Q.ENTRY_BY_IDEM, idem),
    ]);
    return reversalOf(first<EntryRow>(res[5]));
  }

  /**
   * A dispute event. open/won/closed update the dispute and the freeze; lost also reverses everything of the
   * payment not yet reversed (bucket first, then claims on active holds). The account stays frozen while it has an
   * open or lost dispute an admin has not cleared, or an admin freeze.
   */
  async disputeChanged(payment: PaymentRow, disputeId: string, status: DisputeStatus, now: number): Promise<{ account: AccountRow | null; reversal: ReversalResult | null }> {
    const idem = `reversal:dispute:${disputeId}`;
    const lost = status === "lost";
    const statements = [
      ...(lost
        ? [
            ...this.normaliseUser(payment.user_id, now),
            this.s(Q.REVERSAL_ENTRY, payment.payment_id, null, idem, "dispute_lost", now, 1),
            this.s(Q.CLAIM_HOLDS, idem, now),
          ]
        : []),
      this.s(Q.DISPUTE_UPSERT, disputeId, payment.payment_id, status, now),
      this.s(Q.SYNC_PAYMENT_DISPUTE, payment.payment_id, now),
      this.s(Q.SYNC_FREEZE, payment.user_id, now),
      this.s(Q.ADMIN_LOG_FOR_PAYMENT, "razorpay", `dispute_${status}`, payment.payment_id, JSON.stringify({ disputeId }), now),
      this.s(Q.ENTRY_BY_IDEM, idem),
      this.s(Q.SELECT_ACCOUNT, payment.user_id),
    ];
    const res = await this.batch(`dispute_${status}`, statements);
    const n = res.length;
    return { account: first<AccountRow>(res[n - 1]), reversal: lost ? reversalOf(first<EntryRow>(res[n - 2])) : null };
  }

  async ordersToReconcile(now: number, limit: number): Promise<OrderRow[]> {
    const res = await this.db.prepare(Q.ORDERS_TO_RECONCILE).bind(now, limit).all<OrderRow>();
    return res.results ?? [];
  }

  async orderChecked(id: string, nextCheckAt: number | null, giveUp: boolean): Promise<void> {
    await this.batch("order_checked", [this.s(Q.ORDER_CHECKED, id, nextCheckAt, giveUp ? 1 : 0)]);
  }

  // ------------------------------------------------------------------------------------------------------
  // Admin

  /**
   * An admin top-up adjustment, idempotent by `idemKey`. `entry` is null when the admin's 24-hour cap refused it
   * (a replay of an applied key still returns its entry, with `applied` false). Logged once, when it applies.
   */
  async adjust(
    userId: string,
    amount: number,
    idemKey: string,
    actor: string,
    reason: string,
    now: number,
    opts: { dailyCap: number; sessionId: string | null },
  ): Promise<{ entry: EntryRow | null; account: AccountRow; applied: boolean }> {
    let res: D1Result[];
    try {
      res = await this.batch("adjust", [
        this.s(Q.ENSURE_ACCOUNT, userId, now),
        ...this.normaliseUser(userId, now),
        this.s(Q.ENTRY_BY_IDEM, idemKey),
        this.s(Q.ADMIN_ADJUST_ENTRY, userId, amount, idemKey, actor, reason, now, opts.dailyCap),
        this.s(Q.ADMIN_LOG_ADJUST, idemKey, opts.sessionId, now),
        this.s(Q.ENTRY_BY_IDEM, idemKey),
        this.s(Q.SELECT_ACCOUNT, userId),
      ]);
    } catch (err) {
      if (/CHECK constraint failed/i.test(String((err as Error)?.message ?? err))) throw new InsufficientForAdjust();
      throw err;
    }
    const before = first<EntryRow>(res[3]);
    const entry = first<EntryRow>(res[6]);
    const account = first<AccountRow>(res[7]);
    if (!account) throw new Error("adjust batch returned no account");
    return { entry, account, applied: !before && entry !== null };
  }

  /**
   * Admin freeze / unfreeze. An unfreeze lifts the admin freeze only; a dispute freeze stays unless
   * `clearDisputes` (the admin reviewed the open or lost disputes) is set. With `idemKey`, the change applies at most
   * once: `earlier` is the log row of the first use of that key (the change did not apply again).
   */
  async setFrozen(
    userId: string,
    frozen: boolean,
    actor: string,
    now: number,
    opts: { clearDisputes?: boolean; sessionId?: string | null; reason?: string | null; idemKey?: string | null } = {},
  ): Promise<{ account: AccountRow; earlier: AdminLogKeyRow | null }> {
    const clear = !frozen && opts.clearDisputes === true;
    const key = opts.idemKey ?? null;
    const detail: Record<string, unknown> = { sid: opts.sessionId ?? null };
    if (opts.reason) detail.reason = opts.reason;
    const res = await this.batch(frozen ? "freeze" : "unfreeze", [
      this.s(Q.ENSURE_ACCOUNT, userId, now),
      this.s(Q.ADMIN_LOG_BY_IDEM, key),
      this.s(Q.SET_ADMIN_FROZEN, userId, frozen ? 1 : 0, now, key),
      ...(clear ? [this.s(Q.CLEAR_DISPUTES, userId, now, key)] : []),
      this.s(Q.SYNC_FREEZE, userId, now),
      this.s(Q.ADMIN_LOG_ACTION, actor, frozen ? "freeze" : clear ? "unfreeze_override" : "unfreeze", userId, JSON.stringify(detail), now, key),
      this.s(Q.SELECT_ACCOUNT, userId),
    ]);
    const account = first<AccountRow>(res[res.length - 1]);
    if (!account) throw new Error("account missing after freeze batch");
    return { account, earlier: first<AdminLogKeyRow>(res[1]) };
  }

  /**
   * Admin: takes the email identity away from an account (it never gets daily credits again). Null when there is no
   * such account. With `idemKey`, at most once (see setFrozen).
   */
  async releaseIdentity(
    userId: string,
    actor: string,
    sessionId: string | null,
    now: number,
    idemKey: string | null = null,
  ): Promise<{ account: AccountRow | null; earlier: AdminLogKeyRow | null }> {
    const res = await this.batch("identity_release", [
      this.s(Q.ADMIN_LOG_BY_IDEM, idemKey),
      this.s(Q.ADMIN_RELEASE_IDENTITY, userId, now, idemKey),
      this.s(Q.ADMIN_LOG_ACTION, actor, "identity_release", userId, JSON.stringify({ sid: sessionId }), now, idemKey),
      this.s(Q.SELECT_ACCOUNT, userId),
    ]);
    return { account: first<AccountRow>(res[3]), earlier: first<AdminLogKeyRow>(res[0]) };
  }

  /** Admin: the next GET /v1/me runs the eligibility check again (any state except eligible). With `idemKey`, at most once. */
  async recheckEligibility(
    userId: string,
    actor: string,
    sessionId: string | null,
    now: number,
    idemKey: string | null = null,
  ): Promise<{ account: AccountRow | null; earlier: AdminLogKeyRow | null }> {
    const res = await this.batch("eligibility_recheck", [
      this.s(Q.ADMIN_LOG_BY_IDEM, idemKey),
      this.s(Q.ADMIN_RECHECK, userId, now, idemKey),
      this.s(Q.ADMIN_LOG_ACTION, actor, "eligibility_recheck", userId, JSON.stringify({ sid: sessionId }), now, idemKey),
      this.s(Q.SELECT_ACCOUNT, userId),
    ]);
    return { account: first<AccountRow>(res[3]), earlier: first<AdminLogKeyRow>(res[0]) };
  }

  /** The admin view of one account. `entries`: how many journal rows, newest first (1 to 200). */
  async adminView(userId: string, entries = 50) {
    const res = await this.db.batch([
      this.s(Q.SELECT_ACCOUNT, userId),
      this.s(`SELECT * FROM holds WHERE user_id = ?1 AND state = 'active' ORDER BY created_at DESC LIMIT 50`, userId),
      this.s(`SELECT * FROM entries WHERE user_id = ?1 ORDER BY id DESC LIMIT ?2`, userId, Math.min(200, Math.max(1, Math.floor(entries)))),
      this.s(`SELECT * FROM payments WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 50`, userId),
      this.s(`SELECT * FROM orders WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 20`, userId),
      this.s(`SELECT * FROM admin_log WHERE target_user = ?1 ORDER BY id DESC LIMIT 20`, userId),
      this.s(`SELECT * FROM disputes WHERE user_id = ?1 ORDER BY created_at DESC LIMIT 20`, userId),
      this.s(
        `SELECT c.* FROM hold_claims c JOIN holds h ON h.id = c.hold_id
         WHERE h.user_id = ?1 AND h.state = 'active' AND c.settled = 0 ORDER BY c.created_at LIMIT 50`,
        userId,
      ),
    ]);
    return {
      account: first<AccountRow>(res[0]),
      activeHolds: (res[1]?.results ?? []) as unknown as HoldRow[],
      entries: (res[2]?.results ?? []) as unknown as EntryRow[],
      payments: (res[3]?.results ?? []) as unknown as PaymentRow[],
      orders: (res[4]?.results ?? []) as unknown as OrderRow[],
      log: res[5]?.results ?? [],
      disputes: res[6]?.results ?? [],
      openClaims: res[7]?.results ?? [],
    };
  }

  // ------------------------------------------------------------------------------------------------------
  // Reads, audit, bookkeeping

  async history(userId: string, beforeId: number, limit: number): Promise<EntryRow[]> {
    const res = await this.db.prepare(Q.HISTORY).bind(userId, beforeId, limit).all<EntryRow>();
    return res.results ?? [];
  }

  /**
   * The daily consistency audit, incremental: checks only what changed since the last run (see sql.ts), so
   * its D1 reads stay proportional to a day's activity, not to the size of the journal.
   */
  async audit(now: number, maxEntries = AUDIT_MAX_ENTRIES): Promise<AuditReport> {
    const raw = await this.getState("audit_mark");
    const mark = parseAuditMark(raw);
    const res = await this.batch("audit", [
      this.s(Q.AUDIT_MISMATCHES, mark.entry, maxEntries, raw, DAILY_FREE_CREDITS),
      this.s(Q.AUDIT_CHECKS, mark.entry, mark.hold, maxEntries, raw),
      this.s(Q.AUDIT_ADVANCE, mark.entry, maxEntries, raw),
      this.s(Q.AUDIT_MARK_SET, mark.entry, mark.hold, maxEntries, raw, now),
    ]);
    const t = first<Record<string, number>>(res[1]) ?? {};
    return this.auditReport((res[0]?.results ?? []) as Array<Record<string, unknown>>, t, t.behind ?? 0, t.moved === 1);
  }

  /** Re-reads every account, hold and journal row. For tests and manual checks; too costly for the cron. */
  async auditFull(): Promise<AuditReport> {
    const res = await this.db.batch([this.s(Q.AUDIT_FULL_ACCOUNTS, DAILY_FREE_CREDITS), this.db.prepare(Q.AUDIT_FULL_TOTALS)]);
    return this.auditReport((res[0]?.results ?? []) as Array<Record<string, unknown>>, first<Record<string, number>>(res[1]) ?? {}, 0, false);
  }

  private auditReport(mismatches: Array<Record<string, unknown>>, t: Record<string, number>, behind: number, skipped: boolean): AuditReport {
    const report: AuditReport = {
      accounts: t.accounts ?? 0,
      mismatches,
      holdStateMismatches: t.hold_state_mismatches ?? 0,
      holdsWithoutEntry: t.holds_without_entry ?? 0,
      grantEntries: t.grant_entries ?? 0,
      grantingPayments: t.granting_payments ?? 0,
      paidOrders: t.paid_orders ?? 0,
      paymentsToRefund: t.payments_to_refund ?? 0,
      behind,
      skipped,
      ok: false,
    };
    report.ok =
      mismatches.length === 0 &&
      report.holdStateMismatches === 0 &&
      report.holdsWithoutEntry === 0 &&
      report.grantEntries === report.grantingPayments &&
      report.grantingPayments === report.paidOrders;
    return report;
  }

  /**
   * Daily housekeeping (with the audit): drops webhook deliveries older than `keepMs` (at most `max` rows) and
   * reports the database size, so growth towards the D1 limit shows up in the logs.
   */
  async prune(now: number, keepMs: number, max: number): Promise<{ webhookEvents: number; sizeBytes: number | null }> {
    const res = await this.batch("prune", [this.s(Q.PRUNE_WEBHOOK_EVENTS, now - keepMs, max)]);
    const meta = res[0]?.meta as (D1Result["meta"] & { size_after?: number }) | undefined;
    return { webhookEvents: meta?.changes ?? 0, sizeBytes: typeof meta?.size_after === "number" ? meta.size_after : null };
  }

  /** True for the first caller on a given (UTC) day, so overlapping cron runs audit once. */
  async claimAuditDay(day: string, now: number): Promise<boolean> {
    const res = await this.batch("audit_claim", [this.s(Q.CLAIM_AUDIT_DAY, day, now)]);
    return (res[0]?.meta?.changes ?? 0) > 0;
  }

  async getState(key: string): Promise<string | null> {
    const row = await this.db.prepare(Q.STATE_GET).bind(key).first<{ value: string }>();
    return row?.value ?? null;
  }

  async setState(key: string, value: string, now: number): Promise<void> {
    await this.batch("state", [this.s(Q.STATE_SET, key, value, now)]);
  }

  async webhookSeen(eventId: string): Promise<string | null> {
    const row = await this.db.prepare(Q.WEBHOOK_SEEN).bind(eventId).first<{ status: string }>();
    return row?.status ?? null;
  }

  async recordWebhook(eventId: string, event: string, status: "processed" | "ignored", note: string | null, now: number): Promise<void> {
    await this.batch("webhook_record", [this.s(Q.WEBHOOK_RECORD, eventId, event.slice(0, 80), status, note, now)]);
  }
}
