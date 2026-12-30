import { z } from 'zod';

// POST /v1/stats/sessions — a batch of play sessions. The apps queue sessions
// and retry until they're accepted, so anything rejected here is a 422 the app
// must drop, not retry: keep the rules to what can never be a real session.

// 100 sessions at ~400 bytes stay well under the 100 KB body limit (jsonBody).
export const MAX_SESSIONS_PER_BATCH = 100;
// A session is one continuous play; anything longer is a stuck timer.
export const MAX_SESSION_SECONDS = 24 * 60 * 60;
// Allowed gap between listened time and the wall-clock span (rounding, a
// heartbeat that fired just after the end was stamped).
const LISTENED_SLACK_SECONDS = 60;
// Device clocks run ahead; a session can't have ended later than this.
const FUTURE_SKEW_SECONDS = 24 * 60 * 60;
// BookPlayer's first release. Also rejects milliseconds sent as seconds, which
// land tens of thousands of years ahead, and seconds sent as milliseconds.
const EARLIEST_SECONDS = Date.UTC(2015, 0, 1) / 1000;

// Epoch seconds, fractional allowed (as `lastPlayDateTimestamp` on library items).
const epochSeconds = (field: string) =>
  z
    .number({
      required_error: `${field} is required`,
      invalid_type_error: `${field} must be epoch seconds`,
    })
    .finite()
    .min(EARLIEST_SECONDS, `${field} must be epoch seconds`);

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));

const optionalNonNegative = z
  .number()
  .finite()
  .min(0)
  .nullish()
  .transform((v) => v ?? null);

export const listeningSessionSchema = z
  .object({
    uuid: z
      .string({ required_error: 'uuid is required' })
      .uuid('uuid must be a uuid'),
    itemUuid: z
      .string({ required_error: 'itemUuid is required' })
      .uuid('itemUuid must be a uuid'),
    title: optionalText(1024),
    author: optionalText(512),
    itemDuration: optionalNonNegative,
    startedAt: epochSeconds('startedAt'),
    endedAt: epochSeconds('endedAt'),
    listenedSeconds: z
      .number({ required_error: 'listenedSeconds is required' })
      .finite()
      .min(0),
    startPosition: optionalNonNegative,
    endPosition: optionalNonNegative,
    speed: z
      .number()
      .finite()
      .positive()
      .max(10)
      .nullish()
      .transform((v) => v ?? null),
    // Real offsets run from -12:00 to +14:00.
    utcOffsetMinutes: z
      .number({ required_error: 'utcOffsetMinutes is required' })
      .int()
      .min(-12 * 60)
      .max(14 * 60),
    timezone: optionalText(64),
    platform: z
      .string({ required_error: 'platform is required' })
      .trim()
      .toLowerCase()
      .min(1, 'platform is required')
      .max(32),
    appVersion: optionalText(32),
  })
  .strip()
  .superRefine((s, ctx) => {
    const span = s.endedAt - s.startedAt;
    if (span < 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'endedAt must not be before startedAt',
      });
      return;
    }
    if (span > MAX_SESSION_SECONDS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A session must not last more than 24 hours',
      });
    }
    if (s.endedAt > Date.now() / 1000 + FUTURE_SKEW_SECONDS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'endedAt is in the future',
      });
    }
    if (s.listenedSeconds > span + LISTENED_SLACK_SECONDS) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'listenedSeconds is longer than the session',
      });
    }
  });

export const postListeningSessionsSchema = z
  .object({
    sessions: z
      .array(listeningSessionSchema, {
        required_error: 'sessions is required',
      })
      .max(
        MAX_SESSIONS_PER_BATCH,
        `At most ${MAX_SESSIONS_PER_BATCH} sessions per request`,
      ),
  })
  .strip();

export const putListeningStatsPreferenceSchema = z
  .object({
    collect: z.boolean({ required_error: 'collect is required' }),
  })
  .strip();

// Validated output shapes, declared explicitly (no strictNullChecks; see
// validate.ts).
export type ListeningSessionBody = {
  uuid: string;
  itemUuid: string;
  title: string | null;
  author: string | null;
  itemDuration: number | null;
  startedAt: number;
  endedAt: number;
  listenedSeconds: number;
  startPosition: number | null;
  endPosition: number | null;
  speed: number | null;
  utcOffsetMinutes: number;
  timezone: string | null;
  platform: string;
  appVersion: string | null;
};

export type PostListeningSessionsBody = {
  sessions: ListeningSessionBody[];
};

export type PutListeningStatsPreferenceBody = {
  collect: boolean;
};
