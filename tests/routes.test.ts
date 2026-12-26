import { afterAll, describe, expect, test, vi } from 'vitest';
import { POST as reset } from '@/app/api/w/[ws]/practice/reset/route';
import { POST as receive } from '@/app/in/[token]/route';
import { readJson, readMatch } from '@/lib/api';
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

  /** A body that arrives in pieces, and whether anyone read it. `size` may be more than there is. */
  const stream = (token: string, pieces: number, headers: Record<string, string>) => {
    const read = { pieces: 0, cancelled: false };
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (read.pieces === pieces) return controller.close();
        read.pieces += 1;
        controller.enqueue(new Uint8Array(1024 * 1024).fill(97));
      },
      cancel() { read.cancelled = true; },
    }, { highWaterMark: 0 });
    const request = new Request(`http://backstop.test/in/${token}`, { method: 'POST', body, headers, duplex: 'half' } as RequestInit);
    return { read, answer: receive(request, { params: Promise.resolve({ token }) }) };
  };

  test('refuses a body whose Content-Length is over 4 MB without reading any of it, and tells her', async () => {
    const store = await createStore(pool);
    const { read, answer } = stream(store.sources.github.token, 600, { 'content-length': String(4 * 1024 * 1024 + 1) });
    expect((await answer).status).toBe(413);
    expect(read).toEqual({ pieces: 0, cancelled: true });
    expect((await pool.query(`select too_large from sources where kind = 'github'`)).rows[0].too_large).toBe(1);
  });

  test.each([['is missing', {}], ['lies', { 'content-length': '10' }], ['is nonsense', { 'content-length': 'many' }]])('stops reading at 4 MB when Content-Length %s', async (_, headers) => {
    const store = await createStore(pool);
    const { read, answer } = stream(store.sources.custom.token, 600, headers as Record<string, string>);
    expect((await answer).status).toBe(413);
    expect(read).toEqual({ pieces: 5, cancelled: true });
    expect(await count(pool, 'events')).toBe(0);
  });

  test('a body of exactly 4 MB in pieces is saved as it came', async () => {
    const store = await createStore(pool);
    expect((await stream(store.sources.custom.token, 4, { 'content-length': String(4 * 1024 * 1024) }).answer).status).toBe(200);
    expect((await pool.query('select length(body) as length, body = decode(repeat(\'61\', $1), \'hex\') as same from events', [4 * 1024 * 1024])).rows).toEqual([{ length: 4 * 1024 * 1024, same: true }]);
  });

  test('a large body to an address nobody has is 404', async () => {
    expect((await stream('nobody', 600, { 'content-length': '629145600' }).answer).status).toBe(404);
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

test('a browser from a different site or sibling origin cannot reset a store', async () => {
  const store = await createStore(pool);
  await sendEvent(pool, store);
  const attempt = (headers: Record<string, string>) => reset(new Request('https://backstop.test/reset', { method: 'POST', headers }), {
    params: Promise.resolve({ ws: store.token }),
  });
  expect((await attempt({ origin: 'https://other.test' })).status).toBe(403);
  expect((await attempt({ 'sec-fetch-site': 'same-site' })).status).toBe(403);
  expect((await attempt({ origin: 'null' })).status).toBe(403);
  expect(await count(pool, 'events')).toBe(1);
  expect((await attempt({ origin: 'https://backstop.test' })).status).toBe(200);
  // Opened by another name of ours, that the server doesn't know: the browser vouches for it.
  expect((await attempt({ origin: 'http://192.168.0.7:3000', 'sec-fetch-site': 'same-origin' })).status).toBe(200);
});

test('control requests are bounded even without Content-Length, and searches never silently widen', async () => {
  const body = JSON.stringify({ q: 'x'.repeat(16_384) });
  await expect(readJson(new Request('https://backstop.test', { method: 'POST', body }))).rejects.toMatchObject({ status: 413 });
  expect(() => readMatch({ q: 'x'.repeat(201) })).toThrow(/200/);
  expect(readMatch({ q: 'x'.repeat(200) }).search).toHaveLength(200);
});
