import { describe, it, expect, beforeEach } from '@jest/globals';
import { IntegrationService } from '../../services/IntegrationService';
import { UserServices } from '../../services/UserServices';
import {
  getTestTransaction,
  mockLoggerService,
  createTestUser,
} from '../setup';

const abs = {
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
    expect(saved).toMatchObject(abs);
    expect(saved!.updatedAt).toBeInstanceOf(Date);

    const list = await service.getIntegrations(user.id_user);
    expect(list).toHaveLength(1);
    expect(list![0]).toMatchObject(abs);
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
