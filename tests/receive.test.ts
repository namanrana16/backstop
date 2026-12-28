import { describe, expect, test } from 'vitest';
import { openPool } from '@/lib/db';
import { claim, emptyStore, finish } from '@/lib/engine/lane';
import { ALL_PRACTICE_BYTES, DATABASE_TIMEOUT_MS, PRACTICE_BYTES } from '@/lib/engine/policy';
import { randomSample } from '@/lib/practice/payloads';
import { adapters } from '@/lib/sources';
import { receive } from '@/lib/engine/receive';
import type { SourceKind } from '@/lib/types';
import {
  answer, count, cuttable, githubHeaders, json, reply, sendEvent, shopifyHeaders, stripeHeaders, stripeSignature, unix,
  untilSleeping, withTrigger,
} from './engine-helpers';
import { createStore, type Store, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

const pool = useDatabase();

const post = (store: Store, kind: SourceKind, raw: Buffer, headers = new Headers()) =>
  receive(pool, { token: store.sources[kind].token, raw, headers });

const stripe = (store: Store, body: unknown) => {
  const raw = json(body);
  return post(store, 'stripe', raw, stripeHeaders(store.sources.stripe.secret!, raw));
};

const eventRows = async () => (await pool.query('select * from events order by received_at')).rows;
const sourceRow = async (store: Store, kind: SourceKind) =>
  (await pool.query('select * from sources where id = $1', [store.sources[kind].id])).rows[0];

async function expectNothingStored(store: Store) {
  expect(await count(pool, 'events')).toBe(0);
  expect(await count(pool, 'deliveries')).toBe(0);
  const { rows } = await pool.query('select used_events, used_bytes::int from workspaces where id = $1', [store.workspaceId]);
  expect(rows[0]).toEqual({ used_events: 0, used_bytes: 0 });
  expect((await pool.query('select practice_bytes from worker_status')).rows).toEqual([]);
  expect((await sourceRow(store, 'custom')).last_good_at).toBeNull();
}

describe('when the database fails', () => {
  test('an unreachable database gives 503', async () => {
    const store = await createStore(pool);
    const dead = openPool('postgres://nobody:nothing@127.0.0.1:1/nothing', 2);
    try {
      const result = await receive(dead, { token: store.sources.custom.token, raw: json({}), headers: new Headers() });
      expect(result.status).toBe(503);
    } finally {
      await dead.end();
    }
    await expectNothingStored(store);
  });

  test('a database that goes silent gives 503, and the next event is saved on a new connection', async () => {
    const store = await createStore(pool);
    const flaky = openPool(testDatabaseUrl(), 1, 500);
    const cut = cuttable(flaky);
    const send = () => receive(flaky, { token: store.sources.custom.token, raw: json({}), headers: new Headers() });
    try {
      expect((await send()).status).toBe(200);
      cut();
      expect((await send()).status).toBe(503);
      expect((await send()).status).toBe(200);
    } finally {
      await flaky.end();
    }
    expect(await count(pool, 'events')).toBe(2);
  });

  test('every connection gives up on a silent database unless told otherwise', () => {
    expect(pool.options).toMatchObject({ query_timeout: DATABASE_TIMEOUT_MS });
  });

  test('if the deliveries cannot be saved the sender gets 503 and no event is left behind', async () => {
    const store = await createStore(pool);
    const result = await withTrigger(pool, 'deliveries', 'insert', `raise exception 'disk on fire'`,
      () => post(store, 'custom', json({})));
    expect(result.status).toBe(503);
    await expectNothingStored(store);
  });

  test('if the commit itself fails the sender never hears 200', async () => {
    const store = await createStore(pool);
    const result = await withTrigger(pool, 'events', 'insert', `raise exception 'commit refused'`,
      () => post(store, 'custom', json({})), true);
    expect(result.status).toBe(503);
    await expectNothingStored(store);
  });

  test('a save that takes over 3 s is given up with 503 and stores nothing', async () => {
    const store = await createStore(pool);
    const result = await withTrigger(pool, 'events', 'insert', 'perform pg_sleep(4)',
      () => post(store, 'custom', json({})));
    expect(result.status).toBe(503);
    await expectNothingStored(store);
  });

  test('a save that takes just under 3 s still succeeds', async () => {
    const store = await createStore(pool);
    const result = await withTrigger(pool, 'events', 'insert', 'perform pg_sleep(2.5)',
      () => post(store, 'custom', json({})));
    expect(result.status).toBe(200);
    expect(await count(pool, 'events')).toBe(1);
  });
});

describe('saving an event', () => {
  test('the event, one delivery per app and the totals are saved before 200', async () => {
    const store = await createStore(pool);
    const raw = Buffer.from('{ "type": "order.paid",\n  "n": 1.50 }');
    const result = await post(store, 'custom', raw, new Headers({
      'content-type': 'application/json', 'user-agent': 'shop/1', cookie: 'session=1', authorization: 'Bearer x',
    }));

    expect(result.status).toBe(200);
    const [event, ...others] = await eventRows();
    expect(others).toEqual([]);
    expect(result.body).toMatchObject({ id: event.id, repeat: false });
    expect(event).toMatchObject({ workspace_id: store.workspaceId, type: 'order.paid', size: raw.length, repeat_count: 0 });
    expect(event.body.equals(raw)).toBe(true);
    const kept = Object.fromEntries(Object.entries(event.headers).map(([k, v]) => [k.toLowerCase(), v]));
    expect(kept).toMatchObject({ 'content-type': 'application/json', 'user-agent': 'shop/1' });
    expect(kept).not.toHaveProperty('cookie');
    expect(kept).not.toHaveProperty('authorization');

    const { rows } = await pool.query('select app_id, state, delayed from deliveries order by app_id');
    expect(rows).toEqual([store.orders, store.analytics].sort().map((app_id) => ({ app_id, state: 'waiting', delayed: false })));
    const workspace = (await pool.query('select used_events, used_bytes::int from workspaces')).rows[0];
    expect(workspace).toEqual({ used_events: 1, used_bytes: expect.any(Number) });
    expect((await sourceRow(store, 'custom')).last_good_at).not.toBeNull();
  });

  test('a delivery for a held app starts out delayed', async () => {
    const store = await createStore(pool);
    await pool.query(`update apps set held_at = now(), next_probe_at = now() + interval '10 seconds' where id = $1`, [store.orders]);
    await sendEvent(pool, store);
    const { rows } = await pool.query('select app_id, delayed from deliveries');
    expect(Object.fromEntries(rows.map((r) => [r.app_id, r.delayed]))).toEqual({ [store.orders]: true, [store.analytics]: false });
  });

  test('an unknown address gives 404', async () => {
    const store = await createStore(pool);
    const result = await receive(pool, { token: 'nobody', raw: json({}), headers: new Headers() });
    expect(result.status).toBe(404);
    await expectNothingStored(store);
  });

  test('a request over 4 MB gets 413, is counted and is not kept', async () => {
    const store = await createStore(pool);
    const result = await post(store, 'custom', Buffer.alloc(4 * 1024 * 1024 + 1, 'a'));
    expect(result.status).toBe(413);
    const source = await sourceRow(store, 'custom');
    expect(source.too_large).toBe(1);
    expect(source.too_large_at).not.toBeNull();
    await expectNothingStored(store);
  });

  test('a request just under 4 MB is kept, readable or not', async () => {
    const store = await createStore(pool);
    const result = await post(store, 'custom', Buffer.alloc(3_999_000, 'a'));
    expect(result.status).toBe(200);
    expect((await eventRows())[0].size).toBe(3_999_000);
  });

  test('an event is saved while a claim holds the lane lock', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    await withTrigger(pool, 'attempts', 'insert', 'perform pg_sleep(2)', async () => {
      let claimDone = false;
      const claiming = claim(pool, store.orders).then(() => { claimDone = true; });
      await untilSleeping(pool);
      expect((await post(store, 'custom', json({}))).status).toBe(200);
      expect(claimDone).toBe(false);
      await claiming;
    });
  });

  test('an event is saved while a finish holds the lane lock', async () => {
    const store = await createStore(pool);
    await sendEvent(pool, store);
    const [claimed] = await claim(pool, store.orders);
    await withTrigger(pool, 'attempts', 'update', 'perform pg_sleep(2)', async () => {
      let finished = false;
      const finishing = finish(pool, claimed!, reply(200)).then(() => { finished = true; });
      await untilSleeping(pool);
      expect((await post(store, 'custom', json({}))).status).toBe(200);
      expect(finished).toBe(false);
      await finishing;
    });
  });
});

describe('repeats', () => {
  test('the same Stripe event sent 10 times at once is stored once', async () => {
    const store = await createStore(pool);
    const results = await Promise.all(Array.from({ length: 10 }, () => stripe(store, { id: 'evt_1', type: 'x' })));

    expect(results.map((r) => r.status)).toEqual(Array(10).fill(200));
    expect(results.filter((r) => r.body.repeat === false)).toHaveLength(1);
    expect(new Set(results.map((r) => r.body.id)).size).toBe(1);
    const events = await eventRows();
    expect(events).toHaveLength(1);
    expect(events[0].repeat_count).toBe(9);
    expect(await count(pool, 'deliveries')).toBe(2);
  });

  test('a repeat of an accepted event does not queue it again', async () => {
    const store = await createStore(pool);
    await stripe(store, { id: 'evt_1' });
    await answer(pool, await claim(pool, store.orders), 200);
    expect((await stripe(store, { id: 'evt_1' })).body.repeat).toBe(true);
    expect(await claim(pool, store.orders)).toEqual([]);
  });

  test('two Custom events with identical bodies and no id are two events', async () => {
    const store = await createStore(pool);
    await post(store, 'custom', json({ a: 1 }));
    await post(store, 'custom', json({ a: 1 }));
    expect(await count(pool, 'events')).toBe(2);
    expect(await count(pool, 'deliveries')).toBe(4);
  });

  test('a conflicting Custom key cannot silently replace or discard a different body', async () => {
    const store = await createStore(pool);
    const key = () => new Headers({ 'idempotency-key': 'k1' });
    await post(store, 'custom', json({ a: 1 }), key());
    expect((await post(store, 'custom', json({ a: 2 }), key())).status).toBe(409);
    expect((await post(store, 'custom', json({ a: 1 }), key())).body.repeat).toBe(true);
    expect((await eventRows())[0].repeat_count).toBe(1);
    expect(await count(pool, 'events')).toBe(1);
  });

  test.each([
    ['shopify', 'x-shopify-webhook-id', shopifyHeaders],
    ['github', 'x-github-delivery', githubHeaders],
  ] as const)('%s repeats are told apart by %s, not by the body', async (kind, header, sign) => {
    const store = await createStore(pool);
    const raw = json({ id: 1 });
    const send = (id: string) => post(store, kind, raw, sign(store.sources[kind].secret!, raw, { [header]: id }));
    expect((await send('one')).body.repeat).toBe(false);
    expect((await send('two')).body.repeat).toBe(false);
    expect((await send('one')).body.repeat).toBe(true);
    expect(await count(pool, 'events')).toBe(2);
  });
});

describe('awkward content', () => {
  test('NUL characters and broken surrogates are removed and the event is saved', async () => {
    const store = await createStore(pool);
    const body = {
      id: 'evt_\u00001',
      type: 'payment_intent.succeeded',
      data: { object: {
        shipping: { name: 'Pri\u0000ya \ud800Shah' },
        receipt_email: 'priya\u0000@example.com',
        metadata: { order_id: 'A\udc00-1' },
      } },
    };
    expect((await stripe(store, body)).status).toBe(200);
    const [event] = await eventRows();
    expect(event).toMatchObject({
      type: 'payment_intent.succeeded', customer_name: 'Priya Shah', customer_email: 'priya@example.com', order_ref: 'A-1',
    });
    expect((await stripe(store, body)).body.repeat).toBe(true);
  });

  test('a signed body that cannot be understood is still saved', async () => {
    const store = await createStore(pool);
    const raw = Buffer.from([0x00, 0xff, 0x7b]);
    const result = await post(store, 'stripe', raw, stripeHeaders(store.sources.stripe.secret!, raw));
    expect(result.status).toBe(200);
    expect((await eventRows())[0].body.equals(raw)).toBe(true);
  });

  test('a customer field of the wrong shape does not stop the save', async () => {
    const store = await createStore(pool);
    const result = await stripe(store, { id: 'evt_2', type: 'checkout.session.completed', data: null });
    expect(result.status).toBe(200);
    expect(await count(pool, 'events')).toBe(1);
  });
});

describe('signatures', () => {
  const signed = ['stripe', 'shopify', 'github'] as const;
  const ids = { 'x-shopify-webhook-id': 'same', 'x-github-delivery': 'same' };
  const headersFor = (kind: (typeof signed)[number], secret: string, raw: Buffer) =>
    kind === 'stripe' ? stripeHeaders(secret, raw)
      : (kind === 'shopify' ? shopifyHeaders : githubHeaders)(secret, raw, ids);

  test.each(signed)('a bad %s signature gets 401, is counted, and the good request with the same id is then saved', async (kind) => {
    const store = await createStore(pool);
    const raw = json({ id: 'evt_1' });

    const bad = await post(store, kind, raw, headersFor(kind, 'wrong secret', raw));
    expect(bad.status).toBe(401);
    expect(await sourceRow(store, kind)).toMatchObject({ bad_signatures: 1, last_good_at: null });
    expect((await sourceRow(store, kind)).bad_signature_at).not.toBeNull();
    expect(await count(pool, 'events')).toBe(0);

    const good = await post(store, kind, raw, headersFor(kind, store.sources[kind].secret!, raw));
    expect(good).toMatchObject({ status: 200, body: { repeat: false } });
    expect(await sourceRow(store, kind)).toMatchObject({ bad_signatures: 0 });
    expect(await count(pool, 'events')).toBe(1);
  });

  test.each(signed)('%s: a missing signature or a changed body is refused', async (kind) => {
    const store = await createStore(pool);
    const raw = json({ id: 'evt_1' });
    expect((await post(store, kind, raw)).status).toBe(401);
    const changed = await post(store, kind, json({ id: 'evt_2' }), headersFor(kind, store.sources[kind].secret!, raw));
    expect(changed.status).toBe(401);
    expect(await count(pool, 'events')).toBe(0);
  });

  // SPEC: "t within 5 minutes" is read both ways, past and future.
  test.each([[-295, 200], [-305, 401], [295, 200], [305, 401]])('a Stripe timestamp %i s from now gets %i', async (offset, status) => {
    const store = await createStore(pool);
    const now = new Date('2026-03-10T12:00:00Z');
    const raw = json({ id: 'evt_1' });
    const result = await receive(pool, {
      token: store.sources.stripe.token, raw, now,
      headers: stripeHeaders(store.sources.stripe.secret!, raw, unix(now) + offset),
    });
    expect(result.status).toBe(status);
  });

  test('any one of several Stripe v1 signatures may match', async () => {
    const store = await createStore(pool);
    const raw = json({ id: 'evt_1' });
    const t = unix();
    const good = stripeSignature(store.sources.stripe.secret!, raw, t);
    const headers = new Headers({ 'stripe-signature': `t=${t},v1=${'0'.repeat(64)},v1=${good},v1=abc` });
    expect((await post(store, 'stripe', raw, headers)).status).toBe(200);
  });
});

describe('type and customer', () => {
  test('each sender says its event type in its own place', async () => {
    const store = await createStore(pool);
    const raw = json({ type: 'from.body' });
    await post(store, 'stripe', raw, stripeHeaders(store.sources.stripe.secret!, raw));
    await post(store, 'shopify', raw, shopifyHeaders(store.sources.shopify.secret!, raw, { 'x-shopify-topic': 'orders/create' }));
    await post(store, 'github', raw, githubHeaders(store.sources.github.secret!, raw, { 'x-github-event': 'push' }));
    await post(store, 'custom', raw);
    await post(store, 'custom', json({ a: 1 }));
    expect((await eventRows()).map((e) => e.type)).toEqual(['from.body', 'orders/create', 'push', 'from.body', 'custom']);
  });
});

describe('limits', () => {
  /** What `custom` costs: body {}, headers {}, a made-up id ("none:" and a uuid) and the type "custom". */
  const EMPTY = 2 + 2 + 41 + 6;
  const custom = (store: Store) => post(store, 'custom', json({}));
  const usage = async () => (await pool.query('select practice_bytes::int, seen_at from worker_status')).rows[0];

  test('100 simultaneous saves can reserve their slots without lock inversions', async () => {
    const store = await createStore(pool);
    const events = await Promise.all(Array.from({ length: 100 }, () => custom(store)));
    expect(events.filter(event => event.status !== 200)).toEqual([]);
    expect(await count(pool, 'events')).toBe(100);
    expect(await count(pool, 'deliveries')).toBe(200);
  });

  test('only one of eight simultaneous new events can take the last slot', async () => {
    const store = await createStore(pool);
    await pool.query('update workspaces set used_events = 4999');
    const results = await Promise.all(Array.from({ length: 8 }, () => custom(store)));
    expect(results.map((r) => r.status).sort()).toEqual([200, ...Array(7).fill(429)]);
    expect((await pool.query('select used_events, used_bytes::int from workspaces')).rows[0])
      .toEqual({ used_events: 5000, used_bytes: EMPTY });
    expect(await count(pool, 'events')).toBe(1);
    expect(await count(pool, 'deliveries')).toBe(2);
    expect(await usage()).toEqual({ practice_bytes: EMPTY, seen_at: null });
  });

  test('the new body must fit, and a repeat still gets 200 at both limits', async () => {
    const store = await createStore(pool);
    const headers = new Headers({ 'idempotency-key': 'last' });
    const cost = '{}'.length + '{"idempotency-key": "last"}'.length + 'last'.length + 'custom'.length;
    await pool.query('update workspaces set used_events = 4999, used_bytes = $1', [PRACTICE_BYTES - cost]);
    await pool.query('insert into worker_status (seen_at, practice_bytes) values (now(), $1)', [ALL_PRACTICE_BYTES - cost - 4096]);
    expect((await post(store, 'custom', json({ n: 1 }), headers)).status).toBe(429);
    const first = await post(store, 'custom', json({}), headers);
    expect(first).toMatchObject({ status: 200, body: { repeat: false } });
    expect(await post(store, 'custom', json({}), headers))
      .toEqual({ status: 200, body: { id: first.body.id, repeat: true } });
    expect((await eventRows()).map((e) => e.repeat_count)).toEqual([1]);
    expect((await usage()).practice_bytes).toBe(ALL_PRACTICE_BYTES - 4096);
  });

  test('two stores cannot both spend the last bytes, even without a worker', async () => {
    const stores = [await createStore(pool), await createStore(pool)];
    await pool.query('insert into worker_status (practice_bytes) values ($1)', [ALL_PRACTICE_BYTES - 2 * (EMPTY + 4096) + 1]);
    const results = await Promise.all(stores.map(custom));
    expect(results.map((r) => r.status).sort()).toEqual([200, 429]);
    const rejected = stores[results.findIndex((r) => r.status === 429)]!;
    expect((await sourceRow(rejected, 'custom')).last_good_at).toBeNull();
    expect((await pool.query('select used_events, used_bytes::int from workspaces where id = $1', [rejected.workspaceId])).rows[0])
      .toEqual({ used_events: 0, used_bytes: 0 });
    expect((await usage()).practice_bytes).toBe(ALL_PRACTICE_BYTES - EMPTY - 8192 + 1);
    expect(await count(pool, 'events')).toBe(1);
    expect(await count(pool, 'deliveries')).toBe(2);
  });

  test('the global event ceiling includes tiny events, and reset releases reservations', async () => {
    const store = await createStore(pool);
    await pool.query('insert into worker_status (practice_events) values (49999)');
    expect((await custom(store)).status).toBe(200);
    expect((await custom(store)).status).toBe(429);
    await emptyStore(pool, store.workspaceId);
    expect((await custom(store)).status).toBe(200);
  });

  test('reset and expiry return only the space held by that store', async () => {
    const a = await createStore(pool);
    const b = await createStore(pool);
    await custom(a);
    await custom(b);
    expect((await usage()).practice_bytes).toBe(2 * EMPTY);
    await emptyStore(pool, a.workspaceId);
    expect((await usage()).practice_bytes).toBe(EMPTY);
    await pool.query('delete from workspaces where id = $1', [b.workspaceId]);
    expect((await usage()).practice_bytes).toBe(0);
  });

  test.each([
    ['used_events', 4999, 200], ['used_events', 5000, 429],
    ['used_bytes', 5_000_000, 200], ['used_bytes', PRACTICE_BYTES - 1, 429], ['used_bytes', PRACTICE_BYTES, 429],
  ])('a practice workspace with %s at %i answers %i', async (column, used, status) => {
    const store = await createStore(pool);
    await pool.query(`update workspaces set ${column} = $1`, [used]);
    expect((await custom(store)).status).toBe(status);
    expect(await count(pool, 'events')).toBe(status === 200 ? 1 : 0);
  });

  test.each([[310_000_000, 200], [320_000_000, 429]])('with %i bytes in all practice stores together, one answers %i', async (bytes, status) => {
    const store = await createStore(pool);
    await pool.query('insert into worker_status (seen_at, practice_bytes) values (now(), $1)', [bytes]);
    expect((await custom(store)).status).toBe(status);
  });

  test('headers count, and so does everything else the sender chose', async () => {
    const store = await createStore(pool);
    for (let n = 0; n < 3; n += 1) {
      const headers = new Headers({ 'x-shopify-note': 'x'.repeat(30_000), 'idempotency-key': `key-${n}` });
      expect((await post(store, 'custom', json({}), headers)).status).toBe(200);
    }
    const { rows } = await pool.query('select used_bytes::int, (select sum(size)::int from events) as bodies from workspaces');
    expect(rows[0].used_bytes).toBeGreaterThan(90_000);
    expect((await usage()).practice_bytes).toBe(rows[0].used_bytes);
    // What the pages call the size of an event is still the size of its body.
    expect(rows[0].bodies).toBe(6);
  });

  test('100 sample events fit in a store ten times over', async () => {
    const store = await createStore(pool);
    for (let n = 0; n < 100; n += 1) {
      const { source, body, ...details } = randomSample();
      const raw = Buffer.from(body);
      const headers = new Headers({ 'content-type': 'application/json', ...adapters[source].sign(raw, store.sources[source].secret, new Date(), details) });
      expect((await post(store, source, raw, headers)).status).toBe(200);
    }
    expect((await usage()).practice_bytes).toBeLessThan(PRACTICE_BYTES / 10);
  });

  test("an operator's workspace has neither limit", async () => {
    const store = await createStore(pool);
    await pool.query('update workspaces set practice = false, used_events = 9000, used_bytes = 200000000');
    await pool.query('insert into worker_status (seen_at, practice_bytes) values (now(), 450000000)');
    expect((await custom(store)).status).toBe(200);
    expect((await usage()).practice_bytes).toBe(450000000);
  });
});
