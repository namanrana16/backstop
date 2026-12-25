import { afterAll, describe, expect, test, vi } from 'vitest';
import { openPool } from '@/lib/db';
import { appsWithWork, claim, finish, sendAgain, sendAllAgain, tryNow } from '@/lib/engine/lane';
import {
  alertsOf, answer, appRow, attemptsOf, claimOne, type Claim, deliveriesOf, deliveryOf, drain, json, reply,
  secondsAhead, sendEvent, sendEvents, startHold,
} from './engine-helpers';
import { createStore, elapse, type Store, useDatabase } from './helpers';

const pool = useDatabase();
const second = openPool(process.env.TEST_DATABASE_URL!, 5);
afterAll(() => second.end());

const ids = (claimed: Claim[]) => claimed.map((c) => c.deliveryId).sort();
const held = async (appId: string) => (await appRow(pool, appId)).held_at !== null;

/** Sends one event, answers its first attempt, and returns the event and delivery. */
async function answerOne(store: Store, status: number | null, retryAfter: string | null = null) {
  const event = await sendEvent(pool, store);
  const claimed = await claimOne(pool, store.orders);
  await finish(pool, claimed, reply(status, { retryAfter }));
  return { event, claimed, delivery: await deliveryOf(pool, event, store.orders) };
}

describe('claiming', () => {
  test('a claim hands over the stored bytes and records a first attempt under a lease', async () => {
    const store = await createStore(pool);
    const raw = Buffer.from('{"a":  1}\n');
    const event = await sendEvent(pool, store, raw);
    const claimed = await claimOne(pool, store.orders);

    expect(claimed).toMatchObject({ eventId: event, number: 1, kind: 'first' });
    expect(claimed.body.equals(raw)).toBe(true);
    const delivery = await deliveryOf(pool, event, store.orders);
    expect(delivery).toMatchObject({ id: claimed.deliveryId, state: 'sending', lease_token: claimed.leaseToken });
    expect(await secondsAhead(pool, 'deliveries', 'lease_until', delivery.id)).toBeCloseTo(30, 0);
    expect(await attemptsOf(pool, delivery.id)).toMatchObject([{ id: claimed.attemptId, number: 1, kind: 'first', finished_at: null }]);
  });

  test('at most 5 are in flight per app, oldest first, and a finished one frees a place', async () => {
    const store = await createStore(pool);
    const events = await sendEvents(pool, store, 8);
    const first = await claim(pool, store.orders);
    expect(first.map((c) => c.eventId).sort()).toEqual(events.slice(0, 5).sort());
    expect(await claim(pool, store.orders)).toEqual([]);
    await finish(pool, first[0]!, reply(200));
    expect(await claim(pool, store.orders)).toHaveLength(1);
  });

  test('two workers claiming 50 deliveries never take the same one, and share the 5 places', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 50);
    const taken: string[] = [];
    for (let round = 0; round < 50; round++) {
      const [a, b] = await Promise.all([claim(pool, store.orders), claim(second, store.orders)]);
      const both = [...a, ...b];
      if (!both.length) break;
      expect(both.length).toBeLessThanOrEqual(5);
      taken.push(...ids(both));
      await answer(pool, both, 200);
    }
    expect(taken).toHaveLength(50);
    expect(new Set(taken).size).toBe(50);
  });

  test('a lane with all its places taken does not slow another app', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 7);
    await claim(pool, store.orders);
    expect(await claim(pool, store.analytics)).toHaveLength(5);
  });

  test('a held lane does not slow another app', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    expect(await drain(pool, store.analytics, 200)).toHaveLength(3);
    expect(await held(store.analytics)).toBe(false);
  });
});

describe('which apps have work', () => {
  test('only apps with something due are listed', async () => {
    const store = await createStore(pool);
    expect(await appsWithWork(pool)).toEqual([]);
    await sendEvent(pool, store);
    expect((await appsWithWork(pool)).sort()).toEqual([store.orders, store.analytics].sort());
    await drain(pool, store.analytics, 200);
    await answer(pool, await claim(pool, store.orders), 500);
    expect(await appsWithWork(pool)).toEqual([]);
    await elapse(pool, 7);
    expect(await appsWithWork(pool)).toEqual([store.orders]);
  });

  test('a held app is listed only when its probe is due', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await drain(pool, store.analytics, 200);
    await elapse(pool, 9);
    expect(await appsWithWork(pool)).toEqual([]);
    await elapse(pool, 2);
    expect(await appsWithWork(pool)).toEqual([store.orders]);
  });

  test('an unfinished delivery counts once its lease has run out', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    await drain(pool, store.analytics, 200);
    await claim(pool, store.orders);
    await elapse(pool, 29);
    expect(await appsWithWork(pool)).toEqual([]);
    await elapse(pool, 2);
    expect(await appsWithWork(pool)).toEqual([store.orders]);
  });
});

describe('finishing: the delivery and the lane', () => {
  test('accepted: done, and the failure count goes back to zero', async () => {
    const store = await createStore(pool);
    await answerOne(store, 500);
    const { delivery } = await answerOne(store, 204);

    expect(delivery.state).toBe('accepted');
    expect(delivery.accepted_at).not.toBeNull();
    expect(await attemptsOf(pool, delivery.id)).toMatchObject([{ status: 204, result: 'accepted', duration_ms: 12 }]);
    const app = await appRow(pool, store.orders);
    expect(app).toMatchObject({ failures_in_a_row: 0, last_status: 204, last_result: 'accepted' });
    expect(app.last_accepted_at).not.toBeNull();
  });

  test('turned down: needs you at once, delayed, never retried, and an alert opens', async () => {
    const store = await createStore(pool);
    await answerOne(store, 500);
    const { delivery } = await answerOne(store, 422);

    expect(delivery).toMatchObject({ state: 'needs_you', delayed: true, last_status: 422 });
    expect(await appRow(pool, store.orders)).toMatchObject({ failures_in_a_row: 0, last_result: 'turned_down' });
    expect(await alertsOf(pool, 'turned_down')).toMatchObject([{ app_id: store.orders, workspace_id: store.workspaceId, closed_at: null }]);
    await elapse(pool, 86_400);
    expect((await claim(pool, store.orders)).map((c) => c.deliveryId)).not.toContain(delivery.id);
  });

  test('slow down: waits as told and is not a failure', async () => {
    const store = await createStore(pool);
    const { delivery } = await answerOne(store, 429, '120');

    expect(delivery).toMatchObject({ state: 'waiting', tries: 0, last_failed_at: null });
    const app = await appRow(pool, store.orders);
    expect(app).toMatchObject({ failures_in_a_row: 0, last_result: 'slow_down' });
    expect(delivery.next_try_at).toEqual(app.resume_after);
    expect(await secondsAhead(pool, 'apps', 'resume_after', store.orders)).toBeCloseTo(120, 0);
  });

  test.each([[500, 'trouble'], [null, 'trouble'], [401, 'refusing'], [302, 'refusing']])(
    'a failure (%s) keeps the event waiting and counts it',
    async (status, result) => {
      const store = await createStore(pool);
      const { delivery } = await answerOne(store, status);

      expect(delivery).toMatchObject({ state: 'waiting', tries: 1, delayed: true });
      expect(delivery.last_failed_at).not.toBeNull();
      expect(await appRow(pool, store.orders)).toMatchObject({ failures_in_a_row: 1, last_result: result });
      expect(await attemptsOf(pool, delivery.id)).toMatchObject([{ status, result }]);
    });

  describe('409', () => {
    /** Answers the same event with each status in turn, as it comes due. */
    const answers = async (store: Store, statuses: (number | null)[]) => {
      const event = await sendEvent(pool, store);
      for (const status of statuses) {
        await answer(pool, [await claimOne(pool, store.orders)], status);
        await elapse(pool, 120);
      }
      return deliveryOf(pool, event, store.orders);
    };

    test('after a try with no answer, it is tried again and the lane stays open', async () => {
      const store = await createStore(pool);
      expect(await answers(store, [null, 409])).toMatchObject({ state: 'waiting', tries: 2, last_status: 409 });
      expect(await appRow(pool, store.orders)).toMatchObject({ failures_in_a_row: 0, held_at: null });
      expect(await alertsOf(pool, 'turned_down')).toEqual([]);
      await answer(pool, [await claimOne(pool, store.orders)], 200);
      expect((await deliveriesOf(pool, store.orders))[0].state).toBe('accepted');
    });

    test('a fourth 409 needs her', async () => {
      const store = await createStore(pool);
      expect(await answers(store, [null, 409, 409, 409])).toMatchObject({ state: 'waiting' });
      await answer(pool, [await claimOne(pool, store.orders)], 409);
      expect((await deliveriesOf(pool, store.orders))[0]).toMatchObject({ state: 'needs_you', last_status: 409 });
      expect(await alertsOf(pool, 'turned_down')).toHaveLength(1);
    });

    test.each([[[409]], [[503, 409]], [[null, 503, 409]]])('any other 409 needs her at once: %j', async (statuses) => {
      expect(await answers(await createStore(pool), statuses)).toMatchObject({ state: 'needs_you' });
    });

    test('after a worker that stopped before hearing back, it is tried again too', async () => {
      const store = await createStore(pool);
      const event = await sendEvent(pool, store);
      await claimOne(pool, store.orders);
      await elapse(pool, 60);
      await answer(pool, [await claimOne(pool, store.orders)], 409);
      expect((await deliveryOf(pool, event, store.orders)).state).toBe('waiting');
    });

    test('it ends a hold, because the app is up', async () => {
      const store = await createStore(pool);
      await sendEvents(pool, store, 3);
      await answer(pool, await claim(pool, store.orders), null);
      expect(await held(store.orders)).toBe(true);
      await elapse(pool, 15);
      const probe = await claimOne(pool, store.orders);
      await answer(pool, [probe], 409);
      expect(await held(store.orders)).toBe(false);
      // The others are due at once. This one keeps its own wait, or it would hear 409 again straight away.
      expect(await secondsAhead(pool, 'deliveries', 'next_try_at', probe.deliveryId)).toBeGreaterThan(3);
      expect(await claim(pool, store.orders)).toHaveLength(2);
    });
  });

  test('a response or error containing NUL bytes is recorded, not rejected', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    const claimed = await claimOne(pool, store.orders);
    const response = Buffer.from([0x6f, 0x00, 0xff, 0x00]);
    await finish(pool, claimed, reply(500, { responseStart: response, error: 'bad\u0000 gateway' }));

    const [attempt] = await attemptsOf(pool, claimed.deliveryId);
    expect(attempt.response_start.equals(response)).toBe(true);
    expect(attempt.error).toBe('bad gateway');
    expect((await deliveryOf(pool, event, store.orders)).state).toBe('waiting');
  });
});

describe('trying again', () => {
  test('the first retry comes after about 5 s and is marked as a retry', async () => {
    const store = await createStore(pool);
    await answerOne(store, 500);
    await elapse(pool, 3.5);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 3);
    expect(await claimOne(pool, store.orders)).toMatchObject({ kind: 'retry', number: 2 });
  });

  test('the waits grow 5, 15, 30, 60, 60 s', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    for (const wait of [5, 15, 30, 60, 60]) {
      await answer(pool, [await claimOne(pool, store.orders)], 500);
      const { id } = await deliveryOf(pool, event, store.orders);
      const ahead = await secondsAhead(pool, 'deliveries', 'next_try_at', id);
      expect(ahead).toBeGreaterThan(wait * 0.8 - 1);
      expect(ahead).toBeLessThanOrEqual(wait * 1.2);
      await elapse(pool, wait * 1.2 + 1);
    }
  });

  test.each([[29, 48, 72], [31, 240, 360]])('an event that has waited %i minutes is next tried in %i to %i s', async (minutes, low, high) => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    await pool.query('update deliveries set tries = 10');
    await elapse(pool, minutes * 60);
    await answer(pool, [await claimOne(pool, store.orders)], 500);
    const { id } = await deliveryOf(pool, event, store.orders);
    const ahead = await secondsAhead(pool, 'deliveries', 'next_try_at', id);
    expect(ahead).toBeGreaterThan(low - 1);
    expect(ahead).toBeLessThanOrEqual(high);
  });
});

describe('leases', () => {
  test('a delivery never finished is claimed again after 30 s, and the lost attempt is marked unknown', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    const lost = await claimOne(pool, store.orders);
    await elapse(pool, 29);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 2);
    const again = await claimOne(pool, store.orders);

    expect(again).toMatchObject({ deliveryId: lost.deliveryId, number: 2 });
    expect(again.leaseToken).not.toBe(lost.leaseToken);
    expect((await attemptsOf(pool, lost.deliveryId)).map((a) => a.result)).toEqual(['unknown', null]);
  });

  test('a late acceptance counts, and the newer request failing afterwards is ignored', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    const old = await claimOne(pool, store.orders);
    await elapse(pool, 31);
    const newer = await claimOne(pool, store.orders);
    await finish(pool, old, reply(200));
    await finish(pool, newer, reply(500));

    expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'accepted', tries: 0, last_failed_at: null });
    expect((await appRow(pool, store.orders)).failures_in_a_row).toBe(0);
    expect((await attemptsOf(pool, old.deliveryId)).map((a) => a.result)).toEqual(['accepted', 'trouble']);
  });

  test.each([500, 422])('a late %i only completes its own attempt', async (status) => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    const old = await claimOne(pool, store.orders);
    await elapse(pool, 31);
    const newer = await claimOne(pool, store.orders);
    await finish(pool, old, reply(status));

    expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'sending', lease_token: newer.leaseToken, tries: 0 });
    expect((await appRow(pool, store.orders)).failures_in_a_row).toBe(0);
    const [first, latest] = await attemptsOf(pool, old.deliveryId);
    expect(first.status).toBe(status);
    expect(latest.finished_at).toBeNull();
  });
});

describe('starting a hold', () => {
  test('one event failing again and again never holds an app that has never accepted anything', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    for (let i = 0; i < 8; i++) {
      await answer(pool, [await claimOne(pool, store.orders)], 500);
      await elapse(pool, 75);
    }
    expect(await held(store.orders)).toBe(false);
  });

  test('it takes 3 failures: two events failing once each is not enough', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 3);
    const [a, b, c] = await claim(pool, store.orders);
    await answer(pool, [a!, b!], 500);
    expect(await held(store.orders)).toBe(false);
    await answer(pool, [c!], 500);
    expect(await held(store.orders)).toBe(true);
  });

  test('3 failures from 2 events are enough', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 2);
    await answer(pool, await claim(pool, store.orders), 500);
    await elapse(pool, 7);
    const [retry] = await claim(pool, store.orders);
    await answer(pool, [retry!], 500);
    expect(await held(store.orders)).toBe(true);
  });

  test('a failure from before the last acceptance does not count as a second event', async () => {
    const store = await createStore(pool);
    await answerOne(store, 500);
    await pool.query(`update deliveries set next_try_at = now() + interval '1 day' where tries > 0`);
    await answerOne(store, 200);
    await answerOne(store, 500);
    for (let i = 0; i < 3; i++) {
      await elapse(pool, 40);
      await answer(pool, [await claimOne(pool, store.orders)], 500);
    }
    expect(await held(store.orders)).toBe(false);
  });

  test('one bad event does not delay good ones or hold the lane', async () => {
    const store = await createStore(pool);
    const { event: bad } = await answerOne(store, 500);
    for (let i = 0; i < 6; i++) {
      await elapse(pool, 300);
      const good = await sendEvent(pool, store);
      const claimed = await claim(pool, store.orders);
      expect(claimed.map((c) => c.eventId).sort()).toEqual([bad, good].sort());
      for (const one of claimed) await finish(pool, one, reply(one.eventId === bad ? 500 : 200));
      expect((await deliveryOf(pool, good, store.orders)).state).toBe('accepted');
    }
    expect(await held(store.orders)).toBe(false);
    expect((await deliveryOf(pool, bad, store.orders)).state).toBe('waiting');
  });

  test('a hold probes in 10 s, marks everything waiting or sending as delayed, and records itself', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 7);
    const claimed = await claim(pool, store.orders);
    await answer(pool, claimed.slice(0, 3), 503);

    expect(await held(store.orders)).toBe(true);
    expect(await secondsAhead(pool, 'apps', 'next_probe_at', store.orders)).toBeCloseTo(10, 0);
    expect((await deliveriesOf(pool, store.orders)).map((d) => d.delayed)).toEqual(Array(7).fill(true));
    expect(await alertsOf(pool, 'held')).toMatchObject([{ app_id: store.orders, closed_at: null }]);
  });

  test('requests already in flight that fail after the hold starts do not move the next probe', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 5);
    const claimed = await claim(pool, store.orders);
    await answer(pool, claimed.slice(0, 3), 503);
    const before = (await appRow(pool, store.orders)).next_probe_at;
    await answer(pool, claimed.slice(3), 503);
    expect((await appRow(pool, store.orders)).next_probe_at).toEqual(before);
  });
});

describe('during a hold', () => {
  test('nothing goes out but one probe, after 10 s', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await elapse(pool, 9);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 2);
    expect(await claimOne(pool, store.orders)).toMatchObject({ kind: 'probe' });
    expect(await claim(pool, store.orders)).toEqual([]);
    expect(await secondsAhead(pool, 'apps', 'next_probe_at', store.orders)).toBeCloseTo(30, 0);
  });

  test('probes take the never-tried delivery first, then the one tried longest ago', async () => {
    const store = await createStore(pool);
    const [a, b, c] = await startHold(pool, store);
    await elapse(pool, 1);
    const d = await sendEvent(pool, store);
    const probed: string[] = [];
    for (let i = 0; i < 5; i++) {
      await elapse(pool, 11);
      const probe = await claimOne(pool, store.orders);
      probed.push(probe.eventId);
      await finish(pool, probe, reply(503));
    }
    expect(probed).toEqual([d, a, b, c, d]);
  });

  test.each([[55, 10], [65, 30], [295, 30], [305, 60]])('a probe failing %i s into the hold sets the next %i s on', async (age, wait) => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await elapse(pool, age);
    await answer(pool, [await claimOne(pool, store.orders)], 503);
    expect(await secondsAhead(pool, 'apps', 'next_probe_at', store.orders)).toBeCloseTo(wait, 0);
  });

  test.each([[200, 'accepted'], [422, 'needs_you']])('a probe answered %i ends the hold and makes everything due', async (status, state) => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await elapse(pool, 11);
    const probe = await claimOne(pool, store.orders);
    await finish(pool, probe, reply(status));

    expect(await held(store.orders)).toBe(false);
    const [alert] = await alertsOf(pool, 'held');
    expect(alert.closed_at).not.toBeNull();
    const all = await deliveriesOf(pool, store.orders);
    expect(all.find((d) => d.id === probe.deliveryId).state).toBe(state);
    const rest = all.filter((d) => d.id !== probe.deliveryId);
    expect(rest).toMatchObject([{ state: 'waiting', tries: 0, delayed: true }, { state: 'waiting', tries: 0, delayed: true }]);
    expect(await claim(pool, store.orders)).toHaveLength(2);
  });

  test('a held app with no room for its probe stays held, and is asked again', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await elapse(pool, 15);
    const before = await appRow(pool, store.orders);
    expect(await claim(pool, store.orders, 5, () => false)).toEqual([]);
    const after = await appRow(pool, store.orders);
    expect(after.held_at).toEqual(before.held_at);
    expect(after.next_probe_at).toEqual(before.next_probe_at);
    expect(await claim(pool, store.orders)).toHaveLength(1);
  });

  test('a worker that dies during a probe does not leave the lane held for ever', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await elapse(pool, 11);
    await claimOne(pool, store.orders); // never finished
    expect((await appRow(pool, store.orders)).next_probe_at).not.toBeNull();
    await elapse(pool, 29);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 2);
    expect(await appsWithWork(pool)).toContain(store.orders);
    await answer(pool, [await claimOne(pool, store.orders)], 200);
    await drain(pool, store.orders, 200);

    expect(await held(store.orders)).toBe(false);
    expect((await deliveriesOf(pool, store.orders)).map((d) => d.state)).toEqual(Array(3).fill('accepted'));
  });

  test('a hold with nothing left waiting ends', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await elapse(pool, 11);
    const old = await claimOne(pool, store.orders);
    // Stand-in for the other two having been delivered by then.
    await pool.query(`update deliveries set state = 'accepted', accepted_at = now() where id <> $1`, [old.deliveryId]);
    await elapse(pool, 31);
    await claimOne(pool, store.orders);
    await finish(pool, old, reply(200));
    // SPEC: the spec does not say which call ends such a hold, so give the worker one more turn.
    await elapse(pool, 61);
    await claim(pool, store.orders);
    expect(await held(store.orders)).toBe(false);
  });
});

describe('slowing down', () => {
  test('waiting for the lane does not make it resume early', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    const claimed = await claim(pool, store.orders);
    const date = new Date(Math.ceil(Date.now() / 1000) * 1000 + 60_000);
    const holder = await pool.connect();
    await holder.query('begin');
    await holder.query('update apps set failures_in_a_row = 0 where id = $1', [store.orders]);
    const answering = answer(pool, claimed, 429, date.toUTCString());
    await new Promise((resolve) => setTimeout(resolve, 2_500));
    await holder.query('commit');
    holder.release();
    await answering;
    const early = date.getTime() - (await appRow(pool, store.orders)).resume_after.getTime();
    expect(early).toBeLessThanOrEqual(0);
    expect(early).toBeGreaterThan(-1_100);
  });

  test.each([['an hour fast', 3600], ['an hour slow', -3600]])("a date is compared with the database's clock, when ours is %s", async (_, wrongBy) => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    const claimed = await claim(pool, store.orders);
    const inTenMinutes = new Date(Date.now() + 600_000).toUTCString();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + wrongBy * 1000 });
    try {
      await answer(pool, claimed, 429, inTenMinutes);
    } finally {
      vi.useRealTimers();
    }
    const ahead = await secondsAhead(pool, 'apps', 'resume_after', store.orders);
    expect(ahead).toBeGreaterThan(590);
    expect(ahead).toBeLessThan(602);
  });

  test('a 429 stops the queue at the 5 already sent until Retry-After has passed', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 12);
    const claimed = await claim(pool, store.orders);
    await answer(pool, claimed.slice(0, 1), 429, '60');
    expect(await claim(pool, store.orders)).toEqual([]);
    await answer(pool, claimed.slice(1), 429, '60');
    await drain(pool, store.analytics, 200);
    expect(await appsWithWork(pool)).toEqual([]);
    expect(await held(store.orders)).toBe(false);
    await elapse(pool, 59);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 2);
    expect(await claim(pool, store.orders)).toHaveLength(5);
  });

  test('without Retry-After the lane waits 30 s', async () => {
    const store = await createStore(pool);
    await answerOne(store, 429);
    await elapse(pool, 29);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 2);
    expect(await claim(pool, store.orders)).toHaveLength(1);
  });

  test.each([
    ['a day in seconds', () => '86400', 3600],
    ['a date 10 minutes on', () => new Date(Date.now() + 600_000).toUTCString(), 600],
  ])('Retry-After of %s holds the lane back', async (_, header, wait) => {
    const store = await createStore(pool);
    await answerOne(store, 429, header());
    const ahead = await secondsAhead(pool, 'apps', 'resume_after', store.orders);
    expect(ahead).toBeGreaterThan(wait - 10);
    expect(ahead).toBeLessThanOrEqual(wait);
  });

  test('a 429 to a probe puts the next probe at the end of the wait and keeps the hold', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await elapse(pool, 11);
    await answer(pool, [await claimOne(pool, store.orders)], 429, '120');

    const app = await appRow(pool, store.orders);
    expect(app.held_at).not.toBeNull();
    expect(app.failures_in_a_row).toBe(3);
    expect(app.next_probe_at).toEqual(app.resume_after);
    await elapse(pool, 119);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 2);
    expect(await claimOne(pool, store.orders)).toMatchObject({ kind: 'probe' });
  });
});

describe('outages', () => {
  test.each([
    [503, 20 * 60, 5],
    [404, 20 * 60, 5],
    [503, 6 * 3600, 30],
    [404, 6 * 3600, 30],
  ])('answering %i for %i s loses nothing and never needs her', async (status, outage, step) => {
    const store = await createStore(pool);
    let sent = 2;
    await sendEvents(pool, store, 2);
    const turn = async (answerWith: number) => {
      if ((await appsWithWork(pool)).includes(store.orders)) await drain(pool, store.orders, answerWith);
    };

    const every = outage / 20;
    for (let t = 0; t < outage; t += step) {
      await turn(status);
      await elapse(pool, step);
      if ((t + step) % every === 0) {
        await sendEvent(pool, store);
        sent++;
      }
    }
    for (let t = 0; t < 90; t += 5) {
      await turn(200);
      await elapse(pool, 5);
    }

    const deliveries = await deliveriesOf(pool, store.orders);
    expect(deliveries.map((d) => d.state)).toEqual(Array(sent).fill('accepted'));
    expect(await alertsOf(pool, 'turned_down')).toEqual([]);
    const holds = await alertsOf(pool, 'held');
    expect(holds).toHaveLength(1);
    const lasted = (holds[0].closed_at - holds[0].opened_at) / 1000;
    expect(lasted).toBeGreaterThan(outage - 60);
    expect(lasted).toBeLessThan(outage + 100);
    expect((await alertsOf(pool, 'refusing')).every((a) => a.closed_at !== null)).toBe(true);
  }, 180_000);

  // Review 11, A1: a host that switched the app off answers in its place.
  test.each([402, 421, 423, 499])('41 events on hold behind 503, then %i for 25 s: none is given up on', async (status) => {
    const store = await createStore(pool);
    await startHold(pool, store);
    await sendEvents(pool, store, 38);
    for (let t = 0; t < 25; t += 1) {
      if ((await appsWithWork(pool)).includes(store.orders)) await drain(pool, store.orders, status);
      await elapse(pool, 1);
    }
    const states = async () => (await deliveriesOf(pool, store.orders)).map((delivery) => delivery.state);
    expect(await states()).toEqual(Array(41).fill('waiting'));
    expect((await appRow(pool, store.orders)).held_at).not.toBeNull();
    expect(await alertsOf(pool, 'turned_down')).toEqual([]);

    await elapse(pool, 30);
    await drain(pool, store.orders, 200);
    expect(await states()).toEqual(Array(41).fill('accepted'));
  });
});

/** Sends `count` events and has the orders app turn every one down. */
async function turnDown(store: Store, count: number) {
  const events = await sendEvents(pool, store, count);
  await drain(pool, store.orders, 422);
  return events;
}

describe('sending again', () => {
  test('100 turned down and "send all again" pressed twice: each goes once more, and the other app gets nothing', async () => {
    const store = await createStore(pool);
    await turnDown(store, 100);
    await drain(pool, store.analytics, 200);

    expect(await sendAllAgain(pool, store.workspaceId, store.orders, '100')).toBe(100);
    expect(await sendAllAgain(pool, store.workspaceId, store.orders, '100')).toBe(0);
    const resent = await drain(pool, store.orders, 200);

    expect(resent).toHaveLength(100);
    expect(new Set(ids(resent)).size).toBe(100);
    expect(new Set(resent.map((c) => c.kind))).toEqual(new Set(['resend']));
    expect(await claim(pool, store.analytics)).toEqual([]);
  }, 60_000);

  test('one event sent again twice with the same "last tried" goes once', async () => {
    const store = await createStore(pool);
    const [event] = await turnDown(store, 1);
    const seen = await deliveryOf(pool, event!, store.orders);

    expect(await sendAgain(pool, store.workspaceId, seen.id, seen.tried_text)).toBe(1);
    expect(await sendAgain(pool, store.workspaceId, seen.id, seen.tried_text)).toBe(0);
    expect(await claimOne(pool, store.orders)).toMatchObject({ deliveryId: seen.id, kind: 'resend', number: 2 });
  });

  test('to an app on hold, it leads to a probe at once, and to only one', async () => {
    const store = await createStore(pool);
    const [event] = await turnDown(store, 1);
    await startHold(pool, store);
    const due = async () => (await appsWithWork(pool)).includes(store.orders);
    expect(await due()).toBe(false);

    const seen = await deliveryOf(pool, event!, store.orders);
    expect(await sendAgain(pool, store.workspaceId, seen.id, seen.tried_text)).toBe(1);
    expect(await due()).toBe(true);
    expect((await claimOne(pool, store.orders)).kind).toBe('probe');
    expect(await due()).toBe(false);
    expect((await appRow(pool, store.orders)).held_at).not.toBeNull();
  });

  test('to an app on hold that asked us to wait, it waits', async () => {
    const store = await createStore(pool);
    const [event] = await turnDown(store, 1);
    await startHold(pool, store);
    await elapse(pool, 11);
    await answer(pool, await claim(pool, store.orders), 429, '600');
    const seen = await deliveryOf(pool, event!, store.orders);
    expect(await sendAgain(pool, store.workspaceId, seen.id, seen.tried_text)).toBe(1);
    expect(await appsWithWork(pool)).not.toContain(store.orders);
    expect(await claim(pool, store.orders)).toEqual([]);
  });

  test('a press from an out-of-date page does nothing once it has been tried since', async () => {
    const store = await createStore(pool);
    const [event] = await turnDown(store, 1);
    const stale = await deliveryOf(pool, event!, store.orders);
    await sendAgain(pool, store.workspaceId, stale.id, stale.tried_text);
    await elapse(pool, 5);
    await drain(pool, store.orders, 422);

    expect(await sendAgain(pool, store.workspaceId, stale.id, stale.tried_text)).toBe(0);
    expect((await deliveryOf(pool, event!, store.orders)).state).toBe('needs_you');
  });

  test('a delivery being sent right now is left alone', async () => {
    const store = await createStore(pool);
    const event = await sendEvent(pool, store);
    const claimed = await claimOne(pool, store.orders);
    const seen = await deliveryOf(pool, event, store.orders);

    expect(await sendAgain(pool, store.workspaceId, seen.id, seen.tried_text)).toBe(0);
    expect(await sendAllAgain(pool, store.workspaceId, store.orders, '0')).toBe(0);
    expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'sending', lease_token: claimed.leaseToken });
  });

  test('an accepted event can be sent again, and keeps the time it was first accepted', async () => {
    const store = await createStore(pool);
    const { event } = await answerOne(store, 200);
    await elapse(pool, 100);
    const seen = await deliveryOf(pool, event, store.orders);

    expect(await sendAgain(pool, store.workspaceId, seen.id, seen.tried_text)).toBe(0);
    expect(await sendAgain(pool, store.workspaceId, seen.id, seen.tried_text, true)).toBe(1);
    await answer(pool, [await claimOne(pool, store.orders)], 200);
    expect((await deliveryOf(pool, event, store.orders)).accepted_at).toEqual(seen.accepted_at);
  });

  test('sending an old event again starts its waiting from now', async () => {
    const store = await createStore(pool);
    const [event] = await turnDown(store, 1);
    await pool.query('update deliveries set tries = 7');
    await elapse(pool, 7200);
    await sendAllAgain(pool, store.workspaceId, store.orders, '1');
    const { id, tries } = await deliveryOf(pool, event!, store.orders);

    expect(tries).toBe(0);
    await answer(pool, [await claimOne(pool, store.orders)], 500);
    expect(await secondsAhead(pool, 'deliveries', 'next_try_at', id)).toBeLessThanOrEqual(6);
  });

  test('"try now" on a held app sends a probe at once', async () => {
    const store = await createStore(pool);
    await startHold(pool, store);
    expect(await tryNow(pool, store.workspaceId, store.orders)).toBe(1);
    expect(await claimOne(pool, store.orders)).toMatchObject({ kind: 'probe' });
  });

  // Practice stores limit tries made by hand. Retries that are brought forward would be a way around it.
  test('"try now" on an app that is not held counts as sending by hand, but not for a first try', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    const [first] = await claim(pool, store.orders);
    expect(first!.kind).toBe('first');
    await answer(pool, [first!], 503);
    expect(await tryNow(pool, store.workspaceId, store.orders)).toBe(1);
    const again = await claimOne(pool, store.orders);
    expect(again.kind).toBe('resend');
    await answer(pool, [again], 503);
    await elapse(pool, 60);
    expect((await claimOne(pool, store.orders)).kind).toBe('retry');
  });

  test('a try says when it began by the database clock', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    const { startedAt, attemptId } = await claimOne(pool, store.orders);
    const { rows } = await pool.query('select started_at from attempts where id = $1', [attemptId]);
    expect(startedAt).toEqual(rows[0].started_at);
  });

  test('"try now" cannot bypass a 429', async () => {
    const store = await createStore(pool);
    await sendEvents(pool, store, 2);
    await answer(pool, await claim(pool, store.orders), 429, '600');

    expect(await tryNow(pool, store.workspaceId, store.orders)).toBe(0);
    expect(await claim(pool, store.orders)).toEqual([]);
    await elapse(pool, 601);
    expect(await claim(pool, store.orders)).toHaveLength(2);
  });
});

describe("another workspace's ids", () => {
  const rows = async () => [
    (await pool.query('select * from deliveries order by id')).rows,
    (await pool.query('select * from apps order by id')).rows,
  ];

  test('cannot send again or send all again', async () => {
    const mine = await createStore(pool);
    const other = await createStore(pool);
    const [event] = await turnDown(mine, 1);
    const seen = await deliveryOf(pool, event!, mine.orders);
    const before = await rows();

    expect(await sendAgain(pool, other.workspaceId, seen.id, seen.tried_text)).toBe(0);
    expect(await sendAllAgain(pool, other.workspaceId, mine.orders, '1')).toBe(0);
    expect(await rows()).toEqual(before);
    expect(await sendAllAgain(pool, mine.workspaceId, mine.orders, '1')).toBe(1);
  });

  test('cannot "try now"', async () => {
    const mine = await createStore(pool);
    const other = await createStore(pool);
    await sendEvent(pool, mine, json({}));
    await answer(pool, await claim(pool, mine.orders), 429, '600');
    const before = await rows();

    expect(await tryNow(pool, other.workspaceId, mine.orders)).toBe(0);
    expect(await rows()).toEqual(before);
  });
});
