import type { Db } from './db';
import { RECORD_DAYS } from './engine/policy';
import type { FollowUp, Person } from './view';

// Section 6 of the spec: customers Riya may need to write to.

const LATE_SECONDS = 60;

/** Accepted in the last week, but not straight away. The sentence and the list must agree on this. */
export const ACCEPTED_LATE = `d.accepted_at > now() - interval '${RECORD_DAYS} days'
  and (d.delayed or d.accepted_at - d.created_at > make_interval(secs => ${LATE_SECONDS}))`;

/**
 * One row per late delivery to an app whose customers would notice.
 * Outstanding ones stay whatever their age. Settled ones drop off after a week.
 *
 * `key` is what makes two events the same person: their email, or without one, the sender and its order
 * number. A name alone is not enough, so such an event is a line of its own.
 */
const LATE = `
  select lower(e.customer_email) as email, e.customer_name as name,
         case when e.customer_email is not null then lower(e.customer_email)
              when e.order_ref is not null then 'order ' || e.source_id || ' ' || e.order_ref
              when e.customer_name is not null then 'event ' || e.id end as key,
         e.order_ref, e.received_at,
         case when d.accepted_at is not null then 'accepted' else d.state end as state,
         d.last_status, d.accepted_at, a.name as app
  from deliveries d join apps a on a.id = d.app_id join events e on e.id = d.event_id
  where a.workspace_id = $1 and a.customers_notice and (
    (d.accepted_at is null and d.state <> 'dismissed' and (d.state = 'needs_you' or d.delayed or d.queued_at < now() - make_interval(secs => ${LATE_SECONDS})))
    or (${ACCEPTED_LATE}))`;

interface Row {
  outstanding: number;
  late: number;
  unnamed: number;
  people: (Omit<Person, 'orders' | 'acceptedAt'> & { orders: string[] | null; accepted_at: string | null })[];
}

export async function followUp(db: Db, workspaceId: string, limit: number | null = 100): Promise<FollowUp> {
  const { rows } = await db.query<Row>(
    `with late as (${LATE}),
     people as (
       select key, max(email) as email,
              (array_agg(name order by received_at desc) filter (where name is not null))[1] as name,
              array_agg(distinct order_ref) filter (where order_ref is not null) as orders,
              case when bool_or(state = 'needs_you') then 'needs_you'
                   when bool_or(state <> 'accepted') then 'trying' else 'accepted' end as state,
              count(*)::int as events, max(accepted_at) as accepted_at, max(received_at) as latest,
              -- The status and app of the event in the worst state.
              (array_agg(last_status order by state = 'needs_you' desc, state <> 'accepted' desc, received_at desc))[1] as status,
              (array_agg(app order by state = 'needs_you' desc, state <> 'accepted' desc, received_at desc))[1] as app
       from late where key is not null group by key
     )
     select coalesce((select json_agg(p) from (
              select * from people order by state <> 'accepted' desc, state = 'needs_you' desc, latest desc, key limit $2) p), '[]') as people,
            (select count(*) from people where state <> 'accepted')::int as outstanding,
            (select count(*) from people where state = 'accepted')::int as late,
            (select count(*) from late where key is null)::int as unnamed`,
    [workspaceId, limit],
  );
  const { people, outstanding, late, unnamed } = rows[0]!;
  return {
    outstanding,
    late,
    unnamed,
    people: people.map((row): Person => ({
      key: row.key,
      email: row.email,
      name: row.name,
      orders: row.orders ?? [],
      state: row.state,
      status: row.status,
      acceptedAt: row.accepted_at,
      app: row.app,
      events: row.events,
    })),
  };
}

/** Always with the date, because the text is read somewhere else and later. */
function when(iso: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' };
  try {
    if (timeZone) return new Date(iso).toLocaleString('en-GB', { ...options, timeZone });
  } catch {
    // Not a time zone we know.
  }
  return `${new Date(iso).toLocaleString('en-GB', { ...options, timeZone: 'UTC' })} UTC`;
}

function stateWords(person: Person, timeZone?: string): string {
  if (person.state === 'needs_you') return person.status ? `turned down, ${person.status}` : 'turned down';
  if (person.state === 'trying') return 'still trying';
  return person.acceptedAt ? `accepted late, ${when(person.acceptedAt, timeZone)}` : 'accepted late';
}

/** Plain text for an email or a spreadsheet: one person a line, columns split by tabs. */
export function asText(people: Person[], timeZone?: string): string {
  return people
    .map((person) => [person.name ?? '', person.email ?? '', person.orders.join(', '), stateWords(person, timeZone)].map(safeCell).join('\t'))
    .join('\n');
}

/** Names come from outside. A spreadsheet runs what starts like a formula, and an opening quote swallows lines. */
const safeCell = (text: string) => (/^[=+\-@"]/.test(text) ? `'${text}` : text).replace(/[\t\r\n]+/g, ' ');
