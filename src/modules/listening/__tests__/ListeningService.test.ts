import { describe, it, expect, beforeEach } from '@jest/globals';
import { randomUUID } from 'crypto';
import { ListeningService } from '../ListeningService';
import { listeningModule } from '..';
import { UserServices } from '../../../services/UserServices';
import { ListeningSessionBody } from '../validation';
import {
  getTestTransaction,
  mockLoggerService,
  createTestUser,
} from '../../../__tests__/setup';

const now = Math.floor(Date.now() / 1000);

const session = (
  overrides: Partial<ListeningSessionBody> = {},
): ListeningSessionBody => ({
  uuid: randomUUID(),
  itemUuid: randomUUID(),
  title: 'Dune',
  author: 'Frank Herbert',
  itemDuration: 75600,
  startedAt: now - 3600,
  endedAt: now - 1800,
  listenedSeconds: 1800,
  startPosition: 0,
  endPosition: 2700,
  speed: 1.5,
  utcOffsetMinutes: -300,
  timezone: 'America/Guayaquil',
  platform: 'ios',
  appVersion: '5.22.0',
  ...overrides,
});

describe('ListeningService', () => {
  let service: ListeningService;

  const rows = (user_id: number) =>
    getTestTransaction()('listening_sessions')
      .where({ user_id })
      .orderBy('started_at');

  beforeEach(() => {
    service = new ListeningService();
    (service as any)._logger = mockLoggerService;
    (service as any)._listeningDB.db = getTestTransaction();
    (service as any)._listeningDB._logger = mockLoggerService;
    mockLoggerService.log.mockClear();
  });

  describe('saveSessions', () => {
    it('stores every field of a session', async () => {
      const user = await createTestUser(getTestTransaction());
      const s = session({ startedAt: now - 3600.25 });

      const result = await service.saveSessions(user.id_user, [s]);

      expect(result).toEqual({ collecting: true, accepted: 1 });
      const [row] = await rows(user.id_user);
      expect(row).toMatchObject({
        uuid: s.uuid,
        item_uuid: s.itemUuid,
        title: 'Dune',
        author: 'Frank Herbert',
        item_duration: 75600,
        listened_seconds: 1800,
        start_position: 0,
        end_position: 2700,
        speed: 1.5,
        utc_offset_minutes: -300,
        timezone: 'America/Guayaquil',
        platform: 'ios',
        app_version: '5.22.0',
      });
      expect(row.started_at.getTime()).toBe((now - 3600.25) * 1000);
      expect(row.ended_at.getTime()).toBe((now - 1800) * 1000);
    });

    it('accepts an empty batch', async () => {
      const user = await createTestUser(getTestTransaction());
      expect(await service.saveSessions(user.id_user, [])).toEqual({
        collecting: true,
        accepted: 0,
      });
    });

    it('updates a session sent again after it grew', async () => {
      const user = await createTestUser(getTestTransaction());
      const first = session({ endedAt: now - 3000, listenedSeconds: 600 });
      await service.saveSessions(user.id_user, [first]);

      const grown = {
        ...first,
        endedAt: now - 1800,
        listenedSeconds: 1800,
        endPosition: 4000,
        title: 'Dune (fixed)',
      };
      expect(await service.saveSessions(user.id_user, [grown])).toEqual({
        collecting: true,
        accepted: 1,
      });

      const stored = await rows(user.id_user);
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({
        listened_seconds: 1800,
        end_position: 4000,
        title: 'Dune (fixed)',
      });
      expect(stored[0].ended_at.getTime()).toBe((now - 1800) * 1000);
    });

    it('keeps the stored session when an older copy arrives late', async () => {
      const user = await createTestUser(getTestTransaction());
      const latest = session({ endedAt: now - 1800, listenedSeconds: 1800 });
      await service.saveSessions(user.id_user, [latest]);

      const stale = { ...latest, endedAt: now - 3000, listenedSeconds: 600 };
      expect(await service.saveSessions(user.id_user, [stale])).toEqual({
        collecting: true,
        accepted: 1,
      });

      const stored = await rows(user.id_user);
      expect(stored).toHaveLength(1);
      expect(stored[0].listened_seconds).toBe(1800);
    });

    it('keeps the latest copy when one batch carries a session twice', async () => {
      const user = await createTestUser(getTestTransaction());
      const s = session({ endedAt: now - 1800, listenedSeconds: 1800 });
      const older = {
        ...s,
        uuid: s.uuid.toUpperCase(),
        endedAt: now - 3000,
        listenedSeconds: 600,
      };

      const result = await service.saveSessions(user.id_user, [s, older]);

      expect(result).toEqual({ collecting: true, accepted: 2 });
      const stored = await rows(user.id_user);
      expect(stored).toHaveLength(1);
      expect(stored[0].listened_seconds).toBe(1800);
    });

    it('keeps two users with the same session uuid apart', async () => {
      const a = await createTestUser(getTestTransaction());
      const b = await createTestUser(getTestTransaction(), {
        email: `b-${Date.now()}@example.com`,
      });
      const s = session();

      await service.saveSessions(a.id_user, [s]);
      await service.saveSessions(b.id_user, [
        { ...s, listenedSeconds: 10 },
      ]);

      expect((await rows(a.id_user))[0].listened_seconds).toBe(1800);
      expect((await rows(b.id_user))[0].listened_seconds).toBe(10);
    });

    it("drops an opted-out user's sessions and says so", async () => {
      const user = await createTestUser(getTestTransaction());
      await service.setCollecting(user.id_user, false);

      const result = await service.saveSessions(user.id_user, [session()]);

      expect(result).toEqual({ collecting: false, accepted: 0 });
      expect(await rows(user.id_user)).toHaveLength(0);
    });

    it('collects again after the user turns it back on', async () => {
      const user = await createTestUser(getTestTransaction());
      await service.setCollecting(user.id_user, false);
      await service.setCollecting(user.id_user, true);

      expect(await service.saveSessions(user.id_user, [session()])).toEqual({
        collecting: true,
        accepted: 1,
      });
    });

    it('stores nothing when the setting read fails', async () => {
      const user = await createTestUser(getTestTransaction());
      (service as any)._listeningDB.getCollect = async (): Promise<null> => null;

      expect(await service.saveSessions(user.id_user, [session()])).toBeNull();
      expect(await rows(user.id_user)).toHaveLength(0);
    });

    it('returns null when the write fails', async () => {
      const user = await createTestUser(getTestTransaction());
      (service as any)._listeningDB.upsertSessions = async (): Promise<null> => null;

      expect(await service.saveSessions(user.id_user, [session()])).toBeNull();
    });
  });

  describe('collection preference', () => {
    it('collects by default', async () => {
      const user = await createTestUser(getTestTransaction());
      expect(await service.isCollecting(user.id_user)).toBe(true);
    });

    it('stores the opt-out', async () => {
      const user = await createTestUser(getTestTransaction());
      expect(await service.setCollecting(user.id_user, false)).toBe(true);
      expect(await service.isCollecting(user.id_user)).toBe(false);
    });
  });

  describe('account deletion', () => {
    const userServicesWith = (trx: any, modules: any[]) => {
      const users = new UserServices(undefined, undefined, modules);
      (users as any)._logger = mockLoggerService;
      (users as any)._userDB.db = trx;
      return users;
    };

    it("erases the user's sessions and setting and no one else's", async () => {
      const trx = getTestTransaction();
      const user = await createTestUser(trx);
      const other = await createTestUser(trx, {
        email: `other-${Date.now()}@example.com`,
      });
      await service.saveSessions(user.id_user, [session(), session()]);
      await service.setCollecting(user.id_user, true);
      await service.saveSessions(other.id_user, [session()]);

      const users = userServicesWith(trx, [listeningModule]);

      expect(await users.deleteAccount(user.id_user, undefined, trx)).toBe(
        true,
      );
      expect(await rows(user.id_user)).toHaveLength(0);
      expect(
        await trx('listening_settings').where({ user_id: user.id_user }),
      ).toHaveLength(0);
      expect(await rows(other.id_user)).toHaveLength(1);
    });

    it('fails the deletion when the data cannot be erased', async () => {
      const trx = getTestTransaction();
      const user = await createTestUser(trx);
      const failing = {
        ...listeningModule,
        deleteUserData: async (): Promise<boolean> => false,
      };

      const users = userServicesWith(trx, [failing]);

      expect(await users.deleteAccount(user.id_user, undefined, trx)).toBe(
        false,
      );
    });
  });
});
