import type pg from 'pg';
import { alertMessage } from '../sentence';
import type { AlertKind } from '../types';

// Sends the messages about alerts. Kept apart from the lanes, so a broken message address
// never holds up a delivery.

interface Pending {
  id: string;
  closing: boolean;
  kind: AlertKind;
  last_status: number | null;
  about: string;
  count: number;
  token: string;
  practice: boolean;
  alert_url: string | null;
}

/**
 * Takes the messages that are due and books their next try in the same step, so two workers
 * can't both send one and a crash only means trying again a minute later.
 */
async function takeDue(pool: pg.Pool): Promise<Pending[]> {
  const { rows } = await pool.query<Pending>(
    `with due as (
       select al.id from alerts al join workspaces w on w.id = al.workspace_id
       where al.kind <> 'held' and al.next_send_at <= now() and (w.practice or w.alert_url is not null)
         and case when al.closed_at is null then al.open_sent_at is null
                  else al.open_sent_at is not null and al.close_sent_at is null end
         -- Stop after an hour of failing.
         and (al.send_error is null or coalesce(al.closed_at, al.opened_at) > now() - interval '1 hour')
         -- At most one opening message an hour about the same thing.
         and (al.open_sent_at is not null or not exists (
           select 1 from alerts earlier where earlier.kind = al.kind and earlier.id <> al.id
             and earlier.app_id is not distinct from al.app_id and earlier.source_id is not distinct from al.source_id
             and earlier.open_sent_at > now() - interval '1 hour'))
       limit 20
     )
     update alerts al set next_send_at = now() + interval '1 minute'
     from due, workspaces w
     where al.id = due.id and w.id = al.workspace_id and al.next_send_at <= now()
     returning al.id, al.closed_at is not null as closing, al.kind, al.last_status, w.token, w.practice, w.alert_url,
       coalesce((select name from apps where id = al.app_id), (select name from sources where id = al.source_id)) as about,
       case al.kind
         when 'turned_down' then (select count(*) from deliveries d where d.app_id = al.app_id and d.state = 'needs_you')
         when 'signatures' then (select bad_signatures from sources where id = al.source_id)
         when 'too_large' then (select too_large from sources where id = al.source_id)
         else (select count(*) from deliveries d where d.app_id = al.app_id and d.state in ('waiting', 'sending'))
       end::int as count`,
  );
  return rows;
}

export async function sendMessages(pool: pg.Pool, publicUrl: string): Promise<void> {
  await Promise.all((await takeDue(pool)).map((message) => sendOne(pool, publicUrl, message)));
}

async function sendOne(pool: pg.Pool, publicUrl: string, message: Pending): Promise<void> {
  const address = message.practice ? `${publicUrl}/practice/inbox/${message.token}` : message.alert_url!;
  const text = `${alertMessage(message)} ${publicUrl}/w/${message.token}`;
  let problem: string | null = null;
  try {
    const response = await fetch(address, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
    });
    await response.body?.cancel();
    if (!response.ok) problem = `Answered ${response.status}`;
  } catch (error) {
    problem = (error as Error).name === 'TimeoutError' ? 'No answer within 10 seconds' : 'Could not be reached';
  }
  const sent = message.closing ? 'close_sent_at' : 'open_sent_at';
  await pool.query(
    `update alerts set send_error = $2, next_send_at = case when $2::text is null then now() else next_send_at end,
       ${sent} = case when $2::text is null then now() end
     where id = $1`,
    [message.id, problem],
  );
}
