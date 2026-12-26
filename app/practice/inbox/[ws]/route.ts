import { Problem, readJson, requireSameOrigin } from '@/lib/api';
import { database } from '@/lib/db';

/** Stands in for Slack in a practice store, so a visitor can see the messages Riya would get. */
export async function POST(request: Request, { params }: { params: Promise<{ ws: string }> }) {
  const { ws } = await params;
  let body;
  try {
    requireSameOrigin(request);
    body = await readJson(request);
  } catch (error) {
    if (error instanceof Problem) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
  if (typeof body?.text !== 'string' || ws.includes('\0')) return Response.json({ error: 'Expected { text }.' }, { status: 400 });
  const { rowCount } = await database().query(
    `insert into inbox_messages (workspace_id, text) select id, $2 from workspaces where token = $1 and practice`,
    [ws, body.text.replaceAll('\0', '').slice(0, 1_000)],
  );
  // Only the latest are ever shown, and anyone with the address can post here.
  await database().query(
    `delete from inbox_messages where id in (
       select m.id from inbox_messages m join workspaces w on w.id = m.workspace_id where w.token = $1 order by m.received_at desc offset 20)`,
    [ws],
  );
  return rowCount ? Response.json({ ok: true }) : Response.json({ error: 'No such store.' }, { status: 404 });
}
