# Deleting someone's account and data

When someone asks to delete their account, the Privacy Policy promises to acknowledge it within 24 hours and to be
done within 7 days (the times in `lib/site/business.ts`, `RESPONSE_TIMES`). Do it only for a request that came from
the email address on the account.

## Before you start

- Find the account and note its user id:

  ```sh
  node scripts/admin.mjs find their@email.com
  ```

- Credits left in the account are lost when it is deleted. If they are owed a refund, refund it in the Razorpay
  dashboard first (see [admin.md](admin.md)).

## Step 1: delete their files

```sh
node scripts/delete-user-data.mjs <user id>          # shows what it found; deletes nothing
node scripts/delete-user-data.mjs <user id> --yes    # deletes it, then checks that nothing is left
```

It deletes from storage (Tigris), with counts and sizes:

- every result the paid tools made for them, and the copies of the files they gave the Image Upscaler and the
  Vocal Remover;
- the record of each of those (file name, settings, a preview of the text);
- the files kept to change single lines of their dubs (voice tracks and voice samples).

Add `--list` to see every file name. If it says a file could not be deleted, run it again.

## Step 2: delete the user in Clerk

In the Clerk dashboard: Users, open the user, Delete user. This removes their email address, name and sign-in
sessions at Clerk and signs them out everywhere. (Today the site uses Clerk's development instance; after the move to
production, use the production instance.)

If they could still have been using a paid tool while you ran step 1, run step 1 once more now.

## Step 3: release their email identity

```sh
node scripts/admin.mjs release-identity <user id>
```

This removes the keyed hash of their email address from the credits account, so the address can get free daily
credits again on a new account, as the Privacy Policy says.

Change nothing else in the ledger. The credit journal and the purchase records stay, linked only to the account id
(the ledger stores no email address and no name): the Privacy Policy says the journal is kept after an account is
deleted, and purchase records for as long as tax and accounting laws require. Don't `remove` their credits either;
the account is simply never used again.

Then reply to them that it is done.

## What stays, and why

- **Ledger:** the account's balance, credit journal, orders and payments, under the account id only. Kept as the
  Privacy Policy describes.
- **Razorpay** keeps its own records of their payments under its own rules.
- **Dub editing files of dubs that already expired** can't be linked to them any more (their record is gone). The
  worker deletes those the next time it starts, as the Privacy Policy says. To have them gone at once, restart the
  worker Space while no paid run is going.
- **The worker's memory:** its lists of recent runs are not stored anywhere and go when those runs expire or the
  worker restarts.
- **Logs** at the hosting providers expire on their own.
- **Their browser:** Edit PDF drafts, saved signatures and voices, and small settings were never on our servers.
  Clearing the site's data in their browser removes them.
