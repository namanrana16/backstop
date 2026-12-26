import { DELIVERY_VERSION } from '@/lib/events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { closeAppAlert, openAppAlert, sweepAlerts } from '@/lib/engine/alerts';
import { claim, dismiss, dismissAll, sendAllAgain } from '@/lib/engine/lane';
import { readNow, findWorkspace } from '@/lib/now';
import { receive } from '@/lib/engine/receive';
import { answer as answerClaims, drain, json, sendEvent, sendEvents, sendMessages, stripeHeaders } from './engine-helpers';
import { createStore, elapse, useDatabase, type Store } from './helpers';

const pool = useDatabase();
let received: string[] = [];
let whole: string[] = [];
let addresses: string[] = [];
let answer = 200;
const slack = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  // Every message begins the same. One test below checks that.
  received.push(JSON.parse(body).text.replace(/^Backstop, [^:]+: /, ''));
  whole.push(JSON.parse(body).text);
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
  whole = [];
  addresses = [];
  answer = 200;
  store = await createStore(pool);
});

const open = async () => {
  await pool.query(`update apps set last_status = 401, last_result = 'refusing'`);
  await openAppAlert(pool, store.orders, 'refusing', 401);
};
const close = async () => {
  await pool.query(`update apps set last_status = 200, last_result = 'accepted'`);
  await closeAppAlert(pool, store.orders, 'refusing');
};
const run = () => sendMessages(pool, site);
const answerAll = async (status: number) => answerClaims(pool, await claim(pool, store.orders), status);
const HOUR = 3600;
/** After this the message about events turned down has waited for the rest. */
const SETTLED = 15;
const dashboard = async () => readNow(pool, (await findWorkspace(pool, store.token))!);

test('a queued retry and another 422 never send an all-clear, acceptance sends one', async () => {
  await sendEvent(pool, store);
  await drain(pool, store.orders, 422);
  await elapse(pool, SETTLED);
  await run();
  for (const status of [422, 200]) {
    await sendAllAgain(pool, store.workspaceId, store.orders, (await dashboard()).apps[0]!.rejectionVersion);
    await run();
    expect(received).toHaveLength(1);
    await drain(pool, store.orders, status);
    await run();
  }
  await run();
  expect(received).toHaveLength(2);
  expect(received[1]).toContain('Nothing');
});

describe('an event turned down after she dealt with the earlier ones', () => {
  const turnedDown = async () => {
    await sendEvent(pool, store);
    await drain(pool, store.orders, 422);
    await elapse(pool, SETTLED);
    await run();
  };
  const sentAgain = async () => {
    await sendAllAgain(pool, store.workspaceId, store.orders, (await dashboard()).apps[0]!.rejectionVersion);
    await drain(pool, store.orders, 200);
  };
  const handled = async () => {
    expect(await dismissAll(pool, store.workspaceId, store.orders, (await dashboard()).apps[0]!.rejectedAsOf!)).toBe(1);
  };

  // The first all-clear has gone out, so the second one waits its hour. That silence must not hide the third event.
  test.each([['handled it', handled], ['sent it again', sentAgain]])('is told, also when she %s and that all-clear still waits', async (_, deal) => {
    await turnedDown();
    await sentAgain();
    await run();
    expect(received).toHaveLength(2);
    await turnedDown();
    await deal();
    await run();
    expect(received).toHaveLength(3);
    await turnedDown();
    expect(received).toHaveLength(4);
    expect(received[3]).toMatch(/^Orders app turned down 1 event with 422/);
    expect((await dashboard()).alerts[0]?.message).toBe('sent');
  });

  test('takes the place of an all-clear that had not gone out', async () => {
    await turnedDown();
    await sentAgain();
    await turnedDown();
    expect(received).toEqual([expect.stringContaining('turned down 1 event'), expect.stringContaining('turned down 1 event')]);
    await sentAgain();
    await run();
    await run();
    expect(received).toHaveLength(3);
    expect(received[2]).toMatch(/^Nothing that Orders app turned down is left/);
  });

  test('waits while the earlier ones still need her', async () => {
    await turnedDown();
    await turnedDown();
    expect(received).toHaveLength(1);
  });
});

test('the message about events turned down waits 15 seconds for the rest, so its number is right', async () => {
  for (const [n, wait] of [[2, 7], [5, 7], [3, 1]] as const) {
    await sendEvents(pool, store, n);
    await drain(pool, store.orders, 422);
    await run();
    expect(received).toEqual([]);
    expect((await dashboard()).alerts[0]?.message).toBe('sending');
    await elapse(pool, wait);
  }
  await run();
  expect(received).toEqual([expect.stringMatching(/^Orders app turned down 10 events with 422/)]);
});

test('one message when an alert opens and one when it closes, without a workspace link', async () => {
  await open();
  await run();
  await run();
  expect(received).toEqual([expect.stringMatching(/^Orders app is answering 401 Unauthorized\./)]);
  // Without the link she needs to know which page to open.
  expect(whole[0]).toMatch(/^Backstop, [^:]+: Orders app is answering 401/);
  expect(whole[0]).toContain((await pool.query('select name from workspaces')).rows[0].name);
  expect(whole[0]).not.toContain(store.token);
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

test('a relapse within the hour is told, because the last thing she heard was an all-clear', async () => {
  await open();
  await run();
  await close();
  await run();
  await open();
  await run();
  expect(received).toEqual([
    expect.stringContaining('is answering 401'), expect.stringContaining('has stopped answering 401'), expect.stringContaining('is answering 401'),
  ]);
});

test('an app that goes back and forth sends three messages in an hour, and the last is never wrong', async () => {
  const kinds = () => received.map((text) => (text.includes('has stopped') ? 'well' : 'refusing'));
  for (let i = 0; i < 6; i += 1) {
    await open();
    await run();
    await close();
    await run();
    await elapse(pool, 300);
  }
  expect(kinds()).toEqual(['refusing', 'well', 'refusing']);

  // An hour after the first all-clear, but it is refusing again: nothing may say that it is well.
  await open();
  await elapse(pool, 1800);
  await run();
  expect(kinds()).toEqual(['refusing', 'well', 'refusing']);
  await close();
  await run();
  await run();
  expect(kinds()).toEqual(['refusing', 'well', 'refusing', 'well']);
});

test('an all-clear that waited through a second alert goes out once', async () => {
  await open();
  await run();
  await close();
  await open();
  await elapse(pool, 3601);
  await run();
  await close();
  await run();
  await elapse(pool, 3601);
  await run();
  expect(received).toHaveLength(3);
  expect(received.filter((text) => text.includes('has stopped'))).toHaveLength(1);
});

describe('an all-clear that is waiting its hour', () => {
  /** Told of a 401, an all-clear, a relapse. Then well again, so a second all-clear waits. */
  const waiting = async () => {
    for (let i = 0; i < 2; i += 1) {
      await open();
      await run();
      await close();
      await run();
    }
    expect(received).toHaveLength(3);
    received = [];
  };
  const refuse = async (n: number) => {
    await sendEvents(pool, store, n);
    await answerAll(401);
  };
  const wellMessages = () => received.filter((text) => text.includes('has stopped'));

  test('does not go out after she dismisses what an app that refuses again was waiting for', async () => {
    await waiting();
    await refuse(2);
    const { rows } = await pool.query(`select id, ${DELIVERY_VERSION} as version from deliveries where app_id = $1`, [store.orders]);
    for (const { id, version } of rows) expect(await dismiss(pool, store.workspaceId, id, version)).toBe(1);
    await elapse(pool, HOUR + 60);
    await run();
    expect(wellMessages()).toEqual([]);
  });

  test.each([[[401]], [[401, 503]]])('does not go out while the latest answers are %j', async (answers) => {
    await waiting();
    for (const status of answers) {
      await sendEvent(pool, store);
      await answerClaims(pool, await claim(pool, store.orders, 1), status);
    }
    await elapse(pool, HOUR + 60);
    await run();
    expect(wellMessages()).toEqual([]);
    await drain(pool, store.orders, 200);
    await run();
    expect(wellMessages()).toHaveLength(1);
  });
});

test('time spent waiting is not time spent trying, so an all-clear that failed once is not lost', async () => {
  await open();
  await run();
  await close();
  answer = 500;
  await run();
  await open();
  await elapse(pool, 50 * 60);
  await run();
  answer = 200;
  await elapse(pool, 20 * 60);
  await close();
  received = [];
  await run();
  expect(received).toEqual([expect.stringContaining('has stopped answering 401')]);
});

test("one sender's signatures alert doesn't hold back another's", async () => {
  for (const kind of ['stripe', 'shopify'] as const) {
    await receive(pool, { token: store.sources[kind].token, raw: json({}), headers: new Headers() });
    await sweepAlerts(pool);
    await run();
  }
  expect(received).toEqual([expect.stringContaining('to your Stripe address'), expect.stringContaining('to your Shopify address')]);
});

test("one app's all-clear doesn't hold back another's", async () => {
  await open();
  await run();
  await close();
  await run();
  await openAppAlert(pool, store.analytics, 'refusing', 401);
  await run();
  await close();
  await closeAppAlert(pool, store.analytics, 'refusing');
  await run();
  expect(received).toHaveLength(4);
  expect(received[3]).toMatch(/^Analytics app has stopped/);
});

describe('the end of a signatures alert', () => {
  const stripe = async (good: boolean) => {
    const raw = json({ id: `evt_${Math.random()}` });
    const { token, secret } = store.sources.stripe;
    await receive(pool, { token, raw, headers: stripeHeaders(good ? secret! : 'wrong', raw) });
    await sweepAlerts(pool);
    await run();
  };

  test('a good request is proof', async () => {
    await stripe(false);
    await elapse(pool, 60);
    await stripe(true);
    expect(received).toHaveLength(2);
    expect(received[1]).toMatch(/^Requests to your Stripe address are no longer being turned away/);
  });

  test('it does not go out while requests are being turned away again', async () => {
    await stripe(false);
    await elapse(pool, 60);
    answer = 500;
    await stripe(true);
    await elapse(pool, 61);
    answer = 200;
    received = [];
    await stripe(false);
    expect(received).toEqual([]);
  });

  test.each([false, true])('a quiet day is not (a good request before the bad one: %s)', async (goodBefore) => {
    if (goodBefore) await stripe(true);
    await elapse(pool, 60);
    await stripe(false);
    await elapse(pool, 24 * HOUR + 60);
    await sweepAlerts(pool);
    await run();
    // The good request's own copies were never delivered here, so Overdue speaks too.
    const about = received.filter((text) => text.includes('Stripe'));
    expect(about).toHaveLength(2);
    expect(about[1]).not.toContain('no longer being turned away');
    expect(about[1]).toMatch(/^Nothing with a matching signature has come to your Stripe address since we turned away 1 request/);
  });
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
  await elapse(pool, SETTLED);
};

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
  expect(received).toContainEqual(expect.stringMatching(/^Nothing is overdue for Analytics app any more\.$/));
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
  expect(received.some((text) => text.includes(store.token))).toBe(false);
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
