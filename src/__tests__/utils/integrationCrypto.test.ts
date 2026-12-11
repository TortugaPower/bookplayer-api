import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { randomBytes } from 'crypto';
import {
  decryptHeaders,
  encryptHeaders,
  parseIntegrationsKey,
} from '../../utils/integrationCrypto';

const headers = { 'CF-Access-Client-Secret': 's3cret', 'X-Api-Key': 'k' };

describe('integrationCrypto', () => {
  const original = process.env.INTEGRATIONS_ENCRYPTION_KEY;

  beforeEach(() => {
    process.env.INTEGRATIONS_ENCRYPTION_KEY = randomBytes(32).toString('base64');
  });

  afterEach(() => {
    // Assigning undefined would store the string "undefined".
    if (original === undefined) delete process.env.INTEGRATIONS_ENCRYPTION_KEY;
    else process.env.INTEGRATIONS_ENCRYPTION_KEY = original;
  });

  it('round-trips headers without leaving them readable', () => {
    const stored = encryptHeaders(headers, 1, 'host-1');

    expect(stored.startsWith('v1.')).toBe(true);
    expect(stored).not.toContain('s3cret');
    expect(stored).not.toContain('CF-Access');
    expect(decryptHeaders(stored, 1, 'host-1')).toEqual(headers);
  });

  it('uses a fresh IV for every value', () => {
    expect(encryptHeaders(headers, 1, 'host-1')).not.toBe(
      encryptHeaders(headers, 1, 'host-1'),
    );
  });

  it('refuses a value moved to another user or host', () => {
    const stored = encryptHeaders(headers, 1, 'host-1');

    expect(() => decryptHeaders(stored, 2, 'host-1')).toThrow();
    expect(() => decryptHeaders(stored, 1, 'host-2')).toThrow();
  });

  it('refuses a tampered value', () => {
    const [v, iv, tag, data] = encryptHeaders(headers, 1, 'host-1').split('.');
    const flipped = Buffer.from(data, 'base64');
    flipped[0] ^= 1;

    expect(() =>
      decryptHeaders([v, iv, tag, flipped.toString('base64')].join('.'), 1, 'host-1'),
    ).toThrow();
  });

  it('refuses a value encrypted under another key', () => {
    const stored = encryptHeaders(headers, 1, 'host-1');
    process.env.INTEGRATIONS_ENCRYPTION_KEY = randomBytes(32).toString('base64');

    expect(() => decryptHeaders(stored, 1, 'host-1')).toThrow();
  });

  it('throws without a key', () => {
    delete process.env.INTEGRATIONS_ENCRYPTION_KEY;

    expect(() => encryptHeaders(headers, 1, 'host-1')).toThrow(
      'INTEGRATIONS_ENCRYPTION_KEY is not set',
    );
  });

  describe('parseIntegrationsKey', () => {
    it('returns null when unset', () => {
      expect(parseIntegrationsKey(undefined)).toBeNull();
      expect(parseIntegrationsKey('')).toBeNull();
    });

    it('accepts 32 base64-encoded bytes', () => {
      expect(parseIntegrationsKey(randomBytes(32).toString('base64'))).toHaveLength(32);
    });

    it.each([
      ['a short key', randomBytes(16).toString('base64')],
      ['a long key', randomBytes(64).toString('base64')],
      ['non-base64 text', 'replace.me'],
    ])('rejects %s', (_label, value) => {
      expect(() => parseIntegrationsKey(value)).toThrow(
        'INTEGRATIONS_ENCRYPTION_KEY must be 32 bytes',
      );
    });
  });
});
