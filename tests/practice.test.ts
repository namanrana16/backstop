import { sampleReport } from '@/lib/words';
import { DELIVERY_VERSION } from '@/lib/events';
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { POST as burst } from '@/app/api/w/[ws]/practice/burst/route';
import { POST as dismissAll } from '@/app/api/w/[ws]/apps/[id]/dismiss-all/route';
import { POST as sendAll } from '@/app/api/w/[ws]/apps/[id]/send-all-again/route';
import { POST as sendThese } from '@/app/api/w/[ws]/apps/[id]/send-these-again/route';
import { POST as tryAppNow } from '@/app/api/w/[ws]/apps/[id]/try-now/route';
import { POST as sendOneAgain } from '@/app/api/w/[ws]/deliveries/[id]/send-again/route';
import { database } from '@/lib/db';
import { sweepAlerts } from '@/lib/engine/alerts';
import { emptyStore } from '@/lib/engine/lane';
import { PRACTICE_REPEATS } from '@/lib/engine/policy';
import { findWorkspace, type Workspace } from '@/lib/now';
import { sendBurst, sendOne, setMode, simulateOutage } from '@/lib/practice/practice';
import { alertsOf, appRow, deliveryOf, sendEvent } from './engine-helpers';
import { createStore, elapse, type Store, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

// What a visitor can press in a practice store.

const pool = useDatabase();
vi.stubEnv('DATABASE_URL', testDatabaseUrl());
vi.stubEnv('PUBLIC_URL', 'http://backstop.test');
afterEach(() => vi.unstubAllGlobals());
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});

let store: Store;
let workspace: Workspace;
let samples: { email?: string; order?: string }[] = [];
beforeEach(async () => {
  store = await createStore(pool);
  workspace = (await findWorkspace(pool, store.token))!;
  samples = [];
  // Keeps the samples instead of sending them, and doesn't take 10 seconds over it.
  vi.stubGlobal('fetch', async (_: string, { body }: { body: Buffer }) => {
    const event = JSON.parse(body.toString());
    samples.push({ email: event.data?.object.receipt_email ?? event.data?.object.customer_details?.email ?? event.email, order: event.data?.object.metadata?.order_id ?? event.name });
    return Response.json({ id: '00000000-0000-4000-8000-000000000000' });
  });
  const wait = setTimeout;
  vi.stubGlobal('setTimeout', (work: () => void, ms = 0) => wait(work, ms / 50));
});

describe('100 events at once', () => {
  const press = () => burst(new Request('http://backstop.test', { method: 'POST' }), { params: Promise.resolve({ ws: store.token }) });

  test('work once every 30 seconds, and a second press says how long to wait', async () => {
    expect((await press()).status).toBe(200);
    await elapse(pool, 10);
    const refused = await press();
    expect(refused.status).toBe(429);
    const seconds = Number(/in (\d+) seconds/.exec((await refused.json()).error)?.[1]);
    expect(seconds).toBeGreaterThan(15);
    expect(seconds).toBeLessThanOrEqual(20);
    expect(samples).toHaveLength(100);
    await elapse(pool, 21);
    expect((await press()).status).toBe(200);
  });

  test('two presses at the same moment are one burst', async () => {
    const answers = await Promise.all([press(), press(), press()]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 429, 429]);
    expect(samples).toHaveLength(100);
  });

  test('"Start over" is not a way around it, and another store has its own', async () => {
    await press();
    await emptyStore(pool, store.workspaceId);
    expect((await press()).status).toBe(429);
    store = await createStore(pool);
    expect((await press()).status).toBe(200);
  });
});

describe('the first customer is Kavya Shah, as on the front page', () => {
  const KAVYA = { email: 'kavya.shah@example.com', order: expect.stringMatching(/1042$/) };

  test.each(['payment', 'checkout', 'order'] as const)('in a %s', async (kind) => {
    await sendOne(pool, workspace, kind, 'http://backstop.test');
    expect(samples[0]).toMatchObject(kind === 'checkout' ? { email: KAVYA.email } : KAVYA);
  });

  test('in an outage', async () => {
    await simulateOutage(pool, workspace, 'http://backstop.test');
    expect(samples).toHaveLength(8);
    expect(samples.slice(0, 2)).toEqual([KAVYA, KAVYA]);
    expect(new Set(samples.map(({ email }) => email)).size).toBe(4);
  });

  test('among 100 at once, at the front', async () => {
    await sendBurst(pool, workspace, 'http://backstop.test');
    expect(samples).toHaveLength(100);
    expect(samples[0]).toEqual(KAVYA);
  });

  test('but only the first', async () => {
    const event = await sendEvent(pool, store);
    await pool.query(`update events set customer_name = 'Arjun Mehta' where id = $1`, [event]);
    for (let i = 0; i < 40; i += 1) await sendOne(pool, workspace, 'payment', 'http://backstop.test');
    expect(new Set(samples.map(({ email }) => email)).size).toBeGreaterThan(5);
    expect(samples.every(({ order }) => order?.endsWith('1042'))).toBe(false);
  });
});

test('a failing practice app fails long enough to see that something is overdue, and then stops by itself', async () => {
  await setMode(pool, store.workspaceId, store.orders, 'failing');
  await sendEvent(pool, store);
  await elapse(pool, 31 * 60);
  await sweepAlerts(pool);
  const stillFailing = async () => (await appRow(pool, store.orders)).practice_until > (await pool.query('select now() as now')).rows[0].now;
  expect(await stillFailing()).toBe(true);
  expect(await alertsOf(pool, 'overdue')).not.toEqual([]);
  await elapse(pool, 15 * 60);
  expect(await stillFailing()).toBe(false);
});

test('"I\'ve handled these" without a time we can read is refused, and never means all of them', async () => {
  for (const body of [{}, { asOf: null }, { asOf: 'yesterday' }, { asOf: '\0' }, { version: '1' }]) {
    const request = new Request('http://backstop.test', { method: 'POST', body: JSON.stringify(body) });
    const answer = await dismissAll(request, { params: Promise.resolve({ ws: store.token, id: store.orders }) });
    expect(answer.status).toBe(400);
    expect((await answer.json()).error).toMatch(/^Refresh/);
  }
});

describe('sending again and again', () => {
  const params = (id: string) => ({ params: Promise.resolve({ ws: store.token, id }) });
  const press = (body: object = {}) => new Request('http://backstop.test', { method: 'POST', body: JSON.stringify(body) });
  const resend = async (delivery: string) => {
    const { rows } = await pool.query('select ' + DELIVERY_VERSION + ' as version from deliveries where id = $1', [delivery]);
    return sendOneAgain(press({ version: rows[0].version }), params(delivery));
  };
  const BUTTONS: [string, (delivery: string) => Promise<Response>][] = [
    ['one event', resend],
    ['all of them', () => sendAll(press({ version: '0' }), params(store.orders))],
    ['these', () => sendThese(press({ asOf: '2099-01-01T00:00Z' }), params(store.orders))],
    ['try now', () => tryAppNow(press(), params(store.orders))],
  ];
  /** As many tries as a store may have after the first ones, less `spare`. */
  async function wornOut(spare = 0): Promise<string> {
    const event = await sendEvent(pool, store);
    await pool.query(
      `insert into attempts (delivery_id, number, kind, finished_at, result)
       select d.id, n, 'resend', now(), 'turned_down' from deliveries d, generate_series(2, $3::int + 1) n where d.event_id = $1 and d.app_id = $2`,
      [event, store.orders, PRACTICE_REPEATS - spare]);
    return (await deliveryOf(pool, event, store.orders)).id;
  }

  // Tries aren't counted as space, and the 500 MB are shared with real stores.
  test.each(BUTTONS)('ends at a limit, and says what to do: %s', async (_, button) => {
    const refused = await button(await wornOut());
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatch(/sent events again 1,500 times.*Start over/);
  });

  test.each(BUTTONS)('works below it, and in a real workspace always: %s', async (_, button) => {
    expect((await button(await wornOut(1))).status).toBe(200);
    await pool.query('update workspaces set practice = false');
    expect((await button(await wornOut())).status).toBe(200);
  });

  // An outage makes many events fail once. That isn't her pressing anything.
  test.each(['first', 'retry'])('a try of kind "%s" doesn\'t count', async (kind) => {
    const delivery = await wornOut();
    await pool.query('update attempts set kind = $1', [kind]);
    expect((await resend(delivery)).status).toBe(200);
  });

  test('"Start over" gives a fresh start', async () => {
    await wornOut();
    await emptyStore(pool, store.workspaceId);
    expect((await sendThese(press({ asOf: '2099-01-01T00:00Z' }), params(store.orders))).status).toBe(200);
  });
});

test('timeout mode survives a round trip independently of slow success', async () => {
  await setMode(pool, store.workspaceId, store.orders, 'timeout');
  expect((await appRow(pool, store.orders)).practice_mode).toBe('timeout');
  expect((await appRow(pool, store.analytics)).practice_mode).toBe('working');
});

test('practice distinguishes refusals and uncertain results from saves', () => {
  const report = sampleReport({ sent: 8, accepted: ['a', 'b'], refused: { 'no answer': 4, 429: 2 } });
  expect(report).toContain('2 of 8 confirmed saved');
  expect(report).toContain('2 refused');
  expect(report).toContain('4 without a reply');
  expect(report).toContain('limit reached');
});
