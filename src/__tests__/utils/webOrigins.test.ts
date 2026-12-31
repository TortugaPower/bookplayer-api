import { describe, it, expect } from '@jest/globals';
import { parseWebOrigins } from '../../utils/webOrigins';

describe('parseWebOrigins', () => {
  it('returns nothing when unset or blank', () => {
    expect(parseWebOrigins(undefined, true)).toEqual([]);
    expect(parseWebOrigins(' , ,', true)).toEqual([]);
  });

  it('trims entries and drops empty ones', () => {
    expect(
      parseWebOrigins(' https://web.bookplayer.app ,, https://beta.bookplayer.app:8443,', true),
    ).toEqual(['https://web.bookplayer.app', 'https://beta.bookplayer.app:8443']);
  });

  it.each([
    ['a path', 'https://web.bookplayer.app/login'],
    ['a trailing slash', 'https://web.bookplayer.app/'],
    ['a query', 'https://web.bookplayer.app?x=1'],
    ['a fragment', 'https://web.bookplayer.app#x'],
    ['the default port', 'https://web.bookplayer.app:443'],
    ['no scheme', 'web.bookplayer.app'],
  ])('rejects an entry with %s', (_label, entry) => {
    expect(() => parseWebOrigins(entry, false)).toThrow('WEB_ORIGINS');
  });

  it('rejects plain http on any host but localhost', () => {
    expect(() => parseWebOrigins('http://web.bookplayer.app', false)).toThrow('https');
    expect(() => parseWebOrigins('http://127.0.0.1:3000', false)).toThrow('https');
  });

  it('allows http://localhost outside production only', () => {
    expect(parseWebOrigins('http://localhost:6767', false)).toEqual(['http://localhost:6767']);
    expect(() => parseWebOrigins('http://localhost:6767', true)).toThrow('https');
  });

  it('rejects the whole list when one entry is malformed', () => {
    expect(() =>
      parseWebOrigins('https://web.bookplayer.app,https://web.bookplayer.app/', true),
    ).toThrow('"https://web.bookplayer.app/"');
  });
});
