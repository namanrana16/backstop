import type pg from 'pg';
import type { AttemptView, EventRow, EventView } from './view';

export const PAGE_SIZE = 50;
const ATTEMPTS_SHOWN = 100;

export interface EventFilter {
  app?: string;
  state?: 'open' | 'needs_you' | 'accepted' | 'extra_failed' | 'dismissed';
  search?: string;
  /** The last event of the previous page. */
  before?: string;
}

const DELIVERIES = `
  select json_agg(json_build_object('appId', a.id, 'app', a.name, 'colour', a.colour, 'state', d.state,
           'status', d.last_status, 'delayed', d.delayed, 'acceptedAt', d.accepted_at) order by a.created_at, a.id)
  from deliveries d join apps a on a.id = d.app_id where d.event_id = e.id`;

export async function listEvents(pool: pg.Pool, workspaceId: string, filter: EventFilter): Promise<{ events: EventRow[]; more: boolean }> {
  const search = filter.search?.trim() ?? '';
  const { rows } = await pool.query(
    `select e.id, e.type, s.kind as source, e.received_at, e.customer_name, e.customer_email, e.order_ref, (${DELIVERIES}) as deliveries
     from events e join sources s on s.id = e.source_id
     where e.workspace_id = $1
       and ($2 = '' or e.customer_name ilike $3 or e.customer_email ilike $3 or e.order_ref ilike $3 or e.id::text ilike $3 or e.dedupe_key ilike $3)
       and (($4::uuid is null and $5::text is null) or exists (
         select 1 from deliveries d where d.event_id = e.id and ($4 is null or d.app_id = $4)
         and ($5 is null
           or ($5 = 'open' and d.state in ('waiting', 'sending'))
           or ($5 = 'needs_you' and d.accepted_at is null and d.state = 'needs_you')
           or ($5 = 'accepted' and d.accepted_at is not null)
           or ($5 = 'dismissed' and d.state = 'dismissed')
           or ($5 = 'extra_failed' and d.accepted_at is not null and d.state = 'needs_you'))))
       and ($6::uuid is null or (e.received_at, e.id) < (select received_at, id from events where id = $6 and workspace_id = $1))
     order by e.received_at desc, e.id desc limit $7`,
    [
      workspaceId, search, `%${search.replace(/[\\%_]/g, '\\$&')}%`,
      filter.app ?? null, filter.state ?? null, filter.before ?? null, PAGE_SIZE + 1,
    ],
  );
  return { events: rows.slice(0, PAGE_SIZE).map(toRow), more: rows.length > PAGE_SIZE };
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

export async function readEvent(pool: pg.Pool, workspaceId: string, eventId: string): Promise<EventView | undefined> {
  const { rows } = await pool.query(
    `select e.id, e.type, e.received_at, e.customer_name, e.customer_email, e.order_ref, e.size, e.repeat_count, e.headers,
            s.kind as source, now() as at
     from events e join sources s on s.id = e.source_id where e.id = $1 and e.workspace_id = $2`,
    [eventId, workspaceId],
  );
  const event = rows[0];
  if (!event) return undefined;
  const { rows: deliveries } = await pool.query(
    `select d.id, d.state, d.accepted_at, d.dismissed_at, d.last_tried_at::text as last_tried_at, a.id as app_id, a.name as app, a.colour, a.held_at,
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
    headers: event.headers,
    deliveries: deliveries.map((delivery: Raw) => ({
      id: delivery.id,
      appId: delivery.app_id,
      app: delivery.app,
      colour: delivery.colour,
      state: delivery.state,
      nextTry: delivery.next_try?.toISOString() ?? null,
      acceptedAt: delivery.accepted_at?.toISOString() ?? null,
      dismissedAt: delivery.dismissed_at?.toISOString() ?? null,
      lastTriedAt: delivery.last_tried_at,
      held: delivery.held_at !== null,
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
