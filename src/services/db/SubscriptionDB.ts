import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../LoggerService';
import { RevenuecatEvent, SubscriptionEventType } from '../../types/user';

export type LatestSubscriptionEvent = {
  type: string | null;
  period_type: string | null;
  expiration_at_ms: string | null;
  entitlement_ids: string[] | null;
};

/** How long a lapse waits before archiving, and how its row is marked. */
export type GlacierWait = { direction: string; days: number };

export type DueGlacierWait = {
  id_glacier_migration: number;
  direction: string;
  id_user: number;
  email: string;
  external_id: string;
};

// RevenueCat webhook events that describe an entitlement's state. Any other
// type, including ones RevenueCat adds later, never counts as the latest event.
export const STATE_EVENT_TYPES: readonly SubscriptionEventType[] = [
  SubscriptionEventType.INITIAL_PURCHASE,
  SubscriptionEventType.RENEWAL,
  SubscriptionEventType.NON_RENEWING_PURCHASE,
  SubscriptionEventType.PRODUCT_CHANGE,
  SubscriptionEventType.CANCELLATION,
  SubscriptionEventType.UNCANCELLATION,
  SubscriptionEventType.BILLING_ISSUE,
  SubscriptionEventType.EXPIRATION,
  SubscriptionEventType.SUBSCRIPTION_EXTENDED,
  SubscriptionEventType.SUBSCRIPTION_PAUSED,
  SubscriptionEventType.TEMPORARY_ENTITLEMENT_GRANT,
  SubscriptionEventType.REFUND_REVERSED,
];

export class SubscriptionDB {
  private readonly _logger = logger;
  private db = database;

  async getLatestActiveEvent(
    externalId: string,
    trx?: Knex.Transaction,
  ): Promise<LatestSubscriptionEvent | null> {
    try {
      const db = trx || this.db;
      // `aliases` is JSON null on Web Billing's INVOICE_ISSUANCE events.
      // Expanding it with jsonb_array_elements_text threw on that value, and
      // the alias branch read every row, so one such event failed the lookup
      // for every user. `@>` is false on null (NULL when the key is missing)
      // and can use idx_sub_events_aliases_gin.
      // Only STATE_EVENT_TYPES take part: the others (INVOICE_ISSUANCE,
      // EXPERIMENT_ENROLLMENT, SUBSCRIBER_ALIAS, TEST…) grant nothing, and
      // their null or missing expiry would read as a lifetime grant.
      // TRANSFER never matches: it names no subscriber.
      const result = await db.raw(
        `SELECT type, period_type, expiration_at_ms, json->'entitlement_ids' AS entitlement_ids
         FROM (
           SELECT id_subscription_event, type, period_type, expiration_at_ms, json
             FROM subscription_events WHERE original_app_user_id = ?
           UNION ALL
           SELECT id_subscription_event, type, period_type, expiration_at_ms, json
             FROM subscription_events WHERE (json->>'app_user_id') = ?
           UNION ALL
           SELECT id_subscription_event, type, period_type, expiration_at_ms, json
             FROM subscription_events WHERE json->'aliases' @> jsonb_build_array(?::text)
         ) e
         WHERE type = ANY(?::text[])
         ORDER BY (json->>'event_timestamp_ms')::bigint DESC NULLS LAST,
                  id_subscription_event DESC
         LIMIT 1`,
        [externalId, externalId, externalId, STATE_EVENT_TYPES],
      );
      return result.rows[0] || null;
    } catch (err) {
      this._logger.log({
        origin: 'SubscriptionDB.getLatestActiveEvent',
        message: err.message,
        data: { externalId },
      });
      return null;
    }
  }

  async insertSubscriptionEvent(
    event: RevenuecatEvent,
    trx?: Knex.Transaction,
  ): Promise<number | null> {
    try {
      const db = trx || this.db;
      const [row] = await db('subscription_events')
        .insert({
          id: event.id,
          currency: event.currency,
          entitlement_id: event.entitlement_id,
          environment: event.environment,
          expiration_at_ms: event.expiration_at_ms,
          original_app_user_id: event.original_app_user_id,
          period_type: event.period_type,
          purchased_at_ms: event.purchased_at_ms,
          price: event.price,
          type: event.type,
          takehome_percentage: event.takehome_percentage,
          json: JSON.stringify(event),
        })
        .returning('id_subscription_event');
      return row.id_subscription_event;
    } catch (err) {
      this._logger.log({
        origin: 'SubscriptionDB.insertSubscriptionEvent',
        message: err.message,
        data: { event },
      });
      return null;
    }
  }

  /**
   * The user's open rows: an archive under way or a manual hold (both
   * `to_glacier`), or a wait before archiving. Null when the lookup failed.
   */
  async getOpenGlacierMigrations(
    user_id: number,
    trx?: Knex.Transaction,
  ): Promise<{ id_glacier_migration: number; direction: string }[] | null> {
    try {
      const db = trx || this.db;
      return await db('glacier_migrations')
        .select('id_glacier_migration', 'direction')
        .where({ user_id, rule_cleaned_up: false });
    } catch (err) {
      this._logger.log({
        origin: 'SubscriptionDB.getOpenGlacierMigrations',
        message: err.message,
        data: { user_id },
      }, 'error');
      return null;
    }
  }

  /**
   * Waits that have run their length, with what's needed to archive them. An
   * open `to_glacier` row (a manual hold) keeps its user out.
   * Deleted accounts are included: their files are archived like any other.
   */
  async getDueGlacierWaits(
    waits: GlacierWait[],
    trx?: Knex.Transaction,
  ): Promise<DueGlacierWait[] | null> {
    try {
      const db = trx || this.db;
      return await db('glacier_migrations as g')
        .join('users as u', 'u.id_user', 'g.user_id')
        .select('g.id_glacier_migration', 'g.direction', 'u.id_user', 'u.email', 'u.external_id')
        .where('g.rule_cleaned_up', false)
        .whereNotExists(
          db('glacier_migrations as h')
            .whereRaw('h.user_id = g.user_id')
            .where({ 'h.direction': 'to_glacier', 'h.rule_cleaned_up': false }),
        )
        .andWhere((due) => {
          for (const { direction, days } of waits) {
            due.orWhere((wait) =>
              wait
                .where('g.direction', direction)
                .andWhereRaw("g.created_at <= now() - ? * interval '1 day'", [days]),
            );
          }
        })
        .orderBy('g.created_at');
    } catch (err) {
      this._logger.log({
        origin: 'SubscriptionDB.getDueGlacierWaits',
        message: err.message,
      }, 'error');
      return null;
    }
  }

  /** A new lapse during a wait starts it over, at the new lapse's length. */
  async restartGlacierWait(
    id_glacier_migration: number,
    direction: string,
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    try {
      const db = trx || this.db;
      await db('glacier_migrations')
        .where({ id_glacier_migration })
        .update({ direction, created_at: db.fn.now(), updated_at: db.fn.now() });
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'SubscriptionDB.restartGlacierWait',
        message: err.message,
        data: { id_glacier_migration },
      }, 'error');
      return false;
    }
  }

  async closeGlacierMigration(
    id_glacier_migration: number,
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    try {
      const db = trx || this.db;
      await db('glacier_migrations')
        .where({ id_glacier_migration })
        .update({ rule_cleaned_up: true, updated_at: db.fn.now() });
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'SubscriptionDB.closeGlacierMigration',
        message: err.message,
        data: { id_glacier_migration },
      }, 'error');
      return false;
    }
  }

  async insertGlacierMigration(
    params: {
      user_id: number;
      direction: string;
      lifecycle_rule_id: string;
    },
    trx?: Knex.Transaction,
  ): Promise<boolean> {
    try {
      const db = trx || this.db;
      await db('glacier_migrations').insert({
        user_id: params.user_id,
        direction: params.direction,
        lifecycle_rule_id: params.lifecycle_rule_id,
        rule_cleaned_up: false,
      });
      return true;
    } catch (err) {
      this._logger.log({
        origin: 'SubscriptionDB.insertGlacierMigration',
        message: err.message,
        data: { params },
      }, 'error');
      return false;
    }
  }
}
