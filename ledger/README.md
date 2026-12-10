# frebies credit ledger

One Cloudflare Worker with one D1 database that holds every credit balance, hold and payment for the paid
tools (Image Upscaler, Vocal Remover, TTS, STT, Video Dubbing). The free tools never call it; the one exception is
the credits badge in the top bar, which reads the signed-in person's account when they open it.

- `src/` the Worker. `migrations/` the D1 schema. `test/` Vitest suites (workerd via Miniflare, plus Node).
- `../lib/billing/catalog.ts` packs, plans and the daily allowance (shared with the site and the HF worker).
- `../lib/billing/prices.ts` what each tool costs (used by the HF worker; the ledger only records `priceVersion`).
- `../lib/billing/ledger-client.ts` the HF worker's client (HMAC signing, timeouts, retries, typed errors).

## Rules it enforces

- **Buckets.** `daily` (10 free credits per India day for eligible users, reset lazily at 00:00 IST, never
  accumulate), `plan` (monthly pass credits, gone when the pass ends), `topup` (never expire), plus `held`.
  Spending takes daily, then plan, then top-up.
- **Holds.** A paid job reserves its price first (`POST /v1/holds`), keeps the lease alive with heartbeats,
  then captures the real cost (≤ the hold) or releases everything on failure. Unused parts go back to the
  bucket they came from, except daily credits of an earlier India day than the account's current one and
  credits of a plan that has ended meanwhile (recorded as `forfeited`). Leases expire on the cron (every
  2 min); a hold lives at most 24 h. A hold id is used once: reserving it again after it was captured,
  released or expired answers 409 `HOLD_CLOSED` and charges nothing.
- **Journal.** Every balance change is one append-only row in `entries`; a trigger applies it to the account.
  `CHECK (bucket >= 0)` makes overdraft impossible and a UNIQUE `idem_key` makes every operation idempotent
  (repeat reserve, capture, release, grant, refund, webhook: same result, charged once).
- **Payments.** Prices come from the catalog, never from the browser. Credits are granted once per order,
  after a verified checkout signature plus a Razorpay API check, a verified webhook, or the reconcile cron.
  A payment with the wrong amount or a second payment on a paid order is recorded, flagged and grants
  nothing. A refund or dispute of a payment Razorpay never captured is ignored.
- **Refunds and lost disputes** reverse what is left of the purchase in its bucket (a plan purchase only while
  its own pass period runs, so a newer pass is never touched). Credits of that purchase sitting in active
  holds are claimed and leave when those holds close; what was already spent is logged as `reversal_short`.
  A full refund or a lost dispute of a pass also takes back the end date it extended.
- **Disputes and freezes.** Each Razorpay dispute is tracked on its own. The account is frozen while any
  dispute is open or lost, or while an admin froze it. Won, or closed without a loss, resolves a dispute;
  lost reverses the purchase and is final; late or out-of-order events change nothing. An admin unfreeze
  lifts only the admin freeze; `clearDisputes: true` also clears the disputes after review.
- **Daily-credit eligibility.** The verified primary email from Clerk (or one Clerk verified through OAuth);
  the normalised email (Gmail dots, `+tags`, Proton, iCloud and Yahoo aliases folded) is HMAC-hashed with
  `IDENTITY_PEPPER` and may belong to one account only. Disposable and relay domains (duck.com, Firefox
  Relay, SimpleLogin, Proton Pass, addy.io, Hide My Email, ...) and Clerk test addresses (`+clerk_test`) get
  no daily credits. New eligible accounts per India day are capped per client IP
  (`NEW_ELIGIBLE_PER_IP_PER_DAY`: an IPv4 address or IPv6 /64), per network (4 times that per IPv4 /24 and
  IPv6 /48, 2 times per IPv6 /56), per email domain other than big webmail (`NEW_ELIGIBLE_PER_DOMAIN_PER_DAY`)
  and for the whole site (`NEW_ELIGIBLE_PER_DAY`). An account refused by a cap does not keep the identity.
  When an identity's holder no longer exists in Clerk, the identity moves to the account that claims it.
  Concurrent first visits ask Clerk once. Ineligible accounts can still buy credits. The ledger stores no
  email and no raw IP.
- **Checkout caps.** An unpaid order of the same user and product made in the last 15 minutes is offered again
  instead of a new one (a closed payment window or a second click makes no new order and counts nothing). New
  orders: 10 per user per hour and 30 per day, `CHECKOUTS_PER_IP_PER_DAY` per client IP (IPv4 address or IPv6
  /64), 4 times that per IPv4 /24 and IPv6 /48 and 2 times per IPv6 /56, and `CHECKOUTS_PER_DAY` for the whole
  site (then 503 `CHECKOUT_BUSY`; `checkout_day_cap_near` is logged at half (warn) and at 80 % (error) first).
  Someone who has paid before is never held back by the site-wide cap. All counted and inserted in one statement
  so concurrent requests cannot overshoot.
- **Order-status polls** ask Razorpay only for an unpaid order made in the last 15 minutes, or one whose payment
  (signed by Razorpay) reached `/v1/checkout/verify` in the last 15 minutes, and at most every 10 seconds per
  order and per user. The webhook and the reconcile cron cover everything else.
- **Rate limits** (per isolate, no D1 writes): browser routes and their CORS preflights 120 requests per
  minute per client IP (8 times that per IPv6 /48) and 60 per user; signed routes and the webhook 3000 per
  minute per IP, and an IP with more than 60 failed signatures in a minute is refused before any signature
  work (for admin-signed requests: more than 10 failed admin signatures in a minute). The WAF rules in Deploy
  step 8 are what keep floods off the request quota.

## Endpoints

| Route | Auth | Purpose |
| --- | --- | --- |
| `GET /v1/catalog` | public | packs, plans, price table, `paymentsMode` (cached 5 min) |
| `GET /v1/me` | Clerk | creates the account, checks eligibility, grants today's daily credits, returns balances |
| `GET /v1/history?cursor=` | Clerk | journal, newest first, 50 per page, no internal ids (the cursor is sealed with AES-GCM for its user) |
| `POST /v1/checkout` `{productId}` | Clerk | order row + Razorpay order → `{orderId, keyId, amount, currency, productName}` (a recent unpaid order of the same product is offered again) |
| `POST /v1/checkout/verify` | Clerk | Razorpay handler response → grant (202 while not yet captured) |
| `GET /v1/orders/:orderId` | Clerk | order status; asks Razorpay at most every 10 s per order and per user, within 15 min of the order or of a verify |
| `POST /v1/admin/adjust` `{userId, amount, reason, key}` | admin | journaled top-up adjustment: `key` required (same key and values: no-op, `replayed: true`; other values: 409), amount within ±10,000, at most `ADMIN_ADJUST_PER_DAY` credits moved per admin per 24 h (429 `ADJUST_DAILY_CAP`) |
| `POST /v1/admin/freeze`, `/v1/admin/unfreeze` `{userId, clearDisputes?, reason?, key?}` | admin | admin freeze; `clearDisputes` also lifts a dispute freeze; `reason` goes into the admin log |
| `POST /v1/admin/identity/release` `{userId, key?}` | admin | takes the email identity away from an account (no daily credits again) |
| `POST /v1/admin/recheck` `{userId, key?}` | admin | runs the eligibility check again on the user's next `/v1/me` |
| `GET /v1/admin/account/:userId?entries=` | admin | account, active holds, recent entries (50, at most 200), payments, orders, disputes, open hold claims, admin log |
| `POST /v1/holds` | HMAC | reserve `{holdId, userId, amount, tool, priceVersion, ttlSec, meta}` (meta at most 256 JSON characters) → 200 / 402 / 403 / 409 (`HOLD_CONFLICT`, `HOLD_CLOSED`) |
| `POST /v1/holds/extend` `{ids, ttlSec}` | HMAC | heartbeat (never revives an expired hold) |
| `POST /v1/holds/:id/capture` `{amount}` | HMAC | keep `amount`, return the rest |
| `POST /v1/holds/:id/release` | HMAC | return everything |
| `GET /v1/balance/:userId` | HMAC | read-only balance for pre-checks |
| `POST /v1/webhooks/razorpay` | Razorpay signature | `payment.captured`, `order.paid`, `refund.processed`, `payment.dispute.*` |

Browser routes: `Authorization: Bearer <Clerk session token>`, verified locally (RS256 with `CLERK_JWT_KEY`,
`azp` must be one of `ALLOWED_ORIGINS`, 5 s clock skew). CORS only for `ALLOWED_ORIGINS`; preflights are
cached for 2 h. Worker routes: `x-ledger-ts` (ms) and `x-ledger-sig` = hex HMAC-SHA256(secret,
`ts\nMETHOD\npath\nsha256hex(body)`), accepted within ±60 s with `LEDGER_HMAC_SECRET` or
`LEDGER_HMAC_SECRET_NEXT`; when `LEDGER_GATE_TOKEN` is set they also need `x-ledger-gate: <token>` (401
`BAD_GATE`). Admin routes take one of two: a Clerk session of a user in `ADMIN_USER_IDS` whose second factor
was verified within `ADMIN_MAX_2FA_AGE_MIN` minutes (the token's `fva` claim, else 403 `ADMIN_2FA_REQUIRED`:
verify again in Clerk and retry with a fresh token), or a request signed by the admin command line:
`x-admin-ts` (ms) and `x-admin-sig` = hex HMAC-SHA256(secret, `frebies-admin-v1\nts\nMETHOD\npath?query\nsha256hex(body)`),
accepted within ±60 s with `LEDGER_ADMIN_SECRET` or `LEDGER_ADMIN_SECRET_NEXT` (401 `ADMIN_SIG_OFF` while neither
is set; a value equal to a worker secret is ignored). With an idempotency `key`, an admin change applies at most once.
Each route family refuses the other's credentials: worker signatures on admin or browser routes, admin signatures
on worker or browser routes, session tokens on worker routes. Bodies are capped at 16 KB (webhook 256 KB). Errors never
contain internal details; 5xx answers carry an `errorId` that matches the log.

## Develop and test

```sh
cd ledger
npm ci
npm test            # 19 files, 161 tests: workerd (Miniflare + local D1) and Node
npm run typecheck   # worker config + node config
npm run migrate:local && npm run dev   # local Worker on http://localhost:8787 (secrets in .dev.vars)
```

The tests inject the clock and mock Clerk and Razorpay, so nothing leaves the machine.

## Settings

Secrets (`npx wrangler secret put NAME`, run inside `ledger/`):

| Secret | Value |
| --- | --- |
| `CLERK_JWT_KEY` | Clerk dashboard → API keys → JWT public key (PEM) of the **production** instance |
| `CLERK_SECRET_KEY` | Clerk secret key (`sk_live_...`), used only to read a user's verified email once |
| `IDENTITY_PEPPER` | 32+ random characters (`openssl rand -hex 32`). Never rotate it. |
| `LEDGER_HMAC_SECRET` | 32+ random characters; the same value goes into the HF Space secrets |
| `LEDGER_HMAC_SECRET_NEXT` | optional, only during a rotation |
| `LEDGER_GATE_TOKEN` | optional, random (`openssl rand -hex 32`); when set, worker routes need it in `x-ledger-gate`. The same value goes into the HF Space secrets and the WAF rule of Deploy step 8 |
| `LEDGER_ADMIN_SECRET` | the admin command line's secret: the value of `LEDGER_ADMIN_SECRET` in the repo's `.env.local` (32 random bytes, hex; already made). Never the same as `LEDGER_HMAC_SECRET`. Unset, admin work needs a Clerk admin session |
| `LEDGER_ADMIN_SECRET_NEXT` | optional, only during a rotation |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | `rzp_test_...` for test mode, `rzp_live_...` for live mode |
| `RAZORPAY_WEBHOOK_SECRET` | 16+ characters, the same value as in the Razorpay webhook settings |

Vars (`wrangler.jsonc`): `PAYMENTS_MODE` (`off` | `test` | `live`), `ALLOWED_ORIGINS`, `ADMIN_USER_IDS`
(production Clerk user ids, comma separated), `CLERK_ISSUER` (optional, e.g. `https://clerk.frebies.in`),
and the caps, each falling back to its default when missing or out of range: `NEW_ELIGIBLE_PER_IP_PER_DAY`
(5, 0 to 1000), `NEW_ELIGIBLE_PER_DOMAIN_PER_DAY` (3, 0 to 1000), `NEW_ELIGIBLE_PER_DAY` (300, 0 to 1000;
also bounds the D1 reads of the eligibility check), `CHECKOUTS_PER_IP_PER_DAY` (60), `CHECKOUTS_PER_DAY`
(2000), `ADMIN_MAX_2FA_AGE_MIN` (10), `ADMIN_ADJUST_PER_DAY` (100000).

**Clerk.** The site uses a Clerk development instance today. In a development instance anyone can verify
`+clerk_test` addresses with a fixed code; the ledger gives those no daily credits, but a development instance also
has looser limits and should not face real users. Moving to the production instance means: its `pk_live_...`
publishable key for the site build, its Frontend API host in `public/_headers` (the CSP), its JWT public key as
`CLERK_JWT_KEY` in the ledger and in the HF Space, and its `sk_live_...` key as `CLERK_SECRET_KEY` (ledger secret,
and `.env.local` for the admin command line's email lookups). Clerk lists multi-factor sign-in under its paid
plans, so on the free plan no admin session passes the second-factor check: admin work goes through the command
line (below).

## Deploy (owner)

1. `cd ledger && npm ci && npx wrangler login`
2. `npx wrangler d1 create frebies-ledger` and paste the printed id into `wrangler.jsonc` (`database_id`).
3. `npm run migrate:remote`
4. Set the secrets above, `LEDGER_ADMIN_SECRET` included (`npx wrangler secret put LEDGER_ADMIN_SECRET`, then
   paste the value from `.env.local`). Set `ADMIN_USER_IDS` (and `CLERK_ISSUER` if wanted) in `wrangler.jsonc`.
5. Uncomment the `routes` block (`ledger.frebies.in`, custom domain; Cloudflare creates the DNS record and
   certificate because `frebies.in` is on Cloudflare).
6. `npm run deploy`
7. Razorpay dashboard → Webhooks: URL `https://ledger.frebies.in/v1/webhooks/razorpay`, the webhook secret,
   events `payment.captured`, `order.paid`, `refund.processed`, `payment.dispute.created`,
   `payment.dispute.won`, `payment.dispute.lost`, `payment.dispute.closed`. Keep automatic capture on.
8. Cloudflare dashboard → Security → WAF. Requests blocked here never reach the Worker, so they do not
   count against 100k requests/day:
   - Custom rules: block `/v1/webhooks/razorpay` unless the method is POST and `x-razorpay-signature` is
     present; block `/v1/holds*` and `/v1/balance/*` unless `x-ledger-gate` equals `LEDGER_GATE_TOKEN`.
   - Rate limiting rule (the Free plan has one, matching on the path only): host `ledger.frebies.in`, every
     path and method (webhook and CORS preflights included) **except the worker's own paths**, block an IP
     above ~60 requests per 10 seconds. Expression:
     `not starts_with(http.request.uri.path, "/v1/holds") and not starts_with(http.request.uri.path, "/v1/balance/")`
     (if the plan's editor offers no "starts with" on the path, use "does not contain `/v1/holds`" and "does not
     contain `/v1/balance/`": no other route has those in its path).
     Every hold, heartbeat, capture and release comes from the one HF worker address, so counting those per IP
     would let a few accounts with no credits (each refused run still asks the ledger) push the worker over
     the limit: every paid tool would answer 503 and running jobs would lose their holds. The worker's paths
     are guarded by the gate rule above (anything without the token is dropped at the edge) and by the
     in-code limit of 3000 signed requests per minute per IP. The HF worker also keeps the ledger's last
     refusal of an owner for 15 seconds and never retries a reserve refused with 429.
   - If real traffic outgrows 100k requests/day, move the Worker to Workers Paid.
9. HF Space secrets: `LEDGER_URL=https://ledger.frebies.in`, `LEDGER_HMAC_SECRET` and `LEDGER_GATE_TOKEN`.
10. Smoke test: `LEDGER_URL=https://ledger.frebies.in LEDGER_HMAC_SECRET=... SMOKE_USER_ID=user_...
    [SMOKE_CLERK_TOKEN=...] npm run smoke`
11. Go live: `PAYMENTS_MODE=test` with `rzp_test_` keys (admins only) → test a purchase, refund and
    dispute → `live` with `rzp_live_` keys → `npm run deploy`. Then set `CREDITS_LIVE` (and later `PAYMENTS_LIVE`)
    in `lib/site/business.ts`, rebuild and deploy the site.

## Using it

- **Site:** after sign-in call `GET /v1/me` with `await getToken()`: it creates the account and grants
  today's daily credits. Checkout: `POST /v1/checkout`, open Razorpay Checkout with `orderId` and `keyId`,
  send the handler's three fields to `POST /v1/checkout/verify`; on 202 poll `GET /v1/orders/:orderId`.
- **HF worker:** price the job with `lib/billing/prices.ts` from inputs it measured itself, then
  `reserve(holdId = "<jobId>:<attempt>", userId, cost, tool, meta)`. While queued or running, call
  `extend([...ids], 900)` every ~5 minutes. On success `capture(holdId, actualCost)` (≤ held), on failure
  `release(holdId)`. `InsufficientCredits` → tell the user (402; `reason: "no_account"` means they never
  opened the site). `LedgerUnavailable` → do not run the paid job; the client has already tried to release a
  hold it may have created, and a later try uses a new attempt number. `LedgerConflict("HOLD_CLOSED")` on
  reserve means that hold id was already settled (use a new attempt number); on capture it means the lease
  ran out: deliver the result and log it.

## Admin command line

`node scripts/admin.mjs` (from the repo folder; how-to in `docs/admin.md`) runs on the owner's computer, signs each
request with `LEDGER_ADMIN_SECRET` from `.env.local` and needs no Clerk sign-in:

```sh
node scripts/admin.mjs find <email or user id>             # who is it, what credits do they have
node scripts/admin.mjs show <user>                         # balance, pass, running jobs, payments, history
node scripts/admin.mjs history <user> [count]
node scripts/admin.mjs add <user> <credits> "<reason>"     # top-up credits, e.g. for a broken result
node scripts/admin.mjs remove <user> <credits> "<reason>"
node scripts/admin.mjs freeze <user> "<reason>"
node scripts/admin.mjs unfreeze <user> [--clear-disputes]
node scripts/admin.mjs release-identity <user>
node scripts/admin.mjs recheck <user>
```

`<user>` is a user id or an email address (looked up with Clerk's Backend API and `CLERK_SECRET_KEY`). Every change
asks `y/N` first (`--yes` skips it) and sends an idempotency key (`--key` to reuse one when finishing a change whose
answer was lost). `--ledger http://127.0.0.1:PORT` points it at a local ledger; it signs only for the ledger in
`LEDGER_URL`, `ledger.frebies.in` or this computer. The actor in `admin_log` and in the journal (`entries.ref`) is
`cli`, and its adjustments count against `ADMIN_ADJUST_PER_DAY` as one admin. To delete an account's data, see
`docs/data-deletion.md` and `scripts/delete-user-data.mjs`.

## Operations

- **Rotate the HMAC secret:** put the new value in `LEDGER_HMAC_SECRET_NEXT`, switch the HF Space to it,
  move it into `LEDGER_HMAC_SECRET`, delete `LEDGER_HMAC_SECRET_NEXT`.
- **Rotate the admin secret:** put the new value in `LEDGER_ADMIN_SECRET_NEXT`, put it in `.env.local` as
  `LEDGER_ADMIN_SECRET`, move it into the ledger's `LEDGER_ADMIN_SECRET`, delete `LEDGER_ADMIN_SECRET_NEXT`.
- **Audit:** once a day after 21:00 UTC the cron checks every account that moved since the last audit
  (balance = journal, held = active holds, each closed hold has its close row, no daily bucket above one
  day's credits) and that grant entries, granting payments and paid orders agree. The account checks are
  incremental: each account keeps its journal sums up to the audit mark (`audit_*` columns), so a run reads
  only the new journal rows. The three grant totals are counted through covering partial indexes, so that
  part grows by one index entry per purchase (not with abandoned orders or the journal).
  `Ledger.auditFull()` re-reads everything (tests use both and require them to agree).
- **Housekeeping:** the same daily run deletes webhook dedupe rows older than 90 days and logs
  `ledger_housekeeping` with the database size (`level: error` above 350 MB; D1 Free allows 500 MB).
  Orders, holds and the journal are kept.
- **Logs** (Workers Logs): `ledger_audit` (`level: error` on any mismatch; `behind` > 0 means a backlog),
  `ledger_housekeeping`, `payment_needs_refund`, `reversal_short` (a refund or lost dispute could not take
  everything back), `dispute_opened`, `dispute_lost`, `dispute_closed`, `eligibility_capped`,
  `eligibility_day_cap_reached` (error), `identity_rebound`, `clerk_test_email`, `checkout_capped`,
  `checkout_day_cap_reached` (error), `admin_2fa_required`, `admin_sig_rejected`, `admin_sig_off`,
  `admin_adjust_capped`, `webhook_bad_signature`,
  `hmac_rejected`, `token_rejected`, `razorpay_order_failed`, `cron_failed`. Logs never contain secrets,
  tokens or emails.
- **Payments to refund by hand:** `SELECT * FROM payments WHERE flag IS NOT NULL AND IFNULL(refund_status,'') != 'full'`.
- **Free plan budget** (measured locally; see `test/worker/rows.test.ts`): reserve 8 rows written, capture
  or release 5, heartbeat 2 per hold, first `/v1/me` of a new account 13, first `/v1/me` of a day 4,
  checkout 12 (an unpaid order offered again: 0), a purchase webhook 13, all reads 0. A typical paid job (reserve + capture) writes 13 rows, so
  100k writes/day covers roughly 7,500 paid jobs a day. The cron (720 runs/day) reads about 18 rows when
  idle. The daily audit reads about 3 rows per active hold plus a few per new journal row and writes one
  row per account that moved. Request-path and cron queries use indexes only (`test/worker/plans.test.ts`).
