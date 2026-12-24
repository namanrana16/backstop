import { Problem, readJson, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { dismissAll } from '@/lib/engine/lane';

export const POST = route(async ({ request, workspace, params }) => {
  const { version } = await readJson(request);
  if (typeof version !== 'string') throw new Problem(400, 'Refresh to see which events still need you.');
  return { dismissed: await dismissAll(database(), workspace.id, requireId(params.id, 'app'), version) };
});
