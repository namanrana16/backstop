import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { openPool, transaction } from '@/lib/db';
import { openAppAlert } from '@/lib/engine/alerts';
import { claim } from '@/lib/engine/lane';
import { LARGE_PRACTICE_BYTES_IN_FLIGHT, MAX_IN_FLIGHT, TIMEOUT_MS } from '@/lib/engine/policy';
import { Worker } from '@/worker/worker';
import {
  attemptsOf, count, cuttable, deliveriesOf, deliveryOf, drain, json, secondsAhead, sendEvent, sendEvents, withTrigger,
} from './engine-helpers';
import { createStore, elapse, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

// The real worker, its real loop and real requests to servers on this computer. Nothing is faked.

const pool = useDatabase();
/** Practice apps and the practice inbox live at the site, and there is no site here. */
const NO_SITE = 'http://127.0.0.1:1';

const servers: Server[] = [];
const workers: { worker: Worker; running: Promise<void> }[] = [];

afterEach(async () => {
  const stopped = workers.splice(0).flatMap(({ worker, running }) => [worker.stop(), running]);
  // Closing them ends whatever a hung app is still holding open.
  for (const server of servers.splice(0)) server.close().closeAllConnections();
  await Promise.all(stopped);
});

/** Gives an app a real address that answers with `handler`. Returns how many requests have reached it. */
async function serve(appId: string, handler: RequestListener): Promise<() => number> {
  const { address, requests } = await listen(handler);
  await pool.query('update apps set practice_mode = null, url = $2 where id = $1', [appId, `${address}/hook`]);
  return requests;
}

async function listen(handler: RequestListener) {
  let requests = 0;
  const server = createServer((request, response) => {
    requests += 1;
    handler(request, response);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests: () => requests };
}

const answers = (status: number, headers = {}): RequestListener => (_, response) => response.writeHead(status, headers).end();
const hangs: RequestListener = () => {};

function start(db: pg.Pool = pool, site = NO_SITE): Worker {
  const worker = new Worker(db, site);
  workers.push({ worker, running: worker.run() });
  return worker;
}

async function eventually(what: string, within: number, check: () => boolean | Promise<boolean>) {
  const deadline = performance.now() + within;
  while (!(await check())) {
    if (performance.now() > deadline) throw new Error(`Not within ${within} ms: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const inState = async (appId: string, state: string) =>
  (await deliveriesOf(pool, appId)).filter((delivery) => delivery.state === state).length;

describe('delivering', () => {
  test('a hung app does not delay a healthy one', async () => {
    const store = await createStore(pool);
    await serve(store.orders, hangs);
    await serve(store.analytics, answers(200));
    const events = MAX_IN_FLIGHT + 1;
    await sendEvents(pool, store, events);
    start();
    // Before the hung app's first request is cut off, so the healthy one can't have waited for it.
    await eventually('Analytics app has them all', TIMEOUT_MS - 1_000, async () => (await inState(store.analytics, 'accepted')) === events);
    expect(await inState(store.orders, 'sending')).toBe(MAX_IN_FLIGHT);
    expect(await inState(store.orders, 'accepted')).toBe(0);
  });

  test('every answer is recorded with its event', async () => {
    const store = await createStore(pool);
    await serve(store.orders, async (request, response) => {
      let body = '';
      for await (const chunk of request) body += chunk;
      const { status } = JSON.parse(body);
      response.writeHead(status).end(`told ${status}`);
    });
    const sent = new Map<number, string>();
    for (const status of [200, 422, 503]) sent.set(status, await sendEvent(pool, store, json({ status })));
    start();

    const expected = { 200: ['accepted', 'accepted'], 422: ['needs_you', 'turned_down'], 503: ['waiting', 'trouble'] } as const;
    for (const [status, [state, result]] of Object.entries(expected)) {
      const event = sent.get(Number(status))!;
      await eventually(`${status} is recorded`, 4_000, async () => (await deliveryOf(pool, event, store.orders)).state === state);
      const delivery = await deliveryOf(pool, event, store.orders);
      expect(delivery).toMatchObject({ last_status: Number(status), lease_token: null });
      const attempts = await attemptsOf(pool, delivery.id);
      expect(attempts).toEqual([expect.objectContaining({ number: 1, kind: 'first', status: Number(status), result })]);
      expect(attempts[0].response_start.toString()).toBe(`told ${status}`);
      expect(attempts[0].finished_at).not.toBeNull();
    }
  });

  test('an app that never finishes answering is cut off at 10 s, while the lease still holds', async () => {
    const store = await createStore(pool);
    const silent = await serve(store.orders, hangs);
    await serve(store.analytics, (_, response) => void response.writeHead(200).write('half an ans'));
    const event = await sendEvent(pool, store);
    start();
    await eventually('both were sent', 3_000, async () =>
      (await inState(store.orders, 'sending')) + (await inState(store.analytics, 'sending')) === 2);
    const { rows } = await pool.query(
      `select extract(epoch from lease_until - last_tried_at)::float * 1000 as lease from deliveries where event_id = $1`, [event]);
    for (const { lease } of rows) expect(lease).toBeGreaterThan(TIMEOUT_MS + 5_000);

    await eventually('both were cut off', 12_000, async () => (await inState(store.orders, 'sending')) + (await inState(store.analytics, 'sending')) === 0);
    const [none] = await attemptsOf(pool, (await deliveryOf(pool, event, store.orders)).id);
    expect(none).toMatchObject({ number: 1, status: null, result: 'trouble', error: 'No answer within 10 seconds' });
    // The status did arrive, so the app has said yes. Only the rest of its answer is missing.
    const [half] = await attemptsOf(pool, (await deliveryOf(pool, event, store.analytics)).id);
    expect(half).toMatchObject({ number: 1, status: 200, result: 'accepted' });
    for (const { duration_ms } of [none, half]) {
      expect(duration_ms).toBeGreaterThan(9_500);
      expect(duration_ms).toBeLessThan(12_000);
    }
    expect(silent()).toBe(1);
  });

  test('Retry-After is obeyed by the whole lane', async () => {
    const store = await createStore(pool);
    const requests = await serve(store.orders, answers(429, { 'retry-after': '600' }));
    await sendEvent(pool, store);
    start();
    await eventually('the 429 is recorded', 4_000, async () => (await deliveriesOf(pool, store.orders))[0].last_status === 429);
    const [delivery] = await deliveriesOf(pool, store.orders);
    for (const wait of [
      await secondsAhead(pool, 'apps', 'resume_after', store.orders),
      await secondsAhead(pool, 'deliveries', 'next_try_at', delivery.id),
    ]) {
      expect(wait).toBeGreaterThan(590);
      expect(wait).toBeLessThanOrEqual(600);
    }
    // Two more turns of the loop, with a new event due.
    await sendEvent(pool, store);
    await new Promise((resolve) => setTimeout(resolve, 2_200));
    expect(requests()).toBe(1);
  });
});

describe('keeping its own promises', () => {
  test('an answer that could not be saved is saved on the next try, and the event is not sent twice', async () => {
    const store = await createStore(pool);
    const requests = await serve(store.orders, (_, response) => response.writeHead(201).end('order 7 created'));
    const event = await sendEvent(pool, store);
    const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
    await withTrigger(pool, 'attempts', 'update', `if new.status = 201 then raise exception 'database is busy'; end if`, async () => {
      start();
      await eventually('one try to save it failed', 4_000, () => failed.mock.calls.some(([text]) => text === 'Could not record an answer (try 1):'));
      expect(await inState(store.orders, 'sending')).toBe(1);
    });
    failed.mockRestore();
    await eventually('the answer is saved', 4_000, async () => (await inState(store.orders, 'accepted')) === 1);
    const attempts = await attemptsOf(pool, (await deliveryOf(pool, event, store.orders)).id);
    expect(attempts).toEqual([expect.objectContaining({ number: 1, status: 201, result: 'accepted', finished_at: expect.any(Date) })]);
    expect(attempts[0].response_start.toString()).toBe('order 7 created');
    expect(requests()).toBe(1);
  });

  test('starts at most 10 requests a second for each app, however fast it answers, and no app uses up another one\'s', async () => {
    const store = await createStore(pool);
    const arrived: Record<string, number[]> = { [store.orders]: [], [store.analytics]: [] };
    for (const [app, times] of Object.entries(arrived)) {
      await serve(app, (_, response) => {
        times.push(performance.now());
        response.end('ok');
      });
    }
    await sendEvents(pool, store, 35);
    start();
    await eventually('all have arrived', 12_000, () => Object.values(arrived).every((times) => times.length === 35));
    for (const times of Object.values(arrived)) {
      // 10 at once, then 10 more each second. A little slack for a busy computer.
      expect(times[10]! - times[0]!).toBeGreaterThan(900);
      expect(times[20]! - times[0]!).toBeGreaterThan(1_800);
      expect(times[30]! - times[0]!).toBeGreaterThan(2_800);
      // Sharing one limit, two apps would need 6 seconds for this.
      expect(times[30]! - times[0]!).toBeLessThan(5_000);
    }
  });

  describe('when the database was out of reach', () => {
    const gaps = async () => (await pool.query('select extract(epoch from to_at - from_at)::float as seconds from gaps')).rows.map(({ seconds }) => seconds);
    /** A worker whose database stops answering when told to, as `pg` reports it. */
    const breakable = (error: () => Error) => {
      const state = { broken: false };
      const query = (...args: unknown[]) => (state.broken ? Promise.reject(error()) : (pool.query as (...args: unknown[]) => unknown)(...args));
      const worker = new Worker(Object.assign(Object.create(pool), { query }) as pg.Pool, NO_SITE);
      // Stopped after the test like any other: a round leaves its messages query running, which the next test's clean-up would meet.
      workers.push({ worker, running: Promise.resolve() });
      const tick = async () => { await worker.tick().catch((problem) => worker.note(problem)); };
      return { state, tick };
    };
    const gone = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    /** So much time passes, for the worker and for the database. */
    const later = async (seconds: number) => {
      vi.spyOn(performance, 'now').mockReturnValue(performance.now() + seconds * 1000);
      await elapse(pool, seconds);
    };
    afterEach(() => void vi.restoreAllMocks());

    test('it notes from when to when, once', async () => {
      const { state, tick } = breakable(gone);
      await tick();
      state.broken = true;
      await later(600);
      await tick();
      await later(600);
      state.broken = false;
      await tick();
      await tick();
      const [seconds, ...more] = await gaps();
      expect(more).toEqual([]);
      expect(seconds).toBeGreaterThan(1199);
      expect(seconds).toBeLessThan(1203);
    });

    test('the loop itself notices, and writes it down when it can', async () => {
      const state = { broken: false };
      const query = (...args: unknown[]) => (state.broken ? Promise.reject(gone()) : (pool.query as (...args: unknown[]) => unknown)(...args));
      const failed = vi.spyOn(console, 'error').mockImplementation(() => {});
      start(Object.assign(Object.create(pool), { query }) as pg.Pool);
      await eventually('it runs', 3_000, async () => (await count(pool, 'worker_status')) === 1);
      state.broken = true;
      // Its messages can fail first, and say so. That isn't the round.
      await eventually('a round failed', 3_000, () => failed.mock.calls.some(([what]) => what === 'A round of the worker failed:'));
      await later(600);
      state.broken = false;
      await eventually('the gap is noted', 6_000, async () => (await gaps()).length === 1);
      expect((await gaps())[0]).toBeGreaterThan(599);
    });

    test.each([
      ['for less than a minute', gone, 50],
      ['not at all: one query was wrong', () => Object.assign(new pg.DatabaseError('no such column', 1, 'error'), { code: '42703' }), 600],
    ])('%s, nothing is noted', async (_, error, seconds) => {
      const { state, tick } = breakable(error);
      await tick();
      state.broken = true;
      await tick();
      await later(seconds);
      state.broken = false;
      await tick();
      expect(await gaps()).toEqual([]);
    });

    test('a worker that was off notes nothing, and one that started in the middle only what it saw', async () => {
      await breakable(gone).tick();
      await later(3600);
      await breakable(gone).tick();
      expect(await gaps()).toEqual([]);

      await later(3600);
      const { state, tick } = breakable(gone);
      state.broken = true;
      await tick();
      await later(300);
      state.broken = false;
      await tick();
      const [seconds] = await gaps();
      expect(seconds).toBeGreaterThan(299);
      expect(seconds).toBeLessThan(303);
    });

    test('nothing is noted while another worker could still reach it', async () => {
      const [cut, fine] = [breakable(gone), breakable(gone)];
      await cut.tick();
      cut.state.broken = true;
      await cut.tick();
      await later(600);
      await fine.tick();
      cut.state.broken = false;
      await cut.tick();
      expect(await gaps()).toEqual([]);
    });
  });

  test("a message address that hangs doesn't hold up another workspace's message, nor the next one after it", async () => {
    const [stuck, fine] = [await createStore(pool), await createStore(pool)];
    const [hanging, taking] = [await listen(hangs), await listen(answers(200))];
    for (const [store, { address }] of [[stuck, hanging], [fine, taking]] as const) {
      await pool.query('update workspaces set practice = false, alert_url = $2 where id = $1', [store.workspaceId, address]);
    }
    await openAppAlert(pool, stuck.orders, 'refusing', 401);
    start();
    await eventually('the first address hangs', 4_000, () => hanging.requests() === 1);
    // It has 10 seconds. These two have to be out long before.
    await openAppAlert(pool, fine.orders, 'refusing', 401);
    await eventually('the other message is out', 3_000, () => taking.requests() === 1);
    await openAppAlert(pool, fine.analytics, 'refusing', 401);
    await eventually('and the next', 3_000, () => taking.requests() === 2);
    expect(hanging.requests()).toBe(1);
  });

  describe('after a quiet minute', () => {
    const later = (seconds: number) => vi.spyOn(performance, 'now').mockReturnValue(performance.now() + seconds * 1000);
    afterEach(() => void vi.restoreAllMocks());
    /** Rounds by hand. Each says whether it looked at the alerts. */
    const rounds = () => {
      const asked: string[] = [];
      const query = (...args: unknown[]) => {
        asked.push(String(args[0]));
        return (pool.query as (...args: unknown[]) => unknown)(...args);
      };
      const worker = new Worker(Object.assign(Object.create(pool), { query }) as pg.Pool, NO_SITE);
      workers.push({ worker, running: Promise.resolve() });
      return async () => {
        asked.length = 0;
        await worker.tick();
        // Not the messages' own queries: nobody waits for those, so they can land in the next round.
        return asked.some((sql) => sql.trim().startsWith('insert into alerts'));
      };
    };

    test('it looks for messages every 5 seconds, and every second again once something is delivered', async () => {
      const store = await createStore(pool);
      await serve(store.orders, answers(200));
      await serve(store.analytics, answers(200));
      const round = rounds();
      expect(await round()).toBe(true);
      later(59);
      expect(await round()).toBe(true);
      later(2);
      expect(await round()).toBe(false);
      later(2);
      expect(await round()).toBe(false);
      later(1);
      expect(await round()).toBe(true);
      later(1);
      expect(await round()).toBe(false);

      // Found in the very next round, and that round looks for messages too.
      await sendEvent(pool, store);
      expect(await round()).toBe(true);
      await eventually('both have it', 3_000, async () => (await inState(store.orders, 'accepted')) + (await inState(store.analytics, 'accepted')) === 2);
      // The last look was a moment ago, so this one is because of the delivery.
      later(2);
      expect(await round()).toBe(true);
    });

    test('a delivery that takes longer than the minute is not quiet', async () => {
      const store = await createStore(pool);
      await serve(store.orders, hangs);
      await sendEvent(pool, store);
      const round = rounds();
      await round();
      later(61);
      expect(await round()).toBe(true);
      later(1);
      expect(await round()).toBe(true);
    });
  });

  test('says that it is alive on every tick, also while an app and a message address hang', async () => {
    const store = await createStore(pool);
    const stuck = await listen(hangs);
    await serve(store.orders, hangs);
    await sendEvent(pool, store);
    await pool.query('update workspaces set practice = false, alert_url = $1', [stuck.address]);
    await openAppAlert(pool, store.orders, 'refusing', 401);
    const seen = async () => (await pool.query('select seen_at from worker_status')).rows[0]?.seen_at.getTime() ?? 0;
    start();
    await eventually('both hang', 4_000, async () => stuck.requests() === 1 && (await inState(store.orders, 'sending')) === 1);
    const first = await seen();
    await eventually('two more ticks', 4_000, async () => (await seen()) >= first + 1_900);
  });
});

describe('what practice events may take up in memory', () => {
  const MB = 1024 * 1024;
  const sendingBytes = async () => (await pool.query(
    `select coalesce(sum(e.size), 0)::int as bytes from deliveries d join events e on e.id = d.event_id where d.state = 'sending'`)).rows[0].bytes;

  test('large ones wait for room, and hold up neither small ones nor an operator', async () => {
    const small = await createStore(pool);
    // Every large event's app hangs. The small store's apps answer.
    const { address } = await listen((request, response) => {
      if (request.url!.endsWith(small.orders) || request.url!.endsWith(small.analytics)) response.end('ok');
    });
    const large = await Promise.all(Array.from({ length: 8 }, () => createStore(pool)));
    for (const store of large) await sendEvent(pool, store, Buffer.alloc(4 * MB - 100, 'a'));
    start(pool, address);
    await eventually('the room for large events is full', 8_000, async () => (await sendingBytes()) > 44 * MB);

    const real = await createStore(pool);
    await pool.query('update workspaces set practice = false where id = $1', [real.workspaceId]);
    for (const app of [real.orders, real.analytics]) await serve(app, answers(200));
    await sendEvent(pool, real, Buffer.alloc(4 * MB - 100, 'a'));
    await sendEvent(pool, small);
    await eventually('the operator and the small store are served', 4_000, async () =>
      (await Promise.all([real.orders, real.analytics, small.orders, small.analytics].map((app) => inState(app, 'accepted')))).every((n) => n === 1));
    expect(await sendingBytes()).toBeLessThanOrEqual(LARGE_PRACTICE_BYTES_IN_FLIGHT);
    // The ones without room have lost nothing: not a try, not their place.
    const { rows } = await pool.query(`select tries, last_tried_at from deliveries where state = 'waiting'`);
    expect(rows).toHaveLength(4);
    for (const row of rows) expect(row).toEqual({ tries: 0, last_tried_at: null });
  });

  test('room comes back when an answer does, and when a claim fails', async () => {
    const store = await createStore(pool);
    const { address } = await listen((_, response) => response.end('ok'));
    // Far more than fits at once, through one worker: it only gets through if room is given back.
    for (let n = 0; n < 20; n += 1) {
      await sendEvent(pool, store, Buffer.alloc(4 * MB - 100, 'a'));
      await pool.query('update workspaces set used_bytes = 0');
    }
    await withTrigger(pool, 'attempts', 'insert', `raise exception 'no'`, async () => {
      start(pool, address);
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      expect(await inState(store.orders, 'waiting')).toBe(20);
    });
    await eventually('all are accepted', 10_000, async () => (await inState(store.orders, 'accepted')) === 20);
  });
});

describe('stopping', () => {
  test('waits for the requests already sent, records them and starts no more', async () => {
    const store = await createStore(pool);
    const requests = await serve(store.orders, (_, response) => void setTimeout(() => response.end('ok'), 1_500));
    await sendEvents(pool, store, MAX_IN_FLIGHT + 3);
    const worker = start();
    await eventually('the first requests arrived', 3_000, () => requests() === MAX_IN_FLIGHT);
    expect(await inState(store.orders, 'accepted')).toBe(0);

    await worker.stop();
    expect(await inState(store.orders, 'accepted')).toBe(MAX_IN_FLIGHT);
    expect(await inState(store.orders, 'sending')).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(requests()).toBe(MAX_IN_FLIGHT);
    expect(await inState(store.orders, 'waiting')).toBe(3);
  });
});

describe('losing the database', () => {
  test('connections that go silent are given up, and deliveries carry on', async () => {
    const store = await createStore(pool);
    await serve(store.orders, answers(200));
    // Each dead connection costs one failed round and a longer pause, so two keep this short.
    const flaky = openPool(testDatabaseUrl(), 2, 500);
    const cut = cuttable(flaky);
    try {
      await sendEvent(pool, store);
      const worker = start(flaky);
      await eventually('the first event is accepted', 4_000, async () => (await inState(store.orders, 'accepted')) === 1);
      cut();
      await sendEvent(pool, store);
      await eventually('the second event is accepted', 12_000, async () => (await inState(store.orders, 'accepted')) === 2);
      await worker.stop();
    } finally {
      await flaky.end();
    }
  });
});

describe('losing the database in the middle of a transaction', () => {
  test('gives up once, and the lane it had locked is free again', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    const flaky = openPool(testDatabaseUrl(), 1, 1_000);
    const cut = cuttable(flaky);
    const started = performance.now();
    try {
      await expect(transaction(flaky, async (db) => {
        await db.query('select 1 from apps where id = $1 for no key update', [store.orders]);
        cut();
        await db.query('select 1');
      })).rejects.toThrow('timeout');
      expect(flaky.totalCount).toBe(0);
      // One limit, not a second one spent on a rollback that can't arrive.
      expect(performance.now() - started).toBeLessThan(1_900);
      const asked = performance.now();
      expect(await claim(pool, store.orders)).toHaveLength(1);
      expect(performance.now() - asked).toBeLessThan(5_000);
    } finally {
      await flaky.end();
    }
  });
});

describe('cleaning up', () => {
  test("deletes practice stores nobody visited for 7 days, and never an operator's workspace", async () => {
    const [expired, recent, real] = [await createStore(pool), await createStore(pool), await createStore(pool)];
    for (const store of [expired, recent, real]) {
      await sendEvent(pool, store);
      for (const app of [store.orders, store.analytics]) await drain(pool, app, 200);
    }
    const lastSeen = (id: string, ago: string) =>
      pool.query('update workspaces set last_seen_at = now() - $2::interval where id = $1', [id, ago]);
    await lastSeen(expired.workspaceId, '7 days 1 hour');
    await lastSeen(recent.workspaceId, '6 days 23 hours');
    await lastSeen(real.workspaceId, '400 days');
    await pool.query('update workspaces set practice = false where id = $1', [real.workspaceId]);

    start();
    const left = async () => (await pool.query('select id from workspaces')).rows.map((row) => row.id).sort();
    await eventually('the expired store is gone', 4_000, async () => !(await left()).includes(expired.workspaceId));
    expect(await left()).toEqual([recent.workspaceId, real.workspaceId].sort());
    expect(await count(pool, 'events')).toBe(2);
  });

  // Six visitors can fill the space of all practice stores. Then everyone else's samples are refused.
  test.each([
    [240, 0, ['day old', 'real', 'week old']],
    [241, 0, ['real', 'today']],
    [1, 40_001, ['real', 'today']],
  ])('with %i MB and %i events in all practice stores', async (mb, events, expected) => {
    const ages: Record<string, string> = { 'week old': '6 days', 'day old': '25 hours', today: '23 hours', real: '400 days' };
    const names = new Map<string, string>();
    for (const [name, ago] of Object.entries(ages)) {
      if (name === 'today' && mb === 240) continue;
      const { workspaceId } = await createStore(pool);
      names.set(workspaceId, name);
      await pool.query('update workspaces set last_seen_at = now() - $2::interval, practice = $3 where id = $1', [workspaceId, ago, name !== 'real']);
    }
    await pool.query('insert into worker_status (practice_bytes, practice_events) values ($1, $2)', [mb * 1024 * 1024, events]);
    const { workspaceId: expired } = await createStore(pool);
    await pool.query(`update workspaces set last_seen_at = now() - interval '8 days' where id = $1`, [expired]);

    start();
    const left = async () => (await pool.query('select id from workspaces')).rows.map((row) => row.id as string);
    await eventually('the cleanup has run', 4_000, async () => !(await left()).includes(expired));
    expect((await left()).map((id) => names.get(id)).sort()).toEqual(expected);
  });
});
