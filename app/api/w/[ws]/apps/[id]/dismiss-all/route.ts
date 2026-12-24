import { Problem, readJson, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { dismissAll } from '@/lib/engine/lane';
import { readInstant } from '@/lib/time';

export const POST = route(async ({ request, workspace, params }) => {
  const { asOf } = await readJson(request);
  if (!readInstant(asOf)) throw new Problem(400, 'Refresh to see which events still need you.');
  return { dismissed: await dismissAll(database(), workspace.id, requireId(params.id, 'app'), asOf as string) };
});
