/**
 * IntegrationDB
 *
 * Owns every query against the `integrations` table. Each method scopes by
 * `user_id`, accepts an optional transaction, and returns `null` after
 * logging on error. Logs never carry a row's url, username or headers.
 */
import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../LoggerService';

export type IntegrationRow = {
  uuid: string;
  host_id: string;
  provider_name: string;
  url: string;
  port: number | null;
  username: string | null;
  headers: Record<string, string>;
  updated_at: Date;
};

export type IntegrationUpsert = {
  // Omitted: the column default generates one.
  uuid?: string;
  host_id: string;
  provider_name: string;
  url: string;
  port: number | null;
  username: string | null;
  headers: Record<string, string>;
};

const COLUMNS = [
  'uuid',
  'host_id',
  'provider_name',
  'url',
  'port',
  'username',
  'headers',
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

  // Any row, active or removed, so a re-added server keeps its uuid.
  // `undefined` when there is none, `null` on error.
  async getByHostId(
    user_id: number,
    host_id: string,
    trx?: Knex.Transaction,
  ): Promise<IntegrationRow | undefined | null> {
    try {
      const db = trx || this.db;
      return await db('integrations')
        .select(COLUMNS)
        .where({ user_id, host_id })
        .first();
    } catch (err) {
      this._logger.log({
        origin: 'IntegrationDB.getByHostId',
        message: err.message,
        data: { user_id, host_id },
      });
      return null;
    }
  }

  // Any row, active or removed: the (user_id, uuid) unique covers both.
  // `undefined` when there is none, `null` on error.
  async getByUuid(
    user_id: number,
    uuid: string,
    trx?: Knex.Transaction,
  ): Promise<IntegrationRow | undefined | null> {
    try {
      const db = trx || this.db;
      return await db('integrations')
        .select(COLUMNS)
        .where({ user_id, uuid })
        .first();
    } catch (err) {
      this._logger.log({
        origin: 'IntegrationDB.getByUuid',
        message: err.message,
        data: { user_id, uuid },
      });
      return null;
    }
  }

  // The uuid is only written on insert: on conflict it isn't merged, so a
  // server keeps the uuid it was first saved with.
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
          headers: JSON.stringify(integration.headers),
          active: true,
          updated_at: db.fn.now(),
        })
        .onConflict(['user_id', 'host_id'])
        .merge([
          'provider_name',
          'url',
          'port',
          'username',
          'headers',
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
