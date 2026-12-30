/**
 * ListeningDB
 *
 * Owns every query against the module's tables, `listening_sessions` and
 * `listening_settings`. Methods return `null` after logging on error
 * (codebase convention).
 */
import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../../services/LoggerService';

export type ListeningSessionInsert = {
  uuid: string;
  item_uuid: string;
  title: string | null;
  author: string | null;
  item_duration: number | null;
  started_at: Date;
  ended_at: Date;
  listened_seconds: number;
  start_position: number | null;
  end_position: number | null;
  speed: number | null;
  utc_offset_minutes: number;
  timezone: string | null;
  platform: string;
  app_version: string | null;
};

// What a re-sent session may change: an open session grows (end, listened
// time, position) and the item's metadata may have been fixed meanwhile.
// started_at, item_uuid and the offset name the session and stay as first sent.
const MERGE_COLUMNS = [
  'title',
  'author',
  'item_duration',
  'ended_at',
  'listened_seconds',
  'end_position',
  'speed',
  'app_version',
  'updated_at',
];

export class ListeningDB {
  private readonly _logger = logger;
  private db = database;

  /**
   * Inserts the sessions, or updates the ones already stored (same user and
   * uuid) when the new copy ended at or after the stored one, so a late
   * retry of an older copy can't shrink a session. Returns how many rows were
   * written; a stale copy counts as accepted but not written.
   */
  async upsertSessions(
    user_id: number,
    sessions: ListeningSessionInsert[],
    trx?: Knex.Transaction,
  ): Promise<number | null> {
    try {
      if (sessions.length === 0) return 0;
      const db = trx || this.db;
      const rows = sessions.map((s) => ({
        ...s,
        user_id,
        updated_at: db.fn.now(),
      }));
      const written = await db('listening_sessions')
        .insert(rows)
        .onConflict(['user_id', 'uuid'])
        .merge(MERGE_COLUMNS)
        .where(
          'listening_sessions.ended_at',
          '<=',
          db.raw('excluded.ended_at'),
        )
        .returning('id');
      return written.length;
    } catch (err) {
      this._logger.log({
        origin: 'ListeningDB.upsertSessions',
        message: err.message,
        data: { user_id, count: sessions.length },
      });
      return null;
    }
  }

  /** The user's choice; undefined when they never made one. */
  async getCollect(
    user_id: number,
    trx?: Knex.Transaction,
  ): Promise<boolean | undefined | null> {
    try {
      const db = trx || this.db;
      const row = await db('listening_settings')
        .select('collect')
        .where({ user_id })
        .first();
      return row?.collect;
    } catch (err) {
      this._logger.log({
        origin: 'ListeningDB.getCollect',
        message: err.message,
        data: { user_id },
      });
      return null;
    }
  }

  async setCollect(
    user_id: number,
    collect: boolean,
    trx?: Knex.Transaction,
  ): Promise<boolean | null> {
    try {
      const db = trx || this.db;
      await db('listening_settings')
        .insert({ user_id, collect, updated_at: db.fn.now() })
        .onConflict('user_id')
        .merge(['collect', 'updated_at']);
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'ListeningDB.setCollect',
        message: err.message,
        data: { user_id, collect },
      });
      return null;
    }
  }

  /** Sessions and settings, for account deletion. */
  async deleteAllForUser(
    user_id: number,
    trx?: Knex.Transaction,
  ): Promise<boolean | null> {
    try {
      const db = trx || this.db;
      await db('listening_sessions').where({ user_id }).delete();
      await db('listening_settings').where({ user_id }).delete();
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'ListeningDB.deleteAllForUser',
        message: err.message,
        data: { user_id },
      });
      return null;
    }
  }
}
