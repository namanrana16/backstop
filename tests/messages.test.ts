import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeAppAlert, openAppAlert, sweepAlerts } from '@/lib/engine/alerts';
import { sendMessages } from '@/lib/engine/messages';
import { claim, sendAllAgain } from '@/lib/engine/lane';
import { readNow, findWorkspace } from '@/lib/now';
import { answer as answerClaims, drain, sendEvent, sendEvents } from './engine-helpers';
import { createStore, elapse, useDatabase, type Store } from './helpers';

const pool = useDatabase();
let received: string[] = [];
let addresses: string[] = [];
let answer = 200;
const slack = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  received.push(JSON.parse(body).text);
  addresses.push(request.url!);
  response.writeHead(answer).end();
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
  addresses = [];
  answer = 200;
  store = await createStore(pool);
});

const open = async () => {
  await pool.query(`update apps set last_status = 401, last_result = 'refusing'`);
  await openAppAlert(pool, store.orders, 'refusing', 401);
};
const close = () => closeAppAlert(pool, store.orders, 'refusing');
const run = () => sendMessages(pool, site);
const dashboard = async () => readNow(pool, (await findWorkspace(pool, store.token))!);

test('a queued retry and another 422 never send an all-clear, acceptance sends one', async () => {
  await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  await run();
  for (const [version, status] of [['1', 422], ['2', 200]] as const) {
    await sendAllAgain(pool, store.workspaceId, store.orders, version);
    await run();
    expect(received).toHaveLength(1);
    await drain(pool, store.orders, status);
    await run();
  }
  await run();
  expect(received).toHaveLength(2);
  expect(received[1]).toContain('Nothing');
});

test('a new rejection holds back an earlier resolution through the cooldown', async () => {
  await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  await run();
  await sendAllAgain(pool, store.workspaceId, store.orders, '1');
  await drain(pool, store.orders, 200);
  await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  await run();
  expect((await dashboard()).alerts[0]?.message).toBe('cooldown');
  expect(received).toHaveLength(1);
  await sendAllAgain(pool, store.workspaceId, store.orders, '2');
  await drain(pool, store.orders, 200);
  await run();
  expect(received).toHaveLength(2);
});

test('one message when an alert opens and one when it closes, with a link', async () => {
  await open();
  await run();
  await run();
  expect(received).toEqual([expect.stringMatching(/^Orders app is answering 401 Unauthorized\..*\/w\/[0-9a-f]+$/)]);
  await close();
  await run();
  await run();
  expect(received).toHaveLength(2);
  expect(received[1]).toMatch(/^Orders app has stopped answering 401/);
});

test('a hold on its own sends nothing', async () => {
  await openAppAlert(pool, store.orders, 'held', 503);
  await run();
  expect(received).toEqual([]);
});

test('an alert that opens and closes all the time sends one opening an hour', async () => {
  for (let i = 0; i < 4; i += 1) {
    await open();
    await run();
    await close();
    await run();
    await elapse(pool, 300);
  }
  expect(received.filter((text) => text.includes('is answering'))).toHaveLength(1);
  await elapse(pool, 3600);
  await open();
  await run();
  expect(received.filter((text) => text.includes('is answering'))).toHaveLength(2);
});

test('an alert that closed before we could mention it is never mentioned', async () => {
  await open();
  await close();
  await run();
  expect(received).toEqual([]);
});

test('a failed message is tried again each minute, and given up after an hour', async () => {
  answer = 500;
  await open();
  await run();
  await run();
  expect(received).toHaveLength(1);
  await elapse(pool, 61);
  answer = 200;
  await run();
  expect(received).toHaveLength(2);

  answer = 500;
  await openAppAlert(pool, store.analytics, 'refusing', 401);
  await run();
  await elapse(pool, 3601);
  await run();
  expect(received).toHaveLength(3);
  expect((await dashboard()).alerts.find(a => a.appId === store.analytics)?.message).toBe('stopped');
});

const turnDown = async (n: number) => {
  await sendEvents(pool, store, n);
  await drain(pool, store.orders, 422);
};
const answerAll = async (status: number) => answerClaims(pool, await claim(pool, store.orders), status);
const HOUR = 3600;

describe('an open alert speaks up again', () => {
  test('one old 422, then 50 new ones two days later', async () => {
    await turnDown(1);
    await run();
    await elapse(pool, 48 * HOUR);
    await run();
    expect(received).toHaveLength(1);
    await turnDown(50);
    await run();
    await run();
    expect(received).toHaveLength(2);
    expect(received[1]).toContain('turned down 51 events with 422');
  });

  test('not within the hour, and not before the count has doubled', async () => {
    await turnDown(2);
    await run();
    await turnDown(10);
    await elapse(pool, HOUR - 60);
    await run();
    expect(received).toHaveLength(1);
    await elapse(pool, 120);
    await run();
    expect(received).toHaveLength(2);
    await turnDown(11);
    await elapse(pool, 2 * HOUR);
    await run();
    expect(received).toHaveLength(2);
    await turnDown(1);
    await run();
    expect(received).toHaveLength(3);
  });

  test('the count that must double is the lowest since the last message', async () => {
    await turnDown(40);
    await run();
    await pool.query(`update deliveries set state = 'accepted', accepted_at = now(), unresolved_rejection = false
      where id in (select id from deliveries where app_id = $1 order by id limit 38)`, [store.orders]);
    await run();
    await elapse(pool, 2 * HOUR);
    await turnDown(5);
    await run();
    expect(received).toHaveLength(2);
    expect(received[1]).toContain('turned down 7 events');
  });

  test('one stuck event, then a five-hour outage with 30 more', async () => {
    const orders = `app_id = '${store.orders}'`;
    await pool.query(`delete from apps where id = $1`, [store.analytics]);
    await sendEvent(pool, store);
    await elapse(pool, 31 * 60);
    await sweepAlerts(pool);
    await run();
    expect(received).toEqual([expect.stringMatching(/^Orders app hasn't taken 1 event for over 30 minutes/)]);

    // Ordinary traffic beside the stuck one is not a reason to write again.
    await elapse(pool, 2 * HOUR);
    await sendEvents(pool, store, 5);
    await run();
    expect(received).toHaveLength(1);
    await pool.query(`update deliveries set state = 'accepted', accepted_at = now() where ${orders} and queued_at > now() - interval '1 minute'`);

    await sendEvents(pool, store, 30);
    await elapse(pool, 5 * HOUR);
    await sweepAlerts(pool);
    await run();
    expect(received).toHaveLength(2);
    expect(received[1]).toContain('31 events');
  });

  test('a message we gave up on comes back when things get worse', async () => {
    answer = 500;
    await turnDown(1);
    await run();
    await elapse(pool, 3 * HOUR);
    await run();
    expect(received).toHaveLength(1);
    answer = 200;
    await turnDown(3);
    await run();
    expect(received).toHaveLength(2);
    expect((await dashboard()).alerts[0]?.message).toBe('sent');
  });

  test('a repeat that fails is tried again each minute, and the ending still goes out', async () => {
    await turnDown(1);
    await run();
    await elapse(pool, 2 * HOUR);
    answer = 500;
    await turnDown(5);
    await run();
    expect(received).toHaveLength(2);
    await elapse(pool, 61);
    await run();
    expect(received).toHaveLength(3);
    answer = 200;
    await sendAllAgain(pool, store.workspaceId, store.orders, '6');
    await drain(pool, store.orders, 200);
    await elapse(pool, 61);
    await run();
    expect(received).toHaveLength(4);
    expect(received[3]).toContain('Nothing that Orders app turned down is left');
  });
});

test('a message first tried 61 minutes after its alert opened still gets its hour', async () => {
  await open();
  await elapse(pool, 61 * 60);
  answer = 500;
  await run();
  expect(received).toHaveLength(1);
  expect((await dashboard()).alerts[0]?.message).toBe('failing');
  await elapse(pool, 61);
  answer = 200;
  await run();
  expect(received).toHaveLength(2);
  expect((await dashboard()).alerts[0]?.message).toBe('sent');
});

test('an ending goes out even if a message about the alert had been given up on', async () => {
  await turnDown(1);
  await run();
  await elapse(pool, 2 * HOUR);
  answer = 500;
  await turnDown(5);
  await run();
  await elapse(pool, 2 * HOUR);
  received = [];
  answer = 200;
  await sendAllAgain(pool, store.workspaceId, store.orders, '6');
  await drain(pool, store.orders, 200);
  await run();
  expect(received).toEqual([expect.stringContaining('Nothing that Orders app turned down is left')]);
});

test('a repeat says what a refusing app answers now', async () => {
  await sendEvents(pool, store, 2);
  await answerAll(401);
  await run();
  await sendEvents(pool, store, 3);
  await elapse(pool, 2 * HOUR);
  await answerAll(503);
  await run();
  expect(received.at(-1)).toMatch(/^Orders app was answering 401 Unauthorized\. Now it answers 503 Service Unavailable\. Check its signing secret\. 5 events safe here/);
});

test('the end of "overdue" says what the app turned down', async () => {
  await sendEvents(pool, store, 2);
  await elapse(pool, 31 * 60);
  await sweepAlerts(pool);
  await run();
  received = [];
  await drain(pool, store.orders, 422);
  await drain(pool, store.analytics, 200);
  await sweepAlerts(pool);
  await run();
  expect(received).toContainEqual(expect.stringContaining('Nothing is overdue for Orders app any more. But it turned down 2 events'));
  expect(received).toContainEqual(expect.stringMatching(/^Nothing is overdue for Analytics app any more\. http/));
});

test('two workers at once send one message', async () => {
  await open();
  await Promise.all([run(), run(), run()]);
  expect(received).toHaveLength(1);
});

const makeReal = (alertUrl: string | null) =>
  pool.query('update workspaces set practice = false, alert_url = $2 where id = $1', [store.workspaceId, alertUrl]);

test("messages about an operator's workspace go to its own address, never to the practice inbox", async () => {
  await makeReal(`${site}/hooks/riya`);
  await open();
  await run();
  await close();
  await run();
  expect(received).toHaveLength(2);
  expect(addresses).toEqual(['/hooks/riya', '/hooks/riya']);
});

test("an operator's workspace with no address set sends nothing, not even to the practice inbox", async () => {
  await makeReal(null);
  await open();
  await run();
  expect(addresses).toEqual([]);
  expect((await dashboard()).alerts[0]?.message).toBe('no_address');
});

test('a practice store sends to its own inbox', async () => {
  await open();
  await run();
  expect(addresses).toEqual([`/practice/inbox/${store.token}`]);
});
