import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import moment from 'moment';
import { randomUUID, randomBytes, createHash, generateKeyPairSync, sign, KeyObject, webcrypto } from 'crypto';
import { isoCBOR } from '@simplewebauthn/server/helpers';
import { PasskeyService } from '../../services/PasskeyService';
import {
  getTestTransaction,
  mockLoggerService,
  createTestUser,
  createTestAuthMethod,
  createTestChallenge,
  createTestPasskeyCredential,
} from '../setup';
import { SubscriptionState } from '../../types/user';

describe('PasskeyService', () => {
  let service: PasskeyService;

  beforeEach(() => {
    service = new PasskeyService();
    (service as any)._logger = mockLoggerService;
    (service as any).db = getTestTransaction();
    (service as any)._passkeyDB.db = getTestTransaction();
    (service as any)._passkeyDB._logger = mockLoggerService;
    (service as any)._userDB.db = getTestTransaction();
    (service as any)._userDB._logger = mockLoggerService;
    mockLoggerService.log.mockClear();
  });

  describe('Challenge Management', () => {
    describe('storeChallenge', () => {
      it('should store a registration challenge', async () => {
        const trx = getTestTransaction();
        const challenge = randomBytes(32);

        const id = await service.storeChallenge({
          challenge,
          email: 'test@example.com',
          challenge_type: 'registration',
        });

        expect(id).toBeGreaterThan(0);

        const stored = await trx('webauthn_challenges')
          .where('id_challenge', id)
          .first();

        expect(stored).toBeDefined();
        expect(stored.email).toBe('test@example.com');
        expect(stored.challenge_type).toBe('registration');
        expect(stored.challenge.equals(challenge)).toBe(true);
      });

      it('should store an authentication challenge with user_id', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });
        const challenge = randomBytes(32);

        const id = await service.storeChallenge({
          challenge,
          user_id: user.id_user,
          challenge_type: 'authentication',
        });

        const stored = await trx('webauthn_challenges')
          .where('id_challenge', id)
          .first();

        expect(stored.user_id).toBe(user.id_user);
        expect(stored.challenge_type).toBe('authentication');
      });

      it('should set expiration time based on TTL', async () => {
        const trx = getTestTransaction();
        const challenge = randomBytes(32);
        const beforeStore = moment();

        await service.storeChallenge({
          challenge,
          email: 'test@example.com',
          challenge_type: 'registration',
        });

        const stored = await trx('webauthn_challenges')
          .where('email', 'test@example.com')
          .first();

        const expiresAt = moment(stored.expires_at);
        const expectedMin = beforeStore.clone().add(300, 'seconds');
        const expectedMax = moment().add(300, 'seconds');

        expect(expiresAt.isSameOrAfter(expectedMin)).toBe(true);
        expect(expiresAt.isSameOrBefore(expectedMax)).toBe(true);
      });
    });

    describe('getAndDeleteChallenge', () => {
      it('should retrieve and delete a valid challenge', async () => {
        const trx = getTestTransaction();
        const challenge = randomBytes(32);

        await createTestChallenge(trx, {
          challenge,
          email: 'test@example.com',
          challenge_type: 'registration',
          expires_at: moment().add(5, 'minutes').toDate(),
        });

        const result = await service.getAndDeleteChallenge(
          challenge.toString('base64url'),
        );

        expect(result).not.toBeNull();
        expect(result!.email).toBe('test@example.com');
        expect(result!.challenge_type).toBe('registration');

        // Verify it was deleted
        const remaining = await trx('webauthn_challenges')
          .where('email', 'test@example.com')
          .first();
        expect(remaining).toBeUndefined();
      });

      it('should return null for expired challenge', async () => {
        const trx = getTestTransaction();
        const challenge = randomBytes(32);

        await createTestChallenge(trx, {
          challenge,
          email: 'test@example.com',
          challenge_type: 'registration',
          expires_at: moment().subtract(1, 'minute').toDate(),
        });

        const result = await service.getAndDeleteChallenge(
          challenge.toString('base64url'),
        );

        expect(result).toBeNull();
      });

      it('should return null for non-existent challenge', async () => {
        const result = await service.getAndDeleteChallenge(
          randomBytes(32).toString('base64url'),
        );

        expect(result).toBeNull();
      });
    });
  });

  describe('User Lookup', () => {
    describe('getUserByEmail', () => {
      it('should return user when found', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const result = await service.getUserByEmail('test@example.com');

        expect(result).not.toBeNull();
        expect(result!.id_user).toBe(user.id_user);
        expect(result!.email).toBe('test@example.com');
        expect(result!.external_id).toBe(user.external_id);
      });

      it('should find the user whatever the email casing', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'Jane.Doe@Example.com' });

        const result = await service.getUserByEmail('jane.doe@example.com');

        expect(result).not.toBeNull();
        expect(result!.id_user).toBe(user.id_user);
        expect(result!.email).toBe('Jane.Doe@Example.com');
      });

      it('should return null for non-existent email', async () => {
        const result = await service.getUserByEmail('nonexistent@example.com');
        expect(result).toBeNull();
      });

      it('should return null for inactive user', async () => {
        const trx = getTestTransaction();
        await createTestUser(trx, {
          email: 'inactive@example.com',
          active: false,
        });

        const result = await service.getUserByEmail('inactive@example.com');
        expect(result).toBeNull();
      });
    });

    describe('getUserByCredentialId', () => {
      it('should return user when credential found', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });
        const authMethod = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'credential-id-123',
        });
        const credentialId = randomBytes(32);
        await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod.id_auth_method,
          credential_id: credentialId,
          public_key: randomBytes(65),
        });

        const result = await service.getUserByCredentialId(credentialId);

        expect(result).not.toBeNull();
        expect(result!.id_user).toBe(user.id_user);
        expect(result!.email).toBe('test@example.com');
      });

      it('should return null for inactive credential', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });
        const authMethod = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'credential-id-inactive',
        });
        const credentialId = randomBytes(32);
        await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod.id_auth_method,
          credential_id: credentialId,
          public_key: randomBytes(65),
          active: false,
        });

        const result = await service.getUserByCredentialId(credentialId);
        expect(result).toBeNull();
      });

      it('should return null for non-existent credential', async () => {
        const result = await service.getUserByCredentialId(randomBytes(32));
        expect(result).toBeNull();
      });
    });
  });

  describe('Credential Management', () => {
    describe('getUserPasskeys', () => {
      it('should return all active passkeys for user', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        // Create two passkeys
        const authMethod1 = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'passkey-1',
        });
        await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod1.id_auth_method,
          credential_id: randomBytes(32),
          public_key: randomBytes(65),
          device_name: 'iPhone',
        });

        const authMethod2 = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'passkey-2',
        });
        await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod2.id_auth_method,
          credential_id: randomBytes(32),
          public_key: randomBytes(65),
          device_name: 'MacBook',
        });

        const passkeys = await service.getUserPasskeys(user.id_user);

        expect(passkeys).toHaveLength(2);
        const deviceNames = passkeys.map((p) => p.device_name);
        expect(deviceNames).toContain('iPhone');
        expect(deviceNames).toContain('MacBook');
      });

      it('should not return inactive passkeys', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const authMethod = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'passkey-inactive',
        });
        await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod.id_auth_method,
          credential_id: randomBytes(32),
          public_key: randomBytes(65),
          active: false,
        });

        const passkeys = await service.getUserPasskeys(user.id_user);
        expect(passkeys).toHaveLength(0);
      });

      it('should return empty array for user with no passkeys', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const passkeys = await service.getUserPasskeys(user.id_user);
        expect(passkeys).toHaveLength(0);
      });
    });

    describe('deletePasskey', () => {
      it('should soft delete passkey when user has multiple auth methods', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        // Create Apple auth method
        await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'apple',
          external_id: 'apple-sub-123',
          is_primary: true,
        });

        // Create passkey
        const passkeyAuthMethod = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'passkey-to-delete',
        });
        const passkey = await createTestPasskeyCredential(trx, {
          auth_method_id: passkeyAuthMethod.id_auth_method,
          credential_id: randomBytes(32),
          public_key: randomBytes(65),
        });

        const result = await service.deletePasskey({
          user_id: user.id_user,
          passkey_id: passkey.id_passkey,
        });

        expect(result).toBe(true);

        // Verify soft delete
        const deletedPasskey = await trx('passkey_credentials')
          .where('id_passkey', passkey.id_passkey)
          .first();
        expect(deletedPasskey.active).toBe(false);

        const deletedAuthMethod = await trx('auth_methods')
          .where('id_auth_method', passkeyAuthMethod.id_auth_method)
          .first();
        expect(deletedAuthMethod.active).toBe(false);
      });

      it('should throw error when trying to delete last auth method', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        // Only one auth method (passkey)
        const authMethod = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'only-passkey',
        });
        const passkey = await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod.id_auth_method,
          credential_id: randomBytes(32),
          public_key: randomBytes(65),
        });

        await expect(
          service.deletePasskey({
            user_id: user.id_user,
            passkey_id: passkey.id_passkey,
          }),
        ).rejects.toThrow('Cannot delete last authentication method');
      });

      it('should return false when passkey not found', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const result = await service.deletePasskey({
          user_id: user.id_user,
          passkey_id: 99999,
        });

        expect(result).toBe(false);
      });

      it('should return false when passkey belongs to different user', async () => {
        const trx = getTestTransaction();
        const user1 = await createTestUser(trx, { email: 'user1@example.com' });
        const user2 = await createTestUser(trx, { email: 'user2@example.com' });

        // Create passkey for user2
        const authMethod = await createTestAuthMethod(trx, {
          user_id: user2.id_user,
          auth_type: 'passkey',
          external_id: 'user2-passkey',
        });
        const passkey = await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod.id_auth_method,
          credential_id: randomBytes(32),
          public_key: randomBytes(65),
        });

        // Try to delete as user1
        const result = await service.deletePasskey({
          user_id: user1.id_user,
          passkey_id: passkey.id_passkey,
        });

        expect(result).toBe(false);
      });
    });

    describe('renamePasskey', () => {
      it('should rename passkey successfully', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const authMethod = await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'passkey-to-rename',
        });
        const passkey = await createTestPasskeyCredential(trx, {
          auth_method_id: authMethod.id_auth_method,
          credential_id: randomBytes(32),
          public_key: randomBytes(65),
          device_name: 'Old Name',
        });

        const result = await service.renamePasskey({
          user_id: user.id_user,
          passkey_id: passkey.id_passkey,
          device_name: 'New Name',
        });

        expect(result).toBe(true);

        const renamed = await trx('passkey_credentials')
          .where('id_passkey', passkey.id_passkey)
          .first();
        expect(renamed.device_name).toBe('New Name');
      });

      it('should return false when passkey not found', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const result = await service.renamePasskey({
          user_id: user.id_user,
          passkey_id: 99999,
          device_name: 'New Name',
        });

        expect(result).toBe(false);
      });
    });
  });

  describe('Auth Method Management', () => {
    describe('getUserAuthMethods', () => {
      it('should return all active auth methods', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'apple',
          external_id: 'apple-sub-123',
          is_primary: true,
        });
        await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'passkey-123',
        });

        const authMethods = await service.getUserAuthMethods(user.id_user);

        expect(authMethods).toHaveLength(2);
        expect(authMethods.map((m) => m.auth_type).sort()).toEqual([
          'apple',
          'passkey',
        ]);
      });

      it('should not return inactive auth methods', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        await trx('auth_methods').insert({
          user_id: user.id_user,
          auth_type: 'apple',
          external_id: 'inactive-apple',
          active: false,
        });

        const authMethods = await service.getUserAuthMethods(user.id_user);
        expect(authMethods).toHaveLength(0);
      });
    });

    describe('getAuthMethodCount', () => {
      it('should return correct count of active auth methods', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'apple',
          external_id: 'apple-123',
        });
        await createTestAuthMethod(trx, {
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'passkey-123',
        });
        // Add inactive one
        await trx('auth_methods').insert({
          user_id: user.id_user,
          auth_type: 'passkey',
          external_id: 'inactive-passkey',
          active: false,
        });

        const count = await service.getAuthMethodCount(user.id_user);
        expect(count).toBe(2);
      });

      it('should return 0 for user with no auth methods', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const count = await service.getAuthMethodCount(user.id_user);
        expect(count).toBe(0);
      });
    });
  });

  describe('Subscription Check', () => {
    describe('hasSubscription', () => {
      it('delegates to SubscriptionService.isActive with the externalId', async () => {
        const isActive = jest.fn<(externalId: string) => Promise<SubscriptionState>>()
          .mockResolvedValue(
            { active: true, verified: 'local', subscriptions: [] }
          );
        (service as any)._subscriptionService = { isActive };

        const result = await service.hasSubscription('rc-user-1');

        expect(isActive).toHaveBeenCalledWith('rc-user-1');
        expect(result).toBe(true);
      });

      it('returns false when SubscriptionService.isActive returns false', async () => {
        const isActive = jest.fn<(externalId: string) => Promise<boolean>>()
          .mockResolvedValue(false);
        (service as any)._subscriptionService = { isActive };

        const result = await service.hasSubscription('rc-user-2');

        expect(result).toBe(false);
      });
    });
  });

  describe('Token Generation', () => {
    describe('generateToken', () => {
      it('should generate a valid JWT token', async () => {
        const trx = getTestTransaction();
        const user = await createTestUser(trx, { email: 'test@example.com' });

        const token = await service.generateToken({
          id_user: user.id_user,
          email: user.email,
          external_id: user.external_id,
          active: true,
        });

        expect(token).toBeDefined();
        expect(typeof token).toBe('string');
        expect(token.split('.')).toHaveLength(3); // JWT has 3 parts

        // Decode and verify payload
        const JWT = require('jsonwebtoken');
        const decoded = JWT.verify(token, process.env.APP_SECRET);

        expect(decoded.id_user).toBe(user.id_user);
        expect(decoded.email).toBe(user.email);
        expect(decoded.external_id).toBe(user.external_id);
        expect(decoded.time).toBeDefined();
      });
    });
  });

  describe('expectedOrigins', () => {
    const originalHash = process.env.ANDROID_RELEASE_HASH;
    const originalWebOrigins = process.env.WEBAUTHN_WEB_ORIGINS;
    const originalNodeEnv = process.env.NODE_ENV;

    beforeEach(() => {
      // Tests load the developer's .development.env; don't let its value leak in.
      delete process.env.WEBAUTHN_WEB_ORIGINS;
    });

    afterEach(() => {
      process.env.ANDROID_RELEASE_HASH = originalHash;
      restoreEnv('WEBAUTHN_WEB_ORIGINS', originalWebOrigins);
      process.env.NODE_ENV = originalNodeEnv;
    });

    it('should append WEBAUTHN_WEB_ORIGINS, trimmed and without empty entries', () => {
      process.env.ANDROID_RELEASE_HASH = 'android:apk-key-hash:playSigningHash';
      process.env.WEBAUTHN_WEB_ORIGINS = ' https://web.bookplayer.app, ,https://beta.bookplayer.app,';
      process.env.NODE_ENV = 'production';
      const svc = new PasskeyService();
      expect((svc as any).expectedOrigins).toEqual([
        `https://${process.env.WEBAUTHN_RP_ID}`,
        'android:apk-key-hash:playSigningHash',
        'https://web.bookplayer.app',
        'https://beta.bookplayer.app',
      ]);
    });

    it('should refuse to build with a malformed WEBAUTHN_WEB_ORIGINS entry', () => {
      process.env.WEBAUTHN_WEB_ORIGINS = 'https://web.bookplayer.app/login';
      expect(() => new PasskeyService()).toThrow('WEBAUTHN_WEB_ORIGINS');
    });

    it('should allow the web origin plus a single android hash', () => {
      process.env.ANDROID_RELEASE_HASH = 'android:apk-key-hash:playSigningHash';
      const svc = new PasskeyService();
      expect((svc as any).expectedOrigins).toEqual([
        `https://${process.env.WEBAUTHN_RP_ID}`,
        'android:apk-key-hash:playSigningHash',
      ]);
    });

    it('should split a comma-separated list into multiple android origins', () => {
      // Play App Signing: store builds assert with Google's app-signing cert, locally-signed
      // release builds assert with the upload cert — both hashes must be accepted.
      process.env.ANDROID_RELEASE_HASH =
        'android:apk-key-hash:playSigningHash, android:apk-key-hash:uploadKeyHash';
      const svc = new PasskeyService();
      expect((svc as any).expectedOrigins).toEqual([
        `https://${process.env.WEBAUTHN_RP_ID}`,
        'android:apk-key-hash:playSigningHash',
        'android:apk-key-hash:uploadKeyHash',
      ]);
    });

    it('should ignore empty segments from trailing commas', () => {
      process.env.ANDROID_RELEASE_HASH = 'android:apk-key-hash:playSigningHash,';
      const svc = new PasskeyService();
      expect((svc as any).expectedOrigins).toEqual([
        `https://${process.env.WEBAUTHN_RP_ID}`,
        'android:apk-key-hash:playSigningHash',
      ]);
    });
  });

  // Real ceremonies against @simplewebauthn's verifier, signed by a software
  // authenticator, so the origin check is the library's own and not a mock.
  describe('web origins in ceremonies', () => {
    // Jest's node sandbox doesn't expose Node's global Web Crypto, which the verifier uses.
    if (!(globalThis as any).crypto?.subtle) {
      Object.defineProperty(globalThis, 'crypto', { value: webcrypto, configurable: true });
    }
    const RP_ID = 'bookplayer.app';
    const LISTED = 'https://web.bookplayer.app';
    const UNLISTED = 'https://evil.bookplayer.app';
    const saved = {
      rpId: process.env.WEBAUTHN_RP_ID,
      webOrigins: process.env.WEBAUTHN_WEB_ORIGINS,
    };

    let svc: PasskeyService;

    beforeEach(() => {
      process.env.WEBAUTHN_RP_ID = RP_ID;
      process.env.WEBAUTHN_WEB_ORIGINS = LISTED;
      svc = new PasskeyService();
      (svc as any)._logger = mockLoggerService;
      (svc as any).db = getTestTransaction();
      (svc as any)._passkeyDB.db = getTestTransaction();
      (svc as any)._passkeyDB._logger = mockLoggerService;
      (svc as any)._userDB.db = getTestTransaction();
      (svc as any)._userDB._logger = mockLoggerService;
    });

    afterEach(() => {
      restoreEnv('WEBAUTHN_RP_ID', saved.rpId);
      restoreEnv('WEBAUTHN_WEB_ORIGINS', saved.webOrigins);
    });

    const register = async (authenticator: SoftAuthenticator, origin: string, email: string) => {
      const challenge = randomBytes(32);
      await svc.storeChallenge({ challenge, email, challenge_type: 'registration' });
      return svc.verifyRegistration({
        email,
        ...authenticator.attest(challenge.toString('base64url'), origin, RP_ID),
      });
    };

    const authenticate = async (authenticator: SoftAuthenticator, origin: string) => {
      const challenge = randomBytes(32);
      await svc.storeChallenge({ challenge, challenge_type: 'authentication' });
      return svc.verifyAuthentication(
        authenticator.assert(challenge.toString('base64url'), origin, RP_ID),
      );
    };

    it('should register a passkey from an origin listed in WEBAUTHN_WEB_ORIGINS', async () => {
      const result = await register(new SoftAuthenticator(), LISTED, 'web@example.com');
      expect(result.verified).toBe(true);
      expect(result.user.email).toBe('web@example.com');
    });

    it('should reject a registration from an unlisted origin', async () => {
      await expect(
        register(new SoftAuthenticator(), UNLISTED, 'web@example.com'),
      ).rejects.toThrow(`Unexpected registration response origin "${UNLISTED}"`);
    });

    it('should authenticate from an origin listed in WEBAUTHN_WEB_ORIGINS', async () => {
      const authenticator = new SoftAuthenticator();
      // Registered on the RP's own origin (as the apps' shared passkeys are), used from the web app.
      await register(authenticator, `https://${RP_ID}`, 'shared@example.com');
      const result = await authenticate(authenticator, LISTED);
      expect(result.verified).toBe(true);
      expect(result.user.email).toBe('shared@example.com');
    });

    it('should reject an authentication from an unlisted origin', async () => {
      const authenticator = new SoftAuthenticator();
      await register(authenticator, LISTED, 'shared@example.com');
      await expect(authenticate(authenticator, UNLISTED)).rejects.toThrow(
        `Unexpected authentication response origin "${UNLISTED}"`,
      );
    });
  });
});

function restoreEnv(name: string, value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

/** A P-256 platform authenticator: "none" attestation, user present and verified. */
class SoftAuthenticator {
  private readonly credentialId = randomBytes(16);
  private readonly privateKey: KeyObject;
  private readonly publicJwk: { x: string; y: string };
  private counter = 0;

  constructor() {
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    this.privateKey = privateKey;
    this.publicJwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  }

  attest(challenge: string, origin: string, rpId: string) {
    const clientDataJSON = this.clientData('webauthn.create', challenge, origin);
    const coseKey = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2], // kty: EC2
        [3, -7], // alg: ES256
        [-1, 1], // crv: P-256
        [-2, Buffer.from(this.publicJwk.x, 'base64url')],
        [-3, Buffer.from(this.publicJwk.y, 'base64url')],
      ]),
    );
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(this.credentialId.length);
    const authData = Buffer.concat([
      this.authDataHeader(rpId, 0x45), // UP | UV | AT
      Buffer.alloc(16), // aaguid
      idLength,
      this.credentialId,
      Buffer.from(coseKey),
    ]);
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ['fmt', 'none'],
        ['attStmt', new Map()],
        ['authData', authData],
      ]) as any,
    );
    return {
      credential_id: this.credentialId.toString('base64url'),
      attestation_object: Buffer.from(attestationObject).toString('base64url'),
      client_data_json: clientDataJSON.toString('base64url'),
      transports: ['internal'],
    };
  }

  assert(challenge: string, origin: string, rpId: string) {
    const clientDataJSON = this.clientData('webauthn.get', challenge, origin);
    const authData = this.authDataHeader(rpId, 0x05); // UP | UV
    const signature = sign(
      'sha256',
      Buffer.concat([authData, createHash('sha256').update(clientDataJSON).digest()]),
      this.privateKey,
    );
    return {
      credential_id: this.credentialId.toString('base64url'),
      authenticator_data: authData.toString('base64url'),
      client_data_json: clientDataJSON.toString('base64url'),
      signature: signature.toString('base64url'),
    };
  }

  private clientData(type: string, challenge: string, origin: string): Buffer {
    return Buffer.from(JSON.stringify({ type, challenge, origin, crossOrigin: false }));
  }

  private authDataHeader(rpId: string, flags: number): Buffer {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(++this.counter);
    return Buffer.concat([
      createHash('sha256').update(rpId).digest(),
      Buffer.from([flags]),
      counter,
    ]);
  }
}
