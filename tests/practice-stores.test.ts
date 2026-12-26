import { afterAll, describe, expect, test, vi } from 'vitest';
import { POST as open } from '@/app/api/workspaces/route';
import { database } from '@/lib/db';
import { emptyStore } from '@/lib/engine/lane';
import { PracticeMemory } from '@/lib/engine/memory';
import { ALL_PRACTICE_BYTES, LARGE_PRACTICE_BYTES_IN_FLIGHT, PRACTICE_BYTES, PRACTICE_BYTES_IN_FLIGHT, PRACTICE_EVENTS, STORES_PER_VISITOR_A_DAY, STORES_PER_WINDOW } from '@/lib/engine/policy';
import { receive } from '@/lib/engine/receive';
import { findWorkspace, readNow } from '@/lib/now';
import { visitorOf } from '@/lib/visitor';
import { count, json, withTrigger } from './engine-helpers';
import { createStore, type Store, storeOf, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

const pool = useDatabase();
const url = testDatabaseUrl();
vi.stubEnv('DATABASE_URL', url);
vi.stubEnv('VISITOR_SALT', 'made-up salt');
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});

// Addresses set aside for examples. Nobody has them.
const RIYA = '203.0.113.7';
const STRANGER = '198.51.100.20';

const press = (address?: string) =>
  open(new Request('http://backstop.test/api/workspaces', { method: 'POST', headers: address ? { 'x-forwarded-for': address } : {} }));
const statuses = async (presses: Promise<Response>[]) => (await Promise.all(presses)).map((response) => response.status).sort();
const send = (store: Store, raw: Buffer) => receive(pool, { token: store.sources.custom.token, raw, headers: new Headers() });
const opened = async (address: string) => storeOf(pool, (await (await press(address)).json()).token);
const times = <T>(n: number, make: () => T) => Array.from({ length: n }, make);

describe('opening practice stores', () => {
  test('a visitor gets 30 a day, however fast they press, and another visitor still gets theirs', async () => {
    expect(await statuses(times(35, () => press(RIYA)))).toEqual([...times(30, () => 200), ...times(5, () => 429)]);
    expect(await count(pool, 'workspaces')).toBe(STORES_PER_VISITOR_A_DAY);
    expect((await press(STRANGER)).status).toBe(200);
    const refused = await press(RIYA);
    expect((await refused.json()).error).toMatch(/30 practice stores.*last 24 hours/);
    await pool.query(`update workspaces set created_at = now() - interval '25 hours'`);
    expect((await press(RIYA)).status).toBe(200);
  });

  test('without an address, as on your own computer, nobody shares a limit of 30', async () => {
    expect(await statuses(times(32, () => press()))).toEqual(times(32, () => 200));
  });

  test('an IPv6 visitor can\'t get more by changing the end of the address', async () => {
    expect(await statuses(times(30, () => press('2001:db8::1')))).toEqual(times(30, () => 200));
    expect((await press('2001:db8::2')).status).toBe(429);
    expect((await press('2001:db8:0:1::2')).status).toBe(200);
  });

  test('another website can\'t open one behind a visitor\'s back', async () => {
    const from = (site?: string) => open(new Request('http://backstop.test/api/workspaces', { method: 'POST', headers: site ? { 'sec-fetch-site': site } : {} }));
    const refused = await from('cross-site');
    expect(refused.status).toBe(403);
    expect((await refused.json()).error).toMatch(/Open Backstop directly/);
    expect((await from('same-site')).status).toBe(403);
    expect(await count(pool, 'workspaces')).toBe(0);
    for (const site of ['same-origin', 'none', undefined]) expect((await from(site)).status).toBe(200);
  });

  test('its link is not kept in any cache', async () => {
    expect((await press(RIYA)).headers.get('cache-control')).toBe('no-store');
  });

  test('a flood from many addresses is stopped, and for 10 minutes only', async () => {
    await pool.query(
      `insert into workspaces (token, name, visitor) select 'flood-' || n, 'Practice store', 'visitor-' || n from generate_series(1, $1) n`, [STORES_PER_WINDOW]);
    expect((await press(STRANGER)).status).toBe(429);
    await pool.query(`update workspaces set created_at = now() - interval '11 minutes'`);
    expect((await press(STRANGER)).status).toBe(200);
  });

  test("an operator's workspaces are not counted", async () => {
    await pool.query(`insert into workspaces (token, name, practice) select 'real-' || n, 'Real', false from generate_series(1, $1) n`, [STORES_PER_WINDOW]);
    expect((await press(RIYA)).status).toBe(200);
  });

  test('one visitor filling every store they can open, for a week, leaves room for a stranger', async () => {
    const big = Buffer.alloc(4 * 1024 * 1024 - 1, 'a');
    const answers: number[] = [];
    for (let day = 0; day < 6; day += 1) {
      for (let n = 0; n < STORES_PER_VISITOR_A_DAY; n += 1) {
        const store = await storeOf(pool, (await (await press(RIYA)).json()).token);
        answers.push((await send(store, big)).status);
      }
      expect((await press(RIYA)).status).toBe(429);
      await pool.query(`update workspaces set created_at = created_at - interval '24 hours'`);
    }
    // Twelve of 4 MB fit in 50 MB. The other stores stay empty.
    expect(answers.filter((status) => status === 200)).toHaveLength(12);
    const { rows } = await pool.query('select practice_bytes::int from worker_status');
    expect(rows[0].practice_bytes).toBeLessThan(10 * PRACTICE_BYTES);
    const stranger = await storeOf(pool, (await (await press(STRANGER)).json()).token);
    expect((await send(stranger, big)).status).toBe(200);
  });

  test('two stores cannot both spend the same remaining visitor space', async () => {
    const [full, a, b] = [await opened(RIYA), await opened(RIYA), await opened(RIYA)];
    await pool.query('update workspaces set used_bytes = $2 where id = $1', [full.workspaceId, 10 * PRACTICE_BYTES - 1600]);
    const results = await Promise.all([a, b].map((store) => send(store, Buffer.alloc(1024))));
    expect(results.map((r) => r.status).sort()).toEqual([200, 429]);
  });

  test('a full visitor hears what to do, and "Start over" helps', async () => {
    const [full, other] = [await opened(RIYA), await opened(RIYA)];
    await pool.query('update workspaces set used_bytes = $2 where id = $1', [full.workspaceId, 10 * PRACTICE_BYTES - 1]);
    expect(await send(other, json({}))).toEqual({ status: 429, body: { error: expect.stringContaining('Press "Start over" in one of them') } });
    await emptyStore(pool, full.workspaceId);
    expect((await send(other, json({}))).status).toBe(200);
  });
});

describe('who a visitor is', () => {
  const visitor = (address?: string) => visitorOf(new Headers(address ? { 'x-forwarded-for': address } : {}));

  test('the same address is the same visitor, and is never stored', async () => {
    expect(visitor(RIYA)).toBe(visitor(` ${RIYA} `));
    expect(visitor(RIYA)).not.toBe(visitor(STRANGER));
    await press(RIYA);
    const { rows } = await pool.query('select visitor from workspaces');
    expect(rows[0].visitor).toBe(visitor(RIYA));
    expect(rows[0].visitor).not.toContain('203');
  });

  test('one IPv6 network is one visitor, however its addresses are written', () => {
    const home = visitor('2001:db8::1');
    for (const same of ['2001:db8::abcd', '2001:DB8:0:0:1:2:3:4', '2001:0db8:0000:0000:ffff:ffff:ffff:ffff', '2001:db8:0:0::', '2001:db8::1%eth0', '2001:db8::1.2.3.4']) {
      expect(visitor(same), same).toBe(home);
    }
    for (const other of ['2001:db8:0:1::1', '2001:db8:1::1', '2001:db9::1', '::1', '1:2:3:4:5:6:7:8']) expect(visitor(other), other).not.toBe(home);
    expect(visitor('1:2:3:4:5:6:7:8')).toBe(visitor('1:2:3:4::'));
  });

  test('an IPv4 address is itself, also when it is written as IPv6', () => {
    expect(visitor('::ffff:1.2.3.4')).toBe(visitor('1.2.3.4'));
    expect(visitor('::ffff:102:304')).toBe(visitor('1.2.3.4'));
    expect(visitor('0:0:0:0:0:FFFF:1.2.3.4')).toBe(visitor('1.2.3.4'));
    expect(visitor('::ffff:1.2.3.4')).not.toBe(visitor('::ffff:5.6.7.8'));
    expect(visitor('1.2.3.4')).not.toBe(visitor('1.2.3.5'));
  });

  test('something that is no address at all still counts as someone', () => {
    expect(visitor('unknown')).toBe(visitor('unknown'));
    expect(visitor('unknown')).not.toBe(visitor('2001:db8::zz'));
  });

  test('a list starts with the visitor, and no address is nobody', () => {
    expect(visitor(`${RIYA}, 10.0.0.1`)).toBe(visitor(RIYA));
    expect(visitor()).toBeNull();
    expect(visitor(' ')).toBeNull();
  });

  test('the salt decides the hash, and a missing one is made up, not left out', () => {
    const salted = visitor(RIYA);
    vi.stubEnv('VISITOR_SALT', 'another salt');
    const other = visitor(RIYA);
    vi.stubEnv('VISITOR_SALT', '');
    const unset = visitor(RIYA);
    expect(visitor(RIYA)).toBe(unset);
    vi.stubEnv('VISITOR_SALT', 'made-up salt');
    expect(new Set([salted, other, unset]).size).toBe(3);
  });
});

test('a store opened in a test has no visitor', async () => {
  await createStore(pool);
  expect((await pool.query('select visitor from workspaces')).rows).toEqual([{ visitor: null }]);
});

test('the worker has a limit for large events, a higher one for the rest, and gets room back', () => {
  const memory = new PracticeMemory();
  const fill = (size: number) => { let taken = 0; while (memory.take(size)) taken += size; return taken; };
  const MB = 1024 * 1024;
  expect(fill(4 * MB)).toBe(LARGE_PRACTICE_BYTES_IN_FLIGHT);
  expect(LARGE_PRACTICE_BYTES_IN_FLIGHT + fill(64 * 1024)).toBe(PRACTICE_BYTES_IN_FLIGHT);
  expect(memory.take(1)).toBe(false);
  memory.give(20 * MB);
  expect(fill(4 * MB)).toBe(4 * MB);
});

describe('events turned away for lack of room', () => {
  const turnedAway = async (store: Store) => (await readNow(pool, (await findWorkspace(pool, store.token))!)).turnedAway;
  const send = async (store: Store) => (await receive(pool, { token: store.sources.custom.token, raw: Buffer.from('{}'), headers: new Headers() })).status;

  test('are on Now for an hour, with the reason, until "Start over"', async () => {
    const store = await createStore(pool);
    expect(await send(store)).toBe(200);
    expect(await turnedAway(store)).toBeNull();
    await pool.query('update workspaces set used_events = $1', [PRACTICE_EVENTS]);
    expect(await send(store)).toBe(429);
    expect(await turnedAway(store)).toEqual({ at: expect.any(String), why: 'store' });
    await emptyStore(pool, store.workspaceId);
    expect(await turnedAway(store)).toBeNull();
    expect(await send(store)).toBe(200);

    await pool.query('update worker_status set practice_bytes = $1', [ALL_PRACTICE_BYTES]);
    expect(await send(store)).toBe(429);
    expect(await turnedAway(store)).toMatchObject({ why: 'everyone' });
    await pool.query(`update workspaces set refused_at = refused_at - interval '61 minutes'`);
    expect(await turnedAway(store)).toBeNull();
  });

  test('leave nothing behind if "Start over" came in between', async () => {
    const store = await createStore(pool);
    await pool.query('update workspaces set used_events = $1', [PRACTICE_EVENTS]);
    const waiting = async () => (await pool.query(`select 1 from pg_stat_activity where wait_event_type = 'Lock' and datname = current_database()`)).rowCount;
    const holder = await pool.connect();
    await holder.query('begin');
    await holder.query('select 1 from workspaces for no key update');
    const refused = send(store);
    await expect.poll(waiting).toBe(1);
    const reset = emptyStore(pool, store.workspaceId);
    await expect.poll(waiting).toBe(2);
    await holder.query('commit');
    holder.release();
    expect(await refused).toBe(429);
    await reset;
    expect(await turnedAway(store)).toBeNull();
  });

  test('are still answered with the reason if we cannot write that down', async () => {
    const store = await createStore(pool);
    await pool.query('update workspaces set used_events = $1', [PRACTICE_EVENTS]);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    await withTrigger(pool, 'workspaces', 'update', `raise exception 'boom'`, async () => expect(await send(store)).toBe(429));
    logged.mockRestore();
  });

  test('a flood of them writes once a minute', async () => {
    const store = await createStore(pool);
    await pool.query('update workspaces set used_events = $1', [PRACTICE_EVENTS]);
    await send(store);
    const first = await turnedAway(store);
    await send(store);
    expect(await turnedAway(store)).toEqual(first);
  });
});
