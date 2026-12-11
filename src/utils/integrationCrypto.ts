/**
 * Encryption at rest for an integration's custom headers, which often carry
 * proxy secrets (CF-Access-Client-Secret, X-Api-Key, …).
 *
 * AES-256-GCM with the 32-byte key in `INTEGRATIONS_ENCRYPTION_KEY` (base64,
 * from Secrets Manager). Each value gets a fresh 12-byte IV and is stored as
 * `v1.<iv>.<tag>.<ciphertext>` (base64 parts). The leading version names the
 * key, so a rotation can add a second key and re-encrypt.
 *
 * The ciphertext is bound to its row (`user_id`, `host_id`) as additional
 * authenticated data: a value copied onto another user's row fails to decrypt.
 *
 * This protects a database dump or snapshot, not a compromised API server,
 * which must hold the key to send the headers back to the apps.
 */
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const VERSION = 'v1';
const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const KEY_BYTES = 32;

export function parseIntegrationsKey(value: string | undefined): Buffer | null {
  if (!value) return null;
  const key = Buffer.from(value, 'base64');
  if (key.length !== KEY_BYTES || key.toString('base64') !== value) {
    throw new Error(
      `INTEGRATIONS_ENCRYPTION_KEY must be ${KEY_BYTES} bytes, base64-encoded (openssl rand -base64 ${KEY_BYTES})`,
    );
  }
  return key;
}

// Read at call time, not import time, so the boot check and tests see the
// current environment.
function currentKey(): Buffer {
  const key = parseIntegrationsKey(process.env.INTEGRATIONS_ENCRYPTION_KEY);
  if (!key) throw new Error('INTEGRATIONS_ENCRYPTION_KEY is not set');
  return key;
}

function aad(user_id: number, host_id: string): Buffer {
  return Buffer.from(JSON.stringify([user_id, host_id]), 'utf8');
}

export function encryptHeaders(
  headers: Record<string, string>,
  user_id: number,
  host_id: string,
): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, currentKey(), iv);
  cipher.setAAD(aad(user_id, host_id));
  const data = Buffer.concat([
    cipher.update(JSON.stringify(headers), 'utf8'),
    cipher.final(),
  ]);
  return [
    VERSION,
    iv.toString('base64'),
    cipher.getAuthTag().toString('base64'),
    data.toString('base64'),
  ].join('.');
}

export function decryptHeaders(
  stored: string,
  user_id: number,
  host_id: string,
): Record<string, string> {
  const [version, iv, tag, data] = stored.split('.');
  if (version !== VERSION || !iv || !tag || data === undefined) {
    throw new Error('Unrecognized encrypted headers format');
  }
  const decipher = createDecipheriv(
    ALGORITHM,
    currentKey(),
    Buffer.from(iv, 'base64'),
  );
  decipher.setAAD(aad(user_id, host_id));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  const plain = Buffer.concat([
    decipher.update(Buffer.from(data, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(plain.toString('utf8'));
}
