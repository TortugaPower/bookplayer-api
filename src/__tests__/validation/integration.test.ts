import { describe, it, expect } from '@jest/globals';
import {
  putIntegrationSchema,
  deleteIntegrationSchema,
} from '../../validation/integration';

const valid = {
  uuid: '11111111-1111-4111-8111-111111111111',
  hostId: 'host-1',
  providerName: 'audiobookshelf',
  url: 'https://abs.example.com',
  port: 13378,
  username: 'reader',
  headers: { 'CF-Access-Client-Id': '' },
};

describe('putIntegrationSchema', () => {
  it('accepts a full body and strips a password or any other unknown key', () => {
    const parsed = putIntegrationSchema.parse({
      ...valid,
      password: 'hunter2',
      token: 'abc',
    });

    expect(parsed).toEqual(valid);
    expect(parsed).not.toHaveProperty('password');
    expect(parsed).not.toHaveProperty('token');
  });

  it('keeps header names and blanks their values, so no secret is stored', () => {
    const parsed = putIntegrationSchema.parse({
      ...valid,
      headers: { 'CF-Access-Client-Secret': 's3cret', 'X-Api-Key': '' },
    });

    expect(parsed.headers).toEqual({ 'CF-Access-Client-Secret': '', 'X-Api-Key': '' });
  });

  it('defaults port and username to null and headers to {}', () => {
    const parsed = putIntegrationSchema.parse({
      hostId: 'host-1',
      providerName: 'hardcover',
      url: 'https://api.hardcover.app/v1/graphql',
    });

    expect(parsed.uuid).toBeNull();
    expect(parsed.port).toBeNull();
    expect(parsed.username).toBeNull();
    expect(parsed.headers).toEqual({});
  });

  it('turns an empty username into null', () => {
    const parsed = putIntegrationSchema.parse({ ...valid, username: '  ' });
    expect(parsed.username).toBeNull();
  });

  it.each([
    ['an invalid uuid', { ...valid, uuid: 'not-a-uuid' }],
    ['a missing hostId', { ...valid, hostId: undefined }],
    ['a blank hostId', { ...valid, hostId: '  ' }],
    ['a missing providerName', { ...valid, providerName: undefined }],
    ['a missing url', { ...valid, url: undefined }],
    ['a url without a scheme', { ...valid, url: 'abs.example.com' }],
    ['text that is not a url', { ...valid, url: 'not a url' }],
    ['a non-http url', { ...valid, url: 'ftp://abs.example.com' }],
    ['credentials in the url', { ...valid, url: 'https://me:pw@abs.example.com' }],
    ['port 0', { ...valid, port: 0 }],
    ['port 65536', { ...valid, port: 65536 }],
    ['a fractional port', { ...valid, port: 80.5 }],
    ['a string port', { ...valid, port: '80' }],
    ['a non-string header value', { ...valid, headers: { 'X-Key': 1 } }],
    ['an invalid header name', { ...valid, headers: { 'Bad Header': 'x' } }],
    [
      'too many headers',
      {
        ...valid,
        headers: Object.fromEntries(
          Array.from({ length: 33 }, (_, i) => [`X-H${i}`, 'v']),
        ),
      },
    ],
  ])('rejects %s', (_label, body) => {
    expect(putIntegrationSchema.safeParse(body).success).toBe(false);
  });
});

describe('deleteIntegrationSchema', () => {
  it('requires a hostId', () => {
    expect(deleteIntegrationSchema.safeParse({}).success).toBe(false);
    expect(deleteIntegrationSchema.parse({ hostId: 'host-1', x: 1 })).toEqual({
      hostId: 'host-1',
    });
  });
});
