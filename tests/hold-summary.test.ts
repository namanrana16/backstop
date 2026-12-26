import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { sweepAlerts } from '@/lib/engine/alerts';
import { claim, dismiss, dismissAll, sendAgain, sendAllAgain } from '@/lib/engine/lane';
import { dueMessages } from '@/lib/engine/messages';
import { receive } from '@/lib/engine/receive';
import { findWorkspace, readNow } from '@/lib/now';
import { alertsOf, answer, appRow, deliveriesOf, deliveryOf, drain, json, sendEvent, sendEvents, sendMessages, startHold, stripeHeaders, withTrigger } from './engine-helpers';
import { createStore, elapse, useDatabase, type Store } from './helpers';

// Section 5.4 of the spec: a hold of 5 minutes or more is told once, when it is over.

const pool = useDatabase();
let received: string[] = [];
let status = 200;
const slack = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  received.push(JSON.parse(body).text.replace(/^Backstop, [^:]+: /, ''));
  response.writeHead(status).end();
});
let site = '';
beforeAll(async () => {
  await new Promise<void>((resolve) => slack.listen(0, '127.0.0.1', resolve));
  site = `http://127.0.0.1:${(slack.address() as AddressInfo).port}`;
});
afterAll(() => slack.close());

let store: Store;
beforeEach(async () => {
  received = [];
  status = 200;
  store = await createStore(pool);
});

const MINUTE = 60;
const HOUR = 60 * MINUTE;
const run = () => sendMessages(pool, site);

/** A payment from someone with this address. */
async function pay(email: string): Promise<string> {
  const { token, secret } = store.sources.stripe;
  const raw = json({ id: `evt_${Math.random()}`, type: 'payment_intent.succeeded', data: { object: { receipt_email: email } } });
  const { body } = await receive(pool, { token, raw, headers: stripeHeaders(secret!, raw) });
  return body.id as string;
}

/** On hold for so long, with three events and then whatever `meanwhile` adds. */
async function hold(seconds: number, meanwhile: () => Promise<unknown> = async () => {}, appId = store.orders) {
  await startHold(pool, store, appId);
  await meanwhile();
  await elapse(pool, seconds);
}

/** The app is up again. The probe ends the hold, and the rest follows. */
async function comeBack(answers = 200, appId = store.orders) {
  await answer(pool, await claim(pool, appId), answers);
  expect((await appRow(pool, appId)).held_at).toBeNull();
  await drain(pool, appId, answers);
}

test("the brief's 20 minutes: one message, when it is over, with events and customers", async () => {
  await hold(20 * MINUTE, async () => {
    for (const email of ['kavya@example.com', 'KAVYA@example.com', 'arjun@example.com']) await pay(email);
    await run();
    expect(received).toEqual([]);
  });
  await run();
  expect(received).toEqual([]);
  await comeBack();
  await run();
  await run();
  expect(received).toEqual([
    'Orders app is back. It was on hold for 20 minutes. All 6 events that waited are accepted now. 2 customers were affected: they are on the follow-up list.',
  ]);
});

test('a hold of under 5 minutes says nothing', async () => {
  await hold(4 * MINUTE);
  await comeBack();
  await run();
  expect(received).toEqual([]);
});

test('an app customers would not notice has events but no customers', async () => {
  await hold(10 * MINUTE, () => pay('kavya@example.com'), store.analytics);
  await comeBack(200, store.analytics);
  await run();
  expect(received).toEqual(['Analytics app is back. It was on hold for 10 minutes. All 4 events that waited are accepted now.']);
});

test('it waits until the events are settled, and after 10 minutes says what is still on its way', async () => {
  await hold(10 * MINUTE);
  await answer(pool, await claim(pool, store.orders), 200);
  await run();
  expect(received).toEqual([]);
  await elapse(pool, 11 * MINUTE);
  await run();
  expect(received).toEqual(['Orders app is back. It was on hold for 10 minutes. Of 3 events that waited, 1 is accepted and 2 are still on their way.']);
});

test('what it turned down on its return is not called accepted', async () => {
  await hold(10 * MINUTE);
  await answer(pool, await claim(pool, store.orders), 422);
  await drain(pool, store.orders, 200);
  await run();
  const [summary] = received.filter((text) => text.includes('is back'));
  expect(summary).toBe('Orders app is back. It was on hold for 10 minutes. Of 3 events that waited, 2 are accepted and 1 was turned down and needs you.');
});

test('what was accepted or turned down before the hold is not counted, nor what she handled, nor an extra copy', async () => {
  await sendEvents(pool, store, 2);
  await drain(pool, store.orders, 422);
  await sendEvents(pool, store, 4);
  await drain(pool, store.orders, 200);
  await hold(10 * MINUTE);
  const waiting = (await deliveriesOf(pool, store.orders)).filter((delivery) => delivery.state === 'waiting');
  expect(await dismiss(pool, store.workspaceId, waiting[0].id, waiting[0].version)).toBe(1);
  await comeBack();
  await run();
  expect(received.filter((text) => text.includes('is back'))).toEqual([
    'Orders app is back. It was on hold for 10 minutes. Both events that waited are accepted now.',
  ]);
});

test('an event that arrived after the hold is not counted', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  await sendEvents(pool, store, 5);
  await drain(pool, store.orders, 200);
  await run();
  expect(received).toEqual([expect.stringContaining('All 3 events')]);
});

test('nor one that arrived after the hold and that she sent again', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  const late = await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  const { id, version } = await deliveryOf(pool, late, store.orders);
  expect(await sendAgain(pool, store.workspaceId, id, version)).toBe(1);
  await drain(pool, store.orders, 200);
  await run();
  expect(received.filter((text) => text.includes('was on hold'))).toEqual([expect.stringContaining('All 3 events')]);
});

test('nor one it turned down before the hold and that she sent again after it', async () => {
  const old = await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  await hold(10 * MINUTE);
  await answer(pool, await claim(pool, store.orders), 200);
  const { id, version } = await deliveryOf(pool, old, store.orders);
  expect(await sendAgain(pool, store.workspaceId, id, version)).toBe(1);
  await drain(pool, store.orders, 200);
  await run();
  expect(received.filter((text) => text.includes('is back'))).toEqual([expect.stringContaining('All 3 events')]);
});

test('one event that still fails does not keep the message from going out', async () => {
  await hold(20 * MINUTE);
  await answer(pool, await claim(pool, store.orders), 200);
  const [stubborn, ...rest] = await claim(pool, store.orders);
  await answer(pool, rest, 200);
  await answer(pool, [stubborn!], 500);
  await run();
  expect(received).toEqual([]);
  await elapse(pool, 11 * MINUTE);
  await run();
  expect(received).toEqual(['Orders app is back. It was on hold for 20 minutes. Of 3 events that waited, 2 are accepted and 1 is still on its way.']);
});

// "Orders app is back" would be the last thing she heard for half an hour.
test('it does not say "is back" while the app gives a newer event no answer', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  await sendEvent(pool, store);
  await answer(pool, await claim(pool, store.orders), 503);
  await run();
  expect(received).toEqual([
    "Orders app was on hold for 10 minutes. All 3 events that waited are accepted now. It isn't taking a newer event, and we keep trying.",
  ]);
});

test('nor is it held against the app once it has taken another since', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  await sendEvents(pool, store, 2);
  const [stubborn, fine] = await claim(pool, store.orders);
  await answer(pool, [stubborn!], 503);
  await answer(pool, [fine!], 200);
  await run();
  expect(received).toEqual([expect.stringMatching(/^Orders app is back/)]);
});

test('what she sends again while the message waits still counts as one that waited', async () => {
  await hold(10 * MINUTE);
  const [first, ...rest] = await deliveriesOf(pool, store.orders);
  await answer(pool, await claim(pool, store.orders), 422);
  const turnedDown = (await deliveriesOf(pool, store.orders)).find(({ state }) => state === 'needs_you');
  expect([first, ...rest].map(({ id }) => id)).toContain(turnedDown.id);
  await sendAgain(pool, store.workspaceId, turnedDown.id, (await deliveryOf(pool, turnedDown.event_id, store.orders)).version);
  await drain(pool, store.orders, 200);
  await run();
  expect(received.filter((text) => text.includes('is back'))).toEqual([expect.stringContaining('All 3 events')]);
});

test('a hold that began or ended while the message was on its way is told later, not lost', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  const [send] = await dueMessages(pool, site);
  await hold(7 * MINUTE);
  await comeBack();
  await startHold(pool, store);
  await send!();
  const holds = (await pool.query(`select close_sent_at is not null as told from alerts where kind = 'held' order by opened_at`)).rows;
  expect(holds.map(({ told }) => told)).toEqual([true, false, false]);
});

test('a summary that fails to be chosen does not cost her the other messages', async () => {
  await hold(10 * MINUTE, () => drain(pool, store.analytics, 200));
  await comeBack();
  await sendEvents(pool, store, 1);
  await drain(pool, store.analytics, 422);
  await elapse(pool, 15);
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  await withTrigger(pool, 'alerts', 'update', `if new.kind = 'held' then raise exception 'boom'; end if`, run);
  expect(logged).toHaveBeenCalled();
  logged.mockRestore();
  expect(received).toEqual([expect.stringMatching(/^Analytics app turned down 1 event/)]);
});

test('nothing says that it is back while it is on hold again, whatever it answered last', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  await startHold(pool, store);
  await pool.query(`update apps set last_result = 'accepted'`);
  await run();
  expect(received).toEqual([]);
});

test('nothing says that it is back while it is on hold again, or refuses', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  await startHold(pool, store);
  await run();
  expect(received).toEqual([]);
  await elapse(pool, 11);
  await comeBack();
  await sendEvent(pool, store);
  await answer(pool, await claim(pool, store.orders), 401);
  await run();
  expect(received).toEqual([]);
});

test('three holds in an hour are two messages, and the second tells of both that came after the first', async () => {
  await hold(6 * MINUTE);
  await comeBack();
  await run();
  for (const minutes of [7, 8]) {
    await hold(minutes * MINUTE);
    await comeBack();
    await run();
  }
  expect(received).toHaveLength(1);
  await elapse(pool, HOUR);
  await run();
  await run();
  expect(received).toEqual([
    'Orders app is back. It was on hold for 6 minutes. All 3 events that waited are accepted now.',
    'Orders app is back. It was on hold 2 times, 15 minutes in all. All 6 events that waited are accepted now.',
  ]);
});

test("one app's summary doesn't hold back another's", async () => {
  for (const app of [store.orders, store.analytics]) {
    await hold(6 * MINUTE, undefined, app);
    await comeBack(200, app);
    await run();
  }
  expect(received).toEqual([expect.stringMatching(/^Orders app is back/), expect.stringMatching(/^Analytics app is back/)]);
});

test('a failed message is tried again a minute later, and given up after an hour', async () => {
  status = 500;
  await hold(10 * MINUTE);
  await comeBack();
  await run();
  await run();
  expect(received).toHaveLength(1);
  await elapse(pool, 61);
  await run();
  expect(received).toHaveLength(2);
  // Failing all the while: the hour counts from the first failure and not from the last.
  for (let minutes = 0; minutes < 60; minutes += 20) {
    await elapse(pool, 20 * MINUTE);
    await run();
  }
  const tried = received.length;
  await elapse(pool, 20 * MINUTE);
  status = 200;
  await run();
  expect(received).toHaveLength(tried);
});

test('one that ended over 3 hours ago is not news, so an update sends nothing about the past', async () => {
  await hold(10 * MINUTE);
  await comeBack();
  await elapse(pool, 3 * HOUR + 1);
  await run();
  expect(received).toEqual([]);
});

test('an hour of outage: overdue, that nothing is any more, and whom it touched', async () => {
  await hold(50 * MINUTE, () => drain(pool, store.analytics, 200));
  await sweepAlerts(pool);
  await run();
  await comeBack();
  await sweepAlerts(pool);
  await run();
  expect(received).toHaveLength(3);
  expect(received[0]).toMatch(/for over 30 minutes/);
  expect(received.slice(1).sort()).toEqual([
    'Nothing is overdue for Orders app any more.', 'Orders app is back. It was on hold for 50 minutes. All 3 events that waited are accepted now.',
  ]);
});

describe('when everything behind a hold was handled by her', () => {
  test('there is no summary, because the app never came back', async () => {
    await hold(10 * MINUTE);
    for (const { id, version } of await deliveriesOf(pool, store.orders)) await dismiss(pool, store.workspaceId, id, version);
    await pool.query(`update apps set last_result = 'accepted'`);
    await run();
    expect(received).toEqual([]);
    expect(await alertsOf(pool, 'held')).toEqual([]);
  });
});

test("an operator's workspace without a message address gets none", async () => {
  await pool.query('update workspaces set practice = false');
  await hold(10 * MINUTE);
  await comeBack();
  await run();
  expect(received).toEqual([]);
});

test('Now counts what waited as the message does, apart from what was late for another reason', async () => {
  const orders = async () => (await readNow(pool, (await findWorkspace(pool, store.token))!)).apps[0]!;
  const sendAgain = async () => {
    await sendAllAgain(pool, store.workspaceId, store.orders, (await orders()).rejectionVersion);
    await drain(pool, store.orders, 200);
  };
  // Turned down before the hold, and accepted after it.
  await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  await elapse(pool, 60);
  await hold(10 * MINUTE);
  await comeBack();
  await sendAgain();
  // Turned down after it.
  await elapse(pool, 60);
  await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  await sendAgain();
  await run();
  expect(received.filter((text) => text.includes('is back'))).toEqual([expect.stringContaining('All 3 events that waited')]);
  expect(await orders()).toMatchObject({ acceptedLate: 5, lastHold: { waited: 3, later: 1 } });

  // The sentence names the latest hold, so the count is that one's.
  await elapse(pool, 60);
  await hold(10 * MINUTE, () => sendEvent(pool, store));
  await comeBack();
  expect(await orders()).toMatchObject({ acceptedLate: 9, lastHold: { waited: 4, later: 0 } });

  // One try that failed is not an incident. It must not push the outage out of the headline.
  await elapse(pool, 60);
  await sendEvent(pool, store);
  await drain(pool, store.orders, 503);
  await elapse(pool, 60);
  await drain(pool, store.orders, 200);
  expect(await orders()).toMatchObject({ acceptedLate: 10, lastHold: { waited: 4, later: 0 } });
});

describe('what counts as having gone wrong after the hold', () => {
  const orders = async () => (await readNow(pool, (await findWorkspace(pool, store.token))!)).apps[0]!;
  const later = async () => (await orders()).lastHold!.later;
  const sendAllThatNeedHer = async () => {
    await sendAllAgain(pool, store.workspaceId, store.orders, (await orders()).rejectionVersion);
    await drain(pool, store.orders, 200);
  };
  const answered = async (events: number, ...answers: number[]) => {
    await sendEvents(pool, store, events);
    for (const status of answers) {
      await answer(pool, await claim(pool, store.orders), status);
      await elapse(pool, 60);
    }
  };

  test('new events turned down, also when an old one kept the alert open all along', async () => {
    await answered(1, 422);
    await hold(10 * MINUTE);
    await comeBack();
    await elapse(pool, 60);
    await answered(4, 422);
    await sendAllThatNeedHer();
    // The old one was turned down before the hold. It isn't news from after it.
    expect(await orders()).toMatchObject({ acceptedLate: 8, lastHold: { waited: 3, later: 4 } });
  });

  test('new events turned down after the hold ended on a no', async () => {
    await hold(10 * MINUTE);
    await comeBack(422);
    await elapse(pool, 60);
    await answered(4, 422);
    await sendAllThatNeedHer();
    expect(await orders()).toMatchObject({ acceptedLate: 7, lastHold: { waited: 3, later: 4 } });
  });

  test('not a single failed try, whatever else she has handled since', async () => {
    await hold(10 * MINUTE);
    await comeBack();
    await elapse(pool, 60);
    await answered(1, 422);
    await dismissAll(pool, store.workspaceId, store.orders, (await orders()).rejectedAsOf!);
    for (const status of [503, 404]) await answered(1, status, 200);
    expect(await orders()).toMatchObject({ acceptedLate: 5, lastHold: { waited: 3, later: 0 } });
  });

  test('an event refused twice, and one that took over half an hour', async () => {
    await hold(10 * MINUTE);
    await comeBack();
    await elapse(pool, 60);
    await answered(1, 401, 401, 200);
    expect(await later()).toBe(1);
    await sendEvent(pool, store);
    await answer(pool, await claim(pool, store.orders), 503);
    await elapse(pool, 31 * MINUTE);
    await answer(pool, await claim(pool, store.orders), 200);
    expect(await later()).toBe(2);
  });
});
