import type pg from 'pg';
import { followUp } from './followup';
import type { AlertView, AppView, NowView } from './view';

export interface Workspace {
  id: string;
  token: string;
  name: string;
  practice: boolean;
}

export async function findWorkspace(pool: pg.Pool, token: string): Promise<Workspace | undefined> {
  const { rows } = await pool.query<Workspace>(`select id, token, name, practice from workspaces where token = $1`, [token]);
  return rows[0];
}

/** Everything on the Now screen. */
export async function readNow(pool: pg.Pool, workspace: Workspace): Promise<NowView> {
  // Written at most once a minute: this runs every 2 seconds for every open page.
  await pool.query(`update workspaces set last_seen_at = now() where id = $1 and last_seen_at < now() - interval '1 minute'`, [workspace.id]);
  const [totals, apps, alerts, people, inbox] = await Promise.all([
    pool.query(
      `select now() as at, (select seen_at from worker_status) as worker,
              count(*)::int as events, count(*) filter (where received_at > now() - interval '24 hours')::int as today
       from events where workspace_id = $1`,
      [workspace.id],
    ),
    readApps(pool, workspace.id),
    readAlerts(pool, workspace),
    followUp(pool, workspace.id),
    pool.query(`select id, text, received_at from inbox_messages where workspace_id = $1 order by received_at desc limit 20`, [workspace.id]),
  ]);
  const { at, worker, events, today } = totals.rows[0];
  return {
    at: at.toISOString(),
    name: workspace.name,
    practice: workspace.practice,
    workerSeenAt: worker?.toISOString() ?? null,
    apps,
    alerts,
    followUp: people,
    events,
    eventsToday: today,
    inbox: inbox.rows.map((row) => ({ id: row.id, text: row.text, receivedAt: row.received_at.toISOString() })),
  };
}

async function readApps(pool: pg.Pool, workspaceId: string): Promise<AppView[]> {
  const { rows } = await pool.query(
    `select a.id, a.name, a.colour, a.customers_notice, a.held_at, a.last_status,
            case when a.practice_mode is null then null when a.practice_until > now() then a.practice_mode else 'working' end as mode,
            open.count as open, open.sending, open.oldest, settled.needs_you, settled.late,
            case when a.held_at is not null then a.next_probe_at else greatest(open.next_try, a.resume_after) end as next_try,
            hold.opened_at as hold_from, hold.closed_at as hold_to
     from apps a
     cross join lateral (
       select count(*)::int as count, count(*) filter (where state = 'sending')::int as sending,
              min(queued_at) as oldest, min(next_try_at) filter (where state = 'waiting') as next_try
       from deliveries where app_id = a.id and state in ('waiting', 'sending')) open
     cross join lateral (
       select (select count(*) from deliveries where app_id = a.id and state = 'needs_you')::int as needs_you,
              (select count(*) from deliveries where app_id = a.id and state = 'accepted' and delayed
                 and accepted_at > now() - interval '24 hours')::int as late) settled
     left join lateral (
       select opened_at, closed_at from alerts where app_id = a.id and kind = 'held' and closed_at > now() - interval '24 hours'
       order by closed_at desc limit 1) hold on true
     where a.workspace_id = $1 order by a.created_at, a.id`,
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
    oldestOpen: row.oldest?.toISOString() ?? null,
    nextTry: row.next_try?.toISOString() ?? null,
    lastHold: row.hold_from ? { from: row.hold_from.toISOString(), to: row.hold_to.toISOString() } : null,
    acceptedLate: row.late,
  }));
}

async function readAlerts(pool: pg.Pool, workspace: Workspace): Promise<AlertView[]> {
  const { rows } = await pool.query(
    `select al.id, al.kind, al.app_id, al.last_status, al.opened_at, al.open_sent_at, al.send_error, w.alert_url,
            coalesce(a.name, s.name) as about,
            case al.kind when 'signatures' then s.bad_signatures when 'too_large' then s.too_large
              when 'turned_down' then (select count(*) from deliveries d where d.app_id = al.app_id and d.state = 'needs_you')
              else (select count(*) from deliveries d where d.app_id = al.app_id and d.state in ('waiting', 'sending')) end::int as count
     from alerts al join workspaces w on w.id = al.workspace_id left join apps a on a.id = al.app_id left join sources s on s.id = al.source_id
     where al.workspace_id = $1 and al.closed_at is null and al.kind <> 'held' order by al.opened_at`,
    [workspace.id],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    appId: row.app_id,
    about: row.about,
    status: row.last_status,
    count: row.count,
    openedAt: row.opened_at.toISOString(),
    message: messageState(row, workspace.practice),
  }));
}

function messageState(row: { open_sent_at: Date | null; send_error: string | null; alert_url: string | null }, practice: boolean): AlertView['message'] {
  if (row.open_sent_at) return 'sent';
  if (!practice && !row.alert_url) return 'no_address';
  return row.send_error ? 'failing' : 'sending';
}
