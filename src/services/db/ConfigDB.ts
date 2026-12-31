import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../LoggerService';

/** Reads the `configs` table: global settings, one active row per key. */
export class ConfigDB {
  private readonly _logger = logger;
  private db = database;

  /** `null` when the key has no active row or the read failed. */
  async getValue(
    config: string,
    trx?: Knex.Transaction,
  ): Promise<string | null> {
    try {
      const db = trx || this.db;
      const row = await db('configs')
        .select('value')
        .where({ config, active: true })
        .first();
      return row?.value ?? null;
    } catch (err) {
      this._logger.log(
        {
          origin: 'ConfigDB.getValue',
          message: err.message,
          data: { config },
        },
        'error',
      );
      return null;
    }
  }
}
