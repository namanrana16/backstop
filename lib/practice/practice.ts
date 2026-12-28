import type pg from 'pg';
import { Problem } from '../api';
import { adapters } from '../sources';
import { BURST_EVERY_SECONDS, PRACTICE_MODE_MINUTES, PRACTICE_REPEATS } from '../engine/policy';
import { count } from '../sentence';
import type { PracticeMode, SourceKind } from '../types';
import type { Workspace } from '../now';
import { buildSample, CUSTOMERS, randomSample, type Sample, type SampleKind } from './payloads';

// The practice store. Samples travel as signed HTTP requests to the same public address real senders
// use, so what a visitor tries is what Riya would get.

const OUTAGE_SECONDS = 20;
const OUTAGE_EVENTS = 8;

export const MODES: PracticeMode[] = ['working', 'failing', 'slow', 'timeout', 'turning_down', 'refusing'];
export const SAMPLES: SampleKind[] = ['payment', 'checkout', 'order', 'push', 'big_push'];

export function requirePractice(workspace: Workspace) {
  if (!workspace.practice) throw new Problem(403, 'This only works in a practice store.');
}

/**
 * Every try is kept, so without this one visitor could fill the database by pressing "Send again" for a day. Counts
 * what the buttons cause: "Try now" on a held app is a probe. Our own retries end with the practice mode.
 */
export async function checkRepeats(pool: pg.Pool, workspace: Workspace) {
  if (!workspace.practice) return;
  const { rows } = await pool.query<{ full: boolean }>(
    `select count(*) >= $2 as full from (
       select from apps a join deliveries d on d.app_id = a.id join attempts t on t.delivery_id = d.id
       where a.workspace_id = $1 and t.kind in ('resend', 'probe') limit $2) repeats`, [workspace.id, PRACTICE_REPEATS]);
  if (rows[0]!.full) throw new Problem(429, `This practice store has sent events again ${count(PRACTICE_REPEATS, 'time')}, which is as many as it can keep. Press "Start over" to empty it.`);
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
    if (response.status !== 200) return { status: response.status };
    return typeof body.id === 'string' ? { status: 200, id: body.id } : { status: 0 };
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

/** For a store that has had no customer yet: the one the front page tells about. */
async function openingStory(pool: pg.Pool, workspaceId: string) {
  const { rowCount } = await pool.query(`select from events where workspace_id = $1 and customer_name is not null limit 1`, [workspaceId]);
  return rowCount ? undefined : { customer: CUSTOMERS[0]!, orderNumber: 1042 };
}

export async function sendOne(pool: pg.Pool, workspace: Workspace, kind: SampleKind, publicUrl: string) {
  return sendSpread(pool, workspace, [buildSample(kind, await openingStory(pool, workspace.id))], 0, publicUrl);
}

/** 100 events in 10 seconds, then a count of how many of the accepted ones are really in the database. */
export async function sendBurst(pool: pg.Pool, workspace: Workspace, publicUrl: string) {
  await takeBurst(pool, workspace.id);
  const story = await openingStory(pool, workspace.id);
  const samples = Array.from({ length: 100 }, (_, index) => (story && index === 0 ? buildSample('payment', story) : randomSample()));
  const report = await sendSpread(pool, workspace, samples, 9.5, publicUrl);
  const { rows } = await pool.query<{ saved: number }>(
    `select count(*)::int as saved from events where workspace_id = $1 and id = any($2::uuid[])`, [workspace.id, report.accepted]);
  return { sent: report.sent, accepted: report.accepted.length, saved: rows[0]!.saved, refused: report.refused };
}

/** One press at a time, and not again at once. The update is the check, so two presses together can't both pass. */
async function takeBurst(pool: pg.Pool, workspaceId: string) {
  const again = `burst_at + make_interval(secs => $2)`;
  const { rowCount } = await pool.query(
    `update workspaces set burst_at = now() where id = $1 and (burst_at is null or ${again} <= now())`, [workspaceId, BURST_EVERY_SECONDS]);
  if (rowCount) return;
  const { rows } = await pool.query<{ wait: number }>(
    `select greatest(1, ceil(extract(epoch from ${again} - now())))::int as wait from workspaces where id = $1`, [workspaceId, BURST_EVERY_SECONDS]);
  throw new Problem(429, `You sent 100 events a moment ago. You can again in ${count(rows[0]?.wait ?? 1, 'second')}.`);
}

/** Riya's morning in 20 seconds: customers pay and order while the Orders app is down. */
export async function simulateOutage(pool: pg.Pool, workspace: Workspace, publicUrl: string) {
  const { rowCount } = await pool.query(
    `update apps set practice_mode = 'failing', practice_until = now() + make_interval(secs => $2)
     where id = (select id from apps where workspace_id = $1 and customers_notice order by created_at limit 1)`,
    [workspace.id, OUTAGE_SECONDS],
  );
  if (!rowCount) throw new Problem(409, 'There is no app to take down.');
  const story = await openingStory(pool, workspace.id);
  const first = story?.orderNumber ?? 1000 + Math.floor(Math.random() * 8000);
  const customers = [...CUSTOMERS].sort(() => Math.random() - 0.5);
  if (story) customers.sort((a, b) => Number(b === story.customer) - Number(a === story.customer));
  const samples = Array.from({ length: OUTAGE_EVENTS }, (_, index) =>
    // A payment, then the order it belongs to, for each customer in turn.
    buildSample(index % 2 ? 'order' : 'payment', { customer: customers[index >> 1], orderNumber: first + (index >> 1) }),
  );
  return sendSpread(pool, workspace, samples, OUTAGE_SECONDS - 6, publicUrl);
}

/** A mode ends by itself, so nothing keeps failing after a visitor leaves. */
export async function setMode(pool: pg.Pool, workspaceId: string, appId: string, mode: PracticeMode) {
  const { rowCount } = await pool.query(
    `update apps set practice_mode = $3, practice_until = now() + make_interval(mins => $4)
     where id = $1 and workspace_id = $2 and practice_mode is not null`,
    [appId, workspaceId, mode, PRACTICE_MODE_MINUTES],
  );
  if (!rowCount) throw new Problem(404, 'There is no such practice app.');
}
