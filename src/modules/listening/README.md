# Listening module

Listening statistics for KPIs, listener interests (time of day, weekday, speed) and the yearly Wrapped. A
self-contained module (see "Feature modules" in the repo's CLAUDE.md): everything lives in this folder except its
migration (`src/database/migrations/20261224120000_create_listening_module.ts`) and its line in
`src/modules/index.ts`.

## Routes (`/v1/stats`)

Open to **every signed-in user** (no subscription check); a request without a token is a 403. Collection is on unless
the user turns it off.

| Method | Path | Description |
|--------|------|-------------|
| POST | `/sessions` | Upload up to 100 play sessions (`validation.ts`): app-generated `uuid`, `itemUuid`, `startedAt` / `endedAt` in epoch seconds, `listenedSeconds`, `utcOffsetMinutes` (local hour of day comes from it), `platform`, plus optional title, author, positions, speed, IANA `timezone`, app version. Upserts by `(user, uuid)` so a retried or still-growing session never counts twice; a copy that ended earlier than the stored one changes nothing. Answers `{ collecting, accepted }`: an opted-out user's sessions are dropped with `collecting: false` so the app clears its queue. 422 for a session that can never be valid (the app drops it); 500 (the app retries) when the setting or the write fails, so nothing is stored against an unreadable opt-out |
| GET / PUT | `/preference` | `{ collect: boolean }`. No setting stored means collecting |

## Tables

- `listening_sessions`: one row per play session. `item_uuid` is the app's uuid, not a foreign key: free users' items
  aren't on the server, and items get deleted or merged (`library_item_merges`) after they were played. Title, author
  and duration are copied at play time.
- `listening_settings`: the opt-out, one row per user who chose.

Both are hard-deleted with the account, through the module's `deleteUserData`.

## Files

| File | Role |
|------|------|
| `index.ts` | The `AppModule` the app registers: base path, router factory, account-deletion hook |
| `ListeningRouter.ts` | Routes, signed-in check, body validation |
| `ListeningController.ts` | HTTP handlers |
| `ListeningService.ts` | Opt-out, de-duplication within a batch, mapping to rows |
| `ListeningDB.ts` | Every query against the two tables |
| `validation.ts` | zod schemas and body types |
| `__tests__/` | Validation and service tests (DB tests run in the shared test transaction) |

## Dropping or swapping it

1. Remove `listeningModule` from `src/modules/index.ts` (routes unmount; account deletion stops calling it).
2. Delete this folder.
3. Add a migration that drops `listening_settings` and `listening_sessions` (never delete the existing migration:
   databases have already run it).

To swap it, register another `AppModule` with `basePath: '/stats'` and the same route contract.

## Planned

A nightly `listening_daily` rollup (local day and hour from `started_at + utc_offset_minutes`, merged uuids resolved)
and a yearly `wrapped_snapshots` table, both inside this module.
