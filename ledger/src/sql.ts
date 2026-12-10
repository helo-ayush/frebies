/**
 * Every SQL statement the ledger runs. All values are bound parameters (?N); the only string building below
 * happens once at module load, from constant fragments.
 *
 * Statements that change balances only ever INSERT into `entries`; the entries_apply trigger moves the
 * buckets. Each group used together is sent as one D1 batch, which is one SQLite transaction.
 */

// ---------------------------------------------------------------------------------------------------------
// Lazy normalisation. Run first in every batch that touches an account.
//   daily: a new India day resets the daily bucket to 10 (eligible) or 0, forfeiting yesterday's leftovers.
//   plan:  an ended plan's credits drop to 0 and the plan fields clear.
// `filter` selects the accounts; ?1 is whatever the filter needs.

// params: ?1 filter value, ?2 today (India day), ?3 daily credits, ?4 now
const normDaily = (filter: string) => `
INSERT INTO entries (user_id, kind, d_daily, forfeited, set_daily_day, idem_key, meta, created_at)
SELECT user_id, 'daily',
       (CASE WHEN eligibility = 'eligible' THEN ?3 ELSE 0 END) - daily_remaining,
       daily_remaining,
       ?2,
       'daily:' || user_id || ':' || ?2,
       json_object('day', ?2, 'granted', CASE WHEN eligibility = 'eligible' THEN ?3 ELSE 0 END, 'expired', daily_remaining),
       ?4
FROM accounts
WHERE ${filter}
  AND (daily_day IS NULL OR daily_day < ?2)
  AND (eligibility = 'eligible' OR daily_remaining > 0)
ON CONFLICT (idem_key) DO NOTHING`;

// params: ?1 filter value, ?2 now
const normPlan = (filter: string) => `
INSERT INTO entries (user_id, kind, d_plan, forfeited, set_plan_until, idem_key, ref, meta, created_at)
SELECT user_id, 'expire', -plan_remaining, plan_remaining, 0,
       'planend:' || user_id || ':' || plan_expires_at, plan_id,
       json_object('reason', 'plan_ended', 'planId', plan_id, 'endedAt', plan_expires_at, 'expired', plan_remaining),
       ?2
FROM accounts
WHERE ${filter}
  AND plan_expires_at IS NOT NULL AND plan_expires_at <= ?2
ON CONFLICT (idem_key) DO NOTHING`;

const BY_USER = "user_id = ?1";
const BY_HOLD = "user_id = (SELECT user_id FROM holds WHERE id = ?1)";
const BY_OVERDUE_HOLDS = "user_id IN (SELECT user_id FROM holds WHERE state = 'active' AND expires_at <= ?1)";

export const NORM_DAILY_USER = normDaily(BY_USER);
export const NORM_PLAN_USER = normPlan(BY_USER);
export const NORM_DAILY_HOLD = normDaily(BY_HOLD);
export const NORM_PLAN_HOLD = normPlan(BY_HOLD);
export const NORM_DAILY_OVERDUE = normDaily(BY_OVERDUE_HOLDS);
export const NORM_PLAN_OVERDUE = normPlan(BY_OVERDUE_HOLDS);

// ---------------------------------------------------------------------------------------------------------
// Returning a hold's credits. Used by capture (keeps `cost`), release and expire (keep 0).
// The kept cost comes out of the buckets in spending order (daily, then plan, then top-up), so the rest goes
// back top-up first. The daily part only goes back if the account is still on the India day of the hold; the
// plan part only if the same plan period is still running. Otherwise it is recorded as `forfeited`.

// Columns produced by the inner SELECT for a given cost expression. The daily part goes back only while the
// account is still on the India day the hold was taken (its daily_day, not the request's clock: a request that
// started just before midnight can land after another request already moved the account to the new day).
const returnParts = (cost: string, now: string) => `
  h.id, h.user_id, h.amount, h.tool,
  h.from_daily - MIN(${cost}, h.from_daily) AS r_daily,
  h.from_plan - MIN(MAX(${cost} - h.from_daily, 0), h.from_plan) AS r_plan,
  h.from_topup - MAX(${cost} - h.from_daily - h.from_plan, 0) AS r_topup,
  IFNULL(h.daily_day = a.daily_day, 0) AS daily_ok,
  IFNULL(a.plan_expires_at > ${now} AND a.plan_started_at = h.plan_started_at, 0) AS plan_ok`;

const closeEntry = (kind: "capture" | "release" | "expire", meta: string, now: string, inner: string) => `
INSERT INTO entries (user_id, kind, d_daily, d_plan, d_topup, d_held, forfeited, idem_key, hold_id, tool, meta, created_at)
SELECT user_id, '${kind}',
       CASE WHEN daily_ok THEN r_daily ELSE 0 END,
       CASE WHEN plan_ok THEN r_plan ELSE 0 END,
       r_topup,
       -amount,
       (CASE WHEN daily_ok THEN 0 ELSE r_daily END) + (CASE WHEN plan_ok THEN 0 ELSE r_plan END),
       'close:' || id, id, tool, ${meta}, ${now}
FROM (${inner})
WHERE true
ON CONFLICT (idem_key) DO NOTHING`;

// params: ?1 hold id, ?2 cost, ?3 now
export const CAPTURE_ENTRY = closeEntry(
  "capture",
  "json_object('cost', ?2)",
  "?3",
  `SELECT ${returnParts("?2", "?3")}
   FROM holds h JOIN accounts a ON a.user_id = h.user_id
   WHERE h.id = ?1 AND h.state = 'active' AND ?2 BETWEEN 0 AND h.amount`,
);

// params: ?1 hold id, ?2 cost, ?3 now
export const CAPTURE_HOLD = `
UPDATE holds SET state = 'captured', captured = ?2, closed_at = ?3
WHERE id = ?1 AND state = 'active'
  AND EXISTS (SELECT 1 FROM entries WHERE idem_key = 'close:' || ?1 AND kind = 'capture')`;

// params: ?1 hold id, ?2 now
export const RELEASE_ENTRY = closeEntry(
  "release",
  "NULL",
  "?2",
  `SELECT ${returnParts("0", "?2")}
   FROM holds h JOIN accounts a ON a.user_id = h.user_id
   WHERE h.id = ?1 AND h.state = 'active'`,
);

// params: ?1 hold id, ?2 now
export const RELEASE_HOLD = `
UPDATE holds SET state = 'released', closed_at = ?2
WHERE id = ?1 AND state = 'active'
  AND EXISTS (SELECT 1 FROM entries WHERE idem_key = 'close:' || ?1 AND kind = 'release')`;

// params: ?1 now, ?2 max holds
export const EXPIRE_ENTRIES = closeEntry(
  "expire",
  "NULL",
  "?1",
  `SELECT ${returnParts("0", "?1")}
   FROM holds h JOIN accounts a ON a.user_id = h.user_id
   WHERE h.state = 'active' AND h.expires_at <= ?1
   ORDER BY h.expires_at LIMIT ?2`,
);

// params: ?1 now
export const EXPIRE_HOLDS = `
UPDATE holds SET state = 'expired', closed_at = ?1
WHERE state = 'active' AND expires_at <= ?1
  AND EXISTS (SELECT 1 FROM entries e WHERE e.idem_key = 'close:' || holds.id AND e.kind = 'expire')`;

// params: ?1 now, ?2 user
export const EXPIRE_USER_ENTRIES = closeEntry(
  "expire",
  "NULL",
  "?1",
  `SELECT ${returnParts("0", "?1")}
   FROM holds h JOIN accounts a ON a.user_id = h.user_id
   WHERE h.state = 'active' AND h.expires_at <= ?1 AND h.user_id = ?2`,
);

// params: ?1 now, ?2 user
export const EXPIRE_USER_HOLDS = `
UPDATE holds SET state = 'expired', closed_at = ?1
WHERE state = 'active' AND expires_at <= ?1 AND user_id = ?2
  AND EXISTS (SELECT 1 FROM entries e WHERE e.idem_key = 'close:' || holds.id AND e.kind = 'expire')`;

// ---------------------------------------------------------------------------------------------------------
// Claims of refunds and lost disputes on credits that sat in active holds when the money went back (see
// REVERSAL_ENTRY and CLAIM_HOLDS). Every batch that closes holds runs CLAIM_TAKE and CLAIM_SETTLE right after the
// close row, before anything can spend: of the claimed credits, what the close row actually returned to the plan
// or top-up bucket leaves again in one 'reversal' row (idem key claim:<hold id>). What the job used, or what
// lapsed with an ended plan, is gone already and is not taken twice.

// params: ?1 filter value, ?2 now (the filter may use ?2 too)
const claimTake = (filter: string) => `
INSERT INTO entries (user_id, kind, d_plan, d_topup, idem_key, hold_id, meta, created_at)
SELECT user_id, 'reversal', -take_plan, -take_topup, 'claim:' || hold_id, hold_id,
       json_object('reason', reason, 'claimed', claim_plan + claim_topup, 'reversed', take_plan + take_topup), ?2
FROM (
  SELECT c.hold_id, c.user_id, c.reason, c.claim_plan, c.claim_topup,
         MIN(c.claim_plan, e.d_plan) AS take_plan, MIN(c.claim_topup, e.d_topup) AS take_topup
  FROM (SELECT hold_id, user_id, SUM(plan) AS claim_plan, SUM(topup) AS claim_topup,
               CASE WHEN MAX(instr(source, 'reversal:dispute:') = 1) THEN 'dispute_lost' ELSE 'refund' END AS reason
        FROM hold_claims WHERE settled = 0 AND ${filter} GROUP BY hold_id, user_id) AS c
  JOIN entries e ON e.idem_key = 'close:' || c.hold_id
)
WHERE take_plan + take_topup > 0
ON CONFLICT (idem_key) DO NOTHING`;

// params: ?1 filter value (?2 when the filter uses it)
const claimSettle = (filter: string) => `
UPDATE hold_claims SET settled = 1
WHERE settled = 0 AND ${filter}
  AND EXISTS (SELECT 1 FROM entries e WHERE e.idem_key = 'close:' || hold_claims.hold_id)`;

// One hold (capture, release): ?1 hold id.
const CLAIMS_OF_HOLD = "hold_id = ?1";
// A user's holds whose lease ran out, closed by the same batch before their state changes: ?1 user, ?2 now.
const CLAIMS_OF_USER_OVERDUE = "hold_id IN (SELECT id FROM holds WHERE user_id = ?1 AND state = 'active' AND expires_at <= ?2)";
// The cron sweep: ?1 now.
const CLAIMS_OF_OVERDUE = "hold_id IN (SELECT id FROM holds WHERE state = 'active' AND expires_at <= ?1)";

// params: ?1 hold id, ?2 now
export const CLAIM_TAKE_HOLD = claimTake(CLAIMS_OF_HOLD);
// params: ?1 hold id
export const CLAIM_SETTLE_HOLD = claimSettle(CLAIMS_OF_HOLD);
// params: ?1 user, ?2 now
export const CLAIM_TAKE_USER = claimTake(CLAIMS_OF_USER_OVERDUE);
// params: ?1 user, ?2 now
export const CLAIM_SETTLE_USER = claimSettle(CLAIMS_OF_USER_OVERDUE);
// params: ?1 now, ?2 now
export const CLAIM_TAKE_OVERDUE = claimTake(CLAIMS_OF_OVERDUE);
// params: ?1 now
export const CLAIM_SETTLE_OVERDUE = claimSettle(CLAIMS_OF_OVERDUE);

// ---------------------------------------------------------------------------------------------------------
// Reserve: takes daily -> plan -> top-up, only when the whole amount is there. A repeated hold id does nothing
// (ON CONFLICT), and the caller compares the stored hold with the request.

// params: ?1 hold id, ?2 user, ?3 amount, ?4 tool, ?5 price version, ?6 meta JSON or NULL, ?7 now, ?8 ttl ms
export const RESERVE_HOLD = `
INSERT INTO holds (id, user_id, amount, from_daily, from_plan, from_topup, daily_day, plan_expires_at, plan_started_at,
                   tool, price_version, meta, created_at, expires_at)
SELECT ?1, user_id, ?3,
       MIN(?3, daily_remaining),
       MIN(?3 - MIN(?3, daily_remaining), plan_remaining),
       ?3 - MIN(?3, daily_remaining) - MIN(?3 - MIN(?3, daily_remaining), plan_remaining),
       daily_day, plan_expires_at, plan_started_at,
       ?4, ?5, ?6, ?7, ?7 + ?8
FROM accounts
WHERE user_id = ?2 AND status = 'active'
  AND daily_remaining + plan_remaining + topup_remaining >= ?3
ON CONFLICT (id) DO NOTHING`;

// params: ?1 hold id, ?2 now
export const RESERVE_ENTRY = `
INSERT INTO entries (user_id, kind, d_daily, d_plan, d_topup, d_held, idem_key, hold_id, tool, created_at)
SELECT user_id, 'hold', -from_daily, -from_plan, -from_topup, amount, 'hold:' || id, id, tool, ?2
FROM holds WHERE id = ?1
ON CONFLICT (idem_key) DO NOTHING`;

// params: ?1 ids JSON array, ?2 now, ?3 ttl ms, ?4 max lifetime ms
export const EXTEND_HOLDS = `
UPDATE holds SET expires_at = MIN(?2 + ?3, created_at + ?4)
WHERE id IN (SELECT value FROM json_each(?1))
  AND state = 'active' AND expires_at > ?2
  AND MIN(?2 + ?3, created_at + ?4) > expires_at`;

// params: ?1 ids JSON array
export const SELECT_HOLDS_BY_IDS = `
SELECT id, state, expires_at FROM holds WHERE id IN (SELECT value FROM json_each(?1))`;

export const SELECT_HOLD = `SELECT * FROM holds WHERE id = ?1`;
export const SELECT_ACCOUNT = `SELECT * FROM accounts WHERE user_id = ?1`;
export const SELECT_ACCOUNT_BY_HOLD = `SELECT * FROM accounts WHERE user_id = (SELECT user_id FROM holds WHERE id = ?1)`;

// ---------------------------------------------------------------------------------------------------------
// Accounts and daily-credit eligibility.

// params: ?1 user, ?2 now
export const ENSURE_ACCOUNT = `
INSERT INTO accounts (user_id, created_at, updated_at) VALUES (?1, ?2, ?2)
ON CONFLICT (user_id) DO NOTHING`;

// params: ?1 user, ?2 eligibility, ?3 email_verified (0, 1 or NULL), ?4 checked_at, ?5 now
// checked_at can lie ahead of now: it is when the retry clock starts (longer back-off after a Clerk 429).
export const SET_ELIGIBILITY = `
UPDATE accounts SET eligibility = ?2, email_verified = ?3, checked_at = ?4, updated_at = ?5
WHERE user_id = ?1 AND eligibility != 'eligible'`;

// Single flight for the eligibility check: only the request that moves checked_at away from the value it read
// asks Clerk; concurrent requests (any isolate) see changes = 0 and use the stored state.
// params: ?1 user, ?2 now, ?3 checked_at as read (NULL for none), ?4 eligibility as read
export const CLAIM_CHECK = `
UPDATE accounts SET checked_at = ?2
WHERE user_id = ?1 AND eligibility = ?4 AND eligibility != 'eligible' AND checked_at IS ?3`;

// One claim per account. Today's claims are read once (index on day, bounded by the global cap) and the new
// claim is refused when any level is full: the client IP (IPv4 address or IPv6 /64), its network (IPv4 /24 or
// IPv6 /56), the IPv6 /48, the email domain (only outside the big webmail providers) and the whole day.
// params: ?1 user, ?2 ip hash, ?3 India day, ?4 now, ?5 ip cap, ?6 net hash, ?7 net cap, ?8 wide hash (NULL: none),
//         ?9 wide cap, ?10 domain hash (NULL: no domain cap), ?11 domain cap, ?12 global cap
export const CLAIM_IP = `
INSERT INTO ip_claims (user_id, ip_hash, net_hash, wide_hash, domain_hash, day, created_at)
SELECT ?1, ?2, ?6, ?8, ?10, ?3, ?4
FROM (SELECT IFNULL(SUM(ip_hash = ?2), 0) AS n_ip, IFNULL(SUM(net_hash = ?6), 0) AS n_net,
             IFNULL(SUM(wide_hash = ?8), 0) AS n_wide, IFNULL(SUM(domain_hash = ?10), 0) AS n_domain, COUNT(*) AS n_all
      FROM ip_claims WHERE day = ?3) c
WHERE c.n_ip < ?5 AND c.n_net < ?7 AND (?8 IS NULL OR c.n_wide < ?9) AND (?10 IS NULL OR c.n_domain < ?11) AND c.n_all < ?12
ON CONFLICT (user_id) DO NOTHING`;

// params: ?1 India day
export const CLAIMS_TODAY = `SELECT COUNT(*) AS n FROM ip_claims WHERE day = ?1`;

// The identity is stored only together with a granted slot, so an account refused by a cap cannot squat an
// identity (it is checked again, with Clerk, on a later day).
// params: ?1 user, ?2 identity hash, ?3 now
export const SET_VERIFIED_IDENTITY = `
UPDATE accounts SET email_verified = 1, checked_at = ?3, updated_at = ?3,
       identity_hash = CASE WHEN EXISTS (SELECT 1 FROM ip_claims WHERE user_id = ?1) THEN ?2 ELSE identity_hash END,
       eligibility = CASE WHEN EXISTS (SELECT 1 FROM ip_claims WHERE user_id = ?1) THEN 'eligible' ELSE 'ip_limit' END
WHERE user_id = ?1 AND eligibility != 'eligible'`;

// The identity's holder no longer exists in Clerk (deleted user, or an account of a former Clerk instance): move
// the identity to the account that just claimed a slot for it.
// params: ?1 former holder, ?2 identity hash, ?3 new user, ?4 now
export const RELEASE_IDENTITY_OF_GONE = `
UPDATE accounts SET identity_hash = NULL,
       eligibility = CASE WHEN eligibility = 'eligible' THEN 'blocked' ELSE eligibility END, updated_at = ?4
WHERE user_id = ?1 AND identity_hash = ?2 AND EXISTS (SELECT 1 FROM ip_claims WHERE user_id = ?3)`;

// params: ?1 identity hash
export const ACCOUNT_BY_IDENTITY = `SELECT user_id FROM accounts WHERE identity_hash = ?1`;

// Admin: take an identity away from an account that should not hold it (it never gets daily credits again).
// Skipped when the action's idempotency key was already used (see ADMIN_LOG_ACTION).
// params: ?1 user, ?2 now, ?3 idem key (NULL: none)
export const ADMIN_RELEASE_IDENTITY = `
UPDATE accounts SET identity_hash = NULL, eligibility = 'blocked', updated_at = ?2 WHERE user_id = ?1
  AND (?3 IS NULL OR NOT EXISTS (SELECT 1 FROM admin_log WHERE idem_key = ?3))`;

// Admin: run the eligibility check again on the next GET /v1/me (any final state except eligible).
// params: ?1 user, ?2 now, ?3 idem key (NULL: none)
export const ADMIN_RECHECK = `
UPDATE accounts SET eligibility = 'pending', email_verified = NULL, checked_at = NULL, updated_at = ?2
WHERE user_id = ?1 AND eligibility != 'eligible'
  AND (?3 IS NULL OR NOT EXISTS (SELECT 1 FROM admin_log WHERE idem_key = ?3))`;

// ---------------------------------------------------------------------------------------------------------
// Orders and payments.

// The order row is written only while the user, the client (IP, its network and its IPv6 /48) and the whole site
// are under their checkout caps. A user who has paid before is never held back by the site-wide cap. The counts and
// the insert are one statement, so concurrent checkouts cannot overshoot a cap.
// params: ?1 id, ?2 user, ?3 product, ?4 kind, ?5 amount, ?6 currency, ?7 credits, ?8 days, ?9 mode,
//         ?10 catalog version, ?11 now, ?12 first reconcile time, ?13 ip hash (NULL: unknown), ?14 cap per user per
//         hour, ?15 cap per user per day, ?16 cap per IP per day, ?17 India day, ?18 cap per India day (everyone),
//         ?19 net hash (NULL: unknown), ?20 cap per net per day, ?21 /48 hash (NULL: none), ?22 cap per /48 per day
export const INSERT_ORDER = `
INSERT INTO orders (id, user_id, product_id, kind, amount_paise, currency, credits, days, mode, catalog_version,
                    created_at, next_check_at, ip_hash, net_hash, wide_hash)
SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?19, ?21
WHERE (SELECT COUNT(*) FROM orders WHERE user_id = ?2 AND created_at > ?11 - 3600000) < ?14
  AND (SELECT COUNT(*) FROM orders WHERE user_id = ?2 AND created_at > ?11 - 86400000) < ?15
  AND (?13 IS NULL OR (SELECT COUNT(*) FROM orders WHERE ip_hash = ?13 AND created_at > ?11 - 86400000) < ?16)
  AND (?19 IS NULL OR (SELECT COUNT(*) FROM orders WHERE net_hash = ?19 AND created_at > ?11 - 86400000) < ?20)
  AND (?21 IS NULL OR (SELECT COUNT(*) FROM orders WHERE wide_hash = ?21 AND created_at > ?11 - 86400000) < ?22)
  AND (IFNULL((SELECT json_extract(value, '$.n') FROM ledger_state
               WHERE key = 'checkout_day' AND json_extract(value, '$.day') = ?17), 0) < ?18
       OR EXISTS (SELECT 1 FROM orders WHERE user_id = ?2 AND status = 'paid'))`;

// The site's checkouts so far this India day (after COUNT_CHECKOUT). params: ?1 India day
export const CHECKOUTS_TODAY = `
SELECT IFNULL((SELECT json_extract(value, '$.n') FROM ledger_state
               WHERE key = 'checkout_day' AND json_extract(value, '$.day') = ?1), 0) AS n`;

// The user's newest unpaid order of this product, made recently, at today's price: offered again instead of a new
// order (a closed payment window or a second click), so unpaid orders don't pile up against the caps.
// params: ?1 user, ?2 product, ?3 mode, ?4 amount paise, ?5 catalog version, ?6 made after (ms)
export const OPEN_ORDER = `
SELECT * FROM orders
WHERE user_id = ?1 AND created_at > ?6 AND product_id = ?2 AND status = 'created' AND order_id IS NOT NULL
  AND mode = ?3 AND amount_paise = ?4 AND catalog_version = ?5
ORDER BY created_at DESC
LIMIT 1`;

// Counts a checkout that INSERT_ORDER let through (one row for the whole site, reset each India day).
// params: ?1 order id, ?2 India day, ?3 now
export const COUNT_CHECKOUT = `
INSERT INTO ledger_state (key, value, updated_at)
SELECT 'checkout_day', json_object('day', ?2, 'n', 1), ?3 WHERE EXISTS (SELECT 1 FROM orders WHERE id = ?1)
ON CONFLICT (key) DO UPDATE SET
  value = CASE WHEN json_extract(ledger_state.value, '$.day') = ?2
               THEN json_object('day', ?2, 'n', json_extract(ledger_state.value, '$.n') + 1)
               ELSE json_object('day', ?2, 'n', 1) END,
  updated_at = excluded.updated_at`;

// Which checkout cap is full (read only when INSERT_ORDER refused).
// params: ?1 user, ?2 now, ?3 ip hash, ?4 India day, ?5 net hash, ?6 /48 hash
export const CHECKOUT_COUNTS = `
SELECT (SELECT COUNT(*) FROM orders WHERE user_id = ?1 AND created_at > ?2 - 3600000) AS user_hour,
       (SELECT COUNT(*) FROM orders WHERE user_id = ?1 AND created_at > ?2 - 86400000) AS user_day,
       (SELECT COUNT(*) FROM orders WHERE ip_hash = ?3 AND created_at > ?2 - 86400000) AS ip_day,
       (SELECT COUNT(*) FROM orders WHERE net_hash = ?5 AND created_at > ?2 - 86400000) AS net_day,
       (SELECT COUNT(*) FROM orders WHERE wide_hash = ?6 AND created_at > ?2 - 86400000) AS wide_day,
       EXISTS (SELECT 1 FROM orders WHERE user_id = ?1 AND status = 'paid') AS paid_before,
       IFNULL((SELECT json_extract(value, '$.n') FROM ledger_state
               WHERE key = 'checkout_day' AND json_extract(value, '$.day') = ?4), 0) AS all_day`;

// params: ?1 id, ?2 razorpay order id
export const SET_ORDER_PROVIDER_ID = `UPDATE orders SET order_id = ?2 WHERE id = ?1 AND order_id IS NULL`;

// params: ?1 id
export const FAIL_ORDER = `UPDATE orders SET status = 'failed', next_check_at = NULL WHERE id = ?1 AND status = 'created'`;

// Order-status polling asks Razorpay only for an unpaid order whose payment window was open recently (made, or
// sent to checkout/verify with a valid payment signature, within ?4 ms), at most once per ?3 ms per order and per
// user across all their orders; the webhook and the cron cover the rest. Changes a row only for the request that
// may ask. params: ?1 order row id, ?2 now, ?3 min ms between asks, ?4 window ms
export const CLAIM_ORDER_POLL = `
UPDATE orders SET polled_at = ?2
WHERE id = ?1 AND status = 'created' AND order_id IS NOT NULL
  AND (created_at > ?2 - ?4 OR IFNULL(verify_at, 0) > ?2 - ?4)
  AND (polled_at IS NULL OR polled_at <= ?2 - ?3)
  AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.user_id = orders.user_id AND o.id != ?1 AND o.polled_at > ?2 - ?3)`;

// A valid payment signature for this order reached checkout/verify. params: ?1 order row id, ?2 now
export const SET_ORDER_VERIFY_AT = `UPDATE orders SET verify_at = ?2 WHERE id = ?1 AND status = 'created'`;

export const ORDER_BY_PROVIDER_ID = `SELECT * FROM orders WHERE order_id = ?1`;
export const ORDER_BY_ID = `SELECT * FROM orders WHERE id = ?1`;

// The payment's grant decision: it grants iff its amount and currency match the order and no other payment
// already granted this order.
// params: ?1 payment id, ?2 order row id, ?3 amount paise, ?4 currency, ?5 now
export const RECORD_PAYMENT = `
INSERT INTO payments (provider, payment_id, order_row, user_id, amount_paise, currency, grants, credits, flag, created_at, updated_at)
SELECT 'razorpay', ?1, o.id, o.user_id, ?3, ?4, g.ok, CASE WHEN g.ok = 1 THEN o.credits ELSE 0 END,
       CASE WHEN o.amount_paise != ?3 OR o.currency != ?4 THEN 'amount_mismatch'
            WHEN g.ok = 0 THEN 'extra_payment' END,
       ?5, ?5
FROM orders o,
     (SELECT CASE WHEN o2.amount_paise = ?3 AND o2.currency = ?4
                   AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_row = o2.id AND p.grants = 1)
                  THEN 1 ELSE 0 END AS ok
      FROM orders o2 WHERE o2.id = ?2) g
WHERE o.id = ?2
ON CONFLICT (provider, payment_id) DO NOTHING`;

// A plan grant remembers the plan end it replaced (prevUntil, prevPlanId), so a full refund or a lost dispute
// can give the extension back.
// params: ?1 payment id, ?2 now, ?3 day ms
export const GRANT_ENTRY = `
INSERT INTO entries (user_id, kind, d_plan, d_topup, set_plan_until, set_plan_started, set_plan_id, idem_key, ref, meta, created_at)
SELECT o.user_id, o.kind,
       CASE WHEN o.kind = 'plan' THEN o.credits ELSE 0 END,
       CASE WHEN o.kind = 'topup' THEN o.credits ELSE 0 END,
       CASE WHEN o.kind = 'plan' THEN MAX(IFNULL(a.plan_expires_at, 0), ?2 + o.days * ?3) END,
       CASE WHEN o.kind = 'plan' THEN IFNULL(a.plan_started_at, ?2) END,
       CASE WHEN o.kind = 'plan' THEN o.product_id END,
       'grant:' || o.id, o.product_id,
       CASE WHEN o.kind = 'plan'
            THEN json_object('orderId', o.order_id, 'paymentId', p.payment_id, 'credits', o.credits, 'days', o.days,
                             'prevUntil', a.plan_expires_at, 'prevPlanId', a.plan_id)
            ELSE json_object('orderId', o.order_id, 'paymentId', p.payment_id, 'credits', o.credits, 'days', o.days) END,
       ?2
FROM payments p
JOIN orders o ON o.id = p.order_row
JOIN accounts a ON a.user_id = o.user_id
WHERE p.provider = 'razorpay' AND p.payment_id = ?1 AND p.grants = 1
ON CONFLICT (idem_key) DO NOTHING`;

// params: ?1 order row id, ?2 now
export const MARK_ORDER_PAID = `
UPDATE orders SET status = 'paid', paid_at = ?2, next_check_at = NULL
WHERE id = ?1 AND status != 'paid'
  AND EXISTS (SELECT 1 FROM entries WHERE idem_key = 'grant:' || ?1)`;

export const SELECT_PAYMENT = `SELECT * FROM payments WHERE provider = 'razorpay' AND payment_id = ?1`;

// Reverses credits of a granting payment (refund or lost dispute).
//   target  = credits not yet reversed, or for a partial refund the matching share (earlier reversals count with
//             what they took and what they claimed on holds).
//   taken   = min(target, what is left in the bucket the purchase went into). A plan purchase only counts while its
//             own plan period still runs; credits of an ended period already lapsed, and a newer plan is not touched.
//   claimed = what the bucket could not cover, up to what sits in the user's active holds from that bucket (and
//             plan period); CLAIM_HOLDS records it on those holds and it leaves when they close (CLAIM_TAKE).
// On a full refund or a lost dispute of a plan purchase whose extension is still the current end, the end goes
// back to what it was before (or the plan ends now when this purchase started it and nothing is left).
// params: ?1 payment id, ?2 refund amount paise (NULL = everything left), ?3 idempotency key, ?4 reason, ?5 now,
//         ?6 1 when the payment is fully refunded or lost, else 0
// `r` is materialized so the journal lookups run once (SQLite would otherwise repeat them for every use of target
// and capacity); the earlier reversals of this payment are looked up among the user's rows after the grant.
export const REVERSAL_ENTRY = `
WITH r AS MATERIALIZED (
  SELECT p.user_id, p.payment_id, o.kind = 'plan' AS is_plan,
         a.plan_remaining, a.plan_expires_at, a.plan_started_at, a.plan_id,
         IFNULL(a.plan_started_at = g.set_plan_started AND a.plan_expires_at > ?5, 0) AS in_period,
         g.set_plan_until AS grant_until,
         json_extract(g.meta, '$.prevUntil') AS prev_until,
         json_extract(g.meta, '$.prevPlanId') AS prev_plan_id,
         CASE WHEN o.kind = 'plan'
              THEN CASE WHEN a.plan_started_at = g.set_plan_started AND a.plan_expires_at > ?5 THEN a.plan_remaining ELSE 0 END
              ELSE a.topup_remaining END AS bucket,
         MAX(0, MIN(
           p.credits - IFNULL((SELECT SUM(-(e.d_plan + e.d_topup) + IFNULL(json_extract(e.meta, '$.claimed'), 0))
                               FROM entries e
                               WHERE e.user_id = p.user_id AND e.id > IFNULL(g.id, 0)
                                 AND e.kind = 'reversal' AND e.ref = p.payment_id), 0),
           CASE WHEN ?2 IS NULL THEN p.credits
                ELSE CAST((p.credits * CAST(?2 AS INTEGER) + p.amount_paise - 1) / p.amount_paise AS INTEGER) END
         )) AS target,
         (SELECT IFNULL(SUM(MAX(0,
                   CASE WHEN o.kind = 'plan'
                        THEN CASE WHEN h.plan_started_at = g.set_plan_started AND a.plan_started_at = g.set_plan_started
                                       AND a.plan_expires_at > ?5 THEN h.from_plan ELSE 0 END
                        ELSE h.from_topup END
                   - IFNULL((SELECT SUM(CASE WHEN o.kind = 'plan' THEN c.plan ELSE c.topup END) FROM hold_claims c
                             WHERE c.hold_id = h.id AND c.settled = 0), 0))), 0)
          FROM holds h WHERE h.user_id = p.user_id AND h.state = 'active') AS capacity
  FROM payments p
  JOIN orders o ON o.id = p.order_row
  JOIN accounts a ON a.user_id = p.user_id
  LEFT JOIN entries g ON g.idem_key = 'grant:' || p.order_row
  WHERE p.provider = 'razorpay' AND p.payment_id = ?1 AND p.grants = 1
),
t AS (SELECT *, MIN(target, bucket) AS taken, MIN(target - MIN(target, bucket), capacity) AS claimed FROM r),
n AS (
  SELECT *,
         CASE WHEN is_plan AND ?6 = 1 AND in_period AND plan_expires_at = grant_until THEN
              CASE WHEN prev_until IS NOT NULL THEN MAX(prev_until, ?5)
                   WHEN plan_remaining - taken = 0 THEN ?5 END
         END AS new_until,
         CASE WHEN prev_until IS NOT NULL THEN IFNULL(prev_plan_id, plan_id) ELSE plan_id END AS new_plan_id
  FROM t
)
INSERT INTO entries (user_id, kind, d_plan, d_topup, set_plan_until, set_plan_started, set_plan_id, idem_key, ref, meta, created_at)
SELECT user_id, 'reversal',
       CASE WHEN is_plan THEN -taken ELSE 0 END,
       CASE WHEN is_plan THEN 0 ELSE -taken END,
       new_until,
       CASE WHEN new_until > 0 THEN plan_started_at END,
       CASE WHEN new_until > 0 THEN new_plan_id END,
       ?3, payment_id,
       json_object('reason', ?4, 'bucket', CASE WHEN is_plan THEN 'plan' ELSE 'topup' END, 'target', target,
                   'reversed', taken, 'claimed', claimed, 'short', target - taken - claimed,
                   'planUntil', CASE WHEN new_until > 0 THEN new_until END),
       ?5
FROM n
WHERE true
ON CONFLICT (idem_key) DO NOTHING`;

// Spreads the reversal's `claimed` credits over the user's active holds of that bucket, oldest hold first, each
// up to what it still holds unclaimed. Runs once per reversal (a replay finds its claims and does nothing).
// params: ?1 idempotency key of the reversal entry, ?2 now
export const CLAIM_HOLDS = `
INSERT INTO hold_claims (hold_id, source, user_id, plan, topup, created_at)
SELECT hold_id, ?1, user_id, CASE WHEN is_plan THEN share ELSE 0 END, CASE WHEN is_plan THEN 0 ELSE share END, ?2
FROM (
  SELECT hold_id, user_id, is_plan, MIN(claimed, run) - MIN(claimed, run - cap) AS share
  FROM (
    SELECT hold_id, user_id, is_plan, claimed, cap,
           SUM(cap) OVER (ORDER BY created_at, hold_id ROWS UNBOUNDED PRECEDING) AS run
    FROM (
      SELECT h.id AS hold_id, h.user_id, h.created_at, r.is_plan, r.claimed,
             MAX(0, CASE WHEN r.is_plan THEN CASE WHEN h.plan_started_at = a.plan_started_at THEN h.from_plan ELSE 0 END
                         ELSE h.from_topup END
                    - IFNULL((SELECT SUM(CASE WHEN r.is_plan THEN c.plan ELSE c.topup END) FROM hold_claims c
                              WHERE c.hold_id = h.id AND c.settled = 0), 0)) AS cap
      FROM (SELECT user_id, IFNULL(json_extract(meta, '$.claimed'), 0) AS claimed, json_extract(meta, '$.bucket') = 'plan' AS is_plan
            FROM entries WHERE idem_key = ?1 AND kind = 'reversal') r
      JOIN accounts a ON a.user_id = r.user_id
      JOIN holds h ON h.user_id = r.user_id AND h.state = 'active'
      WHERE r.claimed > 0 AND NOT EXISTS (SELECT 1 FROM hold_claims x WHERE x.source = ?1)
    )
  )
)
WHERE share > 0
ON CONFLICT (hold_id, source) DO NOTHING`;

// params: ?1 payment id, ?2 'partial' | 'full', ?3 now
export const SET_REFUND_STATUS = `
UPDATE payments SET refund_status = CASE WHEN refund_status = 'full' THEN 'full' ELSE ?2 END, updated_at = ?3
WHERE provider = 'razorpay' AND payment_id = ?1`;

// ---------------------------------------------------------------------------------------------------------
// Disputes and freezes. One row per Razorpay dispute. A dispute moves from open to won, lost or closed; lost is
// final; an event that arrives late (an older state) changes nothing. The account is frozen while an admin froze
// it or while it has an open or lost dispute an admin has not cleared; SYNC_FREEZE derives status from both.

// params: ?1 dispute id, ?2 payment id, ?3 'open' | 'won' | 'lost' | 'closed', ?4 now
export const DISPUTE_UPSERT = `
INSERT INTO disputes (id, payment_id, user_id, status, created_at, updated_at)
SELECT ?1, payment_id, user_id, ?3, ?4, ?4 FROM payments WHERE provider = 'razorpay' AND payment_id = ?2
ON CONFLICT (id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at
WHERE (disputes.status = 'open' AND excluded.status != 'open')
   OR (excluded.status = 'lost' AND disputes.status != 'lost')`;

// payments.dispute_status summarises the payment's disputes: lost, else open, else won (closed counts as won).
// params: ?1 payment id, ?2 now
export const SYNC_PAYMENT_DISPUTE = `
UPDATE payments SET dispute_status = s.status, updated_at = ?2
FROM (SELECT CASE WHEN SUM(status = 'lost') > 0 THEN 'lost' WHEN SUM(status = 'open') > 0 THEN 'open' ELSE 'won' END AS status
      FROM disputes WHERE payment_id = ?1 HAVING COUNT(*) > 0) AS s
WHERE payments.provider = 'razorpay' AND payments.payment_id = ?1 AND payments.dispute_status IS NOT s.status`;

// params: ?1 user, ?2 now
export const SYNC_FREEZE = `
UPDATE accounts SET status = CASE WHEN f.reason IS NULL THEN 'active' ELSE 'frozen' END, frozen_reason = f.reason, updated_at = ?2
FROM (SELECT CASE WHEN a.admin_frozen = 1 THEN 'admin'
                  WHEN EXISTS (SELECT 1 FROM disputes d WHERE d.user_id = a.user_id AND d.status IN ('open', 'lost') AND d.cleared = 0)
                  THEN 'dispute' END AS reason
      FROM accounts a WHERE a.user_id = ?1) AS f
WHERE accounts.user_id = ?1 AND accounts.frozen_reason IS NOT f.reason`;

// Skipped when the action's idempotency key was already used (see ADMIN_LOG_ACTION), so a late retry of a freeze
// cannot undo a later unfreeze. params: ?1 user, ?2 1 = frozen by an admin, 0 = not, ?3 now, ?4 idem key (NULL: none)
export const SET_ADMIN_FROZEN = `
UPDATE accounts SET admin_frozen = ?2, updated_at = ?3 WHERE user_id = ?1 AND admin_frozen != ?2
  AND (?4 IS NULL OR NOT EXISTS (SELECT 1 FROM admin_log WHERE idem_key = ?4))`;

// An admin lifts the dispute freeze too (after reviewing a lost or stuck dispute).
// params: ?1 user, ?2 now, ?3 idem key (NULL: none)
export const CLEAR_DISPUTES = `
UPDATE disputes SET cleared = 1, updated_at = ?2 WHERE user_id = ?1 AND status IN ('open', 'lost') AND cleared = 0
  AND (?3 IS NULL OR NOT EXISTS (SELECT 1 FROM admin_log WHERE idem_key = ?3))`;

// params: ?1 actor, ?2 action, ?3 target user, ?4 detail JSON, ?5 now
export const ADMIN_LOG = `
INSERT INTO admin_log (actor, action, target_user, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`;

// An admin action on an account (freeze, unfreeze, identity release, recheck), logged only when the account exists
// and at most once per idempotency key: the statements of the action check this row first, so a retry with the
// same key changes nothing. params: ?1 actor, ?2 action, ?3 target user, ?4 detail JSON, ?5 now, ?6 idem key (NULL: none)
export const ADMIN_LOG_ACTION = `
INSERT INTO admin_log (actor, action, target_user, detail, created_at, idem_key)
SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM accounts WHERE user_id = ?3)
ON CONFLICT DO NOTHING`;

// params: ?1 idem key
export const ADMIN_LOG_BY_IDEM = `SELECT action, target_user, created_at FROM admin_log WHERE idem_key = ?1`;

// params: ?1 actor, ?2 action, ?3 payment id, ?4 detail JSON, ?5 now
export const ADMIN_LOG_FOR_PAYMENT = `
INSERT INTO admin_log (actor, action, target_user, detail, created_at)
SELECT ?1, ?2, user_id, ?4, ?5 FROM payments WHERE provider = 'razorpay' AND payment_id = ?3`;

// A journaled top-up change without a purchase (tests and tooling; admins go through ADMIN_ADJUST_ENTRY).
// params: ?1 user, ?2 amount, ?3 idempotency key, ?4 ref, ?5 reason, ?6 now
export const ADJUST_ENTRY = `
INSERT INTO entries (user_id, kind, d_topup, idem_key, ref, meta, created_at)
VALUES (?1, 'adjust', ?2, ?3, ?4, json_object('reason', ?5), ?6)
ON CONFLICT (idem_key) DO NOTHING`;

// An admin adjustment, refused when it would take this admin past ?7 credits moved (either way) in 24 hours.
// params: ?1 user, ?2 amount, ?3 idempotency key, ?4 admin user id, ?5 reason, ?6 now, ?7 cap per admin per 24 h
export const ADMIN_ADJUST_ENTRY = `
INSERT INTO entries (user_id, kind, d_topup, idem_key, ref, meta, created_at)
SELECT ?1, 'adjust', ?2, ?3, ?4, json_object('reason', ?5), ?6
WHERE (SELECT IFNULL(SUM(ABS(json_extract(detail, '$.amount'))), 0) FROM admin_log
       WHERE actor = ?4 AND action = 'adjust' AND created_at > ?6 - 86400000) + ABS(?2) <= ?7
ON CONFLICT (idem_key) DO NOTHING`;

// Logs an adjustment once, when its journal row exists, with the values that applied.
// params: ?1 idempotency key, ?2 session id, ?3 now
export const ADMIN_LOG_ADJUST = `
INSERT INTO admin_log (actor, action, target_user, detail, created_at, idem_key)
SELECT ref, 'adjust', user_id,
       json_object('amount', d_topup, 'reason', json_extract(meta, '$.reason'), 'idemKey', idem_key, 'sid', ?2), ?3, idem_key
FROM entries WHERE idem_key = ?1 AND kind = 'adjust'
ON CONFLICT DO NOTHING`;

export const ENTRY_BY_IDEM = `SELECT * FROM entries WHERE idem_key = ?1`;

// ---------------------------------------------------------------------------------------------------------
// Reads.

// params: ?1 user, ?2 before entry id, ?3 limit
export const HISTORY = `
SELECT id, kind, d_daily, d_plan, d_topup, d_held, forfeited, tool, ref, meta, created_at
FROM entries
WHERE user_id = ?1 AND id < ?2 AND NOT (kind = 'daily' AND d_daily = 0 AND forfeited = 0)
ORDER BY id DESC
LIMIT ?3`;

// params: ?1 now, ?2 limit
export const ORDERS_TO_RECONCILE = `
SELECT * FROM orders
WHERE status = 'created' AND next_check_at IS NOT NULL AND next_check_at <= ?1
ORDER BY next_check_at
LIMIT ?2`;

// params: ?1 id, ?2 next check (NULL = stop), ?3 give up (1 = mark failed)
export const ORDER_CHECKED = `
UPDATE orders SET checks = checks + 1, next_check_at = ?2,
       status = CASE WHEN ?3 = 1 THEN 'failed' ELSE status END
WHERE id = ?1 AND status = 'created'`;

// ---------------------------------------------------------------------------------------------------------
// Daily audit (cron). Incremental: it reads only journal rows added since the last audit ("the mark"), so its
// cost stays flat as the journal grows. Every account keeps its journal sums up to the mark in audit_*; the
// audit checks balance = audit_* + new rows, then moves audit_* and the mark forward in the same transaction.
// A run covers at most ?max entries (only matters when catching up after a long gap); an account with rows
// beyond that is compared on a later run. Every statement only acts while the stored mark is still the one
// this run started from (?guard), so two overlapping runs can never add the same rows twice.

// The daily bucket never holds more than one day's grant (?4).
// params: ?1 entry mark, ?2 max entries, ?3 guard (stored mark text or NULL), ?4 daily credits
export const AUDIT_MISMATCHES = `
WITH lim AS (SELECT MIN(IFNULL((SELECT MAX(id) FROM entries), 0), ?1 + ?2) AS hi),
d AS (
  SELECT user_id, SUM(d_daily) AS dd, SUM(d_plan) AS dp, SUM(d_topup) AS dt, SUM(d_held) AS dh
  FROM entries WHERE id > ?1 AND id <= (SELECT hi FROM lim) GROUP BY user_id
),
h AS (SELECT user_id, SUM(amount) AS amt FROM holds WHERE state = 'active' GROUP BY user_id)
SELECT a.user_id, a.daily_remaining, a.plan_remaining, a.topup_remaining, a.held,
       a.audit_daily + d.dd AS j_daily, a.audit_plan + d.dp AS j_plan, a.audit_topup + d.dt AS j_topup,
       a.audit_held + d.dh AS j_held, IFNULL(h.amt, 0) AS active_held
FROM d JOIN accounts a ON a.user_id = d.user_id LEFT JOIN h ON h.user_id = d.user_id
WHERE (SELECT value FROM ledger_state WHERE key = 'audit_mark') IS ?3
  AND NOT EXISTS (SELECT 1 FROM entries x WHERE x.user_id = d.user_id AND x.id > (SELECT hi FROM lim))
  AND (a.daily_remaining != a.audit_daily + d.dd OR a.plan_remaining != a.audit_plan + d.dp
    OR a.topup_remaining != a.audit_topup + d.dt OR a.held != a.audit_held + d.dh OR a.held != IFNULL(h.amt, 0)
    OR a.daily_remaining > ?4)
LIMIT 100`;

// params: ?1 entry mark, ?2 hold mark, ?3 max entries, ?4 guard
export const AUDIT_CHECKS = `
WITH lim AS (
  SELECT MIN(IFNULL((SELECT MAX(id) FROM entries), 0), ?1 + ?3) AS hi,
         MIN(IFNULL((SELECT MAX(rowid) FROM holds), 0), ?2 + ?3) AS hold_hi,
         IFNULL((SELECT MAX(id) FROM entries), 0) AS top
)
SELECT
  (SELECT value FROM ledger_state WHERE key = 'audit_mark') IS NOT ?4 AS moved,
  (SELECT COUNT(DISTINCT user_id) FROM entries WHERE id > ?1 AND id <= lim.hi) AS accounts,
  (SELECT COUNT(*) FROM holds h
    WHERE h.id IN (SELECT hold_id FROM entries WHERE id > ?1 AND id <= lim.hi AND hold_id IS NOT NULL)
      AND (h.state = 'active') = EXISTS (SELECT 1 FROM entries e WHERE e.idem_key = 'close:' || h.id)) AS hold_state_mismatches,
  (SELECT COUNT(*) FROM holds h WHERE h.rowid > ?2 AND h.rowid <= lim.hold_hi
      AND NOT EXISTS (SELECT 1 FROM entries e WHERE e.idem_key = 'hold:' || h.id)) AS holds_without_entry,
  (SELECT COUNT(*) FROM entries WHERE idem_key >= 'grant:' AND idem_key < 'grant;') AS grant_entries,
  (SELECT COUNT(*) FROM payments WHERE grants = 1) AS granting_payments,
  (SELECT COUNT(*) FROM orders WHERE status = 'paid') AS paid_orders,
  (SELECT COUNT(*) FROM payments WHERE flag IS NOT NULL AND IFNULL(refund_status, '') != 'full') AS payments_to_refund,
  lim.top - lim.hi AS behind
FROM lim`;

// params: ?1 entry mark, ?2 max entries, ?3 guard
export const AUDIT_ADVANCE = `
UPDATE accounts
SET audit_daily = audit_daily + d.dd, audit_plan = audit_plan + d.dp,
    audit_topup = audit_topup + d.dt, audit_held = audit_held + d.dh
FROM (
  SELECT user_id, SUM(d_daily) AS dd, SUM(d_plan) AS dp, SUM(d_topup) AS dt, SUM(d_held) AS dh
  FROM entries WHERE id > ?1 AND id <= MIN(IFNULL((SELECT MAX(id) FROM entries), 0), ?1 + ?2)
  GROUP BY user_id
) AS d
WHERE accounts.user_id = d.user_id
  AND (d.dd != 0 OR d.dp != 0 OR d.dt != 0 OR d.dh != 0)
  AND (SELECT value FROM ledger_state WHERE key = 'audit_mark') IS ?3`;

// params: ?1 entry mark, ?2 hold mark, ?3 max entries, ?4 guard, ?5 now
export const AUDIT_MARK_SET = `
INSERT INTO ledger_state (key, value, updated_at)
SELECT 'audit_mark',
       json_object('entry', MIN(IFNULL((SELECT MAX(id) FROM entries), 0), ?1 + ?3),
                   'hold', MIN(IFNULL((SELECT MAX(rowid) FROM holds), 0), ?2 + ?3)),
       ?5
WHERE (SELECT value FROM ledger_state WHERE key = 'audit_mark') IS ?4
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

// params: ?1 day (YYYY-MM-DD, UTC), ?2 now. Changes a row only for the first caller of the day.
export const CLAIM_AUDIT_DAY = `
INSERT INTO ledger_state (key, value, updated_at) VALUES ('audit_day', ?1, ?2)
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
WHERE ledger_state.value != excluded.value`;

// Full audit (tests, manual checks): re-reads every row, so it is not run by the cron.
// Balances that disagree with the journal or with the active holds. Must return no rows.
// params: ?1 daily credits
export const AUDIT_FULL_ACCOUNTS = `
SELECT a.user_id, a.daily_remaining, a.plan_remaining, a.topup_remaining, a.held,
       IFNULL(e.dd, 0) AS j_daily, IFNULL(e.dp, 0) AS j_plan, IFNULL(e.dt, 0) AS j_topup, IFNULL(e.dh, 0) AS j_held,
       IFNULL(h.amt, 0) AS active_held
FROM accounts a
LEFT JOIN (SELECT user_id, SUM(d_daily) AS dd, SUM(d_plan) AS dp, SUM(d_topup) AS dt, SUM(d_held) AS dh
           FROM entries GROUP BY user_id) e ON e.user_id = a.user_id
LEFT JOIN (SELECT user_id, SUM(amount) AS amt FROM holds WHERE state = 'active' GROUP BY user_id) h ON h.user_id = a.user_id
WHERE a.daily_remaining != IFNULL(e.dd, 0) OR a.plan_remaining != IFNULL(e.dp, 0)
   OR a.topup_remaining != IFNULL(e.dt, 0) OR a.held != IFNULL(e.dh, 0) OR a.held != IFNULL(h.amt, 0)
   OR a.daily_remaining > ?1
LIMIT 100`;

export const AUDIT_FULL_TOTALS = `
SELECT
  (SELECT COUNT(*) FROM accounts) AS accounts,
  (SELECT COUNT(*) FROM holds h
    WHERE (h.state = 'active') = EXISTS (SELECT 1 FROM entries e WHERE e.idem_key = 'close:' || h.id)) AS hold_state_mismatches,
  (SELECT COUNT(*) FROM holds h
    WHERE NOT EXISTS (SELECT 1 FROM entries e WHERE e.idem_key = 'hold:' || h.id)) AS holds_without_entry,
  (SELECT COUNT(*) FROM entries WHERE kind IN ('topup', 'plan')) AS grant_entries,
  (SELECT COUNT(*) FROM payments WHERE grants = 1) AS granting_payments,
  (SELECT COUNT(*) FROM orders WHERE status = 'paid') AS paid_orders,
  (SELECT COUNT(*) FROM payments WHERE flag IS NOT NULL AND IFNULL(refund_status, '') != 'full') AS payments_to_refund`;

// params: ?1 key
export const STATE_GET = `SELECT value FROM ledger_state WHERE key = ?1`;
// params: ?1 key, ?2 value, ?3 now
export const STATE_SET = `
INSERT INTO ledger_state (key, value, updated_at) VALUES (?1, ?2, ?3)
ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`;

// Housekeeping with the daily audit: webhook deliveries older than the cutoff (Razorpay retries for 24 hours).
// params: ?1 cutoff, ?2 max rows
export const PRUNE_WEBHOOK_EVENTS = `
DELETE FROM webhook_events WHERE id IN (SELECT id FROM webhook_events WHERE received_at < ?1 ORDER BY received_at LIMIT ?2)`;

// params: ?1 event id
export const WEBHOOK_SEEN = `SELECT status FROM webhook_events WHERE id = ?1`;
// params: ?1 event id, ?2 event, ?3 status, ?4 note, ?5 now
export const WEBHOOK_RECORD = `
INSERT INTO webhook_events (id, event, status, note, received_at) VALUES (?1, ?2, ?3, ?4, ?5)
ON CONFLICT (id) DO NOTHING`;
