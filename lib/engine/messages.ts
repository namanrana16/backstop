import type pg from 'pg';
import { alertMessage } from '../sentence';
import type { AlertKind } from '../types';
import { MESSAGE_TRIED_FOR_SECONDS, OVERDUE_SECONDS, REPEAT_AFTER_SECONDS, REPEAT_WHEN_TIMES, TURNED_DOWN_SETTLES_SECONDS } from './policy';
import { addressOf, post, signed, type Recipient } from './post';
import { sendSummary, takeSummaries } from './summaries';

// Sends the messages about alerts. Kept apart from the lanes, so a broken message address
// never holds up a delivery.

interface Pending extends Recipient {
  id: string;
  closing: boolean;
  kind: AlertKind;
  last_status: number | null;
  about: string;
  count: number;
  /** Events the app turned down and that still need her, whatever the alert is about. */
  rejected: number;
  /** What the app answered last. An alert about a refusal can outlive the refusing. */
  latest?: number | null;
  /** For a signatures alert: whether a good request has come since the last bad one. */
  proven: boolean | null;
}

const seconds = (n: number) => `make_interval(secs => ${n})`;

// Used by both the sender and what Now shows. All queries alias alerts as al.

/** We tried the first message for an hour and gave up. */
export const exhausted = `al.first_failed_at <= now() - ${seconds(MESSAGE_TRIED_FOR_SECONDS)}`;
/** Another alert of the same kind about the same app or sender. */
const sameAs = (other: string) => `${other}.kind = al.kind and ${other}.id <> al.id
    and ${other}.app_id is not distinct from al.app_id and ${other}.source_id is not distinct from al.source_id`;

/**
 * She heard of the last one within the hour, and no all-clear since. After an all-clear a relapse is news.
 * So it is after she dealt with what was turned down: only she can close that alert, and its all-clear may still wait.
 */
export const coolingDown = `al.open_sent_at is null and exists (
  select 1 from alerts earlier where ${sameAs('earlier')}
    and earlier.open_sent_at > now() - ${seconds(REPEAT_AFTER_SECONDS)} and earlier.close_sent_at is null
    and not (al.kind = 'turned_down' and earlier.closed_at is not null))`;

// Read a status only when every remaining rejection has the same cause.
export const rejectionSummary = `left join lateral (
  select count(*)::int as total,
         case when min(last_status) = max(last_status) then min(last_status) end as status
  from deliveries where app_id = al.app_id and state = 'needs_you' and accepted_at is null
) rejected on al.kind in ('turned_down', 'overdue')`;

/** How many events or requests an alert is about now. Needs `rejectionSummary`. */
export const alertCount = `(case al.kind
  when 'turned_down' then rejected.total
  when 'signatures' then (select bad_signatures from sources where id = al.source_id)
  when 'too_large' then (select too_large from sources where id = al.source_id)
  when 'overdue' then (select count(*) from deliveries d where d.app_id = al.app_id and d.state in ('waiting', 'sending')
    and d.queued_at < now() - ${seconds(OVERDUE_SECONDS)})
  else (select count(*) from deliveries d where d.app_id = al.app_id and d.state in ('waiting', 'sending'))
end)::int`;

// An open alert has something to say: for the first time, again after a failure, or because it got much worse.
const opening = `(al.open_sent_at is null and al.first_failed_at is null
    and (al.kind <> 'turned_down' or al.opened_at <= now() - ${seconds(TURNED_DOWN_SETTLES_SECONDS)}))
  or al.first_failed_at > now() - ${seconds(MESSAGE_TRIED_FOR_SECONDS)}
  or (${alertCount} >= ${REPEAT_WHEN_TIMES} * coalesce(al.told_count, 1)
    and greatest(al.open_sent_at, al.first_failed_at + ${seconds(MESSAGE_TRIED_FOR_SECONDS)}) <= now() - ${seconds(REPEAT_AFTER_SECONDS)})`;

// An all-clear waits
// - while the same thing is wrong again,
// - until an hour after the last one, so an app that goes back and forth can't fill her phone,
// - for ever if a later alert was mentioned, because that one has its own,
// - and until the app's latest answer proves it well: it may refuse again without a new alert.
const allClearWaits = `al.closed_at is not null and (exists (
  select 1 from alerts other where ${sameAs('other')}
    and (other.closed_at is null
      or other.close_sent_at > now() - ${seconds(REPEAT_AFTER_SECONDS)}
      or (other.opened_at > al.opened_at and other.open_sent_at is not null)))
  or (al.kind = 'refusing' and not exists (
    select 1 from apps where id = al.app_id and last_result in ('accepted', 'turned_down'))))`;

// A closed one says so once, if she heard that it opened. Its hour of tries is its own.
const closing = `al.open_sent_at is not null and al.close_sent_at is null
  and (al.first_failed_at is null or al.first_failed_at < al.closed_at or not (${exhausted}))`;

/** When the count falls, the next message comes sooner: what must double is the lowest point. */
async function lowerCounts(pool: pg.Pool) {
  await pool.query(
    `update alerts set told_count = greatest(1, fallen.count)
     from (select al.id, ${alertCount} as count from alerts al ${rejectionSummary}
           where al.closed_at is null and al.told_count > 1) fallen
     where alerts.id = fallen.id and fallen.count < alerts.told_count`,
  );
}

/** An hour of tries means an hour of trying. Time spent waiting doesn't count. */
async function restartWaiting(pool: pg.Pool) {
  await pool.query(
    `update alerts al set first_failed_at = null where al.first_failed_at is not null and al.close_sent_at is null and ${allClearWaits}`);
}

/**
 * Takes the messages that are due and books their next try in the same step, so two workers
 * can't both send one and a crash only means trying again a minute later.
 */
async function takeDue(pool: pg.Pool): Promise<Pending[]> {
  const { rows } = await pool.query<Pending>(
    `with due as (
       select al.id from alerts al join workspaces w on w.id = al.workspace_id ${rejectionSummary}
       where al.kind <> 'held' and al.next_send_at <= now() and (w.practice or w.alert_url is not null)
         and case when al.closed_at is null then ${opening} else ${closing} end
         and not (${coolingDown}) and not (${allClearWaits})
         and (al.kind <> 'turned_down' or case when al.closed_at is not null then not exists (
           select from deliveries where app_id = al.app_id and unresolved_rejection and accepted_at is null)
           else rejected.total > 0 end)
       limit 20
     )
     , booked as (
     update alerts al set next_send_at = now() + interval '1 minute'
     from due, workspaces w
     where al.id = due.id and w.id = al.workspace_id and al.next_send_at <= now()
     returning al.*, w.token, w.name as workspace, w.practice, w.alert_url)
     select al.id, al.closed_at is not null as closing, al.kind,
       case when al.kind = 'turned_down' then rejected.status else al.last_status end as last_status,
       al.token, al.workspace, al.workspace_id, al.practice, al.alert_url,
       coalesce((select name from apps where id = al.app_id), (select name from sources where id = al.source_id)) as about,
       (select kind from sources where id = al.source_id) as sender,
       ${alertCount} as count, coalesce(rejected.total, 0) as rejected, (select last_status from apps where id = al.app_id) as latest,
       (select last_good_at > bad_signature_at from sources where id = al.source_id) as proven
     from booked al ${rejectionSummary}`,
  );
  return rows;
}

/**
 * Every message that is due, each to be sent by itself: an address that hangs must hold up nobody else's.
 * Taken ones aren't due again for a minute, so asking again while they are being sent gives only new ones.
 */
export async function dueMessages(pool: pg.Pool, publicUrl: string): Promise<(() => Promise<void>)[]> {
  await lowerCounts(pool);
  await restartWaiting(pool);
  const alerts = await takeDue(pool);
  // The alerts are taken by now. They must go out even if this fails.
  const summaries = await takeSummaries(pool).catch((error: Error) => {
    console.error('No message about ended holds:', error.message);
    return [];
  });
  return [
    ...alerts.map((message) => () => sendOne(pool, publicUrl, message)),
    ...summaries.map((summary) => () => sendSummary(pool, publicUrl, summary)),
  ];
}

async function sendOne(pool: pg.Pool, publicUrl: string, message: Pending): Promise<void> {
  const problem = await post(addressOf(message, publicUrl), signed(message, alertMessage(message), publicUrl));
  const sent = message.closing ? 'close_sent_at' : 'open_sent_at';
  if (!problem) {
    await pool.query(
      `update alerts set ${sent} = now(), told_count = greatest(1, $2::int), next_send_at = now(), send_error = null, first_failed_at = null where id = $1`,
      [message.id, message.count]);
    return;
  }
  // The hour starts at the first failure of this message, not at one left over from an earlier message.
  await pool.query(
    `update alerts al set send_error = $3, told_count = greatest(1, $2::int),
       first_failed_at = case when ${exhausted} or al.first_failed_at < al.closed_at then now() else coalesce(al.first_failed_at, now()) end
     where id = $1`,
    [message.id, message.count, problem],
  );
}
