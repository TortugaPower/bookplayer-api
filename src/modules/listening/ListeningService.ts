/**
 * ListeningService
 *
 * Stores the play sessions the apps upload, for every signed-in user, unless
 * the user turned collection off (opt-out: no `listening_settings` row means
 * collecting).
 */
import { Knex } from 'knex';
import { logger } from '../../services/LoggerService';
import { ListeningDB, ListeningSessionInsert } from './ListeningDB';
import { ListeningSessionBody } from './validation';

export type SaveSessionsResult = {
  collecting: boolean;
  // Sessions the request carried that are now stored as sent (written, or
  // already stored with an equal or later end). Zero when not collecting.
  accepted: number;
};

export class ListeningService {
  private readonly _logger = logger;

  constructor(private _listeningDB: ListeningDB = new ListeningDB()) {}

  /** Null when the setting can't be read. */
  async isCollecting(user_id: number): Promise<boolean | null> {
    const collect = await this._listeningDB.getCollect(user_id);
    if (collect === null) return null;
    return collect !== false;
  }

  async setCollecting(
    user_id: number,
    collect: boolean,
  ): Promise<boolean | null> {
    return this._listeningDB.setCollect(user_id, collect);
  }

  /**
   * Null on a failed read or write: the app keeps the batch and retries. An
   * opted-out user's sessions are dropped, and the answer says so, so the app
   * clears its queue and stops sending.
   */
  async saveSessions(
    user_id: number,
    sessions: ListeningSessionBody[],
  ): Promise<SaveSessionsResult | null> {
    try {
      const collecting = await this.isCollecting(user_id);
      if (collecting === null) return null;
      if (!collecting) return { collecting: false, accepted: 0 };

      const rows = this.latestPerUuid(sessions).map(toRow);
      const written = await this._listeningDB.upsertSessions(user_id, rows);
      if (written === null) return null;
      return { collecting: true, accepted: sessions.length };
    } catch (err) {
      this._logger.log({
        origin: 'ListeningService.saveSessions',
        message: err.message,
        data: { user_id, count: sessions.length },
      });
      return null;
    }
  }

  async deleteUserData(user_id: number, trx: Knex.Transaction): Promise<boolean> {
    return (await this._listeningDB.deleteAllForUser(user_id, trx)) === true;
  }

  // One statement can't upsert the same row twice, so a batch that carries a
  // session more than once (re-queued while open) keeps its latest copy.
  private latestPerUuid(
    sessions: ListeningSessionBody[],
  ): ListeningSessionBody[] {
    const byUuid = new Map<string, ListeningSessionBody>();
    for (const s of sessions) {
      const key = s.uuid.toLowerCase();
      const kept = byUuid.get(key);
      if (!kept || s.endedAt >= kept.endedAt) byUuid.set(key, s);
    }
    return [...byUuid.values()];
  }
}

function toRow(s: ListeningSessionBody): ListeningSessionInsert {
  return {
    uuid: s.uuid,
    item_uuid: s.itemUuid,
    title: s.title,
    author: s.author,
    item_duration: s.itemDuration,
    started_at: new Date(s.startedAt * 1000),
    ended_at: new Date(s.endedAt * 1000),
    listened_seconds: s.listenedSeconds,
    start_position: s.startPosition,
    end_position: s.endPosition,
    speed: s.speed,
    utc_offset_minutes: s.utcOffsetMinutes,
    timezone: s.timezone,
    platform: s.platform,
    app_version: s.appVersion,
  };
}
