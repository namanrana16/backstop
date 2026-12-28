import { afterAll, afterEach, describe, expect, test, vi } from 'vitest';
import { GET } from '@/app/api/w/[ws]/events/route';
import { POST } from '@/app/api/w/[ws]/apps/[id]/send-these-again/route';
import { database } from '@/lib/db';
import { claim, finish } from '@/lib/engine/lane';
import { RESEND_AT_ONCE } from '@/lib/engine/policy';
import { PAGE_SIZE } from '@/lib/events';
import { fromInput, readInstant, toInput } from '@/lib/time';
import { claimOne, deliveryOf, drain, json, reply, sendEvent, sendEvents } from './engine-helpers';
import { createStore, useDatabase, type Store } from './helpers';
import { testDatabaseUrl } from './test-database';

// "Which of these didn't get through between 09:00 and 09:20, and send those again."

const pool = useDatabase();
const url = testDatabaseUrl();
vi.stubEnv('DATABASE_URL', url);
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});

const arrivedAt = (id: string, at: string) => pool.query('update events set received_at = $2 where id = $1', [id, at]);

/** One event a minute from 09:00, UTC. */
async function morning(store: Store, count: number): Promise<string[]> {
  const ids = await sendEvents(pool, store, count);
  for (const [minute, id] of ids.entries()) await arrivedAt(id, new Date(Date.UTC(2026, 11, 24, 9, minute, 30)).toISOString());
  return ids;
}
const at = (minute: number) => new Date(Date.UTC(2026, 11, 24, 9, minute)).toISOString();

const list = async (store: Store, query: Record<string, string>) => {
  const response = await GET(new Request(`http://backstop.test/?${new URLSearchParams(query)}`), { params: Promise.resolve({ ws: store.token }) });
  return { status: response.status, ...(await response.json()) };
};
const sendThese = async (store: Store, app: string, body: object) => {
  const response = await POST(new Request('http://backstop.test/', { method: 'POST', body: JSON.stringify(body) }), { params: Promise.resolve({ ws: store.token, id: app }) });
  return { status: response.status, ...(await response.json()) };
};
const stateOf = async (id: string, app: string) => (await deliveryOf(pool, id, app)).state;

describe('times in the address and in the boxes', () => {
  afterEach(() => vi.stubEnv('TZ', undefined));

  test.each([
    ['Asia/Kolkata', '2026-12-24T14:30', '2026-12-24T09:00:00.000Z'],
    ['America/New_York', '2026-07-01T09:00', '2026-07-01T13:00:00.000Z'],
    ['UTC', '2026-12-24T09:00', '2026-12-24T09:00:00.000Z'],
  ])('what she picks in %s is her own time', (zone, picked, instant) => {
    vi.stubEnv('TZ', zone);
    expect(fromInput(picked)).toBe(instant);
    expect(toInput(instant)).toBe(picked);
  });

  test('a time without a zone is refused, never taken for UTC', () => {
    expect(readInstant('2026-12-24T09:00:00.000Z')).toBe('2026-12-24T09:00:00.000Z');
    expect(readInstant('2026-12-24T14:30+05:30')).toBe('2026-12-24T09:00:00.000Z');
    for (const wrong of ['2026-12-24T09:00', '2026-12-24', 'yesterday', '2026-13-40T09:00Z', '2026-02-31T09:00Z', '0000-01-01T00:00Z', '1999-12-31T23:59Z', '3000-01-01T00:00Z', '9999-12-31T23:59:59-23:00', '']) expect(readInstant(wrong)).toBeUndefined();
    expect(toInput('yesterday')).toBe('');
  });
});

describe('the list', () => {
  test('covers both ends, the last minute whole', async () => {
    const store = await createStore(pool);
    const ids = await morning(store, 5);
    const { events } = await list(store, { from: at(1), to: at(3) });
    expect(events.map((event: { id: string }) => event.id)).toEqual([ids[3], ids[2], ids[1]]);
    expect((await list(store, { from: at(4) })).events).toHaveLength(1);
    expect((await list(store, { to: at(0) })).events).toHaveLength(1);
    expect((await list(store, { from: at(3), to: at(1) })).events).toEqual([]);
  });

  test('the last microsecond of the last minute is in, and the next one is out', async () => {
    const store = await createStore(pool);
    const [inside, outside] = await sendEvents(pool, store, 2);
    await arrivedAt(inside!, '2026-12-24T09:03:59.999999Z');
    await arrivedAt(outside!, '2026-12-24T09:04:00Z');
    const { events } = await list(store, { to: at(3) });
    expect(events.map((event: { id: string }) => event.id)).toEqual([inside]);
  });

  test('says so if a time makes no sense, and does not show everything instead', async () => {
    const store = await createStore(pool);
    expect(await list(store, { from: '2026-12-24T09:00' })).toMatchObject({ status: 400, error: expect.stringContaining('time') });
  });

  test('counts what can be sent again on every page, not only the first', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, PAGE_SIZE + 2);
    await drain(pool, store.orders, 422);
    const page = await list(store, { app: store.orders, state: 'needs_you' });
    expect(page.events).toHaveLength(PAGE_SIZE);
    expect(page.turnedDown).toEqual({ count: PAGE_SIZE + 2, asOf: expect.any(String) });
    // Without one app there is no single place to send them to. What was accepted is never offered.
    expect((await list(store, { state: 'needs_you' })).turnedDown).toBeUndefined();
    expect((await list(store, { app: store.orders, state: 'accepted' })).turnedDown).toBeUndefined();
  });
});

describe('sending again what the filter shows', () => {
  test('sends those and nothing else', async () => {
    const store = await createStore(pool);
    const ids = await morning(store, 5);
    await drain(pool, store.orders, 422);
    await drain(pool, store.analytics, 422);
    const { turnedDown } = await list(store, { app: store.orders, state: 'needs_you', from: at(1), to: at(2) });
    expect(turnedDown.count).toBe(2);

    const press = { asOf: turnedDown.asOf, from: at(1), to: at(2) };
    expect(await sendThese(store, store.orders, press)).toEqual({ status: 200, sent: 2 });
    expect(await sendThese(store, store.orders, press)).toEqual({ status: 200, sent: 0 });
    expect(await Promise.all(ids.map((id) => stateOf(id, store.orders)))).toEqual(['needs_you', 'waiting', 'waiting', 'needs_you', 'needs_you']);
    expect(await Promise.all(ids.map((id) => stateOf(id, store.analytics)))).toEqual(Array(5).fill('needs_you'));
  });

  test('keeps to the search too', async () => {
    const store = await createStore(pool);
    const [, wanted] = await morning(store, 3);
    await drain(pool, store.orders, 422);
    const { turnedDown } = await list(store, { app: store.orders, state: 'needs_you', q: wanted! });
    expect(turnedDown.count).toBe(1);
    expect(await sendThese(store, store.orders, { asOf: turnedDown.asOf, q: wanted })).toEqual({ status: 200, sent: 1 });
    expect(await stateOf(wanted!, store.orders)).toBe('waiting');
  });

  test('never sends what the app accepted, also if a later copy was turned down', async () => {
    const store = await createStore(pool);
    const [accepted] = await morning(store, 1);
    await drain(pool, store.orders, 200);
    await pool.query(`update deliveries set state = 'needs_you', last_failed_at = now() where event_id = $1 and app_id = $2`, [accepted, store.orders]);
    expect((await list(store, { app: store.orders, state: 'needs_you' })).turnedDown).toEqual({ count: 0, asOf: null });
    expect(await sendThese(store, store.orders, { asOf: '2099-01-01T00:00Z' })).toEqual({ status: 200, sent: 0 });
  });

  // An app that keeps turning things down must not make every press fail.
  test('sends what she saw, and leaves out what was turned down after that', async () => {
    const store = await createStore(pool);
    const seen = await sendEvents(pool, store, 2);
    await drain(pool, store.orders, 422);
    const { turnedDown } = await list(store, { app: store.orders, state: 'needs_you', from: '2026-01-01T00:00Z' });
    const unseen = await sendEvent(pool, store, json({ type: 'late.one' }));
    await drain(pool, store.orders, 422);
    const press = { asOf: turnedDown.asOf, from: '2026-01-01T00:00Z' };
    expect(await sendThese(store, store.orders, press)).toEqual({ status: 200, sent: 2 });
    expect(await stateOf(unseen, store.orders)).toBe('needs_you');
    // Turned down once more, and then the same old press arrives again.
    await drain(pool, store.orders, 422);
    expect(await sendThese(store, store.orders, press)).toEqual({ status: 200, sent: 0 });
    expect(await Promise.all(seen.map((id) => stateOf(id, store.orders)))).toEqual(['needs_you', 'needs_you']);
  });

  test('leaves out an answer that was on its way while she looked', async () => {
    const store = await createStore(pool);
    const [first, second] = await sendEvents(pool, store, 2);
    const claims = await claim(pool, store.orders);
    // The second answer starts first, then waits for the lane while the first is written down and counted.
    const holder = await pool.connect();
    await holder.query('begin');
    await holder.query('select 1 from apps where id = $1 for no key update', [store.orders]);
    const late = finish(pool, claims.find((one) => one.eventId === second)!, reply(422));
    await expect.poll(async () => (await pool.query(`select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`)).rowCount).toBe(1);
    await holder.query(`update deliveries set state = 'needs_you', last_failed_at = clock_timestamp(), lease_token = null where event_id = $1 and app_id = $2`, [first, store.orders]);
    await holder.query('commit');
    holder.release();
    const { rows: [seen] } = await pool.query(`select to_char(last_failed_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at from deliveries where event_id = $1 and app_id = $2`, [first, store.orders]);
    await late;
    expect(await sendThese(store, store.orders, { asOf: seen.at })).toEqual({ status: 200, sent: 1 });
    expect(await stateOf(second!, store.orders)).toBe('needs_you');
  });

  test('touches only what needs her: not accepted, handled, waiting or being sent', async () => {
    const store = await createStore(pool);
    const [turnedDown, accepted, handled, waiting, sending] = await sendEvents(pool, store, 5);
    const set = (id: string | undefined, state: string, more = '') =>
      pool.query(`update deliveries set state = $3, last_failed_at = now() ${more} where event_id = $1 and app_id = $2`, [id, store.orders, state]);
    await set(turnedDown, 'needs_you');
    await set(accepted, 'accepted', ', accepted_at = now()');
    await set(handled, 'dismissed', ', dismissed_at = now()');
    await set(waiting, 'waiting', `, next_try_at = now() + interval '1 hour'`);
    expect((await claimOne(pool, store.orders)).eventId).toBe(sending);
    const { turnedDown: offered } = await list(store, { app: store.orders, state: 'needs_you' });
    expect(offered.count).toBe(1);
    expect(await sendThese(store, store.orders, { asOf: offered.asOf })).toEqual({ status: 200, sent: 1 });
    expect(await Promise.all([turnedDown, accepted, handled, waiting, sending].map((id) => stateOf(id!, store.orders))))
      .toEqual(['waiting', 'accepted', 'dismissed', 'waiting', 'sending']);
  });

  test('sends the oldest 1,000 at most, and says how many there are', async () => {
    const store = await createStore(pool);
    await pool.query(
      `with e as (insert into events (workspace_id, source_id, dedupe_key, type, received_at, headers, body, size)
         select $1, $2, g::text, 't', now() - g * interval '1 minute', '{}', '{}', 2 from generate_series(1, $4::int) g returning id)
       insert into deliveries (event_id, app_id, state, last_failed_at) select id, $3, 'needs_you', now() - interval '1 second' from e`,
      [store.workspaceId, store.sources.custom.id, store.orders, RESEND_AT_ONCE + 5]);
    const { turnedDown } = await list(store, { app: store.orders, state: 'needs_you' });
    expect(turnedDown.count).toBe(RESEND_AT_ONCE + 5);
    expect(await sendThese(store, store.orders, { asOf: turnedDown.asOf })).toEqual({ status: 200, sent: RESEND_AT_ONCE });
    const { rows } = await pool.query(`select e.dedupe_key::int as minute from deliveries d join events e on e.id = d.event_id where d.state = 'needs_you' order by 1`);
    expect(rows.map((row) => row.minute)).toEqual([1, 2, 3, 4, 5]);
  });

  test('refuses a time it cannot read, and never widens to everything', async () => {
    const store = await createStore(pool);
    await morning(store, 1);
    await drain(pool, store.orders, 422);
    const { turnedDown } = await list(store, { app: store.orders, state: 'needs_you' });
    for (const wrong of [{ from: '2026-12-24T09:00' }, { to: 5 }, { q: ['x'] }, { asOf: 'now' }, { asOf: undefined }]) {
      expect((await sendThese(store, store.orders, { asOf: turnedDown.asOf, ...wrong })).status).toBe(400);
    }
    expect((await deliveryOf(pool, (await pool.query('select id from events')).rows[0].id, store.orders)).state).toBe('needs_you');
  });
});
