import { randomUUID } from 'node:crypto';
import { expect, test } from 'vitest';
import { asText, followUp } from '@/lib/followup';
import { claim, finish } from '@/lib/engine/lane';
import { receive } from '@/lib/engine/receive';
import { adapters } from '@/lib/sources';
import { buildSample, type SampleKind } from '@/lib/practice/payloads';
import { createStore, elapse, useDatabase, type Store } from './helpers';

const pool = useDatabase();
const KAVYA = { name: 'Kavya Shah', email: 'kavya.shah@example.com' };
const ARJUN = { name: 'Arjun Mehta', email: 'arjun.mehta@example.com' };

async function arrive(store: Store, kind: SampleKind, customer = KAVYA, orderNumber = 1042) {
  const sample = buildSample(kind, { customer, orderNumber });
  const { token, secret } = store.sources[sample.source];
  const raw = Buffer.from(sample.body);
  const headers = new Headers(adapters[sample.source].sign(raw, secret, new Date(), sample));
  expect((await receive(pool, { token, raw, headers })).status).toBe(200);
}

/** The app gives this answer to everything due. */
async function answer(appId: string, status: number) {
  for (const claimed of await claim(pool, appId)) await finish(pool, claimed, { status, durationMs: 5 });
}

test('one person across Stripe and Shopify is one line with one order', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await arrive(store, 'order', { ...KAVYA, email: 'Kavya.Shah@Example.com' });
  await answer(store.orders, 422);
  const list = await followUp(pool, store.workspaceId);
  expect(list.people).toHaveLength(1);
  expect(list.people[0]).toMatchObject({ name: 'Kavya Shah', email: KAVYA.email, orders: ['#1042'], state: 'needs_you', status: 422, events: 2 });
  expect(list.outstanding).toBe(1);
});

test('a person shows the worst state of their events', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 422);
  await arrive(store, 'order');
  await answer(store.orders, 503);
  expect((await followUp(pool, store.workspaceId)).people[0]).toMatchObject({ state: 'needs_you', status: 422 });
});

test('one isolated failure is still listed the next morning, and gone a day after it was accepted', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 503);
  await elapse(pool, 10);
  await answer(store.orders, 200);
  await elapse(pool, 9 * 3600);
  expect(await followUp(pool, store.workspaceId)).toMatchObject({ outstanding: 0, late: 1, people: [{ state: 'accepted', name: 'Kavya Shah' }] });
  await elapse(pool, 15 * 3600);
  expect((await followUp(pool, store.workspaceId)).people).toEqual([]);
});

test('someone still outstanding stays, whatever the age', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 422);
  await elapse(pool, 40 * 24 * 3600);
  expect((await followUp(pool, store.workspaceId)).outstanding).toBe(1);
});

test('events that waited behind a hold are listed though they were never tried', async () => {
  const store = await createStore(pool);
  for (const person of [KAVYA, ARJUN]) await arrive(store, 'payment', person);
  await answer(store.orders, 503);
  await elapse(pool, 7);
  await answer(store.orders, 503);
  await arrive(store, 'payment', { name: 'Mira Rao', email: 'mira.rao@example.com' });
  await elapse(pool, 11);
  await answer(store.orders, 200);
  await answer(store.orders, 200);
  const list = await followUp(pool, store.workspaceId);
  expect(list.people.map((person) => person.name).sort()).toEqual(['Arjun Mehta', 'Kavya Shah', 'Mira Rao']);
});

test('a customer whose event went straight through is not listed', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 200);
  expect((await followUp(pool, store.workspaceId)).people).toEqual([]);
});

test('an app whose customers would not notice lists nobody', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 200);
  await answer(store.analytics, 422);
  expect(await followUp(pool, store.workspaceId)).toMatchObject({ people: [], outstanding: 0, unnamed: 0 });
});

test('delayed events without a customer are counted, not hidden', async () => {
  const store = await createStore(pool);
  await arrive(store, 'push');
  await answer(store.orders, 503);
  expect(await followUp(pool, store.workspaceId)).toMatchObject({ people: [], unnamed: 1 });
});

test('another store never shows up', async () => {
  const [mine, theirs] = [await createStore(pool), await createStore(pool)];
  await arrive(theirs, 'payment');
  await answer(theirs.orders, 422);
  expect((await followUp(pool, mine.workspaceId)).people).toEqual([]);
  expect((await followUp(pool, randomUUID())).people).toEqual([]);
});

test('the copied text holds only people still outstanding, and no spreadsheet formulas', () => {
  const person = { email: 'a@example.com', name: '=HYPERLINK("x")', orders: ['#1', '#2'], status: 422, acceptedAt: null, app: 'Orders app', events: 1 };
  expect(asText([{ ...person, state: 'needs_you' }, { ...person, state: 'accepted' }])).toBe(`'=HYPERLINK("x")\ta@example.com\t#1, #2\tturned down, 422`);
});
