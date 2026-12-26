import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { publicUrl } from '@/lib/site';

/**
 * What the "Connect" tab shows. A sender's secret only in a practice store, where visitors sign their own tests.
 * In a real one it would let anyone who finds the link forge payments, and Riya already has it from the sender.
 */
export const GET = route(async ({ request, workspace }) => {
  const [sources, apps] = await Promise.all([
    database().query(`select kind, name, token, case when $2 then secret end as secret from sources where workspace_id = $1 order by created_at, name`,
      [workspace.id, workspace.practice]),
    database().query(`select name, case when $2 then signing_secret end as secret from apps where workspace_id = $1 and removed_at is null order by created_at, id`, [workspace.id, workspace.practice]),
  ]);
  return {
    sources: !apps.rows.length ? [] : sources.rows.map(({ kind, name, token, secret }) => ({ kind, name, secret, address: `${publicUrl(request)}/in/${token}` })),
    apps: apps.rows,
  };
});
