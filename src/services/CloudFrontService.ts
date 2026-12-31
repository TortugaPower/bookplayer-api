import crypto from 'crypto';
import moment from 'moment';
import { logger } from './LoggerService';
import { MAX_PRESIGN_SECONDS } from './S3Service';

/**
 * Encodes a key the way S3's own links do. `encodeURIComponent` leaves `*`
 * alone, and CloudFront reads an unencoded `*` in a signed URL as a wildcard,
 * so one link would open other files too.
 */
const encodeKey = (key: string): string =>
  key
    .split('/')
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[!'()*]/g,
        (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/');

/**
 * Signs download links for the CloudFront distribution that serves the private
 * library bucket. The object key is the URL path, and each link opens that one
 * file for 7 days.
 *
 * Signed here rather than with `@aws-sdk/cloudfront-signer`, which reads the PEM
 * again for every link and, in older versions, undoes the encoding of `*`.
 *
 * Needs CLOUDFRONT_URL (`https://` and no trailing slash), CLOUDFRONT_KEY_PAIR_ID
 * and CLOUDFRONT_PRIVATE_KEY: a PEM key, ECDSA P-256 or RSA 2048, whose public
 * half is in the distribution's key group. P-256 is much faster to sign with and
 * makes each link about 250 characters shorter.
 */
export class CloudFrontService {
  private readonly _logger = logger;
  /** Parsed once: reading the PEM is over a third of the cost of an RSA signature. */
  private _signingKey?: crypto.KeyObject;

  /** `null` when CloudFront is switched off (no CLOUDFRONT_URL) or signing fails; the caller falls back to S3. */
  getSignedUrl(key: string): { url: string; expires_in: number } | null {
    try {
      const {
        CLOUDFRONT_URL: host,
        CLOUDFRONT_KEY_PAIR_ID: keyPairId,
        CLOUDFRONT_PRIVATE_KEY: privateKey,
      } = process.env;
      if (!host) return null;
      if (!keyPairId || !privateKey) {
        throw new Error('The CloudFront signing key is not configured');
      }
      this._signingKey ??= crypto.createPrivateKey(privateKey);
      const resource = `${host}/${encodeKey(key)}`;
      const expires = moment().add(MAX_PRESIGN_SECONDS, 'seconds').unix();
      // The "canned policy": CloudFront rebuilds this exact text from the
      // request and checks the signature against it.
      const policy = JSON.stringify({
        Statement: [
          {
            Resource: resource,
            Condition: { DateLessThan: { 'AWS:EpochTime': expires } },
          },
        ],
      });
      const signature = crypto
        .sign('sha256', Buffer.from(policy), this._signingKey)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/=/g, '_')
        .replace(/\//g, '~');
      return {
        url: `${resource}?Expires=${expires}&Signature=${signature}&Key-Pair-Id=${keyPairId}&Hash-Algorithm=SHA256`,
        expires_in: expires,
      };
    } catch (error) {
      // The key stays out of the log: on older accounts it starts with an email.
      this._logger.log(
        { origin: 'CloudFrontService.getSignedUrl', message: error.message },
        'error',
      );
      return null;
    }
  }
}
