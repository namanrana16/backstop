import type pg from 'pg';
import { transaction, type Db } from './db';
import { NEWEST_FAILURE } from './events';
import { ACCEPTED_LATE, followUp, inTroubleAfter, waitedThrough } from './followup';
import { RECORD_DAYS, TURNED_AWAY_SHOWN_MINUTES } from './engine/policy';
import { alertCount, coolingDown, exhausted, rejectionSummary } from './engine/messages';
import type { AlertView, AppView, NowView } from './view';

export interface Workspace {
  id: string;
  token: string;
  name: string;
  practice: boolean;
}

export async function findWorkspace(pool: pg.Pool, token: string): Promise<Workspace | undefined> {
  if (token.includes('\0')) return undefined;
  const { rows } = await pool.query<Workspace>(`select id, token, name, practice from workspaces where token = $1`, [token]);
  return rows[0];
}

/** GitHub lets nobody resend anything older, so after that a gap is nothing to act on. */
const GITHUB_RESEND_DAYS = 3;

/** Everything on the Now screen. */
export async function readNow(pool: pg.Pool, workspace: Workspace): Promise<NowView> {
  // Written at most once a minute: this runs every 2 seconds for every open page.
  await pool.query(`update workspaces set last_seen_at = now() where id = $1 and last_seen_at < now() - interval '1 minute'`, [workspace.id]);
  return transaction(pool, (db) => nowSnapshot(db, workspace), 'snapshot');
}

/** All counts, action versions and customer rows refer to one point in time. */
async function nowSnapshot(db: Db, workspace: Workspace): Promise<NowView> {
  const totals = await db.query(
    `select now() as at, (select seen_at from worker_status) as worker,
            count(*)::int as events, count(*) filter (where received_at > now() - interval '24 hours')::int as today,
            count(*) filter (where received_at > now() - interval '24 hours'
              and exists (select 1 from deliveries d where d.event_id = events.id and d.state = 'dismissed'))::int as dismissed_today,
            count(*) filter (where not exists (select 1 from deliveries d where d.event_id = events.id))::int as unsent,
            (select coalesce(json_agg(json_build_object('source', s.name, 'kind', s.kind,
               'signatureAt', case when bad_signature_at > now() - interval '24 hours' then bad_signature_at end,
               'compressedAt', case when compressed_at > now() - interval '24 hours' then compressed_at end,
               'stillCompressed', coalesce(compressed_at > now() - interval '24 hours' and (last_good_at is null or last_good_at < compressed_at), false))), '[]')
             from sources s where s.workspace_id = $1 and greatest(bad_signature_at, compressed_at) > now() - interval '24 hours') as refused,
            exists (select 1 from sources where workspace_id = $1 and kind = 'github') as github,
            exists (select 1 from deliveries d join apps a on a.id = d.app_id where a.workspace_id = $1 and d.state = 'dismissed') as dismissed,
            (select json_build_object('at', refused_at, 'why', refused_why) from workspaces
             where id = $1 and refused_at > now() - interval '${TURNED_AWAY_SHOWN_MINUTES} minutes') as turned_away
     from events where workspace_id = $1`,
    [workspace.id],
  );
  const apps = await readApps(db, workspace.id);
  const alerts = await readAlerts(db, workspace);
  const people = await followUp(db, workspace.id);
  const inbox = await db.query(`select id, text, received_at from inbox_messages where workspace_id = $1 order by received_at desc limit 20`, [workspace.id]);
  const gaps = await db.query(
    `select greatest(from_at, w.created_at) as from_at, to_at from gaps join workspaces w on w.id = $1
     where to_at > w.created_at and to_at > now() - interval '${GITHUB_RESEND_DAYS} days' order by to_at desc limit 3`, [workspace.id]);
  const { at, worker, events, today, dismissed_today: dismissedToday, unsent, github, dismissed, turned_away: turnedAway } = totals.rows[0];
  return {
    at: at.toISOString(),
    name: workspace.name,
    practice: workspace.practice,
    workerSeenAt: worker?.toISOString() ?? null,
    apps,
    alerts,
    followUp: people,
    events,
    refused: totals.rows[0].refused,
    eventsToday: today,
    dismissedToday,
    dismissed,
    turnedAway: turnedAway && { ...turnedAway, at: new Date(turnedAway.at).toISOString() },
    unsent,
    gaps: gaps.rows.map((row) => ({ from: row.from_at.toISOString(), to: row.to_at.toISOString() })),
    // A practice store's GitHub is made up.
    resendGitHub: github && !workspace.practice,
    inbox: inbox.rows.map((row) => ({ id: row.id, text: row.text, receivedAt: row.received_at.toISOString() })),
  };
}

async function readApps(pool: Db, workspaceId: string): Promise<AppView[]> {
  const { rows } = await pool.query(
    `select a.id, a.name, a.colour, a.customers_notice, a.held_at, a.last_status, a.rejection_version,
            coalesce(a.resume_after > now(), false) as rate_limited,
            case when a.practice_mode is null then null when a.practice_until > now() then a.practice_mode else 'working' end as mode,
            open.count as open, open.sending, open.oldest, settled.needs_you, settled.rejected_as_of, settled.extra_failed, settled.dismissed, settled.late,
            greatest(case when a.held_at is not null then a.next_probe_at else open.next_try end, a.resume_after) as next_try,
            hold.opened_at as hold_from, hold.closed_at as hold_to, waited.count as waited, waited.later
     from apps a
     cross join lateral (
       select count(*)::int as count, count(*) filter (where state = 'sending')::int as sending,
              min(queued_at) as oldest, min(next_try_at) filter (where state = 'waiting') as next_try
       from deliveries where app_id = a.id and state in ('waiting', 'sending')) open
     cross join lateral (
       select (select count(*) from deliveries where app_id = a.id and state = 'needs_you' and accepted_at is null)::int as needs_you,
              (select ${NEWEST_FAILURE} from deliveries d where d.app_id = a.id and d.state = 'needs_you' and d.accepted_at is null) as rejected_as_of,
              (select count(*) from deliveries where app_id = a.id and state = 'needs_you' and accepted_at is not null)::int as extra_failed,
              (select count(*) from deliveries where app_id = a.id and state = 'dismissed')::int as dismissed,
              (select count(*) from deliveries d where d.app_id = a.id and ${ACCEPTED_LATE})::int as late) settled
     left join lateral (
       select opened_at, closed_at from alerts where app_id = a.id and kind = 'held' and closed_at > now() - interval '${RECORD_DAYS} days'
       order by closed_at desc limit 1) hold on true
     left join lateral (
       select count(*) filter (where held_up)::int as count,
              count(*) filter (where not held_up and troubled)::int as later
       from (select ${waitedThrough('hold')} as held_up, ${inTroubleAfter('hold')} as troubled
             from deliveries d where d.app_id = a.id and ${ACCEPTED_LATE}) late
     ) waited on hold.opened_at is not null
     where a.workspace_id = $1 and a.removed_at is null order by a.created_at, a.id`,
    [workspaceId],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    colour: row.colour,
    customersNotice: row.customers_notice,
    practiceMode: row.mode,
    heldSince: row.held_at?.toISOString() ?? null,
    lastStatus: row.last_status,
    open: row.open,
    sending: row.sending,
    needsYou: row.needs_you,
    extraFailed: row.extra_failed,
    dismissed: row.dismissed,
    rejectionVersion: row.rejection_version,
    rejectedAsOf: row.rejected_as_of,
    rateLimited: row.rate_limited,
    oldestOpen: row.oldest?.toISOString() ?? null,
    nextTry: row.next_try?.toISOString() ?? null,
    lastHold: row.hold_from ? { from: row.hold_from.toISOString(), to: row.hold_to.toISOString(), waited: row.waited, later: row.later } : null,
    acceptedLate: row.late,
  }));
}

async function readAlerts(pool: Db, workspace: Workspace): Promise<AlertView[]> {
  const { rows } = await pool.query(
    `select al.id, al.kind, al.app_id, al.opened_at, al.open_sent_at, al.send_error, w.alert_url,
            (${coolingDown}) as cooldown, coalesce(${exhausted}, false) as stopped,
            case when al.kind = 'turned_down' then rejected.status else al.last_status end as last_status,
            coalesce(a.name, s.name) as about, s.kind as sender,
            ${alertCount} as count,
            case when al.kind = 'turned_down' and rejected.status is not null then (
              select t.response_start from deliveries d join attempts t on t.delivery_id = d.id
              where d.app_id = al.app_id and d.state = 'needs_you' and d.accepted_at is null
                and t.number = (select max(number) from attempts where delivery_id = d.id)
                and t.result = 'turned_down' and t.status = rejected.status order by t.finished_at desc limit 1) end as said
     from alerts al join workspaces w on w.id = al.workspace_id left join apps a on a.id = al.app_id left join sources s on s.id = al.source_id
     ${rejectionSummary}
     where al.workspace_id = $1 and al.closed_at is null and al.kind <> 'held'
       and (al.kind <> 'turned_down' or rejected.total > 0) order by al.opened_at`,
    [workspace.id],
  );
  // A good request sets a sender's count back at once, and the worker closes the alert a moment later.
  return rows.filter(({ sender, count }) => !sender || count > 0).map((row) => ({
    id: row.id,
    kind: row.kind,
    appId: row.app_id,
    about: row.about,
    sender: row.sender,
    status: row.last_status,
    count: row.count,
    openedAt: row.opened_at.toISOString(),
    said: row.said ? spokenWords(row.said) : null,
    message: messageState(row, workspace.practice),
  }));
}

const SAID_LENGTH = 200;

/** The app's own explanation, taken out of its JSON if it sent some. */
function spokenWords(response: Buffer): string | null {
  const text = response.toString('utf8').replaceAll('\0', '').trim();
  let words: unknown = text;
  try {
    const body = JSON.parse(text);
    words = body?.message ?? body?.error?.message ?? body?.error ?? body?.detail ?? text;
  } catch {
    // Not JSON, or cut off. The text itself will do.
  }
  const said = typeof words === 'string' ? words : text;
  // A web page is not an explanation.
  if (!said || said.startsWith('<')) return null;
  return said.length > SAID_LENGTH ? `${said.slice(0, SAID_LENGTH)}…` : said;
}

function messageState(row: { open_sent_at: Date | null; send_error: string | null; alert_url: string | null; cooldown: boolean; stopped: boolean }, practice: boolean): AlertView['message'] {
  if (row.open_sent_at) return 'sent';
  if (!practice && !row.alert_url) return 'no_address';
  if (row.stopped) return 'stopped';
  if (row.cooldown) return 'cooldown';
  return row.send_error ? 'failing' : 'sending';
}
