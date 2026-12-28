import type { Db } from './db';
import { OVERDUE_SECONDS, RECORD_DAYS } from './engine/policy';
import type { FollowUp, Person } from './view';
import { OTHER_ORDER } from './words';

// Section 6 of the spec: customers Riya may need to write to.

const LATE_SECONDS = 60;

/** Not straight away. Only for what was accepted. */
export const TOOK_LONG = `(d.delayed or d.accepted_at - d.created_at > make_interval(secs => ${LATE_SECONDS}))`;
/** Accepted in the last week, but not straight away. The sentence, both lists and the counts must agree on this. */
export const ACCEPTED_LATE = `d.accepted_at > now() - interval '${RECORD_DAYS} days' and ${TOOK_LONG}`;

/**
 * Whether a delivery `d` was held up by `hold`: in line before that hold ended, and not settled before it began.
 * If she has sent it again since, it is in line from then on, so then its tries say whether it was settled.
 * The message about ended holds and the sentence on Now, which names only the latest, both go by this.
 */
export const waitedThrough = (hold: string) => `(
  (d.queued_at < ${hold}.closed_at or (d.generation > 0 and d.created_at < ${hold}.closed_at and not exists (
    select from attempts t where t.delivery_id = d.id and t.result in ('accepted', 'turned_down') and t.finished_at < ${hold}.opened_at)))
  and coalesce(d.accepted_at, case when d.state = 'needs_you' then d.last_failed_at end, 'infinity') >= ${hold}.opened_at)`;

/**
 * Whether what happened to an accepted delivery `d` after `hold` would have raised an alert: a no, two refusals, or half an hour.
 * One failed try is not enough. Asked of each delivery and not of the alerts, because an alert may be older than the hold.
 */
export const inTroubleAfter = (hold: string) => `(d.accepted_at > ${hold}.closed_at and (
  d.accepted_at - greatest(d.created_at, ${hold}.closed_at) > make_interval(secs => ${OVERDUE_SECONDS})
  or exists (select from attempts t where t.delivery_id = d.id and t.finished_at > ${hold}.closed_at
    having count(*) filter (where t.result = 'turned_down') > 0 or count(*) filter (where t.result = 'refusing') > 1)))`;

/**
 * What makes two events the same person: their email, or without one, the sender and its order number.
 * A name alone is not enough, so such an event is a line of its own. Null with no customer in it.
 */
export const CUSTOMER_KEY = `case when e.customer_email is not null then lower(e.customer_email)
              when e.order_ref is not null then 'order ' || e.source_id || ' ' || e.order_ref
              when e.customer_name is not null then 'event ' || e.id end`;

/**
 * One row per late delivery to an app whose customers would notice.
 * Outstanding ones stay whatever their age. Settled ones drop off after a week.
 */
const LATE = `
  select e.id as event_id, lower(e.customer_email) as email, e.customer_name as name,
         ${CUSTOMER_KEY} as key,
         e.order_ref, e.received_at,
         case when d.accepted_at is not null then 'accepted' else d.state end as state,
         d.last_status, d.accepted_at, a.name as app,
         d.last_status is not null or d.last_failed_at is not null as tried
  from deliveries d join apps a on a.id = d.app_id join events e on e.id = d.event_id
  where a.workspace_id = $1 and a.customers_notice and (
    (d.accepted_at is null and d.state <> 'dismissed' and (d.state = 'needs_you' or d.delayed or d.queued_at < now() - make_interval(secs => ${LATE_SECONDS})))
    or (${ACCEPTED_LATE}))`;

interface Row {
  outstanding: number;
  late: number;
  unnamed: number;
  people: (Omit<Person, 'orders' | 'others' | 'acceptedAt'> & { orders: Person['others'] | null; accepted_at: string | null })[];
}

export async function followUp(db: Db, workspaceId: string, limit: number | null = 100): Promise<FollowUp> {
  const { rows } = await db.query<Row>(
    `with late as (${LATE}),
     people as (
       select key, max(email) as email,
              (array_agg(name order by received_at desc) filter (where name is not null))[1] as name,
              json_agg(json_build_object('order', order_ref, 'state', case when state in ('needs_you', 'accepted') then state else 'trying' end)
                order by order_ref) filter (where order_ref is not null) as orders,
              case when bool_or(state = 'needs_you') then 'needs_you'
                   when bool_or(state <> 'accepted') then 'trying' else 'accepted' end as state,
              coalesce(bool_or(tried) filter (where state <> 'accepted'), false) as tried,
              count(distinct event_id)::int as events, max(accepted_at) as accepted_at, max(received_at) as latest,
              -- The status and app of the event in the worst state.
              (array_agg(last_status order by state = 'needs_you' desc, state <> 'accepted' desc, received_at desc))[1] as status,
              (array_agg(app order by state = 'needs_you' desc, state <> 'accepted' desc, received_at desc))[1] as app
       from late where key is not null group by key
     )
     select coalesce((select json_agg(p) from (
              select * from people order by state <> 'accepted' desc, state = 'needs_you' desc, latest desc, key limit $2) p), '[]') as people,
            (select count(*) from people where state <> 'accepted')::int as outstanding,
            (select count(*) from people where state = 'accepted')::int as late,
            (select count(distinct event_id) from late where key is null)::int as unnamed`,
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
      ...sortOrders(row.orders ?? [], row.state),
      state: row.state,
      tried: row.tried,
      status: row.status,
      acceptedAt: row.accepted_at,
      app: row.app,
      events: row.events,
    })),
  };
}

const WORST_FIRST: Person['state'][] = ['needs_you', 'trying', 'accepted'];

/** An order counts once, in its worst state. Those in the person's own state go first, so a good one never looks bad. */
function sortOrders(all: Person['others'], state: Person['state']): Pick<Person, 'orders' | 'others'> {
  const seen = new Map<string, Person['state']>();
  for (const { order, state: its } of all) {
    const before = seen.get(order);
    if (!before || WORST_FIRST.indexOf(its) < WORST_FIRST.indexOf(before)) seen.set(order, its);
  }
  const orders = [...seen].map(([order, its]) => ({ order, state: its }));
  return { orders: orders.filter((one) => one.state === state).map((one) => one.order), others: orders.filter((one) => one.state !== state) };
}

/** Always with the date and the time zone, because the text is read somewhere else and later. */
function when(iso: string, timeZone?: string): string {
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZoneName: 'short' };
  try {
    if (timeZone) return new Date(iso).toLocaleString('en-GB', { ...options, timeZone });
  } catch {
    // Not a time zone we know.
  }
  return new Date(iso).toLocaleString('en-GB', { ...options, timeZone: 'UTC' });
}

function stateWords(person: Person, timeZone?: string): string {
  const others = person.others.map(({ order, state }) => `; ${order} ${OTHER_ORDER[state]}`).join('');
  if (person.state === 'needs_you') return `${person.status ? `turned down, ${person.status}` : 'turned down'}${others}`;
  if (person.state === 'trying') return `${person.tried ? 'still trying' : 'waiting'}${others}`;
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
