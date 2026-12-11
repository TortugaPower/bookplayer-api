/**
 * IntegrationDB
 *
 * Owns every query against the `integrations` table. Each method scopes by
 * `user_id`, accepts an optional transaction, and returns `null` after
 * logging on error. `encrypted_headers` is opaque here: IntegrationService
 * encrypts and decrypts it. Logs never carry a row's url, username or headers.
 */
import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../LoggerService';

export type IntegrationRow = {
  host_id: string;
  provider_name: string;
  url: string;
  port: number | null;
  username: string | null;
  encrypted_headers: string | null;
  updated_at: Date;
};

export type IntegrationUpsert = {
  host_id: string;
  provider_name: string;
  url: string;
  port: number | null;
  username: string | null;
  encrypted_headers: string | null;
};

const COLUMNS = [
  'host_id',
  'provider_name',
  'url',
  'port',
  'username',
  'encrypted_headers',
  'updated_at',
];

export class IntegrationDB {
  private readonly _logger = logger;
  private db = database;

  async getAllByUserId(
    user_id: number,
    trx?: Knex.Transaction,
  ): Promise<IntegrationRow[] | null> {
    try {
      const db = trx || this.db;
      return await db('integrations')
        .select(COLUMNS)
        .where({ user_id, active: true })
        .orderBy('id');
    } catch (err) {
      this._logger.log({
        origin: 'IntegrationDB.getAllByUserId',
        message: err.message,
        data: { user_id },
      });
      return null;
    }
  }

  async upsert(
    user_id: number,
    integration: IntegrationUpsert,
    trx?: Knex.Transaction,
  ): Promise<IntegrationRow | null> {
    try {
      const db = trx || this.db;
      const [row] = await db('integrations')
        .insert({
          user_id,
          ...integration,
          active: true,
          updated_at: db.fn.now(),
        })
        .onConflict(['user_id', 'host_id'])
        .merge([
          'provider_name',
          'url',
          'port',
          'username',
          'encrypted_headers',
          'active',
          'updated_at',
        ])
        .returning(COLUMNS);
      return row;
    } catch (err) {
      this._logger.log({
        origin: 'IntegrationDB.upsert',
        message: err.message,
        data: { user_id, host_id: integration.host_id },
      });
      return null;
    }
  }

  async softDelete(
    user_id: number,
    host_id: string,
    trx?: Knex.Transaction,
  ): Promise<boolean | null> {
    try {
      const db = trx || this.db;
      await db('integrations')
        .where({ user_id, host_id, active: true })
        .update({ active: false, updated_at: db.fn.now() });
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'IntegrationDB.softDelete',
        message: err.message,
        data: { user_id, host_id },
      });
      return null;
    }
  }

  async softDeleteAllForUser(
    user_id: number,
    trx?: Knex.Transaction,
  ): Promise<boolean | null> {
    try {
      const db = trx || this.db;
      await db('integrations')
        .where({ user_id, active: true })
        .update({ active: false, updated_at: db.fn.now() });
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'IntegrationDB.softDeleteAllForUser',
        message: err.message,
        data: { user_id },
      });
      return null;
    }
  }
}
