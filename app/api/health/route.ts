import { database } from '@/lib/db';

/** Longer than the 20 seconds after which the page says so: a deploy may take that long, and shouldn't wake anyone. */
const WORKER_SILENT_SECONDS = 60;

/**
 * For a monitor outside. The worker sends the alerts, so it can't report its own death.
 * Anyone can ask this, so it says only yes or no.
 */
export async function GET(): Promise<Response> {
  const ok = await workerIsAlive().catch((error: Error) => {
    console.error('Health check failed:', error.message);
    return false;
  });
  return Response.json({ ok }, { status: ok ? 200 : 503, headers: { 'cache-control': 'no-store' } });
}

export const dynamic = 'force-dynamic';

async function workerIsAlive(): Promise<boolean> {
  const { rowCount } = await database().query(
    `select from worker_status where seen_at > now() - make_interval(secs => $1)`, [WORKER_SILENT_SECONDS]);
  return rowCount === 1;
}
