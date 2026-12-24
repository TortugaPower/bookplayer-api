import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { randomUUID } from 'crypto';
import { GlacierMigrationService } from '../../services/GlacierMigrationService';
import { RevenuecatEvent, SubscriptionUser } from '../../types/user';
import { getTestTransaction, mockLoggerService, createTestUser } from '../setup';

/**
 * What happens to a library when Pro ends: most lapses archive it at once, a
 * failed payment waits 60 days and a Google Play pause 100. The database is
 * real; S3, RevenueCat and the cache are faked.
 */
describe('GlacierMigrationService.handleExpirationEvent', () => {
  let service: GlacierMigrationService;
  let addLifecycleRule: jest.Mock<(...args: unknown[]) => Promise<boolean>>;
  // external_ids RevenueCat answers with an active Pro, and ones it can't answer for.
  let pro: Set<string>;
  let unreachable: Set<string>;

  beforeEach(() => {
    service = new GlacierMigrationService();
    const trx = getTestTransaction();
    (service as any)._logger = mockLoggerService;
    (service as any)._subscriptionDB.db = trx;
    (service as any)._subscriptionDB._logger = mockLoggerService;
    (service as any)._prefix._logger = mockLoggerService;
    (service as any)._prefix._userDB.db = trx;
    (service as any)._prefix._cache = {
      getObject: jest.fn(async () => null),
      setObject: jest.fn(async () => true),
    };
    addLifecycleRule = jest.fn(async () => true);
    (service as any)._s3 = { addLifecycleRule };
    pro = new Set();
    unreachable = new Set();
    (service as any)._revenueCat = {
      fetchActiveStatus: jest.fn(async (externalId: string) => {
        if (unreachable.has(externalId)) throw new Error('RevenueCat timed out');
        return { entitlementIds: pro.has(externalId) ? ['plus', 'pro'] : ['plus'] };
      }),
    };
    mockLoggerService.log.mockClear();
  });

  async function account(): Promise<SubscriptionUser> {
    const trx = getTestTransaction();
    const user = await createTestUser(trx, { email: `${randomUUID()}@test.com` });
    await trx('users')
      .where({ id_user: user.id_user })
      .update({ storage_uses_external_id: true });
    return user;
  }

  const lapse = (
    user: SubscriptionUser | null,
    expiration_reason: string,
    entitlement_ids = ['pro'],
  ) =>
    service.handleExpirationEvent(user, {
      type: 'EXPIRATION',
      expiration_reason,
      entitlement_ids,
    } as RevenuecatEvent);

  // An EXPIRATION that matches no account: only the due waits are looked at.
  const anotherWebhook = () => lapse(null, 'UNSUBSCRIBE');

  const rows = (user: SubscriptionUser) =>
    getTestTransaction()('glacier_migrations')
      .select('direction', 'lifecycle_rule_id', 'rule_cleaned_up')
      .select(getTestTransaction().raw('extract(day from now() - created_at)::int as age'))
      .where({ user_id: user.id_user })
      .orderBy('id_glacier_migration');

  const age = (user: SubscriptionUser, days: number) =>
    getTestTransaction()('glacier_migrations')
      .where({ user_id: user.id_user })
      .update({ created_at: getTestTransaction().raw("now() - ? * interval '1 day'", [days]) });

  const archived = (user: SubscriptionUser) => ({
    direction: 'to_glacier',
    lifecycle_rule_id: `glacier-migrate-${user.id_user}`,
    rule_cleaned_up: false,
    age: 0,
  });
  const waiting = (user: SubscriptionUser, direction: string, waited = 0) => ({
    direction,
    lifecycle_rule_id: `archive-wait-${user.id_user}`,
    rule_cleaned_up: false,
    age: waited,
  });

  describe('when Pro ends', () => {
    it.each(['UNSUBSCRIBE', 'CUSTOMER_SUPPORT', 'UNKNOWN'])(
      'archives right away on %s',
      async (reason) => {
        const user = await account();

        await lapse(user, reason);

        expect(addLifecycleRule).toHaveBeenCalledTimes(1);
        expect(addLifecycleRule).toHaveBeenCalledWith(
          `glacier-migrate-${user.id_user}`,
          user.external_id,
          'DEEP_ARCHIVE',
        );
        expect(await rows(user)).toEqual([archived(user)]);
      },
    );

    it.each([
      ['BILLING_ERROR', 'billing_wait'],
      ['SUBSCRIPTION_PAUSED', 'pause_wait'],
    ])('waits on %s', async (reason, direction) => {
      const user = await account();

      await lapse(user, reason);

      expect(addLifecycleRule).not.toHaveBeenCalled();
      expect(await rows(user)).toEqual([waiting(user, direction)]);
    });

    it('does nothing while RevenueCat still shows Pro', async () => {
      const user = await account();
      pro.add(user.external_id);

      await lapse(user, 'UNSUBSCRIBE');

      expect(addLifecycleRule).not.toHaveBeenCalled();
      expect(await rows(user)).toEqual([]);
    });

    it('archives nothing when RevenueCat cannot answer', async () => {
      const user = await account();
      unreachable.add(user.external_id);

      await lapse(user, 'UNSUBSCRIBE');

      expect(addLifecycleRule).not.toHaveBeenCalled();
      expect(await rows(user)).toEqual([]);
    });

    it('still opens and restarts a wait when RevenueCat cannot answer', async () => {
      const user = await account();
      unreachable.add(user.external_id);

      await lapse(user, 'BILLING_ERROR');
      await age(user, 40);
      await lapse(user, 'BILLING_ERROR');

      expect(await rows(user)).toEqual([waiting(user, 'billing_wait')]);
    });

    it('does nothing while an archive is already under way', async () => {
      const user = await account();
      await lapse(user, 'UNSUBSCRIBE');

      await lapse(user, 'BILLING_ERROR');

      expect(addLifecycleRule).toHaveBeenCalledTimes(1);
      expect(await rows(user)).toEqual([archived(user)]);
    });
  });

  describe('when another lapse arrives during a wait', () => {
    it('starts the wait over on another failed payment', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 59);

      await lapse(user, 'BILLING_ERROR');

      expect(await rows(user)).toEqual([waiting(user, 'billing_wait')]);
    });

    it('takes the length of the new lapse', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 30);

      await lapse(user, 'SUBSCRIPTION_PAUSED');

      expect(await rows(user)).toEqual([waiting(user, 'pause_wait')]);
    });

    it('archives now when the person came back and then unsubscribed', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 30);

      await lapse(user, 'UNSUBSCRIBE');

      expect(addLifecycleRule).toHaveBeenCalledTimes(1);
      expect(await rows(user)).toEqual([
        { ...waiting(user, 'billing_wait', 30), rule_cleaned_up: true },
        archived(user),
      ]);
    });

    it('keeps waiting when only another tier ended', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 30);

      await lapse(user, 'UNSUBSCRIBE', ['lite']);

      expect(addLifecycleRule).not.toHaveBeenCalled();
      expect(await rows(user)).toEqual([waiting(user, 'billing_wait', 30)]);
    });
  });

  describe('when a wait runs out', () => {
    it.each([
      ['BILLING_ERROR', 'billing_wait', 59, 60],
      ['SUBSCRIPTION_PAUSED', 'pause_wait', 99, 100],
    ])('archives a %s still lapsed, and not a day early', async (reason, direction, before, due) => {
      const user = await account();
      await lapse(user, reason);

      await age(user, before);
      await anotherWebhook();
      expect(addLifecycleRule).not.toHaveBeenCalled();

      await age(user, due);
      await anotherWebhook();
      expect(addLifecycleRule).toHaveBeenCalledWith(
        `glacier-migrate-${user.id_user}`,
        user.external_id,
        'DEEP_ARCHIVE',
      );
      expect(await rows(user)).toEqual([
        { ...waiting(user, direction, due), rule_cleaned_up: true },
        archived(user),
      ]);
    });

    it('keeps the library of someone back on Pro', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 60);
      pro.add(user.external_id);

      await anotherWebhook();

      expect(addLifecycleRule).not.toHaveBeenCalled();
      expect(await rows(user)).toEqual([
        { ...waiting(user, 'billing_wait', 60), rule_cleaned_up: true },
      ]);
    });

    it('tries again on the next webhook when RevenueCat cannot answer, without holding up the rest', async () => {
      const [stuck, other] = [await account(), await account()];
      await lapse(stuck, 'BILLING_ERROR');
      await lapse(other, 'BILLING_ERROR');
      await age(stuck, 61);
      await age(other, 60);
      unreachable.add(stuck.external_id);

      await anotherWebhook();
      expect(await rows(stuck)).toEqual([waiting(stuck, 'billing_wait', 61)]);
      expect(await rows(other)).toContainEqual(archived(other));

      unreachable.clear();
      await anotherWebhook();
      expect(await rows(stuck)).toContainEqual(archived(stuck));
      expect(addLifecycleRule).toHaveBeenCalledTimes(2);
    });

    it('tries again on the next webhook when S3 refuses the rule', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 60);
      addLifecycleRule.mockResolvedValueOnce(false);

      await anotherWebhook();
      expect(await rows(user)).toEqual([waiting(user, 'billing_wait', 60)]);

      await anotherWebhook();
      expect(await rows(user)).toContainEqual(archived(user));
    });

    it('archives an account deleted during the wait under its own prefix', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 60);
      await getTestTransaction()('users')
        .where({ id_user: user.id_user })
        .update({ active: false });

      await anotherWebhook();

      expect(addLifecycleRule).toHaveBeenCalledWith(
        `glacier-migrate-${user.id_user}`,
        user.external_id,
        'DEEP_ARCHIVE',
      );
    });

    it('leaves an account with a manual hold alone', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 60);
      await getTestTransaction()('glacier_migrations').insert({
        user_id: user.id_user,
        direction: 'to_glacier',
        lifecycle_rule_id: 'manual-hold-refund',
      });

      await anotherWebhook();

      expect(addLifecycleRule).not.toHaveBeenCalled();
      expect(await rows(user)).toContainEqual(waiting(user, 'billing_wait', 60));
    });

    it('starts over, rather than archiving, for the lapse that brought the webhook', async () => {
      const user = await account();
      await lapse(user, 'BILLING_ERROR');
      await age(user, 60);

      await lapse(user, 'BILLING_ERROR');

      expect(addLifecycleRule).not.toHaveBeenCalled();
      expect(await rows(user)).toEqual([waiting(user, 'billing_wait')]);
    });
  });
});
