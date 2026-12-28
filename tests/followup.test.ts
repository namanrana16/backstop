import { randomUUID } from 'node:crypto';
import { afterAll, expect, test, vi } from 'vitest';
import { asText, followUp } from '@/lib/followup';
import { claim, emptyStore, finish } from '@/lib/engine/lane';
import { findWorkspace, readNow } from '@/lib/now';
import { receive } from '@/lib/engine/receive';
import { adapters } from '@/lib/sources';
import { buildSample, type SampleKind } from '@/lib/practice/payloads';
import { describe } from '@/lib/sentence';
import { GET as copyList } from '@/app/api/w/[ws]/follow-up/route';
import { database } from '@/lib/db';
import { createStore, elapse, useDatabase, type Store } from './helpers';
import { testDatabaseUrl } from './test-database';

const pool = useDatabase();
const url = testDatabaseUrl();
vi.stubEnv('DATABASE_URL', url);
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});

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

test('someone whose event was never tried is waiting. After a try that failed, we are trying again', async () => {
  const store = await createStore(pool);
  await pool.query('update apps set held_at = now(), next_probe_at = now() where id = $1', [store.orders]);
  await arrive(store, 'payment');
  const person = async () => (await followUp(pool, store.workspaceId)).people[0]!;
  expect(await person()).toMatchObject({ state: 'trying', tried: false });
  expect(asText([await person()])).toMatch(/\twaiting$/);

  const [claimed] = await claim(pool, store.orders);
  expect(await person()).toMatchObject({ tried: false });
  await finish(pool, claimed!, { status: null, error: 'No answer', durationMs: 5 });
  expect(await person()).toMatchObject({ state: 'trying', tried: true });
  expect(asText([await person()])).toMatch(/\tstill trying$/);

  // An app that said "later" has been asked, too.
  await pool.query('update deliveries set last_failed_at = null, last_status = 429');
  expect(await person()).toMatchObject({ tried: true });
  // An event that is settled says nothing about the one that waits.
  await pool.query(`update deliveries set state = 'accepted', accepted_at = now() + interval '2 minutes', last_status = 200`);
  await arrive(store, 'payment', KAVYA, 1044);
  expect(await person()).toMatchObject({ state: 'trying', tried: false });
  await pool.query(`update deliveries set state = 'waiting', accepted_at = null where last_status = 200`);

  // One tried and one new event of the same person: we are trying.
  await arrive(store, 'payment', KAVYA, 1043);
  expect(await person()).toMatchObject({ tried: true });
});

test('a person shows the worst state of their events', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 422);
  await arrive(store, 'order');
  await answer(store.orders, 503);
  expect((await followUp(pool, store.workspaceId)).people[0]).toMatchObject({ state: 'needs_you', status: 422 });
});

// Someone would write to her about an order that is fine.
test('an order the app accepted is never listed as turned down, for a customer with two', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment', KAVYA, 1001);
  await answer(store.orders, 503);
  await pool.query(`update deliveries set next_try_at = now()`);
  await answer(store.orders, 200);
  await arrive(store, 'payment', KAVYA, 1002);
  await answer(store.orders, 422);
  const { people, outstanding } = await followUp(pool, store.workspaceId);
  expect(outstanding).toBe(1);
  expect(people).toMatchObject([{ state: 'needs_you', orders: ['#1002'], others: [{ order: '#1001', state: 'accepted' }] }]);
  expect(asText(people)).toMatch(/\t#1002\tturned down, 422; #1001 accepted late$/);
});

test('one isolated failure is still listed 6 days later, and gone after a week', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 503);
  await elapse(pool, 10);
  await answer(store.orders, 200);
  await elapse(pool, 9 * 3600);
  expect(await followUp(pool, store.workspaceId)).toMatchObject({ outstanding: 0, late: 1, people: [{ state: 'accepted', name: 'Kavya Shah' }] });
  await elapse(pool, 5 * 24 * 3600);
  expect((await followUp(pool, store.workspaceId)).late).toBe(1);
  await elapse(pool, 2 * 24 * 3600);
  expect((await followUp(pool, store.workspaceId)).people).toEqual([]);
});

test('the record of a healed outage lasts a week, or until the store is emptied', async () => {
  const stores = [await createStore(pool), await createStore(pool)];
  for (const store of stores) {
    for (const customer of [KAVYA, ARJUN, { name: 'Mira Rao', email: 'mira.rao@example.com' }]) await arrive(store, 'payment', customer);
    await answer(store.orders, 503);
    await answer(store.analytics, 200);
  }
  await elapse(pool, 15);
  for (const store of stores) {
    await answer(store.orders, 200);
    await answer(store.orders, 200);
  }
  const [store, emptied] = stores;
  const read = async ({ token }: Store) => readNow(pool, (await findWorkspace(pool, token))!);
  await elapse(pool, 6 * 24 * 3600);
  expect((await read(store!)).apps[0]).toMatchObject({ acceptedLate: 3, lastHold: { from: expect.any(String) } });
  expect((await read(store!)).followUp.late).toBe(3);
  await emptyStore(pool, emptied!.workspaceId);
  expect(await read(emptied!)).toMatchObject({ apps: [{ acceptedLate: 0, lastHold: null }, {}], followUp: { late: 0 } });
  await elapse(pool, 25 * 3600);
  expect(await read(store!)).toMatchObject({ apps: [{ acceptedLate: 0, lastHold: null }, {}], followUp: { late: 0 } });
});

test('the sentence and the list agree on what was late, also when the first try was accepted', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await elapse(pool, 300);
  await answer(store.orders, 200);
  await answer(store.analytics, 200);
  await pool.query('update worker_status set seen_at = now()');
  const now = (await readNow(pool, (await findWorkspace(pool, store.token))!));
  expect(now.followUp.late).toBe(1);
  expect(now.apps[0]!.acceptedLate).toBe(1);
  expect(describe(now, (iso) => iso).text).not.toContain('All quiet');
});

test('the copied list is never cut short', async () => {
  const store = await createStore(pool);
  await pool.query(`with e as (insert into events (workspace_id, source_id, dedupe_key, type, headers, body, size, customer_email)
      select $1, $2, n::text, 'payment_intent.succeeded', '{}', '{}', 2, n || '@example.com' from generate_series(1, 5100) n returning id)
    insert into deliveries (event_id, app_id, state) select id, $3, 'needs_you' from e`, [store.workspaceId, store.sources.stripe.id, store.orders]);
  expect((await followUp(pool, store.workspaceId)).people).toHaveLength(100);
  const response = await copyList(new Request(`http://backstop.test/?tz=Asia/Kolkata`), { params: Promise.resolve({ ws: store.token }) });
  expect((await response.json()).text.split('\n')).toHaveLength(5100);

  // Over the export limit, return a problem rather than a partial list someone could rely on.
  await pool.query(`with e as (insert into events (workspace_id, source_id, dedupe_key, type, headers, body, size, customer_email)
      select $1, $2, n::text, 'payment_intent.succeeded', '{}', '{}', 2, n || '@example.com' from generate_series(5101, 10001) n returning id)
    insert into deliveries (event_id, app_id, state) select id, $3, 'needs_you' from e`, [store.workspaceId, store.sources.stripe.id, store.orders]);
  const tooBig = await copyList(new Request('http://backstop.test/'), { params: Promise.resolve({ ws: store.token }) });
  expect(tooBig.status).toBe(413);
  expect((await tooBig.json()).error).toMatch(/too large/);
});

test('the route writes times in the zone it is given', async () => {
  const store = await createStore(pool);
  await arrive(store, 'payment');
  await answer(store.orders, 503);
  await elapse(pool, 10);
  await answer(store.orders, 200);
  const text = async (query: string) => (await (await copyList(new Request(`http://backstop.test/${query}`), { params: Promise.resolve({ ws: store.token }) })).json()).text;
  expect(await text('?tz=Asia/Kolkata')).not.toContain('UTC');
  expect(await text('')).toContain('UTC');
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

/** A Stripe payment with exactly these customer details. */
async function pay(store: Store, id: string, details: { email?: string; name?: string; order?: string }) {
  const raw = Buffer.from(JSON.stringify({ id, type: 'payment_intent.succeeded', data: { object: {
    receipt_email: details.email, shipping: details.name && { name: details.name }, metadata: { order_id: details.order } } } }));
  const { token, secret } = store.sources.stripe;
  const headers = new Headers(adapters.stripe.sign(raw, secret, new Date(), { id, type: '' }));
  expect((await receive(pool, { token, raw, headers })).status).toBe(200);
}

test('a customer without an email is listed by what we do know, and nothing is made up', async () => {
  const store = await createStore(pool);
  await pay(store, 'a', { name: 'Kavya Shah', order: '#1042' });
  await pay(store, 'b', { order: '#1042' });
  await pay(store, 'c', { name: 'Arjun Mehta' });
  await pay(store, 'd', { name: 'Arjun Mehta' });
  await pay(store, 'e', { email: 'mira.rao@example.com', name: 'Mira Rao', order: '#1042' });
  await pay(store, 'f', {});
  await answer(store.orders, 422);
  await answer(store.orders, 422);
  const list = await followUp(pool, store.workspaceId);
  const seen = list.people.map(({ name, email, orders, events }) => [name, email, orders.join(), events]);
  expect(seen).toHaveLength(4);
  expect(seen).toEqual(expect.arrayContaining([
    ['Kavya Shah', null, '#1042', 2],
    // The same name twice may be two people, and the same order number may be another shop's.
    ['Arjun Mehta', null, '', 1], ['Arjun Mehta', null, '', 1],
    ['Mira Rao', 'mira.rao@example.com', '#1042', 1],
  ]));
  expect(list).toMatchObject({ outstanding: 4, unnamed: 1 });
  expect(new Set(list.people.map(({ key }) => key)).size).toBe(4);
  expect(asText(list.people)).toContain('Kavya Shah\t\t\'#1042\tturned down, 422'.replace("'", ''));
});

test('delayed events without a customer are counted, not hidden', async () => {
  const store = await createStore(pool);
  await pool.query('update apps set customers_notice = true');
  await arrive(store, 'push');
  await answer(store.orders, 503);
  await answer(store.analytics, 503);
  expect(await followUp(pool, store.workspaceId)).toMatchObject({ people: [], unnamed: 1 });
});

test('another store never shows up', async () => {
  const [mine, theirs] = [await createStore(pool), await createStore(pool)];
  await arrive(theirs, 'payment');
  await answer(theirs.orders, 422);
  expect((await followUp(pool, mine.workspaceId)).people).toEqual([]);
  expect((await followUp(pool, randomUUID())).people).toEqual([]);
});

const person = { key: 'a', email: 'a@example.com', name: '=HYPERLINK("x")', orders: ['#1', '#2'], others: [], tried: true, status: 422, acceptedAt: null, app: 'Orders app', events: 1 };

test('the copied text has late customers too, with the time their event was accepted', () => {
  const late = { ...person, name: 'Mira Rao', state: 'accepted' as const, acceptedAt: '2026-12-23T21:04:00Z' };
  const lines = (timeZone?: string) => asText([{ ...person, name: 'Kavya Shah', state: 'needs_you' }, late], timeZone).split('\n');
  expect(lines('Asia/Kolkata')).toEqual([
    'Kavya Shah\ta@example.com\t#1, #2\tturned down, 422',
    'Mira Rao\ta@example.com\t#1, #2\taccepted late, 24 Dec 2026, 02:34 GMT+5:30',
  ]);
  // With no time zone, or one we don't know, say which one it is.
  expect(lines()[1]).toContain('23 Dec 2026, 21:04 UTC');
  expect(lines('Mars/Olympus')[1]).toContain('23 Dec 2026, 21:04 UTC');
});

test('the copied text holds no spreadsheet formulas', () => {
  expect(asText([{ ...person, state: 'needs_you' }])).toBe(`'=HYPERLINK("x")\ta@example.com\t#1, #2\tturned down, 422`);
  // An opening quote would swallow the lines after it.
  expect(asText([{ ...person, name: '"Kavya', state: 'trying' }])).toMatch(/^'"Kavya\t/);
});
