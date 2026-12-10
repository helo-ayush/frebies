-- frebies credit ledger, schema v1.
--
-- Buckets: every account has three spendable buckets, used in this order:
--   daily  (10 free credits per India day for eligible users; reset lazily, never accumulate)
--   plan   (monthly pass credits; zeroed when the pass ends)
--   topup  (bought packs; never expire)
-- plus `held`, the credits reserved by active holds.
--
-- Every balance change is one row in `entries` (append-only). The AFTER INSERT trigger applies the row to
-- the account, so a balance can never change without a journal row, and the CHECK constraints refuse any
-- overdraft inside the same transaction. `idem_key` is UNIQUE, which is what makes every operation
-- idempotent. Each D1 batch is one SQLite transaction.

CREATE TABLE accounts (
  user_id          TEXT PRIMARY KEY CHECK (user_id GLOB 'user_?*' AND length(user_id) <= 65),
  status           TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'frozen')),
  frozen_reason    TEXT CHECK (frozen_reason IS NULL OR frozen_reason IN ('admin', 'dispute')),
  daily_remaining  INTEGER NOT NULL DEFAULT 0 CHECK (daily_remaining >= 0),
  daily_day        TEXT CHECK (daily_day IS NULL OR length(daily_day) = 10),
  plan_remaining   INTEGER NOT NULL DEFAULT 0 CHECK (plan_remaining >= 0),
  plan_expires_at  INTEGER,
  plan_started_at  INTEGER,
  plan_id          TEXT,
  topup_remaining  INTEGER NOT NULL DEFAULT 0 CHECK (topup_remaining >= 0),
  held             INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0),
  -- Journal sums up to the daily audit's mark (ledger_state 'audit_mark'). Only the audit writes these; it
  -- checks balance = audit_* + journal rows added since the mark, so it never re-reads old history.
  audit_daily      INTEGER NOT NULL DEFAULT 0,
  audit_plan       INTEGER NOT NULL DEFAULT 0,
  audit_topup      INTEGER NOT NULL DEFAULT 0,
  audit_held       INTEGER NOT NULL DEFAULT 0,
  eligibility      TEXT NOT NULL DEFAULT 'pending' CHECK (eligibility IN ('pending', 'eligible', 'unverified', 'disposable', 'identity_reused', 'ip_limit', 'blocked')),
  email_verified   INTEGER CHECK (email_verified IS NULL OR email_verified IN (0, 1)),
  identity_hash    TEXT UNIQUE,
  checked_at       INTEGER,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL,
  CHECK ((plan_expires_at IS NULL) = (plan_started_at IS NULL)),
  CHECK ((status = 'frozen') = (frozen_reason IS NOT NULL))
) STRICT;

CREATE TABLE holds (
  id               TEXT PRIMARY KEY CHECK (length(id) BETWEEN 8 AND 80),
  user_id          TEXT NOT NULL REFERENCES accounts (user_id),
  amount           INTEGER NOT NULL CHECK (amount BETWEEN 1 AND 100000),
  from_daily       INTEGER NOT NULL CHECK (from_daily >= 0),
  from_plan        INTEGER NOT NULL CHECK (from_plan >= 0),
  from_topup       INTEGER NOT NULL CHECK (from_topup >= 0),
  daily_day        TEXT,
  plan_expires_at  INTEGER,
  plan_started_at  INTEGER,
  state            TEXT NOT NULL DEFAULT 'active' CHECK (state IN ('active', 'captured', 'released', 'expired')),
  captured         INTEGER CHECK (captured IS NULL OR captured BETWEEN 0 AND amount),
  tool             TEXT NOT NULL CHECK (length(tool) BETWEEN 1 AND 40),
  price_version    INTEGER NOT NULL CHECK (price_version BETWEEN 1 AND 1000000),
  meta             TEXT CHECK (meta IS NULL OR (json_valid(meta) AND length(meta) <= 2048)),
  created_at       INTEGER NOT NULL,
  expires_at       INTEGER NOT NULL,
  closed_at        INTEGER,
  CHECK (from_daily + from_plan + from_topup = amount),
  CHECK ((state = 'active') = (closed_at IS NULL)),
  CHECK ((state = 'captured') = (captured IS NOT NULL)),
  CHECK (expires_at <= created_at + 86400000)
) STRICT;

CREATE INDEX holds_active_expiry ON holds (expires_at) WHERE state = 'active';

CREATE TABLE entries (
  id               INTEGER PRIMARY KEY,
  user_id          TEXT NOT NULL REFERENCES accounts (user_id),
  kind             TEXT NOT NULL CHECK (kind IN ('daily', 'topup', 'plan', 'hold', 'capture', 'release', 'expire', 'refund', 'reversal', 'adjust', 'bonus')),
  d_daily          INTEGER NOT NULL DEFAULT 0,
  d_plan           INTEGER NOT NULL DEFAULT 0,
  d_topup          INTEGER NOT NULL DEFAULT 0,
  d_held           INTEGER NOT NULL DEFAULT 0,
  -- Credits that vanished with this row: yesterday's unused daily credits, an ended plan's credits, or the
  -- daily/plan part of a hold that could not go back because its day or its plan had ended meanwhile.
  forfeited        INTEGER NOT NULL DEFAULT 0 CHECK (forfeited >= 0),
  set_daily_day    TEXT,
  set_plan_until   INTEGER,
  set_plan_started INTEGER,
  set_plan_id      TEXT,
  idem_key         TEXT NOT NULL UNIQUE CHECK (length(idem_key) BETWEEN 1 AND 200),
  hold_id          TEXT REFERENCES holds (id),
  tool             TEXT,
  ref              TEXT,
  meta             TEXT CHECK (meta IS NULL OR json_valid(meta)),
  created_at       INTEGER NOT NULL
) STRICT;

CREATE INDEX entries_user ON entries (user_id, id);

-- Applies a journal row to its account. set_plan_until: NULL keeps the plan, 0 ends it, > 0 is the new end.
CREATE TRIGGER entries_apply AFTER INSERT ON entries
BEGIN
  UPDATE accounts SET
    daily_remaining = daily_remaining + NEW.d_daily,
    plan_remaining  = plan_remaining + NEW.d_plan,
    topup_remaining = topup_remaining + NEW.d_topup,
    held            = held + NEW.d_held,
    daily_day       = COALESCE(NEW.set_daily_day, daily_day),
    plan_expires_at = CASE WHEN NEW.set_plan_until IS NULL THEN plan_expires_at
                           WHEN NEW.set_plan_until = 0 THEN NULL ELSE NEW.set_plan_until END,
    plan_started_at = CASE WHEN NEW.set_plan_until IS NULL THEN plan_started_at
                           WHEN NEW.set_plan_until = 0 THEN NULL ELSE NEW.set_plan_started END,
    plan_id         = CASE WHEN NEW.set_plan_until IS NULL THEN plan_id
                           WHEN NEW.set_plan_until = 0 THEN NULL ELSE NEW.set_plan_id END,
    updated_at      = NEW.created_at
  WHERE user_id = NEW.user_id;
END;

CREATE TRIGGER entries_no_update BEFORE UPDATE ON entries
BEGIN
  SELECT RAISE(ABORT, 'entries are append-only');
END;

CREATE TRIGGER entries_no_delete BEFORE DELETE ON entries
BEGIN
  SELECT RAISE(ABORT, 'entries are append-only');
END;

CREATE TRIGGER holds_need_active_account BEFORE INSERT ON holds
WHEN (SELECT status FROM accounts WHERE user_id = NEW.user_id) IS NOT 'active'
BEGIN
  SELECT RAISE(ABORT, 'account_not_active');
END;

CREATE TRIGGER holds_terms_fixed BEFORE UPDATE OF id, user_id, amount, from_daily, from_plan, from_topup, daily_day,
  plan_expires_at, plan_started_at, tool, price_version, meta, created_at ON holds
BEGIN
  SELECT RAISE(ABORT, 'hold terms are immutable');
END;

-- A hold closes once, and only together with its single `close:<id>` journal row.
CREATE TRIGGER holds_close_once BEFORE UPDATE OF state ON holds
WHEN OLD.state != 'active'
  OR NOT EXISTS (SELECT 1 FROM entries WHERE idem_key = 'close:' || NEW.id
                   AND kind = CASE NEW.state WHEN 'captured' THEN 'capture' WHEN 'released' THEN 'release'
                                             WHEN 'expired' THEN 'expire' END)
BEGIN
  SELECT RAISE(ABORT, 'hold_close_invalid');
END;

CREATE TRIGGER holds_no_delete BEFORE DELETE ON holds
BEGIN
  SELECT RAISE(ABORT, 'holds are permanent');
END;

-- Daily-credit eligibility: one claim per account, counted per client IP (hashed) per India day.
CREATE TABLE ip_claims (
  user_id     TEXT PRIMARY KEY REFERENCES accounts (user_id),
  ip_hash     TEXT NOT NULL,
  day         TEXT NOT NULL,
  created_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX ip_claims_ip_day ON ip_claims (ip_hash, day);

-- `id` is ours and is sent to Razorpay as the receipt; `order_id` is Razorpay's order id.
CREATE TABLE orders (
  id               TEXT PRIMARY KEY CHECK (length(id) BETWEEN 8 AND 40),
  provider         TEXT NOT NULL DEFAULT 'razorpay' CHECK (provider IN ('razorpay')),
  order_id         TEXT UNIQUE,
  user_id          TEXT NOT NULL REFERENCES accounts (user_id),
  product_id       TEXT NOT NULL,
  kind             TEXT NOT NULL CHECK (kind IN ('topup', 'plan')),
  amount_paise     INTEGER NOT NULL CHECK (amount_paise > 0),
  currency         TEXT NOT NULL CHECK (currency = 'INR'),
  credits          INTEGER NOT NULL CHECK (credits > 0),
  days             INTEGER CHECK (days IS NULL OR days > 0),
  mode             TEXT NOT NULL CHECK (mode IN ('test', 'live')),
  catalog_version  INTEGER NOT NULL,
  status           TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created', 'paid', 'failed')),
  created_at       INTEGER NOT NULL,
  paid_at          INTEGER,
  checks           INTEGER NOT NULL DEFAULT 0,
  next_check_at    INTEGER,
  CHECK ((kind = 'plan') = (days IS NOT NULL)),
  CHECK ((status = 'paid') = (paid_at IS NOT NULL))
) STRICT;

CREATE INDEX orders_user ON orders (user_id, created_at);
CREATE INDEX orders_reconcile ON orders (next_check_at) WHERE status = 'created';

-- One captured payment grants an order's credits (grants = 1, unique per order). Any other captured payment
-- on the same order, or one whose amount or currency differs from the order, is recorded with grants = 0
-- and a flag, and needs a manual refund.
CREATE TABLE payments (
  provider        TEXT NOT NULL DEFAULT 'razorpay' CHECK (provider IN ('razorpay')),
  payment_id      TEXT NOT NULL,
  order_row       TEXT NOT NULL REFERENCES orders (id),
  user_id         TEXT NOT NULL REFERENCES accounts (user_id),
  amount_paise    INTEGER NOT NULL,
  currency        TEXT NOT NULL,
  grants          INTEGER NOT NULL CHECK (grants IN (0, 1)),
  credits         INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
  flag            TEXT CHECK (flag IS NULL OR flag IN ('extra_payment', 'amount_mismatch')),
  refund_status   TEXT CHECK (refund_status IS NULL OR refund_status IN ('partial', 'full')),
  dispute_status  TEXT CHECK (dispute_status IS NULL OR dispute_status IN ('open', 'won', 'lost')),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL,
  PRIMARY KEY (provider, payment_id),
  CHECK ((grants = 1) = (credits > 0)),
  CHECK (grants = 0 OR flag IS NULL)
) STRICT;

CREATE UNIQUE INDEX payments_one_grant_per_order ON payments (order_row) WHERE grants = 1;
CREATE INDEX payments_user ON payments (user_id);

-- Razorpay webhook deliveries already handled (x-razorpay-event-id).
CREATE TABLE webhook_events (
  id           TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  provider     TEXT NOT NULL DEFAULT 'razorpay',
  event        TEXT NOT NULL,
  status       TEXT NOT NULL CHECK (status IN ('processed', 'ignored')),
  note         TEXT,
  received_at  INTEGER NOT NULL
) STRICT;

-- Admin and automatic account actions (freeze, unfreeze, adjust, dispute freezes).
CREATE TABLE admin_log (
  id           INTEGER PRIMARY KEY,
  actor        TEXT NOT NULL,
  action       TEXT NOT NULL,
  target_user  TEXT,
  detail       TEXT CHECK (detail IS NULL OR json_valid(detail)),
  created_at   INTEGER NOT NULL
) STRICT;

-- Small bookkeeping for the cron (e.g. the day the audit last ran).
CREATE TABLE ledger_state (
  key          TEXT PRIMARY KEY,
  value        TEXT NOT NULL,
  updated_at   INTEGER NOT NULL
) STRICT;
