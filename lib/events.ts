import type pg from 'pg';
import { transaction, type Db } from './db';
import { ACCEPTED_LATE, TOOK_LONG } from './followup';
import type { AttemptView, EventRow, EventView, TurnedDown } from './view';

/** Compare exactly what the user saw. A requeue changes generation before a new attempt starts. */
export const DELIVERY_VERSION = "concat(generation, ':', state, ':', extract(epoch from last_tried_at))";

export const PAGE_SIZE = 50;
const ATTEMPTS_SHOWN = 100;

/** Which events. */
export interface EventMatch {
  search?: string;
  /** Exact moments. `to` includes the whole minute it names. */
  from?: string;
  to?: string;
}

export interface EventFilter extends EventMatch {
  app?: string;
  state?: 'open' | 'needs_you' | 'accepted' | 'late' | 'extra_failed' | 'dismissed';
  /** The last event of the previous page. */
  before?: string;
}

const DELIVERIES = `
  select json_agg(json_build_object('appId', a.id, 'app', a.name, 'colour', a.colour, 'state', d.state,
           'status', d.last_status, 'late', d.accepted_at is not null and ${TOOK_LONG}, 'acceptedAt', d.accepted_at, 'removed', a.removed_at is not null) order by a.created_at, a.id)
  from deliveries d join apps a on a.id = d.app_id where d.event_id = e.id`;

/**
 * The condition on `events e` for an EventMatch, whose four values start at parameter number `first`.
 * The list, the count and "Send these again" all use it, so that what is sent is what she sees.
 */
export function matching(first: number): string {
  const [search, pattern, from, to] = [0, 1, 2, 3].map((offset) => `$${first + offset}`);
  return `(${search}::text = '' or e.customer_name ilike ${pattern} or e.customer_email ilike ${pattern} or e.order_ref ilike ${pattern}
           or e.id::text ilike ${pattern} or e.dedupe_key ilike ${pattern})
       and (${from}::timestamptz is null or e.received_at >= ${from})
       and (${to}::timestamptz is null or e.received_at < date_trunc('minute', ${to}::timestamptz) + interval '1 minute')`;
}

export function matchValues({ search = '', from, to }: EventMatch): (string | null)[] {
  const text = search.trim();
  return [text, `%${text.replace(/[\\%_]/g, '\\$&')}%`, from ?? null, to ?? null];
}

export async function listEvents(pool: Db, workspaceId: string, filter: EventFilter): Promise<{ events: EventRow[]; more: boolean }> {
  const { rows } = await pool.query(
    `select e.id, e.type, s.kind as source, e.received_at, e.customer_name, e.customer_email, e.order_ref, (${DELIVERIES}) as deliveries
     from events e join sources s on s.id = e.source_id
     where e.workspace_id = $1
       and (($2::uuid is null and $3::text is null) or exists (
         select 1 from deliveries d where d.event_id = e.id and ($2 is null or d.app_id = $2)
         and ($3 is null
           or ($3 = 'open' and d.state in ('waiting', 'sending'))
           or ($3 = 'needs_you' and d.accepted_at is null and d.state = 'needs_you')
           or ($3 = 'accepted' and d.accepted_at is not null)
           or ($3 = 'late' and ${ACCEPTED_LATE})
           or ($3 = 'dismissed' and d.state = 'dismissed')
           or ($3 = 'extra_failed' and d.accepted_at is not null and d.state = 'needs_you'))))
       and ($4::uuid is null or (e.received_at, e.id) < (select received_at, id from events where id = $4 and workspace_id = $1))
       and ${matching(6)}
     order by e.received_at desc, e.id desc limit $5`,
    [workspaceId, filter.app ?? null, filter.state ?? null, filter.before ?? null, PAGE_SIZE + 1, ...matchValues(filter)],
  );
  return { events: rows.slice(0, PAGE_SIZE).map(toRow), more: rows.length > PAGE_SIZE };
}

/**
 * Deliveries that app $1 turned down and nobody has dealt with, in workspace $2. $3 to $6 are an EventMatch.
 * Not accepted, handled, waiting or being sent: only 'needs_you', and never one the app has accepted before.
 */
export const TURNED_DOWN = `
  from deliveries d join events e on e.id = d.event_id and e.workspace_id = $2
  where d.app_id = $1 and d.state = 'needs_you' and d.accepted_at is null and ${matching(3)}`;

/** As text, because JavaScript would drop the microseconds, and with them the newest one. */
export const NEWEST_FAILURE = `to_char(max(d.last_failed_at) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** How many, on all pages, and when the newest was turned down. "Send these again" gives `asOf` back, so it sends no later ones. */
export async function countTurnedDown(pool: Db, workspaceId: string, appId: string, match: EventMatch): Promise<TurnedDown> {
  const { rows } = await pool.query<TurnedDown>(
    `select count(*)::int as count, ${NEWEST_FAILURE} as "asOf" ${TURNED_DOWN}`,
    [appId, workspaceId, ...matchValues(match)]);
  return rows[0]!;
}

type Raw = Record<string, any>;

const toRow = (row: Raw): EventRow => ({
  id: row.id,
  type: row.type,
  source: row.source,
  receivedAt: row.received_at.toISOString(),
  customerName: row.customer_name,
  customerEmail: row.customer_email,
  orderRef: row.order_ref,
  deliveries: (row.deliveries ?? []).map((d: EventRow['deliveries'][number]) => ({
    ...d, acceptedAt: d.acceptedAt ? new Date(d.acceptedAt).toISOString() : null,
  })),
});

/**
 * Shopify and GitHub sign only the body. With the body and its signature, anyone who sees this page could post
 * the event again under a new id, and we would take it for a new one.
 */
const withoutSignatures = (headers: Record<string, string>) => Object.fromEntries(Object.entries(headers).map(([name, value]) =>
  [name, /signature|hmac/.test(name) ? 'Hidden. Whoever has it can send this event again.' : value]));

export async function readEvent(pool: pg.Pool, workspaceId: string, eventId: string): Promise<EventView | undefined> {
  // A try can finish between reads. Its answer and the action version must describe the same state.
  return transaction(pool, (db) => eventSnapshot(db, workspaceId, eventId), 'snapshot');
}

async function eventSnapshot(pool: Db, workspaceId: string, eventId: string): Promise<EventView | undefined> {
  const { rows } = await pool.query(
    `select e.id, e.type, e.received_at, e.customer_name, e.customer_email, e.order_ref, e.size, e.repeat_count, e.headers,
            s.kind as source, now() as at
     from events e join sources s on s.id = e.source_id where e.id = $1 and e.workspace_id = $2`,
    [eventId, workspaceId],
  );
  const event = rows[0];
  if (!event) return undefined;
  const { rows: deliveries } = await pool.query(
    `select d.id, d.state, d.accepted_at, d.dismissed_at, ${DELIVERY_VERSION} as version, a.id as app_id, a.name as app, a.colour, a.held_at, a.removed_at,
            case when d.state <> 'waiting' then null when a.held_at is not null then greatest(a.next_probe_at, a.resume_after)
                 else greatest(d.next_try_at, a.resume_after) end as next_try
     from deliveries d join apps a on a.id = d.app_id where d.event_id = $1 order by a.created_at, a.id`,
    [eventId],
  );
  const { rows: attempts } = await pool.query(
    `select t.* from deliveries d
     cross join lateral (select *, count(*) over ()::int as tries from attempts where delivery_id = d.id order by number desc limit $2) t
     where d.event_id = $1 order by t.number`,
    [eventId, ATTEMPTS_SHOWN],
  );

  return {
    ...toRow(event),
    at: event.at.toISOString(),
    size: event.size,
    repeats: event.repeat_count,
    headers: withoutSignatures(event.headers),
    deliveries: deliveries.map((delivery: Raw) => ({
      id: delivery.id,
      appId: delivery.app_id,
      app: delivery.app,
      colour: delivery.colour,
      state: delivery.state,
      nextTry: delivery.next_try?.toISOString() ?? null,
      acceptedAt: delivery.accepted_at?.toISOString() ?? null,
      dismissedAt: delivery.dismissed_at?.toISOString() ?? null,
      version: delivery.version,
      held: delivery.held_at !== null,
      removed: delivery.removed_at !== null,
      tries: attempts.find((attempt: Raw) => attempt.delivery_id === delivery.id)?.tries ?? 0,
      attempts: attempts.filter((attempt: Raw) => attempt.delivery_id === delivery.id).map(toAttempt),
    })),
  };
}

/** Attempt numbers only grow, so a new try cannot shift a page of older ones. */
export async function readEarlierAttempts(
  pool: pg.Pool, workspaceId: string, eventId: string, deliveryId: string, before: number,
): Promise<AttemptView[]> {
  const { rows } = await pool.query(
    `select t.* from attempts t
     join deliveries d on d.id = t.delivery_id
     join events e on e.id = d.event_id
     where e.workspace_id = $1 and e.id = $2 and d.id = $3 and t.number < $4
     order by t.number desc limit $5`,
    [workspaceId, eventId, deliveryId, before, ATTEMPTS_SHOWN],
  );
  return rows.reverse().map(toAttempt);
}

const toAttempt = (attempt: Raw): AttemptView => ({
  number: attempt.number,
  kind: attempt.kind,
  startedAt: attempt.started_at.toISOString(),
  finishedAt: attempt.finished_at?.toISOString() ?? null,
  durationMs: attempt.duration_ms,
  status: attempt.status,
  result: attempt.result,
  error: attempt.error,
  response: attempt.response_start?.toString('utf8').replaceAll('\0', '') ?? '',
});

/** The bytes exactly as the sender sent them. Up to 4 MB, so never part of what a page keeps asking for. */
export async function readBody(pool: pg.Pool, workspaceId: string, eventId: string): Promise<Buffer | undefined> {
  const { rows } = await pool.query<{ body: Buffer }>(`select body from events where id = $1 and workspace_id = $2`, [eventId, workspaceId]);
  return rows[0]?.body;
}
