import { describe, it, expect, beforeEach } from '@jest/globals';
import { IntegrationService } from '../../services/IntegrationService';
import { UserServices } from '../../services/UserServices';
import { ApiError, ApiErrorCode } from '../../types/apiError';
import {
  getTestTransaction,
  mockLoggerService,
  createTestUser,
} from '../setup';

const U1 = '11111111-1111-4111-8111-111111111111';
const U2 = '22222222-2222-4222-8222-222222222222';

const abs = {
  uuid: null as string | null,
  hostId: 'host-abs',
  providerName: 'audiobookshelf',
  url: 'https://abs.example.com',
  port: 13378,
  username: 'reader',
  headers: { 'CF-Access-Client-Id': '' },
};

describe('IntegrationService', () => {
  let service: IntegrationService;

  beforeEach(() => {
    service = new IntegrationService();
    (service as any)._logger = mockLoggerService;
    (service as any)._integrationDB.db = getTestTransaction();
    (service as any)._integrationDB._logger = mockLoggerService;
    mockLoggerService.log.mockClear();
  });

  it('returns an empty list for a user with no servers', async () => {
    const user = await createTestUser(getTestTransaction());
    expect(await service.getIntegrations(user.id_user)).toEqual([]);
  });

  it('saves a server and lists it back', async () => {
    const user = await createTestUser(getTestTransaction());

    const saved = await service.saveIntegration(user.id_user, abs);
    expect(saved).toMatchObject({ ...abs, uuid: expect.any(String) });
    expect(saved!.updatedAt).toBeInstanceOf(Date);

    const list = await service.getIntegrations(user.id_user);
    expect(list).toHaveLength(1);
    expect(list![0]).toMatchObject({ ...abs, uuid: expect.any(String) });
  });

  describe('uuid', () => {
    it('generates one when the app sends none, and keeps it when saved again or re-added', async () => {
      const user = await createTestUser(getTestTransaction());

      const first = await service.saveIntegration(user.id_user, abs);
      const other = await service.saveIntegration(user.id_user, { ...abs, hostId: 'host-other' });
      expect(first!.uuid).toMatch(/^[0-9a-f-]{36}$/);
      expect(other!.uuid).not.toBe(first!.uuid);

      const resaved = await service.saveIntegration(user.id_user, { ...abs, url: 'https://abs2.example.com' });
      expect(resaved!.uuid).toBe(first!.uuid);

      await service.deleteIntegration(user.id_user, abs.hostId);
      const readded = await service.saveIntegration(user.id_user, abs);
      expect(readded!.uuid).toBe(first!.uuid);
    });

    it('stores the uuid the app sends on the first save', async () => {
      const user = await createTestUser(getTestTransaction());

      const saved = await service.saveIntegration(user.id_user, { ...abs, uuid: U1 });

      expect(saved!.uuid).toBe(U1);
      expect((await service.getIntegrations(user.id_user))![0].uuid).toBe(U1);
    });

    it('keeps the stored uuid when another device sends its own, and returns it', async () => {
      const user = await createTestUser(getTestTransaction());
      await service.saveIntegration(user.id_user, { ...abs, uuid: U1 });

      const second = await service.saveIntegration(user.id_user, { ...abs, uuid: U2 });

      expect(second!.uuid).toBe(U1);
    });

    it('keeps the stored uuid when a removed server is re-added with a new one', async () => {
      const user = await createTestUser(getTestTransaction());
      await service.saveIntegration(user.id_user, { ...abs, uuid: U1 });
      await service.deleteIntegration(user.id_user, abs.hostId);

      const readded = await service.saveIntegration(user.id_user, { ...abs, uuid: U2 });

      expect(readded!.uuid).toBe(U1);
    });

    it('matches a stored uuid whatever its case', async () => {
      const user = await createTestUser(getTestTransaction());
      await service.saveIntegration(user.id_user, { ...abs, uuid: U1.toUpperCase() });

      await expect(
        service.saveIntegration(user.id_user, { ...abs, hostId: 'host-other', uuid: U1 }),
      ).rejects.toMatchObject({ code: ApiErrorCode.UUID_CONFLICT });
    });

    it.each([
      ['active', false],
      ['removed', true],
    ])('answers uuid_conflict when the uuid names another %s server of the user', async (_label, removed) => {
      const user = await createTestUser(getTestTransaction());
      await service.saveIntegration(user.id_user, { ...abs, uuid: U1 });
      if (removed) await service.deleteIntegration(user.id_user, abs.hostId);

      const attempt = service.saveIntegration(user.id_user, { ...abs, hostId: 'host-other', uuid: U1 });

      await expect(attempt).rejects.toBeInstanceOf(ApiError);
      await expect(attempt).rejects.toMatchObject({ code: ApiErrorCode.UUID_CONFLICT, statusCode: 409 });
      expect(await service.getIntegrations(user.id_user)).toHaveLength(removed ? 0 : 1);
    });

    it('lets two users use the same uuid', async () => {
      const trx = getTestTransaction();
      const a = await createTestUser(trx, { email: 'a@example.com' });
      const b = await createTestUser(trx, { email: 'b@example.com' });

      await service.saveIntegration(a.id_user, { ...abs, uuid: U1 });
      const saved = await service.saveIntegration(b.id_user, { ...abs, uuid: U1 });

      expect(saved!.uuid).toBe(U1);
    });
  });

  it('returns {} for a server saved without headers', async () => {
    const user = await createTestUser(getTestTransaction());

    await service.saveIntegration(user.id_user, { ...abs, headers: {} });

    expect((await service.getIntegrations(user.id_user))![0].headers).toEqual({});
  });

  it('replaces the server with the same hostId instead of adding one', async () => {
    const user = await createTestUser(getTestTransaction());

    await service.saveIntegration(user.id_user, abs);
    await service.saveIntegration(user.id_user, {
      ...abs,
      url: 'https://abs2.example.com',
      port: null,
      username: null,
      headers: {},
    });

    const list = await service.getIntegrations(user.id_user);
    expect(list).toHaveLength(1);
    expect(list![0]).toMatchObject({
      hostId: 'host-abs',
      url: 'https://abs2.example.com',
      port: null,
      username: null,
      headers: {},
    });
  });

  it('keeps each user’s servers to that user, even with the same hostId', async () => {
    const trx = getTestTransaction();
    const a = await createTestUser(trx, { email: 'a@example.com' });
    const b = await createTestUser(trx, { email: 'b@example.com' });

    await service.saveIntegration(a.id_user, abs);
    await service.saveIntegration(b.id_user, { ...abs, username: 'other' });

    expect((await service.getIntegrations(a.id_user))![0].username).toBe('reader');
    expect((await service.getIntegrations(b.id_user))![0].username).toBe('other');
  });

  it('removes a server, succeeds when it is already gone, and revives it when saved again', async () => {
    const user = await createTestUser(getTestTransaction());
    await service.saveIntegration(user.id_user, abs);

    expect(await service.deleteIntegration(user.id_user, 'host-abs')).toBe(true);
    expect(await service.getIntegrations(user.id_user)).toEqual([]);
    expect(await service.deleteIntegration(user.id_user, 'host-abs')).toBe(true);
    expect(await service.deleteIntegration(user.id_user, 'never-saved')).toBe(true);

    await service.saveIntegration(user.id_user, abs);
    expect(await service.getIntegrations(user.id_user)).toHaveLength(1);
  });

  it('removes the user’s servers when the account is deleted', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    await service.saveIntegration(user.id_user, abs);

    const users = new UserServices();
    (users as any)._logger = mockLoggerService;
    const deleted = await users.deleteAccount(user.id_user, undefined, trx);

    expect(deleted).toBe(true);
    expect(await service.getIntegrations(user.id_user)).toEqual([]);
  });
});
