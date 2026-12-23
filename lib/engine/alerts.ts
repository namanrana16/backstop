import type pg from 'pg';
import type { Db } from '../db';
import type { AlertKind } from '../types';
import { OVERDUE_SECONDS } from './policy';

// Section 5.4 of the spec. An alert is a period of time: it opens, and later it closes.
// "held" alerts only record when an app was down. They never ask Riya for anything.

export async function openAppAlert(db: Db, appId: string, kind: AlertKind, status: number | null) {
  await db.query(
    `insert into alerts (workspace_id, app_id, kind, last_status)
     select workspace_id, id, $2, $3 from apps where id = $1
     on conflict (app_id, kind) where closed_at is null do update set last_status = excluded.last_status`,
    [appId, kind, status],
  );
}

export async function closeAppAlert(db: Db, appId: string, kind: AlertKind) {
  await db.query(`update alerts set closed_at = now() where app_id = $1 and kind = $2 and closed_at is null`, [appId, kind]);
}

/** Opens and closes the alerts that depend on time passing, not on an answer arriving. */
export async function sweepAlerts(pool: pg.Pool): Promise<void> {
  await pool.query(
    `update alerts set closed_at = now()
     where kind = 'turned_down' and closed_at is null
       and not exists (select 1 from deliveries d where d.app_id = alerts.app_id and d.state = 'needs_you')`,
  );
  await sweepOverdue(pool);
  await sweepSource(pool, 'signatures', `s.bad_signatures > 0 and s.bad_signature_at > now() - interval '24 hours'`);
  await sweepSource(pool, 'too_large', `s.too_large_at > now() - interval '24 hours'`);
}

async function sweepOverdue(pool: pg.Pool) {
  const overdue = `exists (select 1 from deliveries d where d.app_id = a.id and d.state in ('waiting', 'sending')
                           and d.queued_at < now() - make_interval(secs => $1))`;
  await pool.query(
    `insert into alerts (workspace_id, app_id, kind, last_status)
     select a.workspace_id, a.id, 'overdue', a.last_status from apps a where ${overdue}
     on conflict (app_id, kind) where closed_at is null do nothing`,
    [OVERDUE_SECONDS],
  );
  await pool.query(
    `update alerts set closed_at = now() from apps a
     where a.id = alerts.app_id and alerts.kind = 'overdue' and alerts.closed_at is null and not ${overdue}`,
    [OVERDUE_SECONDS],
  );
}

async function sweepSource(pool: pg.Pool, kind: AlertKind, condition: string) {
  await pool.query(
    `insert into alerts (workspace_id, source_id, kind)
     select s.workspace_id, s.id, $1 from sources s where ${condition}
     on conflict (source_id, kind) where closed_at is null do nothing`,
    [kind],
  );
  await pool.query(
    `update alerts set closed_at = now() from sources s
     where s.id = alerts.source_id and alerts.kind = $1 and alerts.closed_at is null and (${condition}) is not true`,
    [kind],
  );
}
