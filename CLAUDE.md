# BookPlayer API - Developer Guide

This document provides a comprehensive overview of the BookPlayer API backend for new developers.

## Quick Start

```bash
# Install dependencies
yarn install

# Set up environment (copy and edit)
cp development.env.template .development.env

# Run in development mode (auto-reload)
yarn dev

# Server runs at http://localhost:5003
# Health check: GET /v1/status
```

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    Express Application                       │
│      (Auth, CORS, Helmet, Compression, Version middlewares) │
└────────────────────────────┬────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│                  Router Layer (/src/api/)                   │
│          UserRouter │ PasskeyRouter │ LibraryRouter         │
└────────────────────────────┬────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│             Controller Layer (/src/controllers/)            │
│    Handle HTTP request/response, call services              │
└────────────────────────────┬────────────────────────────────┘
                             │
                             ▼
┌─────────────────────────────────────────────────────────────┐
│              Service Layer (/src/services/)                 │
│    Business logic, database queries, external APIs          │
└────────────────────────────┬────────────────────────────────┘
                             │
              ┌──────────────┼──────────────┐
              ▼              ▼              ▼
         PostgreSQL       Redis         External
          (Knex)        (Cache)      (AWS, Apple,
                                     RevenueCat)
```

## Project Structure

```
src/
├── main.ts                 # Entry point (loads env, then `new Server().run()`)
├── server.ts               # Express app setup
├── config/
│   └── envs.ts            # Environment validation
├── api/
│   ├── RouterHttp.ts      # Main router (mounts all routes)
│   ├── UserRouter.ts      # /v1/user routes
│   ├── PasskeyRouter.ts   # /v1/passkey routes
│   ├── LibraryRouter.ts   # /v1/library routes
│   ├── RetentionMessagingRouter.ts  # /v1/retention routes
│   └── middlewares/
│       ├── auth.ts        # JWT validation
│       ├── version.ts     # Reads which app and version sent the request
│       └── subscription.ts # Subscription check
├── controllers/           # HTTP handlers
├── services/              # Business logic
│   └── db/                # DB classes — one per aggregate (UserDB, LibraryDB, etc.)
├── types/                 # Type definitions (including http.ts for IRequest/IResponse/INext)
├── database/
│   ├── index.ts          # Knex connection
│   └── migrations/       # Database migrations
└── utils/                # Shared utilities
```

## Dependency Injection

No framework, no decorators, no composition root. Two conventions:

1. **`logger` is a shared singleton** exported from `src/services/LoggerService.ts`. Every class that logs imports it and assigns it as a `readonly` field:
   ```typescript
   import { logger } from './LoggerService';

   export class MyService {
     private readonly _logger = logger;
   }
   ```
   (Field initializer, not a constructor param. One Winston instance for the whole process.)

2. **Other deps are constructor params with default factory values.** Production callers pass nothing; tests can pass mocks:
   ```typescript
   constructor(
     private _userService: UserServices = new UserServices(),
     private _emailService: EmailService = new EmailService(),
   ) {}
   ```

This matches the pattern used in core-api (`Karta/core-api/src/controllers/dispute-controller.ts:32-46`, `Karta/core-api/src/services/stripe-service.ts:24`).

## Layered Architecture

Three layers — controllers → services → DB classes:

- **DB classes** (`src/services/db/`) — Each wraps a single aggregate (e.g. `UserDB` for users/devices/params/events/auth_methods; `LibraryDB` for library_items/bookmarks). They own every `this.db('table')` call. Methods are camelCase (`getUser`, `insertUser`, `softDeleteUser`), accept optional `trx?: Knex.Transaction`, and return `null` on error after logging.
- **Services** (`src/services/`) — Own business logic, orchestration, and cross-DB transactions. Call DB classes for queries; never touch `this.db('table')` directly. Services may still hold `private db = database` solely to start transactions (`this.db.transaction()`) that span multiple DB classes.
- **Controllers** (`src/controllers/`) — HTTP handlers. Call services for business operations. For simple query-only reads, they may hold a DB class field directly (e.g., `LibraryController._libraryDB`) — matches `core-api/src/controllers/stripe-controller.ts:16` precedent.

Every method is camelCase. Class names stay PascalCase (`UserDB`, `LibraryService`). Log origins use `ClassName.methodName` format.

### Adding a New Service

1. **Create the DB class** (`src/services/db/MyDB.ts`) if the tables aren't already owned by an existing one:
```typescript
import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../LoggerService';

export class MyDB {
  private readonly _logger = logger;
  private db = database;

  async getById(id: number, trx?: Knex.Transaction): Promise<MyRow | null> {
    try {
      const db = trx || this.db;
      return (await db('my_table').where({ id }).first()) || null;
    } catch (err) {
      this._logger.log({
        origin: 'MyDB.getById',
        message: err.message,
        data: { id },
      });
      return null;
    }
  }
}
```

2. **Create the service** (`src/services/MyService.ts`) that composes DB + other deps:
```typescript
import { logger } from './LoggerService';
import { MyDB } from './db/MyDB';

export class MyService {
  private readonly _logger = logger;

  constructor(private _myDB: MyDB = new MyDB()) {}

  async doSomething(id: number): Promise<Result> {
    try {
      const row = await this._myDB.getById(id);
      // orchestrate, call external APIs, etc.
      return result;
    } catch (err) {
      this._logger.log({
        origin: 'MyService.doSomething',
        message: err.message,
        data: { id },
      });
      return null;
    }
  }
}
```

3. **Inject in a controller** — add constructor params with defaults (both for the service and, if the controller needs raw reads, the DB class):
```typescript
import { MyService } from '../services/MyService';
import { MyDB } from '../services/db/MyDB';

export class MyController {
  private readonly _logger = logger;

  constructor(
    private _myService: MyService = new MyService(),
    private _myDB: MyDB = new MyDB(),
  ) {}
}
```

No composition file to update — each class self-instantiates its deps. `main.ts` just does `new Server().run()`.

**Notes:**
- `constructor(private _foo: Foo = new Foo())` is TypeScript **parameter-property** sugar plus a default value. Method bodies keep `this._foo.x()` unchanged.
- Controller handler signatures are `async method(req: IRequest, res: IResponse): Promise<IResponse>`. The router wraps calls with `.catch(next)` for error handling; controllers don't accept `next` unless they actually use it (see `PasskeyController` for the exception).
- Tests instantiate services with no args (all constructor params have defaults), then assign mocks to private fields. For DB classes the test typically swaps the internal `db` to the test transaction:
  ```typescript
  const service = new MyService();
  (service as any)._logger = mockLogger;
  (service as any)._myDB.db = getTestTransaction();  // test tx on the DB instance
  (service as any)._myDB._logger = mockLogger;
  ```
  Alternatively, pass a mock DB through the constructor: `new MyService(mockMyDB)`.

## Request Flow

### 1. Middleware Pipeline (server.ts)

```typescript
app.use(jsonBody);                     // Parse JSON, 100 KB (POST /v1/library/status and /uuids parse their own 5 MB body)
app.use(compress());                   // Gzip compression
app.use(helmet());                     // Security headers
app.use(authMiddleware);              // JWT validation → sets req.user
app.use(appVersion);                  // x-app-version → sets req.app_version
app.use('/v1', routerHttp.get());     // Mount routes
app.use(handleError);                 // Global error handler
```

### 2. Auth Middleware

The auth middleware (`src/api/middlewares/auth.ts`):
- Extracts JWT from the `Authorization: Bearer <token>` header (there is no cookie session)
- Verifies signature with `APP_SECRET`
- Sets `req.user = { id_user, email, external_id, time }`
- Non-blocking: continues even if token is invalid
- Reads `users.deleted_at` on every signed-in request, since tokens never expire. A deleted account's token counts as no
  token, with `req.accountDeleted = true`; a failed read is a 500, never "the account exists" (`docs/account-deletion.md`)

### 3. Controller Pattern

```typescript
export class UserController {
  private readonly _logger = logger;

  constructor(
    private _userService: UserServices = new UserServices(),
  ) {}

  public async InitLogin(req: IRequest, res: IResponse): Promise<IResponse> {
    try {
      const { token_id } = req.body;

      // Validation
      if (!token_id) {
        return res.status(422).json({ message: 'Token required' });
      }

      // Business logic via service
      const user = await this._userService.verifyToken(token_id);

      // Response
      return res.json({ email: user.email, token: user.token });
    } catch (err) {
      this._logger.log({ origin: 'UserController.initLogin', message: err.message });
      return res.status(400).json({ message: err.message });
    }
  }
}
```

## Database (Knex + PostgreSQL)

### Connection

Queries live in **DB classes** under `src/services/db/`. Each DB class holds the Knex connection as a field initializer:

```typescript
import { Knex } from 'knex';
import database from '../../database';
import { logger } from '../LoggerService';

export class MyDB {
  private readonly _logger = logger;
  private db = database;

  async getUser(email: string, trx?: Knex.Transaction) {
    const db = trx || this.db;
    return db('users').where({ email, active: true }).first();
  }
}
```

Services consume DB classes — they don't query directly:

```typescript
export class MyService {
  private _myDB = new MyDB();

  async findUser(email: string) {
    return this._myDB.getUser(email);
  }
}
```

### Common Query Patterns

```typescript
// Simple select
const user = await db('users').where({ id_user }).first();

// Insert with returning
const [newUser] = await db('users')
  .insert({ email, password: '' })
  .returning('*');

// Update
await db('users')
  .where({ id_user })
  .update({ active: false, updated_at: new Date() });

// Join
const items = await db('library_items as li')
  .select('li.*', 'b.note')
  .leftJoin('bookmarks as b', 'li.id', 'b.library_item_id')
  .where({ 'li.user_id': userId });

// Transaction — started in a service, threaded through multiple DB classes
const tx = await this.db.transaction();
try {
  await this._userDB.insertUser({ email, password: '' }, tx);
  await this._userDB.insertSubscriptionParam(user_id, subscription, tx);
  await tx.commit();
} catch (err) {
  await tx.rollback();
  throw err;
}
```

### Migrations

```bash
# Create migration
npx knex migrate:make migration_name

# Run migrations
npx knex migrate:latest

# Rollback
npx knex migrate:rollback
```

## API Endpoints

### User Routes (`/v1/user`)

| Method | Path | Description | Auth |
|--------|------|-------------|------|
| GET | `/` | Check auth status | Optional |
| POST | `/login` | Apple or Google ID token login (the token's issuer picks the verifier) | No |
| GET | `/logout` | Logout | Yes |
| POST | `/second_onboarding` | Onboarding flow | Yes |
| POST | `/events` | Track user events | Yes |
| POST | `/revenuecat` | Subscription webhook | Header |
| DELETE | `/delete` | Close the account; its data is erased 7 days later by a nightly job (`docs/account-deletion.md`). Answers success again when it's already deleted | Yes |

### Passkey Routes (`/v1/passkey`)

| Method | Path | Description | Auth |
|--------|------|-------------|------|
| POST | `/register/options` | Get registration challenge | Yes |
| POST | `/register/verify` | Complete registration | Yes |
| POST | `/auth/options` | Get auth challenge | No |
| POST | `/auth/verify` | Complete authentication | No |
| GET | `/devices` | List user's passkeys | Yes |
| DELETE | `/devices/:id` | Delete passkey | Yes |
| PUT | `/devices/:id` | Rename passkey | Yes |

### Library Routes (`/v1/library`)

Uploads of a book's file go through the `/upload/*` multipart routes (contract and client error handling in
`docs/multipart-uploads.md`). The single presigned PUT from `PUT /` stays for clients that predate them; for those,
`POST /` ignores `synced:true` on a book whose object is missing, on every tier (and still answers 200): `synced`
means "the file is in S3", and those clients confirm even when S3 rejected the PUT, as LITE clients do for files they
never upload.

All routes require auth + an active subscription (`checkSubscription`); most also require `requireCloudData`.

A uuid that was merged into another item (two items at one key are one item: `docs/same-name-merges.md`) resolves
to that item wherever the server looks an item up by uuid, except `POST /status`, which keeps reporting it unknown
so the apps re-match it by path and take the survivor's uuid. Merges are recorded wherever an item lands on a key
the same kind of item holds: `PUT /` (an upload under a uuid with no row of its own, or whose own row is elsewhere),
and every key rewrite (`/move`, `/rename`, `/folder_in_out`, upload-as-move; contents merge one level down). Those
routes answer `conflicts: [{ key: <uuid sent or stored>, uuid: <uuid kept> }]` (the `POST /uuids` shape) next to
their usual body, empty when nothing merged. A book meeting a container never merges.

| Method | Path | Purpose |
|--------|------|---------|
| GET | `/` | List / resolve items. **`uuid` names the item; a trailing `/` on `relativePath` asks for its contents.** A valid uuid is authoritative (not found → `[]`, no path fallback); a folder or bound book resolved by uuid with a trailing slash lists its children by the *server-side* key. No uuid → path lookup. `sign=true` presigns URLs (PRO only). A failed DB read is a 500, never an empty library. |
| POST / PUT / DELETE | `/` | Update metadata / upload metadata / soft-delete an item and its true children (bounded, escaped key match). POST and PUT bodies are validated with zod (`src/validation/libraryItem.ts`): every metadata field optional, unknown keys stripped, so `source_path` — and `synced` on PUT — can't be written by a client. Both apps retry a failed sync job forever, so keep those schemas matching what they send (the fixtures in `src/__tests__/validation/libraryItem.test.ts`). A POST played before the stored play (`lastPlayDateTimestamp` older than the row's `last_play_date`) still answers 200 and applies everything except its position, progress, finished flag and play time, so a late queued update can't overwrite a newer play from another device. A POST's `relativePath` only finds the item when no uuid does; it never moves it (only `/move`, `/rename`, `/folder_in_out` and upload-as-move do), so a device that hasn't caught up with a move or rename made elsewhere can't put the item back where it was. |
| GET | `/last_played` | Resume item, or `null` when nothing has been played; 500 on a failed read |
| PUT / DELETE | `/external` | Link / unlink an external resource (Jellyfin, Audiobookshelf, …) |
| POST | `/move`, `/rename` | Key rewrites (order changes arrive as per-item metadata updates; there is no reorder endpoint) |
| DELETE | `/folder_in_out` | Merge a folder's children out and remove it |
| GET / POST | `/bookmarks` | List bookmarks |
| PUT | `/bookmark` | Upsert a bookmark |
| POST | `/thumbnail_set` | Presign a thumbnail upload |
| POST | `/upload/start` | Open a multipart upload for a book's file (S3 PRO gate); answers `exists` and heals the row when the object is already there |
| POST / GET | `/upload/parts` | Presign part URLs (≤32 per request) / list the parts S3 holds, to resume |
| POST | `/upload/complete` | Complete from S3's own part list and set `synced=true` (and `downloaded` on a media-server book's external resources) — the only confirmation a multipart upload gets; safe to retry |
| POST | `/upload/abort` | Abort; succeeds when the upload or row is already gone |
| GET | `/keys` | Synced keys (**deprecated**: still served for shipped builds' first-sync / tier-change pass; new clients use `/status`) |
| POST | `/uuids` | Match client uuids to rows: up to 1,000 path → uuid pairs, parsed by the route with a 5 MB limit after `checkSubscription` and `requireCloudData` (1,000 pairs at the average 72-byte path are about 114 KB, over the 100 KB default) |
| POST | `/status` | The missing-items pass: of the client's uuids (the whole library, one body, parsed by the route with a 5 MB limit after `checkSubscription` and `requireCloudData`; `jsonBody` keeps every route but this one and `/uuids` at 100 KB), which no row has, active or deleted (`unknown`: register them), and which are active books with no file in S3 (`unsynced`: upload them by uuid). Contract in `docs/multipart-uploads.md` |

### Retention Routes (`/v1/retention`)

| Method | Path | Description | Auth |
|--------|------|-------------|------|
| POST | `/` | Apple retention webhook | Apple JWS |

## Authentication Methods

### 1. Apple Sign-In

```typescript
// iOS app sends Apple ID token
POST /v1/user/login
{ "token_id": "eyJ..." }

// Backend verifies with Apple, creates/finds user
// Returns JWT token
{ "email": "user@icloud.com", "token": "eyJ..." }
```

### 2. Passkey (WebAuthn)

```typescript
// Registration
POST /v1/passkey/register/options  // Get challenge
POST /v1/passkey/register/verify   // Submit attestation

// Authentication
POST /v1/passkey/auth/options      // Get challenge (with email)
POST /v1/passkey/auth/verify       // Submit assertion
```

### 3. Email Verification

```typescript
// Request code
POST /v1/user/email/verify { "email": "user@example.com" }

// Verify code
POST /v1/user/email/confirm { "email": "...", "code": "123456" }
```

## External Services

### AWS S3

```typescript
// constructor(private _s3: S3Service) {}

// List objects
const items = await this._s3.listObjects(prefix);

// Get presigned URL (60s expiry)
const url = await this._s3.getPresignedUrl(key);

// Check existence
const exists = await this._s3.objectExists(key);
```

### Downloads through CloudFront

With `sign=true`, listings (PRO) and the resume item carry a link per book and cover. `LibraryService.downloadSigner`
decides who signs them: CloudFront (`CloudFrontService`) for a request that says which app version sent it, S3 for the
rest and when the signing key is missing or unreadable. Uploads always go straight to S3.

An app says so in the `x-app-version` header, as `name/X.Y.Z`: `ios/6.2.0`, `watchos/…`, `android/…`, `wearos/…`, `web/…`
or `desktop/…` (`appVersion` in `version.ts` puts it in `req.app_version`). Each app starts sending it in the release that
is ready for CloudFront links, so there is no list of versions to keep. To go back to S3 links:

- **Everyone:** remove `CLOUDFRONT_URL` from `docker/ecs/task-definition.json` and deploy.
- **One bad release:** add a condition on its name and version to `downloadSigner` and deploy. Builds made between releases
  carry the last release's number, so raise that app's number on its main branch before testing the fix.

CloudFront links already given out keep working for up to 7 days. S3's are signed for 7 days too, but stop within hours,
when the ECS role credentials that signed them rotate. CloudFront answers 403, not 404, for a file that isn't in the bucket.

### Redis Cache

```typescript
// constructor(private _cache: RedisService) {}

// Store object
await this._cache.setObject('key', { data }, ttlSeconds);

// Retrieve
const data = await this._cache.getObject('key');

// Delete
await this._cache.deleteObject('key');
```

### RevenueCat

```typescript
// Webhook handling (SubscriptionService)
const event = req.body.event as RevenuecatEvent;
const user = await this._subscriptionService.ParseNewEvent(event);
await this._subscriptionService.GetAndUpdateSubscription(user);

// Check subscription status
const hasSubscription = await this._subscriptionService.HasInAppPurchase(rc_id);
```

**When Pro ends** (`GlacierMigrationService`, on every EXPIRATION webhook): the user's S3 files are archived to Deep
Archive through a lifecycle rule, and nothing un-archives them. A failed payment waits 60 days first and a Google Play
pause 100, so people who come back find their library. Everything else archives right away. A wait is an open
`glacier_migrations` row (`rule_cleaned_up = false`) with `direction` `billing_wait` / `pause_wait`, starting at
`created_at`; no file has moved. A `to_glacier` row is a real archive, unless its rule id is `manual-hold-*`: that one is
added by hand, and while open it keeps the user from being archived. The same webhooks also archive the waits that have
run out, after asking RevenueCat again.

## Error Handling

### Service Level

```typescript
async DoSomething(): Promise<Result | null> {
  try {
    // Logic
    return result;
  } catch (err) {
    this._logger.log({
      origin: 'ServiceName.DoSomething',
      message: err.message,
      data: { relevantData }
    });
    return null;  // Return null on error
  }
}
```

**Exception — reads whose empty result clients treat as authoritative.** `LibraryService.getLibrary`,
`getLastItemPlayed` and `getItemsStatus` throw `LibraryLookupError` when a DB read fails instead of returning `null`
or `[]`: sync clients reconcile deletions (items, server links) against a listing, and register whatever the status
read calls unknown, so a failed read must never look like an empty library. DB classes still return `null` on error; the service turns
that `null` into the throw. `GET /`, `GET /last_played` and `POST /status` map it to a 500 the clients retry — with
one deliberate exception: on the root listing the resume item is best-effort, so the controller logs
a `getLastItemPlayed` failure and omits the `lastItemPlayed` key (absent = unavailable this time,
`null` = nothing played yet) rather than failing a listing that has already succeeded. Use the same
shape for any new read with that property; keep "return null" everywhere else.

### Controller Level

```typescript
public async Handler(req: IRequest, res: IResponse): Promise<IResponse> {
  try {
    // Validation
    if (!req.body.required) {
      return res.status(422).json({ message: 'Field required' });
    }

    // Business logic
    const result = await this._service.DoSomething();

    if (!result) {
      return res.status(400).json({ message: 'Operation failed' });
    }

    return res.json(result);
  } catch (err) {
    this._logger.log({ origin: 'Handler', message: err.message }, 'error');
    return res.status(500).json({ message: 'Internal error' });
  }
}
```

### HTTP Status Codes

| Code | Usage |
|------|-------|
| 200 | Success |
| 400 | Bad request / Operation failed |
| 403 | Forbidden (auth failed) |
| 404 | `item_not_found` (library routes) |
| 409 | Conflict (duplicate) |
| 422 | Validation error |
| 500 | Server error |

### Error codes (`error`)

A 4xx that can never succeed as sent carries a stable machine-readable code next to the message:
`{ message, error }` (`src/types/apiError.ts`, and `UploadErrorCode` for `/upload/*`). It's the key the passkey
routes already used, and iOS decodes it into `networkErrorWithCode`. Both apps retry a failed sync task forever, so
the code is what lets them stop and show the failure; a 4xx without one keeps being retried. Throw an `ApiError`
from services and let the controller's `sendLibraryError` answer it.

| error | HTTP | Meaning |
|---|---|---|
| `not_subscribed` | 400 | `checkSubscription` failed, confirmed by RevenueCat. If RC couldn't be reached, the same 400 goes out without the code. With `reason: "account_deleted"`, the account no longer exists: the released apps know this code and stop, and `message` tells the person to sign in again |
| `tier_required` | 403 | Subscribed, but not on a tier with this feature, confirmed live by RevenueCat; same rule when RC is unreachable |
| `item_not_found` | 404 | No row, active or deleted, has the uuid (or, without one, the key) the request names. An item the user **deleted** answers success with nothing changed (its intent no longer applies), checked through `LibraryService.confirmDeleted` |
| `uuid_conflict` | 409 | `PUT /`: the uuid already belongs to an item of a different type |
| `invalid_request` | 422 | Failed body validation (`validateBody`) |

Removals of something already gone answer success: deleting a bookmark, unlinking an external resource, or
`folder_in_out` on a folder that isn't there. So does linking an external resource (`PUT /external`) to an item the
server doesn't have, deleted or never registered (`content: {}`, nothing stored): the apps can queue a link before
the item itself (a Hardcover match made while the item's registration waits), that link can never apply, and an
`item_not_found` would hold their sync queue behind it; registering the item sends its links again. A failed DB read on these routes is a 500 (`LibraryLookupError`), never
a "not found" the apps would stop on. The audit log doesn't record `not_subscribed` / `tier_required` rejections: they are
the same stuck task retrying every 5 seconds, and RevenueCat answers the account's state.

## Logging

```typescript
// constructor(private _logger: LoggerService) {}

// Info (default)
this._logger.log({
  origin: 'ClassName.methodName',
  message: 'What happened',
  data: { userId, action }
});

// Error
this._logger.log({
  origin: 'ClassName.methodName',
  message: err.message,
  data: { context }
}, 'error');

// Warning
this._logger.log({
  origin: 'ClassName.methodName',
  message: 'Warning message'
}, 'warn');
```

**Note:** Sensitive fields (`password`, `token`, `secret`, `authorization`) are automatically redacted.

## Testing

```bash
# Run all tests
yarn test

# Watch mode
yarn test:watch

# Coverage report
yarn test:coverage
```

### Test Structure

```typescript
// src/__tests__/services/MyService.test.ts
import { MyService } from '../../services/MyService';

describe('MyService', () => {
  let service: MyService;

  beforeEach(async () => {
    service = new MyService();
    // Setup mocks
  });

  afterEach(async () => {
    // Cleanup
  });

  it('should do something', async () => {
    const result = await service.DoSomething('param');
    expect(result).toBeDefined();
  });
});
```

## Environment Variables

### Required

| Variable | Description |
|----------|-------------|
| `NODE_ENV` | development / production |
| `API_PORT` | Server port (default: 5003) |
| `DB_HOST` | PostgreSQL host |
| `DB_PORT` | PostgreSQL port (optional, default `5432`; the deploy's migration step sets it to its tunnel port) |
| `DB_SSL_CA` | Optional path to a CA bundle; when set, knex (migrations) verifies the server certificate against it |
| `DB_SSL_SERVERNAME` | Optional TLS server name to verify (default `DB_HOST`); the RDS endpoint when connecting through a tunnel |
| `DB_USER` | PostgreSQL user |
| `DB_PASSWORD` | PostgreSQL password |
| `DB_DATABASE` | PostgreSQL database name |
| `APP_SECRET` | JWT signing secret |
| `S3_BUCKET` | AWS S3 bucket name |
| `S3_REGION` | AWS S3 region |
| `APPLE_CLIENT_ID` | Apple Sign-In client ID |
| `REVENUECAT_HEADER` | RevenueCat webhook header |
| `REVENUECAT_API` | RevenueCat API URL |
| `REVENUECAT_KEY` | RevenueCat API key |

### Optional

| Variable | Description |
|----------|-------------|
| `LOG_LEVEL` | debug / info / warn / error |
| `REDIS_URL` | Redis connection URL |
| `WEB_ORIGINS` | Comma-separated origins of our web apps: they may call this API from a browser (CORS), and complete passkey ceremonies besides `https://<WEBAUTHN_RP_ID>` and `ANDROID_RELEASE_HASH`; production sets `https://web.bookplayer.app` (which keeps `WEBAUTHN_RP_ID=bookplayer.app`, so its passkeys are the ones iOS and Android use). Each entry must be a bare `https` origin (no path or trailing slash); `http://localhost:<port>` is allowed only outside production. A malformed entry fails the boot |
| `UPLOAD_PART_URL_TTL_SECONDS` | Development only (ignored when `NODE_ENV=production`): multipart part-URL lifetime (default and max 604800), to test expired URLs |
| `CLOUDFRONT_URL` | Base URL of the distribution that serves the library bucket, with `https://` and no trailing slash. Without all three `CLOUDFRONT_*` values every download link is an S3 one |
| `CLOUDFRONT_KEY_PAIR_ID` | Id of the public key in the distribution's key group |
| `CLOUDFRONT_PRIVATE_KEY` | Its private half, PEM (ECDSA P-256 or RSA 2048) |

## Common Tasks

### Adding a New Endpoint

Routers are `express.Router()` modules (not classes): the file instantiates the controller at module scope and registers route handlers against it.

1. Add a route handler in the appropriate router file — `src/api/*Router.ts`:
   ```typescript
   MyRouter.post('/my-endpoint', checkSubscription, (req, res, next) =>
     controller.myMethod(req, res).catch(next),
   );
   ```
2. Add the controller method (`src/controllers/*Controller.ts`) — signature is `async myMethod(req: IRequest, res: IResponse): Promise<IResponse>`. camelCase only.
3. Add a service method if the endpoint needs orchestration beyond a plain DB read (`src/services/*Service.ts`). camelCase only.
4. Add query methods to the appropriate DB class (`src/services/db/*DB.ts`) — every `db('table')` call lives here. camelCase, optional `trx?: Knex.Transaction` for composition.

Middlewares are plain exported functions (not classes) — import them by name and pass them straight to `router.use(...)` or the route call, e.g. `checkSubscription`, `appVersion`.

### Adding a New Database Table

1. Create migration: `npx knex migrate:make create_table_name`
2. Define schema in migration file
3. Run migration: `npx knex migrate:latest`
4. Add TypeScript types in `src/types/`
5. If it holds anything about a person, add it to the nightly erase of deleted accounts (`docs/account-deletion.md`)

### Adding a New Environment Variable

1. Add to `development.env.template`
2. Add validation in `src/config/envs.ts` if required
3. For production: Add to AWS Secrets Manager
4. For ECS: Add to `docker/ecs/task-definition.json`

## Deployment

See `docker/ecs/README.md` for deployment instructions.

**Quick deploy:**
1. Push changes to repository
2. Go to GitHub Actions → "Deploy to ECS" → Run workflow

## Key Technologies

| Technology | Version | Purpose |
|------------|---------|---------|
| Node.js | 24.x (LTS; `.nvmrc`) | Runtime |
| TypeScript | 4.5.5 | Language |
| Express | 4.17.2 | HTTP framework |
| Knex.js | 1.0.2 | Database query builder |
| PostgreSQL | - | Database |
| Redis | 4.3.0 | Caching |
| Jest | 29.7.0 | Testing |
| Winston | 3.9.0 | Logging |

## Naming Conventions

| Type | Convention | Example |
|------|------------|---------|
| Services | PascalCase | `UserServices` |
| Controllers | PascalCase + Controller | `UserController` |
| Routers | PascalCase + Router | `UserRouter` |
| Methods (services) | camelCase | `getUser`, `addNewUser` |
| Methods (controllers) | camelCase | `initLogin`, `deleteAccount` |
| Private properties | `_` prefix | `_userService`, `_logger` |
| Database tables | snake_case | `user_params`, `library_items` |
| Environment vars | SCREAMING_SNAKE | `DB_HOST`, `APP_SECRET` |
