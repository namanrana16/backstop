import { describe, expect, test } from 'vitest';
import { sweepAlerts } from '@/lib/engine/alerts';
import { appsWithWork, claim, dismiss, dismissAll, finish, sendAgain } from '@/lib/engine/lane';
import { listEvents, readEvent } from '@/lib/events';
import { asText } from '@/lib/followup';
import { findWorkspace, readNow } from '@/lib/now';
import { describe as describeNow } from '@/lib/sentence';
import {
  alertsOf, answer, appRow, attemptsOf, claimOne, deliveriesOf, deliveryOf, drain, json, reply, sendEvent, startHold,
  stripeHeaders, untilSleeping, withTrigger,
} from './engine-helpers';
import { createStore, elapse, type Store, useDatabase } from './helpers';
import { receive } from '@/lib/engine/receive';

const pool = useDatabase();

const now = async (store: Store) => readNow(pool, (await findWorkspace(pool, store.token))!);
const headline = async (store: Store) => {
  await pool.query('update worker_status set seen_at = now()');
  return describeNow(await now(store), (iso) => iso);
};
const openAlerts = async (kind: string) => (await alertsOf(pool, kind)).filter((alert) => !alert.closed_at);
const drop = (store: Store, delivery: { id: string; version: string }) => dismiss(pool, store.workspaceId, delivery.id, delivery.version);

/** A payment from a customer we can name, turned down by the Orders app and taken by the other. */
async function turnedDown(store: Store, id = 'evt_1') {
  const raw = json({ id, type: 'payment_intent.succeeded', data: { object: { receipt_email: `${id}@example.com`, shipping: { name: 'Kavya Shah' } } } });
  const { body } = await receive(pool, { token: store.sources.stripe.token, raw, headers: stripeHeaders(store.sources.stripe.secret!, raw) });
  await drain(pool, store.orders, 422);
  await drain(pool, store.analytics, 200);
  return deliveryOf(pool, body.id as string, store.orders);
}

describe('one event', () => {
  test('a stale tab cannot cancel a resend or undo a dismissal', async () => {
    const store = await createStore(pool);
    const first = await turnedDown(store);
    expect(await sendAgain(pool, store.workspaceId, first.id, first.version)).toBe(1);
    expect(await drop(store, first)).toBe(0);
    await drain(pool, store.orders, 422);
    const second = await deliveryOf(pool, first.event_id, store.orders);
    expect(await drop(store, first)).toBe(0);
    expect(await drop(store, second)).toBe(1);
    expect(await sendAgain(pool, store.workspaceId, second.id, second.version)).toBe(0);
    expect((await deliveryOf(pool, first.event_id, store.orders)).state).toBe('dismissed');
  });

  test('dismissing what was turned down clears everything that asked for her, and keeps every try', async () => {
    const store = await createStore(pool);
    const delivery = await turnedDown(store);
    expect((await headline(store)).tone).toBe('needs_you');
    expect((await now(store)).followUp.outstanding).toBe(1);

    expect(await drop(store, delivery)).toBe(1);

    const after = await now(store);
    expect(after.apps[0]).toMatchObject({ needsYou: 0, open: 0, dismissed: 1 });
    expect(after.alerts).toEqual([]);
    expect(await openAlerts('turned_down')).toEqual([]);
    expect(after.followUp).toMatchObject({ outstanding: 0, late: 0, unnamed: 0, people: [] });
    expect(asText(after.followUp.people)).toBe('');
    expect(await headline(store)).toMatchObject({ tone: 'calm', detail: '1 event in the last 24 hours. It was marked as handled.' });
    expect(await attemptsOf(pool, delivery.id)).toMatchObject([{ status: 422, result: 'turned_down' }]);
  });

  test('a waiting event can be dismissed, and is never sent or overdue again', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    await drain(pool, store.analytics, 200);
    expect(await drop(store, await deliveryOf(pool, event, store.orders))).toBe(1);
    await elapse(pool, 3600);
    await sweepAlerts(pool);
    expect(await appsWithWork(pool)).toEqual([]);
    expect(await claim(pool, store.orders)).toEqual([]);
    expect(await openAlerts('overdue')).toEqual([]);
    expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'dismissed', tries: 0 });
  });

  test('other turned-down events keep the alert open', async () => {
    const store = await createStore(pool);
    const delivery = await turnedDown(store, 'evt_1');
    await turnedDown(store, 'evt_2');
    await drop(store, delivery);
    expect(await openAlerts('turned_down')).toHaveLength(1);
    expect(await headline(store)).toMatchObject({ text: 'Orders app turned down 1 event with 422.' });
  });

  test('an accepted one, another store\'s, and one dismissed already are left alone', async () => {
    const [store, other] = [await createStore(pool), await createStore(pool)];
    const delivery = await turnedDown(store);
    expect(await drop(other, delivery)).toBe(0);
    const [taken] = await deliveriesOf(pool, store.analytics);
    expect(await drop(store, taken)).toBe(0);
    expect(await drop(store, delivery)).toBe(1);
    expect(await drop(store, delivery)).toBe(0);
  });

  test('an extra copy of something accepted goes back to accepted', async () => {
    const store = await createStore(pool);
    await turnedDown(store);
    const [taken] = await deliveriesOf(pool, store.analytics);
    const tried = (await deliveryOf(pool, taken.event_id, store.analytics)).version;
    await sendAgain(pool, store.workspaceId, taken.id, tried, true);
    await drain(pool, store.analytics, 422);
    expect((await now(store)).apps[1]).toMatchObject({ extraFailed: 1 });
    expect(await drop(store, await deliveryOf(pool, taken.event_id, store.analytics))).toBe(1);
    expect((await now(store)).apps[1]).toMatchObject({ extraFailed: 0, dismissed: 0 });
    expect((await deliveriesOf(pool, store.analytics))[0].state).toBe('accepted');

    const again = (await deliveryOf(pool, taken.event_id, store.analytics)).version;
    await sendAgain(pool, store.workspaceId, taken.id, again, true);
    expect(await drop(store, await deliveryOf(pool, taken.event_id, store.analytics))).toBe(1);
    expect(await claim(pool, store.analytics)).toEqual([]);
    expect((await deliveriesOf(pool, store.analytics))[0].state).toBe('accepted');
  });
});

describe('while it is being sent', () => {
  test('it cannot be dismissed', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    await claimOne(pool, store.orders);
    const delivery = await deliveryOf(pool, event, store.orders);
    expect(await drop(store, delivery)).toBe(0);
    expect((await deliveryOf(pool, event, store.orders)).state).toBe('sending');
  });

  test('a worker that is just claiming it wins', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    const delivery = await deliveryOf(pool, event, store.orders);
    await withTrigger(pool, 'attempts', 'insert', 'perform pg_sleep(0.4)', async () => {
      const claiming = claim(pool, store.orders);
      await untilSleeping(pool);
      const [dismissed, claimed] = await Promise.all([drop(store, delivery), claiming]);
      expect(dismissed).toBe(0);
      expect(claimed).toHaveLength(1);
      await answer(pool, claimed, 200);
    });
    expect((await deliveryOf(pool, event, store.orders)).state).toBe('accepted');
  });

  test('a worker that comes just after finds nothing', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    const delivery = await deliveryOf(pool, event, store.orders);
    await withTrigger(pool, 'deliveries', 'update', 'perform pg_sleep(0.4)', async () => {
      const dismissing = drop(store, delivery);
      await untilSleeping(pool);
      const [claimed, dismissed] = await Promise.all([claim(pool, store.orders), dismissing]);
      expect(claimed).toEqual([]);
      expect(dismissed).toBe(1);
    });
  });

  test('a yes that arrives after all makes it accepted', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    const slow = await claimOne(pool, store.orders);
    await elapse(pool, 60);
    await answer(pool, [await claimOne(pool, store.orders)], 422);
    await drop(store, await deliveryOf(pool, event, store.orders));
    await finish(pool, slow, reply(200));
    expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'accepted', dismissed_at: null });
    expect((await now(store)).apps[0]).toMatchObject({ dismissed: 0 });
  });
});

describe('undo', () => {
  test('"Send again" puts it back in line, with no second question', async () => {
    const store = await createStore(pool);
    const delivery = await turnedDown(store);
    await drop(store, delivery);
    expect(await sendAgain(pool, store.workspaceId, delivery.id, (await deliveryOf(pool, delivery.event_id, store.orders)).version)).toBe(1);
    expect((await now(store)).followUp.outstanding).toBe(1);
    await drain(pool, store.orders, 200);
    expect(await deliveryOf(pool, delivery.event_id, store.orders)).toMatchObject({ state: 'accepted', dismissed_at: null });
  });

  test('if it is turned down again, it needs her again', async () => {
    const store = await createStore(pool);
    const delivery = await turnedDown(store);
    await drop(store, delivery);
    await sendAgain(pool, store.workspaceId, delivery.id, (await deliveryOf(pool, delivery.event_id, store.orders)).version);
    await drain(pool, store.orders, 422);
    expect(await openAlerts('turned_down')).toHaveLength(1);
    expect((await now(store)).apps[0]).toMatchObject({ needsYou: 1, dismissed: 0 });
  });
});

describe('everything an app turned down', () => {
  test('goes at once, but only the list she saw', async () => {
    const store = await createStore(pool);
    await turnedDown(store, 'evt_1');
    await turnedDown(store, 'evt_2');
    const seen = (await now(store)).apps[0]!.rejectedAsOf!;
    const late = await turnedDown(store, 'evt_3');
    expect(await dismissAll(pool, store.workspaceId, store.orders, seen)).toBe(2);
    expect((await deliveryOf(pool, late.event_id, store.orders)).state).toBe('needs_you');
    expect(await openAlerts('turned_down')).toHaveLength(1);
    expect(await dismissAll(pool, store.workspaceId, store.orders, seen)).toBe(0);
    expect(await dismissAll(pool, store.workspaceId, store.orders, (await now(store)).apps[0]!.rejectedAsOf!)).toBe(1);
    expect(await openAlerts('turned_down')).toEqual([]);
    expect(await headline(store)).toMatchObject({ tone: 'calm' });
    expect((await now(store)).apps[0]!.rejectedAsOf).toBeNull();
  });

  test('one she sent again meanwhile, and that was turned down again, is not on that list', async () => {
    const store = await createStore(pool);
    const [first] = [await turnedDown(store, 'evt_1'), await turnedDown(store, 'evt_2')];
    const seen = (await now(store)).apps[0]!.rejectedAsOf!;
    await sendAgain(pool, store.workspaceId, first.id, first.version);
    await drain(pool, store.orders, 422);
    expect(await dismissAll(pool, store.workspaceId, store.orders, seen)).toBe(1);
    expect((await deliveryOf(pool, first.event_id, store.orders)).state).toBe('needs_you');
  });

  test('leaves waiting events, other apps and other stores alone', async () => {
    const [store, stranger] = [await createStore(pool), await createStore(pool)];
    await sendEvent(pool, store);
    await drain(pool, store.orders, 422);
    await drain(pool, store.analytics, 422);
    const waiting = await sendEvent(pool, store);
    const seen = (await now(store)).apps[0]!.rejectedAsOf!;
    expect(await dismissAll(pool, stranger.workspaceId, store.orders, seen)).toBe(0);
    expect(await dismissAll(pool, store.workspaceId, store.orders, seen)).toBe(1);
    expect((await now(store)).apps).toMatchObject([{ needsYou: 0, open: 1 }, { needsYou: 1 }]);
    expect((await deliveryOf(pool, waiting, store.orders)).state).toBe('waiting');
  });
});

describe('the lane', () => {
  test('a refusing alert closes quietly once nothing is left for that app', async () => {
    const store = await createStore(pool);
    const events = [await sendEvent(pool, store), await sendEvent(pool, store)];
    await answer(pool, await claim(pool, store.orders), 401);
    expect(await openAlerts('refusing')).toHaveLength(1);
    await drop(store, await deliveryOf(pool, events[0]!, store.orders));
    expect(await openAlerts('refusing')).toHaveLength(1);
    await drop(store, await deliveryOf(pool, events[1]!, store.orders));
    const [alert] = await alertsOf(pool, 'refusing');
    expect(alert.closed_at).not.toBeNull();
    expect(alert.close_sent_at).not.toBeNull();
  });

  test('dismissing everything behind a hold ends it, and never says the app is back', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await drain(pool, store.analytics, 200);
    const [last, ...rest] = await deliveriesOf(pool, store.orders);
    for (const delivery of rest) await drop(store, delivery);
    expect((await appRow(pool, store.orders)).held_at).not.toBeNull();
    await drop(store, last);
    expect(await appRow(pool, store.orders)).toMatchObject({ held_at: null, next_probe_at: null, failures_in_a_row: 0 });
    await elapse(pool, 60);
    expect(await appsWithWork(pool)).toEqual([]);
    expect(await headline(store)).toMatchObject({ tone: 'calm' });
  });
});

test('the event page and the list show it, and the list can filter on it', async () => {
  const store = await createStore(pool);
  const delivery = await turnedDown(store);
  await drop(store, delivery);
  const event = (await readEvent(pool, store.workspaceId, delivery.event_id))!;
  expect(event.deliveries[0]).toMatchObject({ state: 'dismissed', dismissedAt: expect.any(String), acceptedAt: null });
  const ids = async (state: 'dismissed' | 'needs_you' | 'open') =>
    (await listEvents(pool, store.workspaceId, { app: store.orders, state })).events.map(({ id }) => id);
  expect(await ids('dismissed')).toEqual([delivery.event_id]);
  expect(await ids('needs_you')).toEqual([]);
  expect(await ids('open')).toEqual([]);
});
