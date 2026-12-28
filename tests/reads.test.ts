import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { POST as resend } from '@/app/api/w/[ws]/deliveries/[id]/send-again/route';
import { EventCopies } from '@/app/w/[ws]/events/EventCopies';
import { PayloadPreview } from '@/app/w/[ws]/events/[id]/PayloadPreview';
import { Problem } from '@/lib/api';
import * as db from '@/lib/db';
import { openPool, transaction } from '@/lib/db';
import { claim, emptyStore, finish } from '@/lib/engine/lane';
import { receive } from '@/lib/engine/receive';
import { listEvents, PAGE_SIZE, readBody, readEarlierAttempts, readEvent } from '@/lib/events';
import { findWorkspace, readNow } from '@/lib/now';
import { requirePractice } from '@/lib/practice/practice';
import { createStore, elapse, useDatabase, type Store } from './helpers';

const pool = useDatabase();

async function arrive(store: Store, body = '{"type":"test"}'): Promise<string> {
  const answer = await receive(pool, { token: store.sources.custom.token, raw: Buffer.from(body), headers: new Headers() });
  return answer.body.id as string;
}

test('a dashboard snapshot cannot mix an old count with newly arrived events', async () => {
  const store = await createStore(pool);
  await db.transaction(pool, async (connection) => {
    const events = async () => (await connection.query('select count(*)::int as n from events')).rows[0].n;
    expect(await events()).toBe(0);
    await arrive(store);
    expect(await events()).toBe(0);
  }, 'snapshot');
  expect((await now(store)).events).toBe(1);
});

const now = async (store: Store) => readNow(pool, (await findWorkspace(pool, store.token))!);

test("one store's address shows nothing of another store", async () => {
  const [mine, theirs] = [await createStore(pool), await createStore(pool)];
  const id = await arrive(theirs);
  expect((await listEvents(pool, mine.workspaceId, {})).events).toEqual([]);
  expect((await listEvents(pool, mine.workspaceId, { search: id })).events).toEqual([]);
  expect(await readEvent(pool, mine.workspaceId, id)).toBeUndefined();
  expect(await readBody(pool, mine.workspaceId, id)).toBeUndefined();
  expect(await now(mine)).toMatchObject({ events: 0, alerts: [], apps: [{ open: 0 }, { open: 0 }] });
  expect((await readEvent(pool, theirs.workspaceId, id))?.id).toBe(id);
});

test('pages of events meet without a gap or an overlap', async () => {
  const store = await createStore(pool);
  const ids: string[] = [];
  for (let i = 0; i < PAGE_SIZE + 3; i += 1) ids.push(await arrive(store));
  const first = await listEvents(pool, store.workspaceId, {});
  const second = await listEvents(pool, store.workspaceId, { before: first.events.at(-1)!.id });
  expect([first.more, second.more]).toEqual([true, false]);
  expect([...first.events, ...second.events].map((event) => event.id)).toEqual(ids.reverse());
});

test('a search for % finds a percent sign, not everything', async () => {
  const store = await createStore(pool);
  await arrive(store);
  expect((await listEvents(pool, store.workspaceId, { search: '%' })).events).toEqual([]);
});

test('an old rejection stays in its own column when two apps join later', async () => {
  const store = await createStore(pool);
  await pool.query('delete from apps where id = $1', [store.analytics]);
  await arrive(store);
  const [claimed] = await claim(pool, store.orders);
  await finish(pool, claimed!, { status: 422, durationMs: 1 });
  const [old] = (await listEvents(pool, store.workspaceId, {})).events;
  const apps = [
    { id: store.analytics, name: 'Analytics', colour: 'pink' },
    { id: store.orders, name: 'Orders', colour: 'canary' },
    { id: 'shipping', name: 'Shipping', colour: 'sky' },
  ];
  const html = renderToStaticMarkup(createElement(EventCopies, { apps, deliveries: old!.deliveries }));
  expect(html).toMatch(/Analytics.*Not connected then.*Orders.*Needs you.*Shipping.*Not connected then/);
});

test('the payload preview is laid out in lines but keeps every number as it was sent', async () => {
  const store = await createStore(pool);
  const body = '{"id":  9007199254740993, "price": 1.00}';
  const raw = await readBody(pool, store.workspaceId, await arrive(store, body));
  const html = renderToStaticMarkup(createElement(PayloadPreview, { body: raw!.toString(), wrap: true }));
  expect(html.replaceAll('&quot;', '"')).toContain('{\n  "id": 9007199254740993,\n  "price": 1.00\n}');
});

test('the 101st most recent attempt is visible only for its workspace, event and delivery', async () => {
  const store = await createStore(pool);
  const other = await createStore(pool);
  const eventId = await arrive(store);
  const deliveryId = (await readEvent(pool, store.workspaceId, eventId))!.deliveries[0]!.id;
  await pool.query(
    `insert into attempts (delivery_id, number, kind, status, result)
     select $1, n, 'retry', 503, 'trouble' from generate_series(1, 101) n`,
    [deliveryId],
  );
  const delivery = (await readEvent(pool, store.workspaceId, eventId))!.deliveries[0]!;
  expect(delivery.tries).toBe(101);
  expect(delivery.attempts.map((attempt) => attempt.number)).toEqual(Array.from({ length: 100 }, (_, i) => i + 2));
  const before = delivery.attempts[0]!.number;
  expect(await readEarlierAttempts(pool, store.workspaceId, eventId, deliveryId, before)).toMatchObject([{ number: 1, status: 503 }]);
  expect(await readEarlierAttempts(pool, other.workspaceId, eventId, deliveryId, before)).toEqual([]);
  expect(await readEarlierAttempts(pool, store.workspaceId, await arrive(store), deliveryId, before)).toEqual([]);
  await pool.query(
    `insert into attempts (delivery_id, number, kind)
     select $1, n, 'retry' from generate_series(102, 202) n`,
    [deliveryId],
  );
  const middle = await readEarlierAttempts(pool, store.workspaceId, eventId, deliveryId, 103);
  expect(middle.map((attempt) => attempt.number)).toEqual(Array.from({ length: 100 }, (_, i) => i + 3));
  expect(await readEarlierAttempts(pool, store.workspaceId, eventId, deliveryId, before)).toMatchObject([{ number: 1 }]);
});

test('a rejected extra copy stays accepted and only an explicit confirmation can send another', async () => {
  const store = await createStore(pool);
  const eventId = await arrive(store);
  const orders = async () => (await readEvent(pool, store.workspaceId, eventId))!.deliveries.find((d) => d.appId === store.orders)!;
  const [first] = await claim(pool, store.orders);
  await finish(pool, first!, { status: 200, durationMs: 1 });
  const original = await orders();
  const send = async (confirmDuplicate?: unknown) => {
    const { id, version } = await orders();
    const response = await resend(new Request('http://localhost/', {
      method: 'POST', body: JSON.stringify({ version, confirmDuplicate }),
    }), { params: Promise.resolve({ ws: store.token, id }) });
    return (await response.json()).sent;
  };
  const mock = vi.spyOn(db, 'database').mockReturnValue(pool);
  try {
    expect(await send()).toBe(0);
    expect(await send(true)).toBe(1);
    // The copy is on its way, while the original remains accepted.
    expect((await listEvents(pool, store.workspaceId, { app: store.orders, state: 'open' })).events).toHaveLength(1);
    expect((await listEvents(pool, store.workspaceId, { app: store.orders, state: 'accepted' })).events).toHaveLength(1);
    const [extra] = await claim(pool, store.orders);
    await finish(pool, extra!, { status: 422, durationMs: 1 });
    expect(await orders()).toMatchObject({ state: 'needs_you', acceptedAt: original.acceptedAt });
    const filter = { app: store.orders };
    expect((await listEvents(pool, store.workspaceId, { ...filter, state: 'needs_you' })).events).toEqual([]);
    expect((await listEvents(pool, store.workspaceId, { ...filter, state: 'accepted' })).events).toHaveLength(1);
    const failed = await listEvents(pool, store.workspaceId, { ...filter, state: 'extra_failed' });
    expect(failed.events[0]?.deliveries.find((d) => d.appId === store.orders)).toMatchObject({
      acceptedAt: original.acceptedAt, state: 'needs_you', status: 422,
    });
    const html = renderToStaticMarkup(createElement(EventCopies, {
      apps: (await now(store)).apps, deliveries: failed.events[0]!.deliveries,
    }));
    expect(html).toMatch(/Accepted.*Extra copy turned down/);
    expect(html).not.toContain('Needs you');
    expect(await send()).toBe(0);
    expect(await send('true')).toBe(0);
    expect(await send(true)).toBe(1);
  } finally {
    mock.mockRestore();
  }
});

test("Now shows the app's own reason for turning an event down", async () => {
  const store = await createStore(pool);
  await arrive(store);
  const [claimed] = await claim(pool, store.orders);
  await finish(pool, claimed!, { status: 422, durationMs: 1, responseStart: Buffer.from('{"message":"No such currency"}') });
  expect((await now(store)).alerts).toMatchObject([{ kind: 'turned_down', count: 1, status: 422, said: 'No such currency' }]);
});

test('the practice panel is refused in a real workspace', () => {
  const workspace = { id: '', token: '', name: '', practice: false };
  expect(() => requirePractice(workspace)).toThrow(Problem);
});

test('"Start over" empties one store, even while a delivery is on its way, and leaves others alone', async () => {
  const [mine, theirs] = [await createStore(pool), await createStore(pool)];
  await arrive(mine);
  await arrive(theirs);
  const [claimed] = await claim(pool, mine.orders);
  await Promise.all([emptyStore(pool, mine.workspaceId), finish(pool, claimed!, { status: 200, durationMs: 1 })]);
  expect((await now(mine)).events).toBe(0);
  expect((await now(theirs)).events).toBe(1);
  expect((await findWorkspace(pool, mine.token))?.id).toBe(mine.workspaceId);
});

test('losing the database in the middle of a transaction is an error, not the end of the process', async () => {
  const fragile = openPool(process.env.TEST_DATABASE_URL!, 1);
  const broken = transaction(fragile, async (db) => {
    const { rows } = await db.query('select pg_backend_pid() as pid');
    await pool.query('select pg_terminate_backend($1)', [rows[0].pid]);
    await new Promise((resolve) => setTimeout(resolve, 100));
    await db.query('select 1');
  });
  await expect(broken).rejects.toThrow();
  // The pool opens a new connection by itself.
  expect((await fragile.query('select 1 as one')).rows[0].one).toBe(1);
  await fragile.end();
});

test('"Accepted late" lists exactly the events the number beside the app counts', async () => {
  const store = await createStore(pool);
  const tell = async (status: number) => {
    const claimed = await claim(pool, store.orders);
    for (const one of claimed) await finish(pool, one, { status, durationMs: 1 });
  };
  const tooOld = await arrive(store);
  await tell(503);
  await elapse(pool, 60);
  await tell(200);
  await elapse(pool, 8 * 24 * 3600);
  const onTime = await arrive(store);
  await tell(200);
  const failedOnce = await arrive(store);
  await tell(503);
  await elapse(pool, 60);
  await tell(200);
  const slow = await arrive(store);
  await elapse(pool, 61);
  await tell(200);
  const waiting = await arrive(store);
  await tell(503);

  const { events } = await listEvents(pool, store.workspaceId, { app: store.orders, state: 'late' });
  expect(events.map(({ id }) => id)).toEqual([slow, failedOnce]);
  expect((await now(store)).apps[0]!.acceptedLate).toBe(2);
  // The row says so too, for each of them. One that took over a minute without failing used to say only "Accepted".
  const all = (await listEvents(pool, store.workspaceId, {})).events;
  const saysLate = all.filter(({ deliveries }) => deliveries.some(({ appId, late }) => appId === store.orders && late)).map(({ id }) => id);
  expect(saysLate).toEqual([slow, failedOnce, tooOld]);
  expect([onTime, waiting].some((id) => saysLate.includes(id))).toBe(false);
  expect((await listEvents(pool, store.workspaceId, { app: store.analytics, state: 'late' })).events).toEqual([]);
});

test('a time when our database was out of reach is on Now for 3 days, for stores that were open then', async () => {
  const store = await createStore(pool);
  await elapse(pool, 3600);
  await pool.query(`insert into gaps (from_at, to_at) values (now() - interval '20 minutes', now())`);
  const later = await createStore(pool);
  expect((await now(store)).gaps).toEqual([{ from: expect.any(String), to: expect.any(String) }]);
  expect((await now(later)).gaps).toEqual([]);
  // One that opened in the middle of it hears only of its own part.
  await pool.query(`update workspaces set created_at = now() - interval '5 minutes' where id = $1`, [later.workspaceId]);
  const [part] = (await now(later)).gaps;
  expect((Date.parse(part!.to) - Date.parse(part!.from)) / 60_000).toBeCloseTo(5, 1);
  // A practice store's GitHub is made up. There is nothing to resend.
  expect((await now(store)).resendGitHub).toBe(false);
  await pool.query('update workspaces set practice = false');
  expect((await now(store)).resendGitHub).toBe(true);
  await pool.query(`delete from sources where kind = 'github'`);
  expect((await now(store)).resendGitHub).toBe(false);
  await elapse(pool, 3 * 24 * 3600 + 1);
  expect((await now(store)).gaps).toEqual([]);
});

test('a compressed request leads Now only until that sender gets one through, and stays listed for a day', async () => {
  const store = await createStore(pool);
  const send = (headers = {}) => receive(pool, { token: store.sources.custom.token, raw: Buffer.from('{}'), headers: new Headers(headers) });
  expect((await send({ 'content-encoding': 'gzip' })).status).toBe(415);
  expect((await now(store)).refused).toMatchObject([{ kind: 'custom', stillCompressed: true, signatureAt: null }]);
  expect((await send()).status).toBe(200);
  expect((await now(store)).refused).toMatchObject([{ kind: 'custom', stillCompressed: false }]);
  await elapse(pool, 24 * 3600 + 1);
  expect((await now(store)).refused).toEqual([]);
});

test('an alert about a sender goes with the good request, not when the worker notices', async () => {
  const store = await createStore(pool);
  const { rows } = await pool.query(`update sources set bad_signatures = 1, bad_signature_at = now() where kind = 'stripe' returning id`);
  await pool.query(`insert into alerts (workspace_id, source_id, kind) values ($1, $2, 'signatures')`, [store.workspaceId, rows[0].id]);
  expect((await now(store)).alerts).toMatchObject([{ kind: 'signatures', count: 1 }]);
  await pool.query(`update sources set bad_signatures = 0, last_good_at = now()`);
  expect((await now(store)).alerts).toEqual([]);
});
