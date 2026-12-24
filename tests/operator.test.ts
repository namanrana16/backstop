import { expect, test } from 'vitest';
import { receive } from '@/lib/engine/receive';
import { findWorkspace } from '@/lib/now';
import { newSecret, newToken } from '@/lib/workspaces';
import { operator } from '@/scripts/operator';
import { json, stripeHeaders } from './engine-helpers';
import { createStore, useDatabase } from './helpers';

const pool = useDatabase();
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
