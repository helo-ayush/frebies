# Looking after accounts: the admin command line

`scripts/admin.mjs` runs on your computer and talks straight to the credit ledger. It needs no sign-in and no
second factor: each request is signed with a secret that only your computer (`.env.local`) and the ledger know.
Every change is written to the ledger's journal and to its admin log with the actor `cli`.

Run it from the repo folder:

```sh
node scripts/admin.mjs              # the list of commands
```

## One-time setup

1. `LEDGER_ADMIN_SECRET` is already in `.env.local` (32 random bytes, made for you). Never share it or put it
   anywhere else; `.env.local` is never committed.
2. Give the ledger the same value, once the ledger is deployed. Inside `ledger/`, run

   ```sh
   npx wrangler secret put LEDGER_ADMIN_SECRET
   ```

   and paste the value of `LEDGER_ADMIN_SECRET` from `.env.local` when it asks.
3. Check that it works with your own account:

   ```sh
   node scripts/admin.mjs show <your email address>
   ```

Looking people up by email uses Clerk with `CLERK_SECRET_KEY` from `.env.local`. Today that is the key of the
Clerk development instance. When the site moves to Clerk's production instance, put its `sk_live_...` key there.

## The commands

`<user>` is a user id (`user_...`) or the email address of the account.

| Command | What it does |
| --- | --- |
| `find <email or user id>` | Who it is (email, sign-up, last sign-in) and a one-line summary of their credits. No exact email match shows close matches. |
| `show <user>` | Status, what they can spend (daily, pass, top-up), running jobs, the last payments, recent changes and admin actions. |
| `history <user> [count]` | The last changes to their credits, newest first (20, at most 200). |
| `add <user> <credits> "<reason>"` | Gives top-up credits (they never expire). 1 to 10,000 at a time. |
| `remove <user> <credits> "<reason>"` | Takes top-up credits away (only top-up credits; daily and pass credits can't be removed). |
| `freeze <user> "<reason>"` | Stops new paid runs and purchases. Runs already going finish normally; free tools keep working (they run in the browser). |
| `unfreeze <user>` | Lifts your freeze. Add `--clear-disputes` to lift a chargeback freeze too, after you checked the dispute. |
| `release-identity <user>` | Frees their email address for free daily credits; this account never gets them again. Credits, passes and purchase records stay. |
| `recheck <user>` | Checks their free daily credits again the next time they open the site. |

Every change shows the account first and asks `[y/N]`. `--yes` skips the question.

Every change also carries a key, so the same change is never made twice. If an answer gets lost (no internet for a
moment), the command tells you the key: run the same command again with `--key <that key>` and it finishes the
change, or says it was already done. Without `--key` a new key is used, which means a new change.

## The usual jobs

### Give back credits for a broken result

1. Find them: `node scripts/admin.mjs find their@email.com`
2. Look at the run: `node scripts/admin.mjs history <user>`. A finished run shows as
   `Run finished (upscale) ... cost 6`.
3. Give the credits back:

   ```sh
   node scripts/admin.mjs add <user> 6 "upscale on 10 Dec came out broken"
   ```

   They come back as top-up credits, which never expire. A run that failed or was stopped before its work began
   already gave its credits back by itself (`Run stopped` or `Run timed out` in the history); nothing to do then.

### A refund you made in the Razorpay dashboard

1. Refund the payment in the Razorpay dashboard (Payments, open the payment, Refund).
2. That's all: Razorpay tells the ledger (the `refund.processed` webhook) and the ledger takes back what is left of
   that purchase by itself. A pass is taken back only while its own 30 days run; credits already spent can't be
   taken back. **Don't also run `remove`**: that would take the credits twice.
3. Check after a minute: `node scripts/admin.mjs show <user>`. The payment shows `refunded (full)` (or `partial`)
   and the history shows `Refund: credits taken back`. If it doesn't, open Razorpay's webhook settings and look at
   the delivery log of the `ledger.frebies.in` webhook.

### Someone abuses the site

```sh
node scripts/admin.mjs freeze <user> "many accounts, card testing"
```

They can't start paid runs or buy credits until you unfreeze them (`node scripts/admin.mjs unfreeze <user>`). The
reason shows in `show`. A chargeback freezes an account by itself; `show` then says `FROZEN by a chargeback`. Look at
the dispute in Razorpay first, then `unfreeze <user> --clear-disputes` if it should be lifted.

To stop them signing in at all, ban the user in the Clerk dashboard (Users, open the user, Ban user).

### Someone gets no free daily credits

`show <user>` says why under `Free daily credits`, for example `another account already uses this email address`.
If that other account is theirs and no longer used, `release-identity` the other account, then `recheck` theirs:
they get daily credits from their next visit.

## Good to know

- The ledger only accepts a signed request within 60 seconds of its own clock. If your computer's clock is off, the
  command says so: correct the time (Windows: Settings, Time & language, Sync now).
- After more than ten bad signatures within a minute from one address, the ledger refuses that address for the rest
  of the minute, even with a good signature.
- The command line may move at most `ADMIN_ADJUST_PER_DAY` credits a day (100,000 by default, in
  `ledger/wrangler.jsonc`), at most 10,000 at a time.
- It never prints a secret.
- **Changing the secret**: put a new value on the ledger as `LEDGER_ADMIN_SECRET_NEXT` (the old one keeps working),
  put the new value in `.env.local` as `LEDGER_ADMIN_SECRET`, then set the ledger's `LEDGER_ADMIN_SECRET` to the new
  value and delete `LEDGER_ADMIN_SECRET_NEXT` (`npx wrangler secret delete LEDGER_ADMIN_SECRET_NEXT`).
- Without `LEDGER_ADMIN_SECRET` on the ledger, signed requests are refused and the command tells you to set it.
- Trying it on a ledger on this computer (`npm run dev` inside `ledger/`, with a made-up `LEDGER_ADMIN_SECRET` in
  `ledger/.dev.vars`): `--ledger http://127.0.0.1:8787 --env-file <a file with that same made-up value>`. Other
  addresses are refused, so a signed request can never be sent to a site that could replay it at the real ledger.
- Deleting someone's account and data: see [data-deletion.md](data-deletion.md).
