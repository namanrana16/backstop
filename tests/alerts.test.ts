import { describe, expect, test } from 'vitest';
import { sweepAlerts } from '@/lib/engine/alerts';
import { claim, sendAllAgain } from '@/lib/engine/lane';
import { receive } from '@/lib/engine/receive';
import {
  alertsOf, answer, claimOne, drain, githubHeaders, json, sendEvent, sendEvents,
} from './engine-helpers';
import { createStore, elapse, type Store, useDatabase } from './helpers';

const pool = useDatabase();
const HOUR = 3600;

const openAlerts = async (kind: string) => (await alertsOf(pool, kind)).filter((a) => a.closed_at === null);

/** Sends one event and has the orders app answer it. */
async function exchange(store: Store, status: number | null) {
  await sendEvent(pool, store);
  await answer(pool, [await claimOne(pool, store.orders)], status);
}

describe('refusing', () => {
  test('one refusal opens nothing; two in a row open one alert', async () => {
    const store = await createStore(pool);
    await exchange(store, 401);
    expect(await alertsOf(pool, 'refusing')).toEqual([]);
    await exchange(store, 401);
    expect(await alertsOf(pool, 'refusing')).toMatchObject([{ app_id: store.orders, closed_at: null, last_status: 401 }]);
    await exchange(store, 403);
    expect(await alertsOf(pool, 'refusing')).toHaveLength(1);
  });

  test.each([200, 422])('it closes when the latest answer is %i', async (status) => {
    const store = await createStore(pool);
    await exchange(store, 404);
    await exchange(store, 404);
    await exchange(store, status);
    expect(await openAlerts('refusing')).toEqual([]);
    expect(await alertsOf(pool, 'refusing')).toHaveLength(1);
  });

  test.each([500, 503, 429, 408, null])('it stays open when the latest answer is %s, which proves nothing', async (status) => {
    const store = await createStore(pool);
    await exchange(store, 401);
    await exchange(store, 401);
    await exchange(store, status);
    expect(await openAlerts('refusing')).toHaveLength(1);
    await elapse(pool, HOUR);
    await drain(pool, store.orders, 200);
    expect(await openAlerts('refusing')).toEqual([]);
  });

  test('two refusals with another answer between them open nothing', async () => {
    const store = await createStore(pool);
    await exchange(store, 401);
    await exchange(store, 500);
    await exchange(store, 401);
    expect(await alertsOf(pool, 'refusing')).toEqual([]);
  });
});

describe('turned down', () => {
  test('one alert however many are turned down, closed only when none are left', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 2);
    await drain(pool, store.orders, 422);
    await sweepAlerts(pool);
    expect(await openAlerts('turned_down')).toHaveLength(1);

    await pool.query(`update deliveries set state = 'accepted', accepted_at = now()
      where id = (select id from deliveries where state = 'needs_you' limit 1)`);
    await sweepAlerts(pool);
    expect(await openAlerts('turned_down')).toHaveLength(1);

    await sendAllAgain(pool, store.workspaceId, store.orders, '2');
    await sweepAlerts(pool);
    expect(await openAlerts('turned_down')).toHaveLength(1);
    const resend = await claimOne(pool, store.orders);
    await sweepAlerts(pool);
    expect(await openAlerts('turned_down')).toHaveLength(1);
    await answer(pool, [resend], 422);
    await sweepAlerts(pool);
    expect(await openAlerts('turned_down')).toHaveLength(1);
    await sendAllAgain(pool, store.workspaceId, store.orders, '4');
    await drain(pool, store.orders, 200);
    await sweepAlerts(pool);
    expect(await openAlerts('turned_down')).toEqual([]);
    expect(await alertsOf(pool, 'turned_down')).toHaveLength(1);
  });
});

describe('overdue', () => {
  // SPEC: "undelivered" is read as waiting or sending.
  const overdue = async (appId: string) => (await openAlerts('overdue')).filter((a) => a.app_id === appId);

  test('it opens once something has been undelivered for 30 minutes, and closes when nothing is', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    await elapse(pool, 29 * 60);
    await sweepAlerts(pool);
    expect(await overdue(store.orders)).toEqual([]);

    await elapse(pool, 2 * 60);
    await sweepAlerts(pool);
    await sweepAlerts(pool);
    expect(await overdue(store.orders)).toHaveLength(1);

    await drain(pool, store.orders, 200);
    await sweepAlerts(pool);
    expect(await overdue(store.orders)).toEqual([]);
    expect(await overdue(store.analytics)).toHaveLength(1);
  });

  test('a delivery stuck in flight counts too', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    await claim(pool, store.orders);
    await elapse(pool, 31 * 60);
    await sweepAlerts(pool);
    expect(await overdue(store.orders)).toHaveLength(1);
  });

  test('an old event sent again does not raise it at once', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    await drain(pool, store.orders, 422);
    await elapse(pool, 2 * HOUR);
    await sendAllAgain(pool, store.workspaceId, store.orders, '1');
    await sweepAlerts(pool);
    expect(await overdue(store.orders)).toEqual([]);
  });
});

const bad = (store: Store) =>
  receive(pool, {
    token: store.sources.github.token, raw: json({}), headers: githubHeaders('wrong', json({})),
  });
const good = (store: Store) =>
  receive(pool, {
    token: store.sources.github.token, raw: json({}), headers: githubHeaders(store.sources.github.secret!, json({})),
  });

describe('signatures', () => {
  test('a refused signature opens an alert for that source, and a good request closes it', async () => {
    const store = await createStore(pool);
    await good(store);
    await elapse(pool, 60);
    await bad(store);
    await sweepAlerts(pool);
    await sweepAlerts(pool);
    expect(await alertsOf(pool, 'signatures')).toMatchObject([
      { source_id: store.sources.github.id, app_id: null, workspace_id: store.workspaceId, closed_at: null },
    ]);

    await good(store);
    await sweepAlerts(pool);
    expect(await openAlerts('signatures')).toEqual([]);
  });

  test('nothing opens if a good request has already followed', async () => {
    const store = await createStore(pool);
    await bad(store);
    await elapse(pool, 1);
    await good(store);
    await sweepAlerts(pool);
    expect(await openAlerts('signatures')).toEqual([]);
  });

  test('it closes 24 hours after the refusal', async () => {
    const store = await createStore(pool);
    await bad(store);
    await sweepAlerts(pool);
    await elapse(pool, 24 * HOUR - 60);
    await sweepAlerts(pool);
    expect(await openAlerts('signatures')).toHaveLength(1);
    await elapse(pool, 120);
    await sweepAlerts(pool);
    expect(await openAlerts('signatures')).toEqual([]);
  });
});

describe('too large', () => {
  test('it stays open after a good request, and closes 24 hours after the refusal', async () => {
    const store = await createStore(pool);
    await receive(pool, { token: store.sources.github.token, raw: Buffer.alloc(4 * 1024 * 1024 + 1), headers: new Headers() });
    await sweepAlerts(pool);
    expect(await alertsOf(pool, 'too_large')).toMatchObject([{ source_id: store.sources.github.id, closed_at: null }]);

    await elapse(pool, 60);
    await good(store);
    await elapse(pool, 24 * HOUR - 120);
    await sweepAlerts(pool);
    expect(await openAlerts('too_large')).toHaveLength(1);

    await elapse(pool, 120);
    await sweepAlerts(pool);
    expect(await openAlerts('too_large')).toEqual([]);
    expect(await alertsOf(pool, 'too_large')).toHaveLength(1);
  });
});
