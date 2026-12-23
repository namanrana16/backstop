import type pg from 'pg';
import { Problem } from '../api';
import { adapters } from '../sources';
import type { PracticeMode, SourceKind } from '../types';
import type { Workspace } from '../now';
import { buildSample, CUSTOMERS, randomSample, type Sample, type SampleKind } from './payloads';

// The practice store. Samples travel as signed HTTP requests to the same public address real senders
// use, so what a visitor tries is what Riya would get.

const MODE_LASTS = '30 minutes';
const OUTAGE_SECONDS = 20;
const OUTAGE_EVENTS = 8;

export const MODES: PracticeMode[] = ['working', 'failing', 'slow', 'turning_down', 'refusing'];
export const SAMPLES: SampleKind[] = ['payment', 'checkout', 'order', 'push', 'big_push'];

export function requirePractice(workspace: Workspace) {
  if (!workspace.practice) throw new Problem(403, 'This only works in a practice store.');
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export interface SendReport {
  sent: number;
  accepted: string[];
  refused: Record<string, number>;
}

interface Sender {
  token: string;
  secret: string | null;
}

async function readSenders(pool: pg.Pool, workspaceId: string): Promise<Record<SourceKind, Sender>> {
  const { rows } = await pool.query(`select kind, token, secret from sources where workspace_id = $1`, [workspaceId]);
  return Object.fromEntries(rows.map((row) => [row.kind, row]));
}

async function sendSample(senders: Record<SourceKind, Sender>, sample: Sample, publicUrl: string): Promise<{ status: number; id?: string }> {
  const { token, secret } = senders[sample.source];
  const raw = Buffer.from(sample.body);
  try {
    const response = await fetch(`${publicUrl}/in/${token}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...adapters[sample.source].sign(raw, secret, new Date(), sample) },
      body: raw,
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await response.json()) as { id?: string };
    return { status: response.status, id: body.id };
  } catch {
    return { status: 0 };
  }
}

/** Sends samples evenly over `seconds`, without waiting for one before starting the next. */
async function sendSpread(pool: pg.Pool, workspace: Workspace, samples: Sample[], seconds: number, publicUrl: string): Promise<SendReport> {
  const senders = await readSenders(pool, workspace.id);
  const gap = samples.length > 1 ? (seconds * 1000) / (samples.length - 1) : 0;
  const results = await Promise.all(
    samples.map(async (sample, index) => {
      await sleep(index * gap);
      return sendSample(senders, sample, publicUrl);
    }),
  );
  const refused: Record<string, number> = {};
  for (const { status } of results) if (status !== 200) refused[status || 'no answer'] = (refused[status || 'no answer'] ?? 0) + 1;
  return { sent: samples.length, accepted: results.flatMap(({ id }) => id ?? []), refused };
}

export function sendOne(pool: pg.Pool, workspace: Workspace, kind: SampleKind, publicUrl: string) {
  return sendSpread(pool, workspace, [buildSample(kind)], 0, publicUrl);
}

/** 100 events in 10 seconds, then a count of how many of the accepted ones are really in the database. */
export async function sendBurst(pool: pg.Pool, workspace: Workspace, publicUrl: string) {
  const report = await sendSpread(pool, workspace, Array.from({ length: 100 }, randomSample), 9.5, publicUrl);
  const { rows } = await pool.query<{ saved: number }>(
    `select count(*)::int as saved from events where workspace_id = $1 and id = any($2::uuid[])`, [workspace.id, report.accepted]);
  return { sent: report.sent, accepted: report.accepted.length, saved: rows[0]!.saved, refused: report.refused };
}

/** Riya's morning in 20 seconds: customers pay and order while the Orders app is down. */
export async function simulateOutage(pool: pg.Pool, workspace: Workspace, publicUrl: string) {
  const { rowCount } = await pool.query(
    `update apps set practice_mode = 'failing', practice_until = now() + make_interval(secs => $2)
     where id = (select id from apps where workspace_id = $1 and customers_notice order by created_at limit 1)`,
    [workspace.id, OUTAGE_SECONDS],
  );
  if (!rowCount) throw new Problem(409, 'There is no app to take down.');
  const first = 1000 + Math.floor(Math.random() * 8000);
  const customers = [...CUSTOMERS].sort(() => Math.random() - 0.5);
  const samples = Array.from({ length: OUTAGE_EVENTS }, (_, index) =>
    // A payment, then the order it belongs to, for each customer in turn.
    buildSample(index % 2 ? 'order' : 'payment', { customer: customers[index >> 1], orderNumber: first + (index >> 1) }),
  );
  return sendSpread(pool, workspace, samples, OUTAGE_SECONDS - 6, publicUrl);
}

/** A mode ends by itself, so nothing keeps failing after a visitor leaves. */
export async function setMode(pool: pg.Pool, workspaceId: string, appId: string, mode: PracticeMode) {
  const { rowCount } = await pool.query(
    `update apps set practice_mode = $3, practice_until = now() + interval '${MODE_LASTS}'
     where id = $1 and workspace_id = $2 and practice_mode is not null`,
    [appId, workspaceId, mode],
  );
  if (!rowCount) throw new Problem(404, 'There is no such practice app.');
}

/** Empties the store but keeps its address, senders and apps. */
export async function startOver(pool: pg.Pool, workspaceId: string) {
  await pool.query(
    `with gone as (delete from events where workspace_id = $1),
          quiet as (delete from alerts where workspace_id = $1),
          silent as (delete from inbox_messages where workspace_id = $1),
          senders as (update sources set last_good_at = null, bad_signatures = 0, bad_signature_at = null, too_large = 0, too_large_at = null where workspace_id = $1),
          apps as (update apps set practice_mode = 'working', practice_until = null, held_at = null, next_probe_at = null, failures_in_a_row = 0,
                     last_accepted_at = null, last_status = null, last_result = null, resume_after = null
                   where workspace_id = $1 and practice_mode is not null)
     update workspaces set used_events = 0, used_bytes = 0 where id = $1`,
    [workspaceId],
  );
}
