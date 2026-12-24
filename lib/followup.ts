import type { Db } from './db';
import type { FollowUp, Person } from './view';

// Section 6 of the spec: customers Riya may need to write to.

export const LATE_SECONDS = 60;

/**
 * One row per late delivery to an app whose customers would notice.
 * Outstanding ones stay whatever their age. Settled ones drop off after a day.
 */
const LATE = `
  select lower(e.customer_email) as email, e.customer_name as name, e.order_ref, e.received_at,
         case when d.accepted_at is not null then 'accepted' else d.state end as state,
         d.last_status, d.accepted_at, a.name as app
  from deliveries d join apps a on a.id = d.app_id join events e on e.id = d.event_id
  where a.workspace_id = $1 and a.customers_notice and (
    (d.accepted_at is null and d.state <> 'dismissed' and (d.state = 'needs_you' or d.delayed or d.queued_at < now() - make_interval(secs => $2)))
    or (d.accepted_at > now() - interval '24 hours'
        and (d.delayed or d.accepted_at - d.created_at > make_interval(secs => $2))))`;

interface Row {
  outstanding: number;
  late: number;
  unnamed: number;
  people: (Omit<Person, 'orders' | 'acceptedAt'> & { orders: string[] | null; accepted_at: string | null })[];
}

export async function followUp(db: Db, workspaceId: string, limit = 100): Promise<FollowUp> {
  const { rows } = await db.query<Row>(
    `with late as (${LATE}),
     people as (
       select email,
              (array_agg(name order by received_at desc) filter (where name is not null))[1] as name,
              array_agg(distinct order_ref) filter (where order_ref is not null) as orders,
              case when bool_or(state = 'needs_you') then 'needs_you'
                   when bool_or(state <> 'accepted') then 'trying' else 'accepted' end as state,
              count(*)::int as events, max(accepted_at) as accepted_at, max(received_at) as latest,
              -- The status and app of the event in the worst state.
              (array_agg(last_status order by state = 'needs_you' desc, state <> 'accepted' desc, received_at desc))[1] as status,
              (array_agg(app order by state = 'needs_you' desc, state <> 'accepted' desc, received_at desc))[1] as app
       from late where email is not null group by email
     )
     select coalesce((select json_agg(p) from (
              select * from people order by state <> 'accepted' desc, state = 'needs_you' desc, latest desc, email limit $3) p), '[]') as people,
            (select count(*) from people where state <> 'accepted')::int as outstanding,
            (select count(*) from people where state = 'accepted')::int as late,
            (select count(*) from late where email is null)::int as unnamed`,
    [workspaceId, LATE_SECONDS, limit],
  );
  const { people, outstanding, late, unnamed } = rows[0]!;
  return {
    outstanding,
    late,
    unnamed,
    people: people.map((row): Person => ({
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

const STATE_WORDS: Record<Person['state'], string> = { needs_you: 'turned down', trying: 'still trying', accepted: 'accepted late' };

const stateWords = (person: Person) =>
  person.state === 'needs_you' && person.status ? `turned down, ${person.status}` : STATE_WORDS[person.state];

/** Plain text for an email or a spreadsheet: one person a line, columns split by tabs. */
export function asText(people: Person[]): string {
  return people
    .filter((person) => person.state !== 'accepted')
    .map((person) => [person.name ?? '', person.email, person.orders.join(', '), stateWords(person)].map(safeCell).join('\t'))
    .join('\n');
}

/** Names come from outside, and spreadsheets run anything that starts like a formula. */
const safeCell = (text: string) => (/^[=+\-@]/.test(text) ? `'${text}` : text).replace(/[\t\r\n]+/g, ' ');
