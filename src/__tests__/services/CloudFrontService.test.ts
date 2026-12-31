import { describe, it, expect, beforeEach, afterAll } from '@jest/globals';
import crypto from 'crypto';
import { S3Client } from '@aws-sdk/client-s3';
import { CloudFrontService } from '../../services/CloudFrontService';
import { S3Service } from '../../services/S3Service';
import { StorageAction } from '../../types/user';
import { mockLoggerService } from '../setup';

const HOST = 'https://library.example.com';
const toPem = ({ publicKey, privateKey }: crypto.KeyPairKeyObjectResult) => ({
  publicKey: publicKey.export({ type: 'spki', format: 'pem' }) as string,
  privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
});
const KEYS = {
  'RSA 2048': toPem(crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })),
  'ECDSA P-256': toPem(crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' })),
};

/** The check CloudFront makes: the signature must cover this exact URL and expiry. */
function isSignedBy(publicKey: string, link: string): boolean {
  const [resource, query] = link.split('?');
  const params = new URLSearchParams(query);
  const policy = JSON.stringify({
    Statement: [
      {
        Resource: resource,
        Condition: { DateLessThan: { 'AWS:EpochTime': Number(params.get('Expires')) } },
      },
    ],
  });
  const signature = params
    .get('Signature')
    .replace(/-/g, '+')
    .replace(/_/g, '=')
    .replace(/~/g, '/');
  return crypto
    .createVerify(params.get('Hash-Algorithm') ?? 'SHA1')
    .update(policy)
    .verify(publicKey, signature, 'base64');
}

describe('CloudFrontService.getSignedUrl', () => {
  const originalEnv = { ...process.env };
  let service: CloudFrontService;

  beforeEach(() => {
    process.env.CLOUDFRONT_URL = HOST;
    process.env.CLOUDFRONT_KEY_PAIR_ID = 'KEYPAIRID';
    process.env.CLOUDFRONT_PRIVATE_KEY = KEYS['RSA 2048'].privateKey;
    service = new CloudFrontService();
    (service as any)._logger = mockLoggerService;
    mockLoggerService.log.mockClear();
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it.each(Object.entries(KEYS))('signs a 7-day link with an %s key', (_, { publicKey, privateKey }) => {
    process.env.CLOUDFRONT_PRIVATE_KEY = privateKey;
    const now = Math.floor(Date.now() / 1000);

    const link = service.getSignedUrl('owner/root/20261230120000_Book.m4b');

    const url = new URL(link.url);
    expect(`${url.origin}${url.pathname}`).toBe(`${HOST}/owner/root/20261230120000_Book.m4b`);
    expect(url.searchParams.get('Key-Pair-Id')).toBe('KEYPAIRID');
    expect(isSignedBy(publicKey, link.url)).toBe(true);
    expect(isSignedBy(publicKey, link.url.replace('Book', 'Other'))).toBe(false);
    expect(Number(url.searchParams.get('Expires'))).toBe(link.expires_in);
    expect(Math.abs(link.expires_in - (now + 7 * 24 * 3600))).toBeLessThanOrEqual(5);
  });

  // The apps already open S3's links for these names, so the same path can't surprise them. An unencoded `*`
  // or `?` would also be a wildcard to CloudFront: one link would open other files.
  it.each([
    'someone@example.com/root/20261230120000_My Book.m4b',
    "owner/root/1_It's (Part 1)! *new*.mp3",
    'owner/root/1_What If? #1 & 2 + 50%.m4b',
    'owner/root/1_Los años – capítulo ñ 本.m4a',
    'owner/Series/Book 1/01~intro;a=b,c.mp3',
    'someone@example.com_thumbnail/cover 1.jpg',
  ])('spells the path the way the S3 link does: %s', async (key) => {
    process.env.S3_BUCKET = 'test-bucket';
    const s3 = new S3Service();
    (s3 as any).clientObject = new S3Client({
      region: 'us-east-1',
      credentials: { accessKeyId: 'test-access-key-id', secretAccessKey: 'test-secret-access-key' },
    });
    const pathOf = (url: string) => url.replace(/^https:\/\/[^/]+/, '').split('?')[0];

    const s3Link = await s3.getPresignedUrl(key, StorageAction.GET);
    const path = pathOf(service.getSignedUrl(key).url);

    expect(path).toBe(pathOf(s3Link.url));
    expect(path).not.toContain('*');
    expect(decodeURIComponent(path)).toBe(`/${key}`);
  });

  it('answers null when switched off, without an error for every link', () => {
    delete process.env.CLOUDFRONT_URL;

    expect(service.getSignedUrl('owner/root/1_Book.m4b')).toBeNull();

    expect(mockLoggerService.log).not.toHaveBeenCalled();
  });

  it.each([
    ['given no key', undefined],
    ['given a broken key', '-----BEGIN PRIVATE KEY-----\nnope\n-----END PRIVATE KEY-----'],
  ])('answers null when %s, without logging whose file it was', (_, privateKey) => {
    if (privateKey) process.env.CLOUDFRONT_PRIVATE_KEY = privateKey;
    else delete process.env.CLOUDFRONT_PRIVATE_KEY;

    expect(service.getSignedUrl('someone@example.com/root/1_Book.m4b')).toBeNull();

    expect(mockLoggerService.log).toHaveBeenCalledTimes(1);
    const [entry, level] = mockLoggerService.log.mock.calls[0] as unknown[];
    expect(level).toBe('error');
    expect(JSON.stringify(entry)).not.toContain('someone@example.com');
  });
});
