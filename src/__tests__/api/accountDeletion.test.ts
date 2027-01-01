import { describe, it, expect, beforeAll, beforeEach, afterAll, jest } from '@jest/globals';
import express from 'express';
import { Server } from 'http';
import request from 'supertest';
import { randomUUID } from 'crypto';

// Apple's answer for the token the app sends: who is signing in
const mockVerifyAppleToken = jest.fn<(params: { idToken: string }) => Promise<{ sub: string; email: string }>>();
jest.mock('verify-apple-id-token', () => ({
  __esModule: true,
  default: (params: { idToken: string }) => mockVerifyAppleToken(params),
}));

/* eslint-disable import/first */
import authMiddleware from '../../api/middlewares/auth';
import { handleError } from '../../api/middlewares/error';
import router from '../../api/RouterHttp';
import { getDb, createTestLibraryItem, createTestSubscriptionEvent } from '../setup';

/**
 * Deleting an account, through the real routes. They read and write on their own
 * connections, outside the test's transaction, so the rows are committed and
 * removed at the end.
 */
describe('a deleted account', () => {
  const GONE = {
    message: 'This BookPlayer account no longer exists. Sign out, then sign in again to keep syncing.',
    error: 'not_subscribed',
    reason: 'account_deleted',
  };
  const DELETED = { message: 'The account has been successfully deleted' };

  let app: Server;
  let apple: { sub: string; email: string };
  const subs: string[] = [];

  beforeAll(async () => {
    process.env.SYNC_AUDIT_ENABLED = 'true';
    const api = express();
    api.use(express.json());
    api.use(authMiddleware);
    api.use('/v1', router);
    api.use(handleError);
    // On 127.0.0.1 itself: given an app, supertest listens on every address, and a program
    // that already holds the same port on 127.0.0.1 answers in its place (on a Mac)
    await new Promise<void>((resolve) => {
      app = api.listen(0, '127.0.0.1', resolve);
    });
    mockVerifyAppleToken.mockImplementation(async () => apple);
  });

  beforeEach(() => {
    const id = randomUUID();
    apple = { sub: `apple-${id}`, email: `Jane.${id}@Example.com` };
    subs.push(apple.sub);
  });

  afterAll(async () => {
    delete process.env.SYNC_AUDIT_ENABLED;
    await new Promise((resolve) => app.close(resolve));
    const db = getDb();
    const users = (await db('users').whereIn('external_id', subs).select('id_user')).map((u) => u.id_user);
    for (const table of ['sync_operations', 'user_preferences', 'library_items', 'webauthn_challenges', 'auth_methods', 'user_devices']) {
      await db(table).whereIn('user_id', users).del();
    }
    await db('users').whereIn('id_user', users).del();
    await db('subscription_events').whereIn('original_app_user_id', subs).del();
  });

  const signIn = async () => {
    const res = await request(app).post('/v1/user/login').send({ token_id: 'from-apple' });
    expect(res.status).toBe(200);
    return res.body.token as string;
  };
  const as = (token: string) => ({ Authorization: `Bearer ${token}` });
  const userOf = async (token: string) => (await request(app).get('/v1/user').set(as(token))).body.user;

  // A subscriber with one book, signed in
  const subscriber = async () => {
    await createTestSubscriptionEvent(getDb() as never, {
      original_app_user_id: apple.sub,
      type: 'INITIAL_PURCHASE',
      expiration_at_ms: Date.now() + 86_400_000,
      entitlement_ids: ['pro'],
    });
    const token = await signIn();
    const { id_user } = await userOf(token);
    const book = await createTestLibraryItem(getDb() as never, { user_id: id_user, key: 'Dune.mp3' });
    return { token, id_user, book };
  };
  const rename = (token: string, uuid: string, title: string) =>
    request(app).post('/v1/library').set(as(token)).send({ relativePath: 'Dune.mp3', uuid, title });
  const saveSort = (token: string, sort: string) =>
    request(app).patch('/v1/user/preferences').set(as(token)).send({ entries: [{ key: 'library_sort:root', value: { sort } }] });
  // The sync log is written after the answer
  const syncLog = async (user_id: number) => {
    await new Promise((resolve) => setTimeout(resolve, 200));
    return getDb()('sync_operations').where({ user_id });
  };

  it('stops syncing on every device at once, and keeps its rows for the nightly erase', async () => {
    const { token, id_user, book } = await subscriber();
    const tablet = await signIn();
    expect((await rename(tablet, book.uuid, 'Dune, renamed')).status).toBe(200);
    expect((await saveSort(tablet, 'title')).status).toBe(200);
    expect(await syncLog(id_user)).toHaveLength(1);

    const deleted = await request(app).delete('/v1/user/delete').set(as(token));
    expect([deleted.status, deleted.body]).toEqual([200, DELETED]);

    // The tablet is still signed in. An empty listing would make Android remove its books
    const answers = [
      await request(app).get('/v1/library').query({ relativePath: '' }).set(as(tablet)),
      await rename(tablet, book.uuid, 'Dune, too late'),
      await request(app).get('/v1/user/preferences').set(as(tablet)),
      await saveSort(tablet, 'author'),
    ];
    for (const res of answers) expect([res.status, res.body]).toEqual([400, GONE]);

    const [item] = await getDb()('library_items').where({ user_id: id_user });
    expect(item).toMatchObject({ title: 'Dune, renamed', active: true });
    expect(await getDb()('user_preferences').where({ user_id: id_user })).toMatchObject([{ value: { sort: 'title' } }]);
    // The refused rename isn't logged: it carries a book's title, and the apps repeat it
    expect(await syncLog(id_user)).toHaveLength(1);
  });

  it('answers a second delete like the first, and leaves the date alone', async () => {
    const { token, id_user } = await subscriber();
    await request(app).delete('/v1/user/delete').set(as(token));
    const before = await getDb()('users').where({ id_user }).first();

    const again = await request(app).delete('/v1/user/delete').set(as(token));

    expect([again.status, again.body]).toEqual([200, DELETED]);
    expect(await getDb()('users').where({ id_user }).first()).toEqual(before);
  });

  it('really deletes an account that was deleted before there was a date, and stayed in use', async () => {
    const { token, id_user } = await subscriber();
    await getDb()('users').where({ id_user }).update({ active: false });
    expect((await saveSort(token, 'title')).status).toBe(200);

    const deleted = await request(app).delete('/v1/user/delete').set(as(token));

    expect([deleted.status, deleted.body]).toEqual([200, DELETED]);
    expect((await getDb()('users').where({ id_user }).first()).deleted_at).not.toBeNull();
    expect((await saveSort(token, 'author')).body).toEqual(GONE);
  });

  it('can sign up again with the same Apple ID, and only the new sign-in works', async () => {
    const { token: oldToken, id_user: oldId } = await subscriber();
    await request(app).delete('/v1/user/delete').set(as(oldToken));

    // Apple sends the address in another case: a database built from the migrations
    // alone still has the original unique index on `email`, deleted accounts included.
    // The app sends the old token along, as an iPhone that had BookPlayer removed does
    apple = { ...apple, email: apple.email.toLowerCase() };
    const res = await request(app).post('/v1/user/login').set(as(oldToken)).send({ token_id: 'from-apple' });
    expect(res.status).toBe(200);

    const user = await userOf(res.body.token);
    expect(user.id_user).not.toBe(oldId);
    expect((await request(app).get('/v1/user/preferences').set(as(res.body.token))).status).toBe(200);
    expect((await request(app).get('/v1/user/preferences').set(as(oldToken))).body).toEqual(GONE);
  });

  it("doesn't vouch for an email on passkey sign-up", async () => {
    const { token } = await subscriber();
    await request(app).delete('/v1/user/delete').set(as(token));
    const options = () => request(app).post('/v1/passkey/register/options');
    const body = { email: 'someone.else@example.com' };

    const withOldToken = await options().set(as(token)).send(body);

    expect(withOldToken.status).toBe(422);
    expect(withOldToken.body).toEqual((await options().send(body)).body);
  });
});
