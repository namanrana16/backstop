import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { transaction } from '../db';
import { adapters } from '../sources';
import type { Description } from '../sources/types';
import type { SourceKind } from '../types';

export const MAX_BODY_BYTES = 4 * 1024 * 1024;
const PRACTICE_EVENTS = 5_000;
const PRACTICE_BYTES = 100 * 1024 * 1024;
/** All practice stores together. Leaves room in a 500 MB database to finish what was accepted. */
const ALL_PRACTICE_BYTES = 300 * 1024 * 1024;

export interface ReceiveRequest {
  token: string;
  raw: Buffer;
  headers: Headers;
  now?: Date;
}

export interface ReceiveAnswer {
  status: number;
  body: Record<string, unknown>;
}

interface Source {
  id: string;
  workspace_id: string;
  kind: SourceKind;
  secret: string | null;
  full: boolean;
  all_full: boolean;
}

/**
 * Section 12 of the spec. Answers 200 only after the event and its deliveries are committed.
 * Whatever goes wrong with the database, the sender hears 503 and can try again.
 */
export async function receive(pool: pg.Pool, request: ReceiveRequest): Promise<ReceiveAnswer> {
  try {
    const source = await findSource(pool, request.token);
    if (!source) return refuse(404, 'No source has this address.');

    if (request.raw.length > MAX_BODY_BYTES) {
      await countTooLarge(pool, source.id);
      return refuse(413, 'Events can be at most 4 MB.');
    }
    const adapter = adapters[source.kind];
    if (!adapter.verify(request, source.secret, request.now ?? new Date())) {
      await countBadSignature(pool, source.id);
      return refuse(401, "The signature doesn't match this source's secret.");
    }
    if (source.full) return refuse(429, 'This practice store is full. Press "Start over" to empty it.');
    if (source.all_full) return refuse(429, 'There is no room for more practice events right now. Try again later.');

    const description = describe(source.kind, request);
    const saved = await save(pool, source, request, description);
    return { status: 200, body: { id: saved.id, repeat: saved.repeat } };
  } catch (error) {
    console.error('Could not save an event:', (error as Error).message);
    return refuse(503, "We couldn't save this event. Please send it again.");
  }
}

const refuse = (status: number, error: string): ReceiveAnswer => ({ status, body: { error } });

async function findSource(pool: pg.Pool, token: string): Promise<Source | undefined> {
  const { rows } = await pool.query<Source>(
    `select s.id, s.workspace_id, s.kind, s.secret,
            w.practice and (w.used_events >= $2 or w.used_bytes >= $3) as full,
            w.practice and coalesce((select practice_bytes from worker_status), 0) >= $4 as all_full
     from sources s join workspaces w on w.id = s.workspace_id
     where s.token = $1`,
    [token, PRACTICE_EVENTS, PRACTICE_BYTES, ALL_PRACTICE_BYTES],
  );
  return rows[0];
}

async function countBadSignature(pool: pg.Pool, sourceId: string) {
  await pool.query(
    `update sources set bad_signatures = bad_signatures + 1, bad_signature_at = now() where id = $1`,
    [sourceId],
  );
}

async function countTooLarge(pool: pg.Pool, sourceId: string) {
  // The count covers the same 24 hours as the alert.
  await pool.query(
    `update sources set too_large_at = now(),
       too_large = case when too_large_at > now() - interval '24 hours' then too_large + 1 else 1 end
     where id = $1`,
    [sourceId],
  );
}

/** Not understanding an event must never stop it being saved. */
function describe(kind: SourceKind, { raw, headers }: ReceiveRequest): Description {
  let body: unknown;
  try {
    body = JSON.parse(raw.toString('utf8'));
  } catch {
    body = undefined;
  }
  try {
    return adapters[kind].describe(body, headers);
  } catch (error) {
    console.error(`Could not read a ${kind} event:`, (error as Error).message);
    return { id: null, type: 'unknown', customerName: null, customerEmail: null, orderRef: null };
  }
}

const KEPT_HEADERS = /^(content-type|user-agent|idempotency-key|stripe-|x-shopify-|x-github-|x-hub-|webhook-)/;

function keptHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers].filter(([name]) => KEPT_HEADERS.test(name)));
}

function save(pool: pg.Pool, source: Source, { raw, headers }: ReceiveRequest, event: Description) {
  return transaction(pool, async (db) => {
    // If this runs out, Postgres itself undoes the work, so a 503 always means "not saved".
    await db.query(`set local statement_timeout = '3s'`);
    const { rows } = await db.query<{ id: string; repeat: boolean }>(
      `with saved as (
         insert into events (workspace_id, source_id, dedupe_key, type, headers, body, size,
                             customer_name, customer_email, order_ref)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         on conflict (source_id, dedupe_key) do update set repeat_count = events.repeat_count + 1
         -- xmax is 0 only for a row this statement inserted.
         returning id, xmax <> 0 as repeat
       ), delivered as (
         insert into deliveries (event_id, app_id, delayed)
         select saved.id, apps.id, apps.held_at is not null
         from saved join apps on apps.workspace_id = $1
         where not saved.repeat
       ), source as (
         update sources set last_good_at = now(), bad_signatures = 0 where id = $2
       ), usage as (
         update workspaces set used_events = used_events + 1, used_bytes = used_bytes + $7
         where id = $1 and not (select repeat from saved)
       )
       select id, repeat from saved`,
      [
        source.workspace_id,
        source.id,
        // With no id from the sender, two equal bodies may still be two events. Never merge them.
        event.id ?? `none:${randomUUID()}`,
        event.type,
        JSON.stringify(keptHeaders(headers)),
        raw,
        raw.length,
        event.customerName,
        event.customerEmail,
        event.orderRef,
      ],
    );
    return rows[0]!;
  });
}
