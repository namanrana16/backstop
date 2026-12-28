import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { adapters } from '../sources';
import type { Description, Incoming } from '../sources/types';
import type { NoRoom, SourceKind } from '../types';
import { ALL_PRACTICE_BYTES, PRACTICE_BYTES, PRACTICE_EVENTS } from './policy';

export const MAX_BODY_BYTES = 4 * 1024 * 1024;

export interface ReceiveRequest {
  token: string;
  /** Null when it was too large to read: see `readBody`. */
  raw: Buffer | null;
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
}

/**
 * The body as it came, or null once it is over the limit. What it says about its size saves reading it at all,
 * but that may be missing or wrong. So never more than the limit is kept in memory.
 */
export async function readBody({ body, headers }: Request, limit = MAX_BODY_BYTES): Promise<Buffer | null> {
  if (!body) return Buffer.alloc(0);
  if (Number(headers.get('content-length')) > limit) {
    await body.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    size += chunk.length;
    if (size > limit) return null; // Leaving the loop cancels the rest.
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

/** What the database says when there is no room. */
const FULL: Record<string, { why: NoRoom; text: string }> = {
  BS001: { why: 'store', text: 'This practice store is full. Press "Start over" to empty it.' },
  BS002: { why: 'everyone', text: 'There is no room for more practice events right now. Try again later.' },
  BS003: { why: 'visitor', text: 'The practice stores opened from your connection are full together. Press "Start over" in one of them.' },
};

/**
 * Section 12 of the spec. Answers 200 only after the event and its deliveries are committed.
 * Whatever goes wrong with the database, the sender hears 503 and can try again.
 */
export async function receive(pool: pg.Pool, request: ReceiveRequest): Promise<ReceiveAnswer> {
  try {
    const source = await findSource(pool, request.token);
    if (!source) return refuse(404, 'No source has this address.');

    if (compressed(request.headers)) {
      await pool.query('update sources set compressed_at = now() where id = $1', [source.id]);
      return refuse(415, 'Send the body uncompressed. Your app gets exactly these bytes, and could not read them.');
    }
    const { raw, headers } = request;
    if (!raw || raw.length > MAX_BODY_BYTES) {
      await countTooLarge(pool, source.id);
      return refuse(413, 'Events can be at most 4 MB.');
    }
    const adapter = adapters[source.kind];
    if (!adapter.verify({ raw, headers }, source.secret, request.now ?? new Date())) {
      await countBadSignature(pool, source.id);
      return refuse(401, "The signature doesn't match this source's secret.");
    }
    const description = describe(source.kind, { raw, headers });
    const saved = await save(pool, source, { raw, headers }, description);
    return { status: 200, body: { id: saved.id, repeat: saved.repeat } };
  } catch (error) {
    if ((error as { code?: string }).code === 'BS004') {
      return refuse(409, 'This Idempotency-Key was used for a different body. Use a new key for a new event.');
    }
    const full = FULL[(error as { code?: string }).code ?? ''];
    if (full) {
      await noteTurnedAway(pool, request.token, full.why);
      return refuse(429, full.text);
    }
    console.error('Could not save an event:', (error as Error).message);
    return refuse(503, "We couldn't save this event. Please send it again.");
  }
}

/** Stripe, Shopify and GitHub never compress. A script might. */
const compressed = (headers: Headers) => !['', 'identity'].includes((headers.get('content-encoding') ?? '').trim().toLowerCase());

const refuse = (status: number, error: string): ReceiveAnswer => ({ status, body: { error } });

async function findSource(pool: pg.Pool, token: string): Promise<Source | undefined> {
  // Postgres would refuse it, and a 503 would have the sender try for days.
  if (token.includes('\0')) return undefined;
  const { rows } = await pool.query<Source>(
    `select id, workspace_id, kind, secret from sources where token = $1`,
    [token],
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
function describe(kind: SourceKind, { raw, headers }: Incoming): Description {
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

/** So that Now can say it. Not worth failing for, and not worth a write for each request of a flood. */
async function noteTurnedAway(pool: pg.Pool, token: string, why: NoRoom) {
  await pool.query(
    `update workspaces w set refused_at = now(), refused_why = $2 from sources s
     where s.token = $1 and w.id = s.workspace_id
       -- "Start over" may have emptied it since. An empty store has room for any event.
       and ($2 <> 'store' or w.used_events > 0) and (w.refused_at is null or w.refused_at < now() - interval '1 minute')`,
    [token, why],
  ).catch((error: Error) => console.error('Could not note that an event was turned away:', error.message));
}

const KEPT_HEADERS = /^(content-type|user-agent|idempotency-key|stripe-|x-shopify-|x-github-|x-hub-|webhook-)/;

function keptHeaders(headers: Headers): Record<string, string> {
  return Object.fromEntries([...headers].filter(([name]) => KEPT_HEADERS.test(name)));
}

/** One call, so that no lock waits for the network. All of it is saved, or none: migrations/013_intake_safety.sql. */
async function save(pool: pg.Pool, source: Source, { raw, headers }: Incoming, event: Description) {
  const { rows } = await pool.query<{ id: string; repeat: boolean }>(
    `select id, repeat from save_event($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      source.workspace_id,
      source.id,
      // With no id from the sender, two equal bodies may still be two events. Never merge them.
      event.id ?? `none:${randomUUID()}`,
      event.type,
      JSON.stringify(keptHeaders(headers)),
      raw,
      event.customerName,
      event.customerEmail,
      event.orderRef,
      PRACTICE_EVENTS,
      PRACTICE_BYTES,
      ALL_PRACTICE_BYTES,
    ],
  );
  return rows[0]!;
}
