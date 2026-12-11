import { describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import { randomBytes } from 'crypto';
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
  headers: { 'CF-Access-Client-Id': 'abc' },
};

describe('IntegrationService', () => {
  let service: IntegrationService;
  const originalKey = process.env.INTEGRATIONS_ENCRYPTION_KEY;

  afterAll(() => {
    // Assigning undefined would store the string "undefined".
    if (originalKey === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = originalKey;
  });

  beforeEach(() => {
    process.env.INTEGRATIONS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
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

  it('stores the headers encrypted, and no headers as null', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);

    await service.saveIntegration(user.id_user, abs);
    await service.saveIntegration(user.id_user, {
      ...abs,
      hostId: 'host-plain',
      headers: {},
    });

    const rows = await trx('integrations')
      .where({ user_id: user.id_user })
      .orderBy('id');
    expect(rows[0].encrypted_headers).toMatch(/^v1\./);
    expect(rows[0].encrypted_headers).not.toContain('abc');
    expect(rows[0].encrypted_headers).not.toContain('CF-Access');
    expect(rows[1].encrypted_headers).toBeNull();
    expect((await service.getIntegrations(user.id_user))![1].headers).toEqual({});
  });

  it('fails the save, storing nothing, without an encryption key', async () => {
    const trx = getTestTransaction();
    const user = await createTestUser(trx);
    delete process.env.INTEGRATIONS_ENCRYPTION_KEY;

    expect(await service.saveIntegration(user.id_user, abs)).toBeNull();
    expect(await trx('integrations').where({ user_id: user.id_user })).toEqual([]);
  });

  it('fails the whole read rather than return a row whose headers cannot be decrypted', async () => {
    const user = await createTestUser(getTestTransaction());
    await service.saveIntegration(user.id_user, abs);
    process.env.INTEGRATIONS_ENCRYPTION_KEY = randomBytes(32).toString('base64');

    expect(await service.getIntegrations(user.id_user)).toBeNull();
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
