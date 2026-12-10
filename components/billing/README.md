# Credits in the site

Browser side of the credit ledger (`ledger/`). Nothing here grants credits: the ledger does, after it checks a
payment itself.

| File | What it does |
| --- | --- |
| `lib/billing/ledger-browser.ts` | Typed client for the ledger's browser routes (`/v1/catalog`, `/v1/me`, `/v1/history`, `/v1/checkout`, `/v1/checkout/verify`, `/v1/orders/:id`). Clerk session token from `lib/worker/client.ts`, timeouts, guarded JSON (times must fit a `Date`), one retry for a failed GET, never for a POST. Base URL: `NEXT_PUBLIC_LEDGER_URL`, default `https://ledger.frebies.in`. |
| `CreditsProvider.tsx` | `useCredits()`: balance, daily credits and refill time, pass, payments mode, `refresh()`. Mounted in `app/layout.tsx` under the sign-in state. It reads nothing until a page asks with `useCredits({ load: true })` (the paid studios through `useRunCredits`, `/pricing`, `/account`, the badge when opened), because the first `GET /v1/me` opens the ledger account. While `CREDITS_LIVE` is off it never reads (state `"off"`); signed out it calls nothing. |
| `rules.ts` | The pure rules: payments mode this build accepts (`PAYMENTS_LIVE`), catalog and order checks, why a buy button is off, when a paid run must wait, "2 min × 6". |
| `BalanceBadge.tsx` | The credits key in the workbench top bar and the landing bar, with its breakdown panel. Shows "Credits" without a number on pages that don't read the account, until opened. |
| `RunCredits.tsx` | For the paid studios: `useRunCredits` (blocked while short, on hold, or the first read is going), `RunCost` (cost, how it was worked out, balance), `CreditShortNotice`, `PaidText` and `PaidAgainIcon` (secondary keys that start a paid run: price on the key, or a small panel that asks first), `useRefreshWhenJobsEnd`. Costs come from `lib/billing/prices.ts`. |
| `useCatalog.ts`, `CreditOffers.tsx`, `useCheckout.ts` | Passes and top-ups with their buy buttons, and the Razorpay checkout. Buying opens only when the ledger's mode, `PAYMENTS_LIVE` and the catalog version all agree, and the payment window opens only for an order matching the card. |
| `AccountClient.tsx`, `PricingHeroActions.tsx` | The client parts of `/account` and `/pricing`. |

Razorpay Checkout is allowed only on `/pricing` and `/account` (`public/_headers`); `components/security/CspRouteGuard.tsx`
makes every move into those pages a full load so they get their own headers.

## Testing against a local ledger

`public/_headers` only allows `https://ledger.frebies.in`. Don't add a local address there; give a local copy of
the built site its own headers instead:

1. Run the ledger locally (inside `ledger/`, with throwaway secrets in an env file outside the repo, and the
   site's local origin in `ALLOWED_ORIGINS`):
   `npx wrangler d1 migrations apply frebies-ledger --local --persist-to <dir>` then
   `npx wrangler dev --local --ip 127.0.0.1 --port 8787 --persist-to <dir> --env-file <file>`.
2. Build the site for it: `NEXT_PUBLIC_LEDGER_URL=http://127.0.0.1:8787 npm run build` (with `CREDITS_LIVE`
   on in a scratch copy, or nothing is read).
3. Copy `out/` to a scratch folder. In the copy's `_headers`, add `http://127.0.0.1:8787` after
   `https://ledger.frebies.in` in each `connect-src` list.
4. Serve the copy: from the scratch folder, `npx wrangler dev --local --assets <copy> --ip 127.0.0.1 --port 8788`
   with a `wrangler.jsonc` naming the copy as its assets directory (same `html_handling` and
   `not_found_handling` as the root one).
5. Rebuild without step 2's variable before deploying.

Signed-in screens need a Clerk session whose token the local ledger accepts (its `CLERK_JWT_KEY` and an `azp`
in `ALLOWED_ORIGINS`), so they are best checked on the deployed test setup. Everything a signed-out visitor sees
(`/pricing`, `/account`, the studios' costs and the sign-in gate) works against the built site as is.
