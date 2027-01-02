import { S3Service } from './S3Service';
import { logger } from './LoggerService';
import { SubscriptionDB, GlacierWait } from './db/SubscriptionDB';
import { StoragePrefixService } from './StoragePrefixService';
import { RevenueCatV2Client } from './RevenueCatV2Client';
import {
  RevenuecatEvent,
  SubscriptionTierEnum,
  SubscriptionUser,
} from '../types/user';

// Lapses that often end with the person back on Pro. Nothing un-archives a
// library, so these wait before it's archived; any other `expiration_reason`
// archives right away.
const ARCHIVE_WAITS: Record<string, GlacierWait> = {
  // Apple retries a failed payment for up to 60 days.
  BILLING_ERROR: { direction: 'billing_wait', days: 60 },
  // Google Play lets people pause for up to 3 months, then renews by itself.
  SUBSCRIPTION_PAUSED: { direction: 'pause_wait', days: 100 },
};

export class GlacierMigrationService {
  private readonly _logger = logger;

  constructor(
    private _s3: S3Service = new S3Service(),
    private _subscriptionDB: SubscriptionDB = new SubscriptionDB(),
    private _prefix: StoragePrefixService = new StoragePrefixService(),
    private _revenueCat: RevenueCatV2Client = new RevenueCatV2Client(),
  ) {}

  /**
   * Handles one EXPIRATION webhook, then archives the waits that have run out.
   * The webhooks are the only trigger for those: several arrive every day, and
   * a library archived a day late costs nothing. `user` is null when the event
   * matches no account.
   */
  async handleExpirationEvent(
    user: SubscriptionUser | null,
    event: RevenuecatEvent,
  ): Promise<void> {
    if (user?.id_user && user.external_id) {
      await this.handleLapse(user, event);
    }
    await this.archiveDueWaits();
  }

  private async handleLapse(
    user: SubscriptionUser,
    event: RevenuecatEvent,
  ): Promise<void> {
    try {
      const open = await this._subscriptionDB.getOpenGlacierMigrations(user.id_user);
      if (!open || open.some((row) => row.direction === 'to_glacier')) return;

      const [waiting] = open;
      // Another tier ending says nothing about the Pro lapse being waited on.
      if (waiting && !event.entitlement_ids?.includes(SubscriptionTierEnum.PRO)) {
        return;
      }

      const wait = ARCHIVE_WAITS[event.expiration_reason];
      if (!wait) {
        if (await this.isPro(user.external_id)) return;
        if ((await this.archive(user)) && waiting) {
          await this._subscriptionDB.closeGlacierMigration(waiting.id_glacier_migration);
        }
        return;
      }

      // No need to ask RevenueCat yet: a wait moves no files, and it is asked
      // before archiving.
      if (waiting) {
        await this._subscriptionDB.restartGlacierWait(
          waiting.id_glacier_migration,
          wait.direction,
        );
        return;
      }
      await this._subscriptionDB.insertGlacierMigration({
        user_id: user.id_user,
        direction: wait.direction,
        // Never a rule in the bucket, so glacier-cleanup leaves the row alone.
        lifecycle_rule_id: `archive-wait-${user.id_user}`,
      });
    } catch (err) {
      this._logger.log(
        {
          origin: 'GlacierMigrationService.handleLapse',
          message: err.message,
          data: { userId: user.id_user },
        },
        'error',
      );
    }
  }

  private async archiveDueWaits(): Promise<void> {
    const due = await this._subscriptionDB.getDueGlacierWaits(
      Object.values(ARCHIVE_WAITS),
    );
    for (const wait of due ?? []) {
      try {
        const isPro = await this.isPro(wait.external_id);
        // A wait left open here is tried again on the next webhook.
        if (!isPro && !(await this.archive(wait))) continue;
        await this._subscriptionDB.closeGlacierMigration(wait.id_glacier_migration);
        this._logger.log(
          {
            origin: 'GlacierMigrationService.archiveDueWaits',
            message: isPro
              ? 'Wait over: back on Pro, library kept'
              : 'Wait over: still lapsed, library archived',
            data: { userId: wait.id_user, wait: wait.direction },
          },
          'warn',
        );
      } catch (err) {
        this._logger.log(
          {
            origin: 'GlacierMigrationService.archiveDueWaits',
            message: err.message,
            data: { userId: wait.id_user },
          },
          'error',
        );
      }
    }
  }

  /** Adds the lifecycle rule that archives the user's files, and its row. */
  private async archive(user: SubscriptionUser): Promise<boolean> {
    const ruleId = `glacier-migrate-${user.id_user}`;
    // Resolve the user's actual storage prefix (external_id once migrated,
    // otherwise the legacy email). Without a trailing slash it matches both
    // {prefix}/ and {prefix}_thumbnail/.
    const storagePrefix = await this._prefix.getPrefix(user);
    const success = await this._s3.addLifecycleRule(
      ruleId,
      storagePrefix,
      'DEEP_ARCHIVE',
    );
    if (!success) {
      this._logger.log(
        {
          origin: 'GlacierMigrationService.archive',
          message: 'Failed to create lifecycle rule',
          data: { userId: user.id_user, ruleId },
        },
        'error',
      );
      return false;
    }

    return this._subscriptionDB.insertGlacierMigration({
      user_id: user.id_user,
      direction: 'to_glacier',
      lifecycle_rule_id: ruleId,
    });
  }

  /** Throws when RevenueCat can't answer: never archive on a guess. */
  private async isPro(externalId: string): Promise<boolean> {
    const { entitlementIds } = await this._revenueCat.fetchActiveStatus(externalId);
    return !!entitlementIds?.includes(SubscriptionTierEnum.PRO);
  }
}
