import { DELIVERY_VERSION } from '@/lib/events';
import { createHmac, randomUUID } from 'node:crypto';
import type { Socket } from 'node:net';
import type pg from 'pg';
import { claim, finish } from '@/lib/engine/lane';
import { dueMessages } from '@/lib/engine/messages';
import { receive } from '@/lib/engine/receive';
import type { Store } from './helpers';

export type Claim = Awaited<ReturnType<typeof claim>>[number];

/* Senders */

// SPEC: the HMAC key is the stored source secret exactly as it is, "whsec_" included (as Stripe does).
const hmac = (secret: string, data: Buffer, encoding: 'hex' | 'base64') =>
  createHmac('sha256', secret).update(data).digest(encoding);

export const json = (value: unknown) => Buffer.from(JSON.stringify(value));

export const unix = (date = new Date()) => Math.floor(date.getTime() / 1000);

export const stripeSignature = (secret: string, raw: Buffer, t: number) =>
  hmac(secret, Buffer.concat([Buffer.from(`${t}.`), raw]), 'hex');

export const stripeHeaders = (secret: string, raw: Buffer, t = unix()) =>
  new Headers({ 'content-type': 'application/json', 'stripe-signature': `t=${t},v1=${stripeSignature(secret, raw, t)}` });

export const shopifyHeaders = (secret: string, raw: Buffer, extra: Record<string, string> = {}) =>
  new Headers({ 'content-type': 'application/json', 'x-shopify-hmac-sha256': hmac(secret, raw, 'base64'), ...extra });

export const githubHeaders = (secret: string, raw: Buffer, extra: Record<string, string> = {}) =>
  new Headers({ 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmac(secret, raw, 'hex')}`, ...extra });

/** One new Custom event, which every app in the store gets. Returns its id. */
export async function sendEvent(pool: pg.Pool, store: Store, raw = json({ type: 'order.paid' })): Promise<string> {
  const reply = await receive(pool, {
    token: store.sources.custom.token,
    raw,
    headers: new Headers({ 'content-type': 'application/json', 'idempotency-key': randomUUID() }),
  });
  if (reply.status !== 200) throw new Error(`receive answered ${reply.status}`);
  return reply.body.id as string;
}

/** Events one after another, so that the oldest is the first in the list. */
export async function sendEvents(pool: pg.Pool, store: Store, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < count; i++) ids.push(await sendEvent(pool, store));
  return ids;
}

/* The app's side */

export const reply = (status: number | null, extra: Partial<Parameters<typeof finish>[2]> = {}) => ({
  status,
  error: status === null ? 'connect ECONNREFUSED' : null,
  retryAfter: null,
  durationMs: 12,
  responseStart: null,
  ...extra,
});

export async function answer(pool: pg.Pool, claimed: Claim[], status: number | null, retryAfter: string | null = null) {
  for (const one of claimed) await finish(pool, one, reply(status, { retryAfter }));
}

/** Claims and answers until nothing more is due. Returns everything that was sent. */
export async function drain(pool: pg.Pool, appId: string, status: number | null): Promise<Claim[]> {
  const sent: Claim[] = [];
  for (let round = 0; round < 200; round++) {
    const claimed = await claim(pool, appId);
    if (!claimed.length) return sent;
    sent.push(...claimed);
    await answer(pool, claimed, status);
  }
  throw new Error('the lane never ran out of due deliveries');
}

export async function claimOne(pool: pg.Pool, appId: string): Promise<Claim> {
  const claimed = await claim(pool, appId);
  if (claimed.length !== 1) throw new Error(`expected to claim 1 delivery, claimed ${claimed.length}`);
  return claimed[0]!;
}

/** Three events fail once each, which holds the lane. */
export async function startHold(pool: pg.Pool, store: Store, appId = store.orders, status = 503): Promise<string[]> {
  const events = await sendEvents(pool, store, 3);
  await answer(pool, await claim(pool, appId), status);
  if (!(await appRow(pool, appId)).held_at) throw new Error('three failures from three events did not hold the lane');
  return events;
}

/** Sends every message that is due, and waits for all of them. */
export async function sendMessages(pool: pg.Pool, site: string): Promise<void> {
  await Promise.all((await dueMessages(pool, site)).map((send) => send()));
}

/* Reading the database */

export const appRow = async (pool: pg.Pool, id: string) =>
  (await pool.query('select * from apps where id = $1', [id])).rows[0];

export const deliveryOf = async (pool: pg.Pool, eventId: string, appId: string) =>
  (await pool.query(`select *, ${DELIVERY_VERSION} as version from deliveries where event_id = $1 and app_id = $2`,
    [eventId, appId])).rows[0];

export const deliveriesOf = async (pool: pg.Pool, appId: string) =>
  (await pool.query(`select *, ${DELIVERY_VERSION} as version from deliveries where app_id = $1 order by created_at`, [appId])).rows;

export const attemptsOf = async (pool: pg.Pool, deliveryId: string) =>
  (await pool.query('select * from attempts where delivery_id = $1 order by number', [deliveryId])).rows;

export const alertsOf = async (pool: pg.Pool, kind: string) =>
  (await pool.query('select * from alerts where kind = $1 order by opened_at', [kind])).rows;

export const count = async (pool: pg.Pool, table: string): Promise<number> =>
  (await pool.query(`select count(*)::int as n from ${table}`)).rows[0].n;

/** How far in the future a stored time is, by the database clock. */
export async function secondsAhead(pool: pg.Pool, table: 'apps' | 'deliveries', column: string, id: string): Promise<number> {
  const { rows } = await pool.query(
    `select extract(epoch from (${column} - clock_timestamp()))::float8 as s from ${table} where id = $1`, [id]);
  return rows[0].s;
}

/* Making the database misbehave */

/** Runs `work` while every such write to `table` first runs `body` (PL/pgSQL). */
export async function withTrigger<T>(
  pool: pg.Pool,
  table: string,
  operation: 'insert' | 'update',
  body: string,
  work: () => Promise<T>,
  atCommit = false,
): Promise<T> {
  await pool.query(`create or replace function test_fault() returns trigger language plpgsql as
    $$ begin ${body}; return new; end $$`);
  await pool.query(atCommit
    ? `create constraint trigger test_fault after ${operation} on ${table}
       deferrable initially deferred for each row execute function test_fault()`
    : `create trigger test_fault before ${operation} on ${table} for each row execute function test_fault()`);
  try {
    return await work();
  } finally {
    await pool.query(`drop trigger test_fault on ${table}`);
    await pool.query('drop function test_fault()');
  }
}

/**
 * Returns a function that cuts the connections `pool` has open, as a dead network does: they look open,
 * but nothing gets through either way, not even a goodbye. Connections opened later work.
 */
export function cuttable(pool: pg.Pool): () => void {
  const clients: pg.PoolClient[] = [];
  pool.on('connect', (client) => clients.push(client));
  return () => {
    for (const client of clients) {
      const { stream } = (client as unknown as { connection: { stream: Socket } }).connection;
      stream.pause();
      Object.assign(stream, { write: () => true, end: () => stream, destroy: () => stream });
    }
  };
}

/** Resolves once some connection is inside pg_sleep, so its transaction is open and holds its locks. */
export async function untilSleeping(pool: pg.Pool): Promise<void> {
  for (let i = 0; i < 200; i++) {
    const { rows } = await pool.query(
      `select 1 from pg_stat_activity where wait_event = 'PgSleep' and datname = current_database()`);
    if (rows.length) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('nothing went to sleep');
}
