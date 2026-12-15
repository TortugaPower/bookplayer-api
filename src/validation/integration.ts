import { z } from 'zod';

// Request-body schemas for /v1/user/integrations. A password, token or any
// other unknown key is stripped: only what's needed to prefill the connect
// form is stored.

const requiredString = (field: string, max: number) =>
  z
    .string({ required_error: `${field} is required` })
    .trim()
    .min(1, `${field} is required`)
    .max(max, `${field} is too long`);

const hostId = requiredString('hostId', 255);

const MAX_HEADERS = 32;
// RFC 9110 token characters.
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,256}$/;

// http(s) only, and no credentials in the URL itself: they'd be stored in
// plain text and would defeat asking for the password.
const url = z
  .string({ required_error: 'url is required' })
  .trim()
  .max(2048, 'url is too long')
  .url('url must be a valid http(s) URL')
  // zod still runs refinements after `.url()` fails, so this must not throw.
  .refine((value) => {
    let parsed: URL;
    try {
      parsed = new URL(value);
    } catch {
      return false;
    }
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      !parsed.username &&
      !parsed.password
    );
  }, 'url must be a valid http(s) URL without credentials');

// Only header names are kept: values are often proxy secrets
// (CF-Access-Client-Secret, X-Api-Key) and are stored unencrypted, so every
// value is blanked whatever the app sends. The user fills them in again.
const headers = z
  .record(z.string().max(4096, 'header values are limited to 4096 characters'))
  .refine(
    (value) => Object.keys(value).length <= MAX_HEADERS,
    `at most ${MAX_HEADERS} headers are allowed`,
  )
  .refine(
    (value) => Object.keys(value).every((name) => HEADER_NAME.test(name)),
    'header names must be valid HTTP header names',
  )
  .transform((value) =>
    Object.fromEntries(Object.keys(value).map((name) => [name, ''])),
  );

// PUT /integrations — create or replace the server named by hostId.
export const putIntegrationSchema = z
  .object({
    hostId,
    providerName: requiredString('providerName', 64),
    url,
    port: z
      .number()
      .int('port must be an integer')
      .min(1, 'port must be between 1 and 65535')
      .max(65535, 'port must be between 1 and 65535')
      .nullish()
      .transform((v) => v ?? null),
    username: z
      .string()
      .trim()
      .max(255, 'username is too long')
      .nullish()
      .transform((v) => (v ? v : null)),
    headers: headers.nullish().transform((v) => v ?? {}),
  })
  .strip();

// DELETE /integrations — remove the server named by hostId.
export const deleteIntegrationSchema = z.object({ hostId }).strip();

// Validated output shapes, declared explicitly because the tsconfig lacks
// strictNullChecks (see validate.ts).
export type PutIntegrationBody = {
  hostId: string;
  providerName: string;
  url: string;
  port: number | null;
  username: string | null;
  headers: Record<string, string>;
};

export type DeleteIntegrationBody = {
  hostId: string;
};
