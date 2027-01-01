import type { Knex } from 'knex';

// Deleting an account (docs/account-deletion.md):
// - `deleted_at`: when it was deleted. It ends the account's tokens, and 7 days
//   later its data is erased, all but this row. An account that was merged into
//   another is inactive too, but has no date.
// - `deleted_email_sha256`: which S3 folder was theirs, for an account whose
//   folder is named by its email. The email itself is erased.
export async function up(knex: Knex): Promise<void> {
  // Both are nullable with no default, so nothing is rewritten, but the ALTER
  // takes a brief exclusive lock on `users`. Behind an open transaction it would
  // wait, with every later query on the table queued behind it: give up after a
  // few seconds instead. The migration is safe to run again.
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw(`
    ALTER TABLE users
      ADD COLUMN deleted_at timestamptz NULL,
      ADD COLUMN deleted_email_sha256 varchar(64) NULL
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`SET LOCAL lock_timeout = '5s'`);
  await knex.raw(`
    ALTER TABLE users
      DROP COLUMN deleted_at,
      DROP COLUMN deleted_email_sha256
  `);
}
