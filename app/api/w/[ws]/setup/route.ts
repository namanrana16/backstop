import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { publicUrl } from '@/lib/site';

/** What the "Connect" tab shows. Secrets are shown because the workspace address is already the key. */
export const GET = route(async ({ request, workspace }) => {
  const [sources, apps] = await Promise.all([
    database().query(`select kind, name, token, secret from sources where workspace_id = $1 order by created_at, name`, [workspace.id]),
    database().query(`select name, signing_secret as secret from apps where workspace_id = $1 order by created_at, id`, [workspace.id]),
  ]);
  return {
    sources: !apps.rows.length ? [] : sources.rows.map(({ kind, name, token, secret }) => ({ kind, name, secret, address: `${publicUrl(request)}/in/${token}` })),
    apps: apps.rows,
  };
});
