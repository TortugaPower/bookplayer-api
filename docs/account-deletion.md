# Deleting an account

`DELETE /v1/user/delete` closes the account at once. Its data is erased 7 days later, by a nightly job outside this
repo, so someone who changes their mind can still write to support: the privacy policy promises those 7 days.

## What the request does

In one transaction:

- `users`: `active = false` and `deleted_at`, plus `deleted_email_sha256` when the account's files are in an S3 folder
  named by its email (`storage_uses_external_id = false`). Folders are named by the **token's** email, which for Apple's
  "Hide My Email" can differ from the one on the row, so that's the one hashed. The clean-up of uploaded files compares it
  with the names of the folders in the bucket; the email itself isn't kept.
- `auth_methods` and `user_devices`: closed, with the same `updated_at` as `deleted_at` (one transaction, one `now()`).
  Undoing a deletion relies on it.

Only this request writes `deleted_at`. An account merged into another one is inactive too, without a date, and must never
be erased.

## What its tokens are good for

Tokens never expire, so `auth.ts` reads `users.active` on every signed-in request. For an account that isn't active, the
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

## Two rules for the erase

Android removes the books that a listing leaves out. A tablet still signed in to an erased account would get an empty
listing, and lose its books. So:

1. The refusal above has to be live on every server before the first account is erased.
2. After the first erase, never go back to a version of the API without it. Before any such rollback, switch the nightly job
   to its dry run.

A new table with a person's data has to be added to the nightly job.

## Undoing a deletion, within the 7 days

Use the ids, never the email: if they signed up again, two accounts have it. In that case close the new one first, as a
deletion does, or the unique indexes refuse the rest and nothing changes. Their apps then have to sign in again.

```sql
BEGIN;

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

## Accounts deleted before this existed

They have no `deleted_at`. What proves a deletion is a sign-in closed at the same instant as the account, or the
`-deleted<unix time>` that deletions glued to the email until February 2026. Merged accounts have neither.

### 1. Before the deploy: who still uses a deleted account

Until now their tokens kept working, so some people deleted an account and went on using it. The deploy would stop their
sync. This only reads:

```sql
WITH deleted AS (
  SELECT u.id_user, u.external_id, u.updated_at, regexp_replace(u.email, '-deleted[0-9]*$', '') AS email
  FROM users u
  WHERE NOT u.active
    AND (u.email ~ '-deleted[0-9]*$' OR EXISTS (
      SELECT 1 FROM auth_methods a WHERE a.user_id = u.id_user AND NOT a.active AND a.updated_at = u.updated_at))
), used AS (
  SELECT d.*,
    (SELECT to_timestamp(max(i.last_play_date)) FROM library_items i WHERE i.user_id = d.id_user AND i.active) AS last_played,
    (SELECT max(s.last_seen_at) FROM sync_operations s WHERE s.user_id = d.id_user) AS last_synced
  FROM deleted d
)
SELECT id_user, updated_at::date AS deleted_on, last_played::date, last_synced::date,
  EXISTS (SELECT 1 FROM users o WHERE o.active
    AND (lower(o.email) = lower(used.email) OR o.external_id = used.external_id)) AS signed_up_again
FROM used
WHERE GREATEST(last_played, last_synced) > updated_at + interval '1 hour'
ORDER BY GREATEST(last_played, last_synced) DESC;
```

Switch back on the ones still in use that haven't signed up again (the unique indexes refuse the others: look at those by
hand):

```sql
BEGIN;
UPDATE auth_methods a SET active = true, updated_at = now()
  FROM users u WHERE u.id_user = ANY (:ids) AND NOT u.active AND a.user_id = u.id_user AND NOT a.active AND a.updated_at = u.updated_at;
UPDATE user_devices d SET active = true, updated_at = now()
  FROM users u WHERE u.id_user = ANY (:ids) AND NOT u.active AND d.user_id = u.id_user AND NOT d.active AND d.updated_at = u.updated_at;
UPDATE users SET active = true, updated_at = now(), email = regexp_replace(email, '-deleted[0-9]*$', '')
  WHERE id_user = ANY (:ids) AND NOT active;
COMMIT;
```

### 2. After the deploy: mark the others

Compare the number of rows with what you expect before the `COMMIT`. It's safe to run again, and it also catches a
deletion that an old server handled during the deploy. Every inactive account it leaves out stays as it is.

```sql
BEGIN;
UPDATE users u SET
  deleted_at = u.updated_at,
  deleted_email_sha256 = CASE WHEN u.storage_uses_external_id THEN NULL
    ELSE encode(sha256(convert_to(regexp_replace(u.email, '-deleted[0-9]*$', ''), 'UTF8')), 'hex') END
WHERE NOT u.active AND u.deleted_at IS NULL
  AND (u.email ~ '-deleted[0-9]*$' OR EXISTS (
    SELECT 1 FROM auth_methods a WHERE a.user_id = u.id_user AND NOT a.active AND a.updated_at = u.updated_at));
COMMIT;
```

`updated_at` stays untouched: the clean-up of uploaded files reads the deletion date from it.
