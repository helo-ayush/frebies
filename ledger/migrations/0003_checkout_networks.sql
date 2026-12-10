-- frebies credit ledger, schema v3: checkout fixes from the billing review. Additive only (new columns and
-- indexes on orders): no table is rebuilt and every earlier CHECK stays as it was.

-- Checkout caps per network as well as per client: IPv4 /24 or IPv6 /56 (net_hash) and IPv6 /48 (wide_hash),
-- like the daily-credit caps, so one network can't open the whole site's day of orders from many addresses.
ALTER TABLE orders ADD COLUMN net_hash TEXT;
ALTER TABLE orders ADD COLUMN wide_hash TEXT;
CREATE INDEX orders_net ON orders (net_hash, created_at);
CREATE INDEX orders_wide ON orders (wide_hash, created_at);

-- When the buyer last sent a verified payment of the order to POST /v1/checkout/verify: order-status polls ask
-- Razorpay only shortly after the order was made or after such a verify, and leave the rest to the webhook and
-- the cron.
ALTER TABLE orders ADD COLUMN verify_at INTEGER;
