import { describe, it, expect } from '@jest/globals';
import { randomUUID } from 'crypto';
import {
  MAX_SESSIONS_PER_BATCH,
  postListeningSessionsSchema,
  putListeningStatsPreferenceSchema,
} from '../validation';

const now = Math.floor(Date.now() / 1000);

const session = (overrides: Record<string, unknown> = {}) => ({
  uuid: randomUUID(),
  itemUuid: randomUUID(),
  title: 'Dune',
  author: 'Frank Herbert',
  itemDuration: 75600.5,
  startedAt: now - 3600,
  endedAt: now - 1800,
  listenedSeconds: 1795.4,
  startPosition: 100,
  endPosition: 2800.2,
  speed: 1.5,
  utcOffsetMinutes: -300,
  timezone: 'America/Guayaquil',
  platform: 'ios',
  appVersion: '5.22.0',
  ...overrides,
});

const parse = (sessions: unknown[]) =>
  postListeningSessionsSchema.safeParse({ sessions });

const message = (sessions: unknown[]) => {
  const r = parse(sessions);
  return r.success ? undefined : r.error.issues[0].message;
};

describe('postListeningSessionsSchema', () => {
  it('accepts a full session and keeps its values', () => {
    const s = session();
    const r = parse([s]);
    expect(r.success).toBe(true);
    if (r.success) expect(r.data.sessions[0]).toEqual(s);
  });

  it('accepts the minimum a session needs, filling the rest with null', () => {
    const r = parse([
      {
        uuid: randomUUID(),
        itemUuid: randomUUID(),
        startedAt: now - 60,
        endedAt: now,
        listenedSeconds: 60,
        utcOffsetMinutes: 0,
        platform: 'Android',
      },
    ]);
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.sessions[0]).toMatchObject({
        title: null,
        author: null,
        itemDuration: null,
        startPosition: null,
        endPosition: null,
        speed: null,
        timezone: null,
        appVersion: null,
        platform: 'android',
      });
    }
  });

  it('accepts an empty batch and strips unknown keys', () => {
    const r = postListeningSessionsSchema.safeParse({ sessions: [], x: 1 });
    expect(r.success).toBe(true);
    if (r.success) expect(r.data).toEqual({ sessions: [] });
  });

  it('caps the batch size', () => {
    const many = Array.from({ length: MAX_SESSIONS_PER_BATCH + 1 }, () =>
      session(),
    );
    expect(message(many)).toBe(
      `At most ${MAX_SESSIONS_PER_BATCH} sessions per request`,
    );
    expect(parse(many.slice(1)).success).toBe(true);
  });

  it('requires uuids', () => {
    expect(message([session({ uuid: 'nope' })])).toBe('uuid must be a uuid');
    expect(message([session({ itemUuid: undefined })])).toBe(
      'itemUuid is required',
    );
  });

  it('rejects milliseconds sent as seconds', () => {
    expect(
      message([
        session({ startedAt: (now - 60) * 1000, endedAt: now * 1000 }),
      ]),
    ).toBe('endedAt is in the future');
  });

  it('rejects timestamps before BookPlayer existed', () => {
    expect(message([session({ startedAt: 1000, endedAt: 2000 })])).toBe(
      'startedAt must be epoch seconds',
    );
  });

  it('rejects a session that ends before it starts', () => {
    expect(message([session({ startedAt: now, endedAt: now - 1 })])).toBe(
      'endedAt must not be before startedAt',
    );
  });

  it('rejects a session over 24 hours', () => {
    expect(
      message([
        session({ startedAt: now - 25 * 3600, endedAt: now, listenedSeconds: 1 }),
      ]),
    ).toBe('A session must not last more than 24 hours');
  });

  it('allows a day of clock skew but not more', () => {
    expect(
      parse([session({ startedAt: now + 3600, endedAt: now + 3660, listenedSeconds: 60 })])
        .success,
    ).toBe(true);
    expect(
      message([
        session({
          startedAt: now + 2 * 86400,
          endedAt: now + 2 * 86400 + 60,
          listenedSeconds: 60,
        }),
      ]),
    ).toBe('endedAt is in the future');
  });

  it('rejects listened time longer than the session, past a minute of slack', () => {
    const base = { startedAt: now - 600, endedAt: now - 300 };
    expect(parse([session({ ...base, listenedSeconds: 360 })]).success).toBe(
      true,
    );
    expect(message([session({ ...base, listenedSeconds: 361 })])).toBe(
      'listenedSeconds is longer than the session',
    );
  });

  it('rejects offsets no timezone has', () => {
    expect(parse([session({ utcOffsetMinutes: 14 * 60 })]).success).toBe(true);
    expect(parse([session({ utcOffsetMinutes: 15 * 60 })]).success).toBe(
      false,
    );
    expect(parse([session({ utcOffsetMinutes: 30.5 })]).success).toBe(false);
  });

  it('rejects negative positions and silly speeds', () => {
    expect(parse([session({ startPosition: -1 })]).success).toBe(false);
    expect(parse([session({ speed: 0 })]).success).toBe(false);
    expect(parse([session({ speed: 11 })]).success).toBe(false);
  });
});

describe('putListeningStatsPreferenceSchema', () => {
  it('requires a boolean collect', () => {
    expect(
      putListeningStatsPreferenceSchema.safeParse({ collect: false }).success,
    ).toBe(true);
    expect(putListeningStatsPreferenceSchema.safeParse({}).success).toBe(false);
    expect(
      putListeningStatsPreferenceSchema.safeParse({ collect: 'no' }).success,
    ).toBe(false);
  });
});
