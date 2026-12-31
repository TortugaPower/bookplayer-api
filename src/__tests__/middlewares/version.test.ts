import { describe, it, expect, jest } from '@jest/globals';
import { appVersion } from '../../api/middlewares/version';

/** What a request with these headers leaves in `req.app_version`. It is never refused. */
function read(headers: Record<string, string>) {
  const req: any = { headers };
  const next = jest.fn();
  appVersion(req, {} as any, next);
  expect(next.mock.calls).toEqual([[]]);
  return req.app_version;
}

describe('appVersion', () => {
  it.each(['ios/6.2.0', 'watchos/6.2.0', 'android/1.6.0', 'wearos/1.6.0', 'web/0.2.12', 'desktop/0.2.12'])(
    'takes the app and version from the header: %s',
    (value) => {
      expect(read({ 'x-app-version': value })).toBe(value);
    },
  );

  it.each<[string, Record<string, string>]>([
    ['iPhone 6.1.0', {}],
    ['Android 1.5.0', { 'x-platform': 'android' }],
    ['Watch 6.1.0', { origin: 'watch.bookplayer.app', 'accept-version': '2022-12-12' }],
    ['desktop 0.2.11', { origin: 'tauri://localhost', 'x-platform': 'web', 'accept-version': '2022-12-12' }],
    ['a version without its app', { 'x-app-version': '6.2.0' }],
    ['an app without a real version', { 'x-app-version': 'ios/latest' }],
  ])('serves a request without a version: %s', (_, headers) => {
    expect(read(headers)).toBeUndefined();
  });
});
