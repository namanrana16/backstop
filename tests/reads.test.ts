import { expect, test } from 'vitest';
import { Problem } from '@/lib/api';
import { openPool, transaction } from '@/lib/db';
import { claim, emptyStore, finish } from '@/lib/engine/lane';
import { receive } from '@/lib/engine/receive';
import { listEvents, PAGE_SIZE, readBody, readEvent } from '@/lib/events';
import { findWorkspace, readNow } from '@/lib/now';
import { requirePractice } from '@/lib/practice/practice';
import { createStore, useDatabase, type Store } from './helpers';

const pool = useDatabase();

async function arrive(store: Store, body = '{"type":"test"}'): Promise<string> {
  const answer = await receive(pool, { token: store.sources.custom.token, raw: Buffer.from(body), headers: new Headers() });
  return answer.body.id as string;
}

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
