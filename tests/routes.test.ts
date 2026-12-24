import { afterAll, describe, expect, test, vi } from 'vitest';
import { POST as reset } from '@/app/api/w/[ws]/practice/reset/route';
import { POST as receive } from '@/app/in/[token]/route';
import { database } from '@/lib/db';
import { openAppAlert } from '@/lib/engine/alerts';
import { count, json, sendEvent, stripeHeaders, untilSleeping, withTrigger } from './engine-helpers';
import { createStore, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

// The routes themselves, called as Next.js calls them, on their own connections to the test database.

const pool = useDatabase();
const url = testDatabaseUrl();
vi.stubEnv('DATABASE_URL', url);
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});

const post = (token: string, raw: Buffer, headers = new Headers({ 'content-type': 'application/json' })) =>
  receive(new Request(`http://backstop.test/in/${token}`, { method: 'POST', body: new Uint8Array(raw), headers }), {
    params: Promise.resolve({ token }),
  });

describe('POST /in/:token', () => {
  test('answers 200 with the id of the event it saved', async () => {
    const store = await createStore(pool);
    const raw = json({ id: 'evt_1', type: 'payment_intent.succeeded' });
    const response = await post(store.sources.stripe.token, raw, stripeHeaders(store.sources.stripe.secret!, raw));
    expect(response.status).toBe(200);
    const { rows } = await pool.query('select id, body from events');
    expect(await response.json()).toEqual({ id: rows[0].id, repeat: false });
    expect(rows[0].body.equals(raw)).toBe(true);
    expect(await count(pool, 'deliveries')).toBe(2);
  });

  test('says nothing until the event is committed', async () => {
    const store = await createStore(pool);
    await withTrigger(pool, 'deliveries', 'insert', 'perform pg_sleep(0.5)', async () => {
      let answered = false;
      const answering = post(store.sources.custom.token, json({})).finally(() => (answered = true));
      await untilSleeping(pool);
      expect(answered).toBe(false);
      expect(await count(pool, 'events')).toBe(0);
      expect((await answering).status).toBe(200);
      expect(await count(pool, 'events')).toBe(1);
    }, true);
  });

  test('answers 401 to a wrong signature and keeps nothing', async () => {
    const store = await createStore(pool);
    const raw = json({ id: 'evt_1' });
    const response = await post(store.sources.stripe.token, raw, stripeHeaders('whsec_wrong', raw));
    expect(response.status).toBe(401);
    expect(await count(pool, 'events')).toBe(0);
  });

  test('answers 413 to a body over 4 MB and keeps nothing', async () => {
    const store = await createStore(pool);
    const response = await post(store.sources.custom.token, Buffer.alloc(4 * 1024 * 1024 + 1, 'a'));
    expect(response.status).toBe(413);
    expect(await count(pool, 'events')).toBe(0);
  });

  test('answers 404 to an address nobody has', async () => {
    expect((await post('nobody', json({}))).status).toBe(404);
    // Not 503: the sender would try for days.
    expect((await post('\0', json({}))).status).toBe(404);
  });

  test.each(['gzip', 'br', 'identity, gzip', 'GZIP'])('answers 415 to a body compressed with %s, and keeps nothing', async (encoding) => {
    const store = await createStore(pool);
    const response = await post(store.sources.custom.token, Buffer.from([0x1f, 0x8b, 8]), new Headers({ 'content-encoding': encoding }));
    expect(response.status).toBe(415);
    expect((await response.json()).error).toMatch(/uncompressed/);
    expect(await count(pool, 'events')).toBe(0);
  });

  test.each(['identity', 'Identity', ''])('takes a body that says it is not compressed (%j)', async (encoding) => {
    const store = await createStore(pool);
    expect((await post(store.sources.custom.token, json({}), new Headers({ 'content-encoding': encoding }))).status).toBe(200);
  });

  test('an unknown address is 404 before anything else is said about the request', async () => {
    expect((await post('nobody', json({}), new Headers({ 'content-encoding': 'gzip' }))).status).toBe(404);
  });

  test.each([['while saving', false], ['at the commit', true]])('answers 503 when the database fails %s, and keeps nothing', async (_, atCommit) => {
    const store = await createStore(pool);
    const response = await withTrigger(pool, 'deliveries', 'insert', `raise exception 'disk on fire'`,
      () => post(store.sources.custom.token, json({})), atCommit);
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain('disk on fire');
    expect(await count(pool, 'events')).toBe(0);
  });
});

describe('POST /api/w/:ws/practice/reset', () => {
  const press = (ws: string) => reset(new Request(`http://backstop.test/api/w/${ws}/practice/reset`, { method: 'POST' }), {
    params: Promise.resolve({ ws }),
  });
  const kept = async () => [await count(pool, 'events'), await count(pool, 'deliveries'), await count(pool, 'alerts')];

  test("refuses an operator's workspace and leaves its rows alone", async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    await openAppAlert(pool, store.orders, 'refusing', 401);
    await pool.query('update workspaces set practice = false');
    expect((await press(store.token)).status).toBe(403);
    expect(await kept()).toEqual([1, 2, 1]);
  });

  test('empties a practice store, and only that one', async () => {
    const [mine, other] = [await createStore(pool), await createStore(pool)];
    for (const store of [mine, other]) {
      await sendEvent(pool, store);
      await openAppAlert(pool, store.orders, 'refusing', 401);
    }
    expect((await press(mine.token)).status).toBe(200);
    expect(await kept()).toEqual([1, 2, 1]);
    expect((await pool.query('select workspace_id from events')).rows).toEqual([{ workspace_id: other.workspaceId }]);
  });
});
