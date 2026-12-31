import { Knex } from 'knex';

// Who downloads through CloudFront instead of straight from S3 (ConfigService):
//   ''       nobody, the value this seeds
//   '1,2'    only the accounts with these user ids
//   'all'    everyone
//
// ALTER TYPE ... ADD VALUE can't share a transaction with a statement that uses
// the new value, so each statement here commits on its own.
export const config = { transaction: false };

export async function up(knex: Knex): Promise<void> {
  await knex.raw(
    `ALTER TYPE param_config_type ADD VALUE IF NOT EXISTS 'cloudfront_downloads'`,
  );
  await knex.raw(`
    INSERT INTO configs (config, value, value_type)
    SELECT 'cloudfront_downloads', '', 'string'
    WHERE NOT EXISTS (
      SELECT 1 FROM configs WHERE config = 'cloudfront_downloads'
    )
  `);
}

export async function down(knex: Knex): Promise<void> {
  // Postgres can't drop an enum value, and `up` tolerates it being there.
  await knex.raw(`DELETE FROM configs WHERE config = 'cloudfront_downloads'`);
}
