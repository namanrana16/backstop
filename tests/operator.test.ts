import { afterAll, describe, expect, test, vi } from 'vitest';
import { GET as setup } from '@/app/api/w/[ws]/setup/route';
import { database } from '@/lib/db';
import { receive } from '@/lib/engine/receive';
import { findWorkspace } from '@/lib/now';
import { newSecret, newToken } from '@/lib/workspaces';
import { operator } from '@/scripts/operator';
import { sweepAlerts } from '@/lib/engine/alerts';
import { appsWithWork, backfill, claim, dismissAll, sendAgain, tryNow } from '@/lib/engine/lane';
import { listEvents, readEvent } from '@/lib/events';
import { readNow } from '@/lib/now';
import { describe as describeNow } from '@/lib/sentence';
import {
  alertsOf, answer, appRow, attemptsOf, claimOne, deliveriesOf, deliveryOf, drain, json, sendEvent, sendEvents, sendMessages, startHold, stripeHeaders, untilSleeping, withTrigger,
} from './engine-helpers';
import { createStore, elapse, type Store, useDatabase } from './helpers';
import { testDatabaseUrl } from './test-database';

const pool = useDatabase();
vi.stubEnv('DATABASE_URL', testDatabaseUrl());
afterAll(async () => {
  await database().end();
  vi.unstubAllEnvs();
});
const run = (...args: string[]) => operator(pool, args);

async function workspace() {
  const token = newToken();
  await pool.query("insert into workspaces (name, token, practice) values ('Store', $1, false)", [token]);
  return token;
}

test('move an app without losing its secret or backlog, and backfill only events that went nowhere', async () => {
  const token = await workspace();
  const instructions = await run('source', token, 'custom', 'Sender');
  expect(instructions).toContain('Add an app before');
  expect(instructions).not.toContain('/in/');
  const source = (await pool.query('select token from sources')).rows[0];
  const post = () => receive(pool, { token: source.token, raw: json({}), headers: new Headers() });
  const earlier = await post();
  const message = await run('app', token, 'Orders', 'https://orders.example.com');
  const app = (await pool.query('select * from apps')).rows[0];
  expect(message).toContain(app.id);
  expect(await run('list', token)).toContain(app.id);
  const later = await post();
  await expect(run('app-url', token, app.id, 'http://orders.example.com')).rejects.toThrow(/https/);
  await expect(run('app-url', await workspace(), app.id, 'https://other.example.com')).rejects.toThrow();
  await run('app-url', token, app.id, 'https://orders.example.com/new');
  expect((await pool.query('select * from apps')).rows).toEqual([{ ...app, url: 'https://orders.example.com/new' }]);

  await run('app', token, 'Analytics', 'https://analytics.example.com');
  const other = (await pool.query("select id from apps where name = 'Analytics'")).rows[0];
  await run('backfill', token, other.id);
  await run('backfill', token, other.id);
  await run('backfill', token, app.id);
  expect((await pool.query('select app_id, event_id from deliveries')).rows).toEqual(expect.arrayContaining([
    { app_id: app.id, event_id: later.body.id }, { app_id: other.id, event_id: earlier.body.id },
  ]));
  expect((await pool.query('select id from deliveries')).rows).toHaveLength(2);
});

test('rotating a source keeps the address and deduplication history', async () => {
  const token = await workspace();
  const old = newSecret();
  const next = newSecret();
  await run('source', token, 'stripe', 'Stripe', '--secret', old);
  const source = (await pool.query('select id, token from sources')).rows[0];
  const listing = await run('list', token);
  expect(listing).toContain(source.id);
  expect(listing).not.toContain(old);
  const raw = json({ id: 'evt_1' });
  const send = (secret: string) => receive(pool, { token: source.token, raw, headers: stripeHeaders(secret, raw) });
  const first = await send(old);
  await expect(run('source-secret', await workspace(), source.id, '--secret', next)).rejects.toThrow();
  await expect(run('source-secret', token, source.id)).rejects.toThrow();
  await run('source-secret', token, source.id, '--secret', next);
  expect((await send(old)).status).toBe(401);
  expect(await send(next)).toEqual({ status: 200, body: { id: first.body.id, repeat: true } });
});

test('practice workspaces and unsigned sources cannot be changed by secret rotation', async () => {
  const practice = await createStore(pool);
  await expect(run('source-secret', practice.token, practice.sources.stripe.id, '--secret', newSecret())).rejects.toThrow();
  const token = await workspace();
  await run('source', token, 'custom', 'Sender');
  const custom = (await pool.query("select id from sources where kind = 'custom' and workspace_id <> $1", [practice.workspaceId])).rows[0];
  await expect(run('source-secret', token, custom.id, '--secret', newSecret())).rejects.toThrow();
});

test('a new link replaces the old one at once, and changes nothing else', async () => {
  const old = await workspace();
  await run('source', old, 'custom', 'Sender');
  const other = await workspace();
  const rest = async () => (await pool.query(`select to_jsonb(w) - 'token' as row from workspaces w order by id`)).rows;
  const senders = async () => (await pool.query('select token from sources')).rows;
  const before = [await rest(), await senders()];

  const said = await run('new-link', old);
  const next = said.match(/\/w\/([0-9a-f]{40})\b/)![1]!;
  expect(next).not.toBe(old);
  expect(said.split(next)).toHaveLength(2);
  expect(said).not.toContain(old);
  expect(await findWorkspace(pool, old)).toBeUndefined();
  expect(await findWorkspace(pool, next)).toBeDefined();
  expect(await findWorkspace(pool, other)).toBeDefined();
  expect([await rest(), await senders()]).toEqual(before);

  await expect(run('new-link', old)).rejects.toThrow(/no such workspace/);
  await expect(run('new-link', (await createStore(pool)).token)).rejects.toThrow(/Practice stores/);
});

test('two new links at the same moment leave one that works, and only its owner is told so', async () => {
  const old = await workspace();
  const results = await Promise.allSettled([run('new-link', old), run('new-link', old)]);
  const told = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value.match(/\/w\/([0-9a-f]{40})/)![1]!] : []));
  expect(told).toHaveLength(1);
  expect(await findWorkspace(pool, told[0]!)).toBeDefined();
});

describe('remove-app', () => {
  /** A practice store turned into an operator's workspace. It has two apps and four senders. */
  async function realStore(): Promise<Store> {
    const store = await createStore(pool);
    await pool.query(`update apps set practice_mode = null, url = 'https://app.example.com'`);
    await pool.query('update workspaces set practice = false');
    return store;
  }
  const now = async (store: Store) => {
    await pool.query('insert into worker_status (seen_at) values (now()) on conflict (only_row) do update set seen_at = now()');
    return readNow(pool, (await findWorkspace(pool, store.token))!);
  };
  const remove = (store: Store, ...more: string[]) => run('remove-app', store.token, store.orders, ...more);

  /** Two it accepted, one it turned down, and three that wait behind a hold. */
  async function busy() {
    const store = await realStore();
    const accepted = await sendEvents(pool, store, 2);
    await drain(pool, store.orders, 200);
    await sendEvent(pool, store);
    await drain(pool, store.orders, 422);
    const waiting = await startHold(pool, store);
    await drain(pool, store.analytics, 200);
    return { store, accepted, waiting };
  }

  test('says what would happen, and does nothing without --yes', async () => {
    const { store } = await busy();
    const before = [(await pool.query('select * from apps order by id')).rows, await deliveriesOf(pool, store.orders)];
    const said = await remove(store);
    expect(said).toMatch(/Orders app/);
    expect(said).toMatch(/3 events .*wait/);
    expect(said).toMatch(/1 .*turned down/);
    expect(said).toContain('--yes');
    expect([(await pool.query('select * from apps order by id')).rows, await deliveriesOf(pool, store.orders)]).toEqual(before);
  });

  test('handles everything that waits, keeps the history, and the app is gone from every list', async () => {
    const { store, accepted, waiting } = await busy();
    expect(await remove(store, '--yes')).toMatch(/Orders app is removed.* 4 events/s);

    expect((await deliveriesOf(pool, store.orders)).map(({ state }) => state).sort()).toEqual(['accepted', 'accepted', 'dismissed', 'dismissed', 'dismissed', 'dismissed']);
    const view = await now(store);
    expect(view.apps.map(({ name }) => name)).toEqual(['Analytics app']);
    expect(view.alerts).toEqual([]);
    expect(view.unsent).toBe(0);
    expect(view.followUp.outstanding).toBe(0);
    expect(describeNow(view, (iso) => iso)).toMatchObject({ tone: 'calm', detail: '6 events in the last 24 hours. 4 were marked as handled, and the rest were accepted.' });
    expect(await run('list', store.token)).not.toContain(store.orders);

    const event = (await readEvent(pool, store.workspaceId, waiting[0]!))!;
    expect(event.deliveries[0]).toMatchObject({ app: 'Orders app', state: 'dismissed', removed: true, tries: 1 });
    expect(event.deliveries[1]).toMatchObject({ app: 'Analytics app', removed: false });
    expect((await readEvent(pool, store.workspaceId, accepted[0]!))!.deliveries[0]).toMatchObject({ state: 'accepted' });
    const { events } = await listEvents(pool, store.workspaceId, {});
    expect(events).toHaveLength(6);
    // The list says "Never accepted" and not "Handled by you": nobody did.
    expect(events.at(-1)!.deliveries.map(({ removed }) => removed)).toEqual([true, false]);
    const connect = await setup(new Request('http://backstop.test/'), { params: Promise.resolve({ ws: store.token }) });
    expect((await connect.json()).apps.map(({ name }: { name: string }) => name)).toEqual(['Analytics app']);
  });

  test('"Everything has arrived" is never said about what the app was never given', async () => {
    const store = await realStore();
    await sendEvents(pool, store, 3);
    await answer(pool, await claim(pool, store.analytics, 1), 503);
    await elapse(pool, 60);
    await drain(pool, store.analytics, 200);
    await remove(store, '--yes');
    const { text, tone } = describeNow(await now(store), (iso) => iso);
    expect(tone).toBe('back');
    expect(text).toMatch(/^\d events? reached Analytics app late\.$/);
  });

  test('one that was on hold, or had asked us to wait, leaves nothing for the worker to look at', async () => {
    const { store } = await busy();
    await pool.query(`update apps set resume_after = now() + interval '1 hour' where id = $1`, [store.orders]);
    expect((await appRow(pool, store.orders)).held_at).not.toBeNull();
    await remove(store, '--yes');
    expect(await appRow(pool, store.orders)).toMatchObject({ held_at: null, next_probe_at: null, resume_after: null });
    await elapse(pool, 3600);
    expect(await appsWithWork(pool)).toEqual([]);
  });

  test('it gets no new events, and the other app gets all of them', async () => {
    const { store } = await busy();
    await remove(store, '--yes');
    const event = await sendEvent(pool, store);
    expect(await deliveryOf(pool, event, store.orders)).toBeUndefined();
    expect(await deliveryOf(pool, event, store.analytics)).toMatchObject({ state: 'waiting' });
    expect(await appsWithWork(pool)).toEqual([store.analytics]);
  });

  test('nothing brings it back: no button, no command, no worker', async () => {
    const { store, accepted } = await busy();
    await remove(store, '--yes');
    const [settled] = (await deliveriesOf(pool, store.orders)).filter(({ state }) => state === 'dismissed');
    const old = await deliveryOf(pool, settled.event_id, store.orders);
    const taken = await deliveryOf(pool, accepted[0]!, store.orders);
    expect(await sendAgain(pool, store.workspaceId, old.id, old.version)).toBe(0);
    expect(await sendAgain(pool, store.workspaceId, taken.id, taken.version, true)).toBe(0);
    expect(await tryNow(pool, store.workspaceId, store.orders)).toBe(0);
    expect(await dismissAll(pool, store.workspaceId, store.orders, '2999-01-01T00:00:00Z')).toBe(0);
    expect(await backfill(pool, store.workspaceId, store.orders)).toBe(0);
    expect(await claim(pool, store.orders)).toEqual([]);
    await expect(remove(store, '--yes')).rejects.toThrow(/No such app/);
    await expect(run('backfill', store.token, store.orders)).rejects.toThrow(/No such app/);
    await expect(run('app-url', store.token, store.orders, 'https://new.example.com')).rejects.toThrow(/No such app/);
  });

  test('its alerts end without a message, and there is none about its hold', async () => {
    const { store } = await busy();
    await pool.query(`update workspaces set alert_url = 'http://127.0.0.1:1'`);
    await pool.query(`update alerts set open_sent_at = now() where kind <> 'held'`);
    await elapse(pool, 3600);
    await sweepAlerts(pool);
    expect((await alertsOf(pool, 'overdue')).length).toBe(1);
    await remove(store, '--yes');
    await sweepAlerts(pool);
    const before = await pool.query('select count(*) filter (where send_error is not null)::int as failed, count(*) filter (where closed_at is null)::int as open from alerts');
    expect(before.rows).toEqual([{ failed: 0, open: 0 }]);
    // Any message would fail here, and be written down.
    await sendMessages(pool, 'http://127.0.0.1:1');
    expect((await pool.query('select 1 from alerts where send_error is not null')).rows).toEqual([]);
  });

  test('while something is being sent to it nothing happens, unless that worker died', async () => {
    const store = await realStore();
    const event = await sendEvent(pool, store);
    const claimed = await claimOne(pool, store.orders);
    await expect(remove(store, '--yes')).rejects.toThrow(/right now.*again/s);
    expect((await appRow(pool, store.orders)).removed_at).toBeNull();
    await elapse(pool, 60);
    await remove(store, '--yes');
    expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'dismissed', lease_token: null });
    // Nobody will hear the end of that try, so it doesn't go on for ever.
    expect((await attemptsOf(pool, claimed.deliveryId))[0]).toMatchObject({ result: 'unknown', finished_at: expect.any(Date) });
    // Unless the answer comes after all. The app has the event then, whatever became of the app.
    await answer(pool, [claimed], 200);
    expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'accepted', last_status: 200 });
    expect((await attemptsOf(pool, claimed.deliveryId))[0]).toMatchObject({ result: 'accepted' });
    expect((await appRow(pool, store.orders)).removed_at).not.toBeNull();
  });

  test('an event that arrives at the same moment is not left waiting for it', async () => {
    const store = await realStore();
    await withTrigger(pool, 'deliveries', 'insert', 'perform pg_sleep(0.4)', async () => {
      const arriving = sendEvent(pool, store);
      await untilSleeping(pool);
      const [event] = await Promise.all([arriving, remove(store, '--yes')]);
      expect(await deliveryOf(pool, event, store.orders)).toMatchObject({ state: 'dismissed' });
    });
  });

  test("not another workspace's app, nor a practice store's", async () => {
    const [store, other] = [await realStore(), await workspace()];
    await expect(run('remove-app', other, store.orders, '--yes')).rejects.toThrow(/No such app/);
    await expect(run('remove-app', store.token, 'nonsense', '--yes')).rejects.toThrow(/No such app/);
    const practice = await createStore(pool);
    await expect(run('remove-app', practice.token, practice.orders, '--yes')).rejects.toThrow(/Practice stores/);
  });

  test('with no app left, only what went nowhere is said to have gone nowhere', async () => {
    const { store } = await busy();
    await remove(store, '--yes');
    await run('remove-app', store.token, store.analytics, '--yes');
    await sendEvent(pool, store);
    expect(describeNow(await now(store), (iso) => iso)).toMatchObject({ tone: 'empty', detail: '1 event saved here, but there was nowhere to send it.' });
    await run('app', store.token, 'New app', 'https://new.example.com');
    const { id } = (await pool.query(`select id from apps where name = 'New app'`)).rows[0];
    expect(await run('backfill', store.token, id)).toMatch(/Queued 1 /);
  });
});

test('backfill sends the oldest event first', async () => {
  const store = await createStore(pool);
  await pool.query('update workspaces set practice = false');
  await pool.query('delete from apps where id = $1', [store.analytics]);
  await pool.query('delete from deliveries');
  const events = await sendEvents(pool, store, 12);
  await pool.query('delete from deliveries');
  // Not the order they were saved in, so that luck can't pass this.
  const shuffled = [...events].sort();
  for (const [index, id] of shuffled.entries()) await pool.query(`update events set received_at = now() - make_interval(mins => $2) where id = $1`, [id, (index * 7) % 12]);
  const oldestFirst = (await pool.query('select id from events order by received_at')).rows.map(({ id }) => id);
  expect(await backfill(pool, store.workspaceId, store.orders)).toBe(12);
  expect((await drain(pool, store.orders, 200)).map(({ eventId }) => eventId)).toEqual(oldestFirst);
  // It was put in line just now, so nothing is overdue at once.
  await pool.query(`update events set received_at = received_at - interval '2 days'`);
  await pool.query('delete from deliveries');
  await backfill(pool, store.workspaceId, store.orders);
  await sweepAlerts(pool);
  expect(await alertsOf(pool, 'overdue')).toEqual([]);
});

test('operator rejects embedded credentials and local or literal destinations', async () => {
  const token = await workspace();
  for (const address of ['https://localhost', 'https://127.0.0.1', 'https://[::1]', 'https://user@orders.example.com', 'https://app.internal']) {
    await expect(run('app', token, 'Orders', address)).rejects.toThrow(/public HTTPS/);
  }
  expect((await pool.query('select id from apps')).rowCount).toBe(0);
});
