import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { closeAppAlert, openAppAlert } from '@/lib/engine/alerts';
import { sendMessages } from '@/lib/engine/messages';
import { sendAllAgain } from '@/lib/engine/lane';
import { readNow, findWorkspace } from '@/lib/now';
import { drain, sendEvent } from './engine-helpers';
import { createStore, elapse, useDatabase, type Store } from './helpers';

const pool = useDatabase();
let received: string[] = [];
let answer = 200;
const slack = createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  received.push(JSON.parse(body).text);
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
  answer = 200;
  store = await createStore(pool);
});

const open = () => openAppAlert(pool, store.orders, 'refusing', 401);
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

test('two workers at once send one message', async () => {
  await open();
  await Promise.all([run(), run(), run()]);
  expect(received).toHaveLength(1);
});
