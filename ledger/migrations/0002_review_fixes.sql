-- frebies credit ledger, schema v2: fixes from the money, auth and abuse review.
-- Additive only (new tables, columns and indexes, one index swap on ip_claims): no table is rebuilt and every
-- v1 CHECK stays as it was.

-- Refunds and lost disputes that arrive while the purchased credits sit in active holds. The reversal takes what
-- is in the bucket and records the rest here as a claim on those holds; when a hold closes, the claimed credits
-- that actually came back to the bucket leave again in one 'reversal' journal row (idem key claim:<hold id>).
-- Rows are kept; `settled` = the hold has closed and the claim was applied.
CREATE TABLE hold_claims (
  hold_id     TEXT NOT NULL,
  source      TEXT NOT NULL,            -- idem key of the reversal entry that made the claim
  user_id     TEXT NOT NULL,
  plan        INTEGER NOT NULL DEFAULT 0 CHECK (plan >= 0),
  topup       INTEGER NOT NULL DEFAULT 0 CHECK (topup >= 0),
  settled     INTEGER NOT NULL DEFAULT 0 CHECK (settled IN (0, 1)),
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (hold_id, source),
  CHECK (plan + topup > 0)
) STRICT;

CREATE INDEX hold_claims_source ON hold_claims (source);

-- A user's active holds (reversal claims, admin view).
CREATE INDEX holds_user_active ON holds (user_id) WHERE state = 'active';

-- One row per Razorpay dispute. An account is frozen while it has an open or lost dispute that an admin has not
-- cleared, or while an admin froze it (accounts.admin_frozen); status and frozen_reason are derived from both.
CREATE TABLE disputes (
  id          TEXT PRIMARY KEY CHECK (length(id) BETWEEN 1 AND 100),
  payment_id  TEXT NOT NULL,
  user_id     TEXT NOT NULL,
  status      TEXT NOT NULL CHECK (status IN ('open', 'won', 'lost', 'closed')),
  cleared     INTEGER NOT NULL DEFAULT 0 CHECK (cleared IN (0, 1)),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
) STRICT;

CREATE INDEX disputes_user ON disputes (user_id, status);
CREATE INDEX disputes_payment ON disputes (payment_id);

ALTER TABLE accounts ADD COLUMN admin_frozen INTEGER NOT NULL DEFAULT 0 CHECK (admin_frozen IN (0, 1));
UPDATE accounts SET admin_frozen = 1 WHERE frozen_reason = 'admin';

-- v1 kept one dispute state per payment. Carry it over; a dispute freeze an admin already lifted stays lifted.
INSERT INTO disputes (id, payment_id, user_id, status, cleared, created_at, updated_at)
SELECT 'legacy:' || p.payment_id, p.payment_id, p.user_id, p.dispute_status,
       CASE WHEN a.status = 'active' THEN 1 ELSE 0 END, p.updated_at, p.updated_at
FROM payments p JOIN accounts a ON a.user_id = p.user_id
WHERE p.dispute_status IS NOT NULL;

-- Daily-credit caps per network level and per email domain, plus one for the whole India day. One index on the
-- day: a claim reads that day's claims once (bounded by the daily cap) and writes a single index row.
ALTER TABLE ip_claims ADD COLUMN net_hash TEXT;     -- IPv4 /24 or IPv6 /56
ALTER TABLE ip_claims ADD COLUMN wide_hash TEXT;    -- IPv6 /48 (NULL for IPv4)
ALTER TABLE ip_claims ADD COLUMN domain_hash TEXT;  -- email domain outside the big webmail providers, else NULL
DROP INDEX ip_claims_ip_day;
CREATE INDEX ip_claims_day ON ip_claims (day);

-- Checkout caps per client IP; order-status polls ask Razorpay at most every few seconds per order.
ALTER TABLE orders ADD COLUMN ip_hash TEXT;
ALTER TABLE orders ADD COLUMN polled_at INTEGER;
CREATE INDEX orders_ip ON orders (ip_hash, created_at);

-- The daily audit counts paid orders and flagged payments through these instead of reading whole tables.
CREATE INDEX orders_paid ON orders (paid_at) WHERE status = 'paid';
CREATE INDEX payments_flagged ON payments (flag) WHERE flag IS NOT NULL;

-- Old webhook deliveries are pruned with the daily audit.
CREATE INDEX webhook_events_received ON webhook_events (received_at);

-- Admin adjustments are logged once, only when applied; the per-admin daily cap reads the log by actor.
ALTER TABLE admin_log ADD COLUMN idem_key TEXT;
CREATE UNIQUE INDEX admin_log_idem ON admin_log (idem_key) WHERE idem_key IS NOT NULL;
CREATE INDEX admin_log_actor ON admin_log (actor, created_at);
