import type pg from 'pg';
import { CUSTOMER_KEY } from '../followup';
import { holdSummary, type EndedHold } from '../sentence';
import { HOLD_IS_NEWS_SECONDS, HOLD_SETTLES_SECONDS, HOLD_WORTH_TELLING_SECONDS, MESSAGE_TRIED_FOR_SECONDS, REPEAT_AFTER_SECONDS } from './policy';
import { addressOf, post, type Recipient } from './post';

// Section 5.4 of the spec: a hold of 5 minutes or more is told once, when it is over.
// Holds are alerts of kind "held". `close_sent_at` says that one was told.

interface Summary extends EndedHold, Recipient {
  app_id: string;
  /** The last of the holds it tells about. It also carries the tries of the message. */
  latest: string;
  /** All of them. One that ends while the message is on its way isn't in it, and is told next time. */
  ids: string[];
}

/** One for each app that is back and whose events are settled. Books the next try in the same step, as for alerts. */
export async function takeSummaries(pool: pg.Pool): Promise<Summary[]> {
  const { rows } = await pool.query<Summary>(
    `with untold as (
       select * from alerts al where kind = 'held' and close_sent_at is null
         and closed_at > now() - make_interval(secs => $1) and closed_at - opened_at >= make_interval(secs => $2)
         -- Here and not below, so that waiting for the hour to pass costs no counting.
         and not exists (select from alerts told where told.app_id = al.app_id and told.kind = 'held'
           and told.close_sent_at > now() - make_interval(secs => $4))
     ), ended as (
       select app_id, count(*)::int as holds, sum(extract(epoch from closed_at - opened_at))::float as seconds,
              max(closed_at) as closed_at, (array_agg(id order by closed_at desc))[1] as latest, array_agg(id) as ids
       from untold group by app_id
     ), due as (
       select ended.*, a.name as about, w.token, w.practice, w.alert_url, waited.*, (
         select count(*)::int from deliveries d where d.app_id = a.id and d.state in ('waiting', 'sending') and d.accepted_at is null
           and d.created_at > ended.closed_at and d.last_failed_at > coalesce(a.last_accepted_at, ended.closed_at)) as failing
       from ended
       -- Also here so that it costs no counting while the next try is not due, or once it was given up.
       join alerts booked on booked.id = ended.latest and booked.next_send_at <= now()
         and (booked.first_failed_at is null or booked.first_failed_at > now() - make_interval(secs => $5))
       join apps a on a.id = ended.app_id join workspaces w on w.id = a.workspace_id
       cross join lateral (
         select count(*)::int as events, count(d.accepted_at)::int as accepted,
                count(*) filter (where d.accepted_at is null and d.state = 'needs_you')::int as rejected,
                count(*) filter (where d.accepted_at is null and d.state in ('waiting', 'sending'))::int as open,
                case when a.customers_notice then count(distinct ${CUSTOMER_KEY})::int else 0 end as customers
         from deliveries d join events e on e.id = d.event_id
         where d.app_id = a.id and d.state <> 'dismissed' and exists (
           -- In line before that hold ended, and not settled before it began. If she has sent it again since, it is in
           -- line from then on, so then its tries say whether it was settled.
           select from untold hold where hold.app_id = a.id
             and (d.queued_at < hold.closed_at or (d.generation > 0 and d.created_at < hold.closed_at and not exists (
               select from attempts t where t.delivery_id = d.id and t.result in ('accepted', 'turned_down') and t.finished_at < hold.opened_at)))
             and coalesce(d.accepted_at, case when d.state = 'needs_you' then d.last_failed_at end, 'infinity') >= hold.opened_at)
       ) waited
       where a.held_at is null and a.last_result <> 'refusing'
         and (w.practice or w.alert_url is not null)
         and waited.events > 0 and (waited.open = 0 or ended.closed_at <= now() - make_interval(secs => $3))
     )
     update alerts al set next_send_at = now() + interval '1 minute' from due
     where al.id = due.latest and al.next_send_at <= now()
     returning due.*`,
    [HOLD_IS_NEWS_SECONDS, HOLD_WORTH_TELLING_SECONDS, HOLD_SETTLES_SECONDS, REPEAT_AFTER_SECONDS, MESSAGE_TRIED_FOR_SECONDS],
  );
  return rows;
}

export async function sendSummary(pool: pg.Pool, publicUrl: string, summary: Summary): Promise<void> {
  const problem = await post(addressOf(summary, publicUrl), `${holdSummary(summary)} ${publicUrl}/w/${summary.token}`);
  if (problem) {
    await pool.query(`update alerts set send_error = $2, first_failed_at = coalesce(first_failed_at, now()) where id = $1`, [summary.latest, problem]);
    return;
  }
  await pool.query(
    `update alerts set close_sent_at = now(), send_error = null, first_failed_at = null
     where id = any($1::uuid[])`, [summary.ids]);
}
