import { readJson, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { sendAgain } from '@/lib/engine/lane';

export const POST = route(async ({ request, workspace, params }) => {
  const { lastTriedAt } = await readJson(request);
  const id = requireId(params.id, 'delivery');
  return { sent: await sendAgain(database(), workspace.id, id, typeof lastTriedAt === 'string' ? lastTriedAt : null) };
});
