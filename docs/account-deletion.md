# Deleting an account

`DELETE /v1/user/delete` closes the account at once. Its data is erased 7 days later, by a nightly job outside this
repo, so someone who changes their mind can still write to support: the privacy policy promises those 7 days.

## What the request does

In one transaction:

- `users`: `active = false` and `deleted_at`, plus `deleted_email_sha256` when the account's files are in an S3 folder
  named by its email (`storage_uses_external_id = false`). Folders are named by the **token's** email, which for Apple's
  "Hide My Email" can differ from the one on the row, so that's the one hashed.
- `auth_methods` and `user_devices`: closed, with the same `updated_at` as `deleted_at` (one transaction, one `now()`).
  Undoing a deletion relies on it.

`deleted_at` decides everything that follows: whose tokens are refused, and whose data is erased. An account merged into
another one is inactive too, but has no date: it's neither refused nor erased.

The accounts deleted before this existed got theirs on 2027-01-01, the day each was deleted, so some dates are older than
the column.

## What its tokens are good for

Tokens never expire, so `auth.ts` reads `users.deleted_at` on every signed-in request. With a date, or without a row, the
token counts as no token, and `req.accountDeleted` is set:

| Route | Answer |
|---|---|
| Everything behind `checkSubscription` (library, preferences) | 400 `{ message, error: "not_subscribed", reason: "account_deleted" }` |
| `DELETE /v1/user/delete` | The usual success: the first answer may never have reached the app |
| Signing in, passkey sign-up, events, onboarding | As without a token. iOS keeps the token when the app is removed, and sends it along with the next sign-in |
| Passkey management | Its usual 401 |

- **Why `not_subscribed`:** the released apps hold everything after one of those and show the `message`. They would take a
  new code for a problem with a single task, and pile up one for every save while a book plays. Apps older than iOS 6.0.0
  and Android 1.3.0 repeat the request whatever the answer.
- **The sync log** records nothing for these requests: they have no user.
- **If the read fails,** the answer is a 500, which the apps retry. It must never pass for "the account exists": see below.

## Rules for the erase

Android removes the books that a listing leaves out. A tablet still signed in to an erased account would get an empty
listing, and lose its books. So:

1. The refusal above has to be live on every server before the first account is erased.
2. After the first erase, never go back to a version of the API without it. Before any such rollback, switch the nightly job
   to its dry run.
3. The job erases only accounts with a `deleted_at`, and leaves the `users` row: its dates, `external_id`,
   `storage_uses_external_id` and `deleted_email_sha256` stay. Only the email goes: it becomes `deleted-<id_user>`, which the
   undo below checks for. `subscription_events`, `user_events` and `glacier_migrations` stay as well. Everything else about
   the person goes, the sync log included.

A new table with a person's data has to be added to the job.

**Uploaded files** are cleaned up by hand, within 90 days. The folder is `external_id`, or the one whose name matches
`deleted_email_sha256`, and its covers are in `<folder>_thumbnail`. Someone who signed up again may be using the same folder,
so first look for an active account with the same `external_id`, or whose email, in any case, is the folder's name. Its files
must stay.

## Undoing a deletion, within the 7 days

Use the ids, never the email: if they signed up again, two accounts have it. In that case close the new one first, as a
deletion does, or the unique indexes refuse the rest and nothing changes. What they saved in the new one goes with it 7 days
later, so look at its library before. Their apps then have to sign in again.

Once the nightly job has erased the account there's nothing to bring back: it would be an empty one, and an Android still
signed in to it would remove its books. The first statement fails then, with `"deleted-<id>"` in the error, and nothing
changes.

```sql
BEGIN;

-- Stops everything if the account is already erased: its email isn't a number
SELECT CASE WHEN email = 'deleted-' || id_user THEN email::int END FROM users WHERE id_user = :old_id FOR UPDATE;

-- Only if they signed up again: the new account
UPDATE users        SET active = false, updated_at = now(), deleted_at = now() WHERE id_user = :new_id AND active;
UPDATE auth_methods SET active = false, updated_at = now() WHERE user_id = :new_id AND active;
UPDATE user_devices SET active = false, updated_at = now() WHERE user_id = :new_id AND active;

-- The deleted account: what was closed along with it, then the account itself
UPDATE auth_methods a SET active = true, updated_at = now()
  FROM users u WHERE u.id_user = :old_id AND a.user_id = u.id_user AND NOT a.active AND a.updated_at = u.deleted_at;
UPDATE user_devices d SET active = true, updated_at = now()
  FROM users u WHERE u.id_user = :old_id AND d.user_id = u.id_user AND NOT d.active AND d.updated_at = u.deleted_at;
UPDATE users SET active = true, updated_at = now(), deleted_at = NULL, deleted_email_sha256 = NULL
  WHERE id_user = :old_id AND NOT active AND deleted_at IS NOT NULL;

COMMIT;
```
