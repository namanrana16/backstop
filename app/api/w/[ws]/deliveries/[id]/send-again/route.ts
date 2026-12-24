import { readJson, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { sendAgain } from '@/lib/engine/lane';
import { checkRepeats } from '@/lib/practice/practice';

export const POST = route(async ({ request, workspace, params }) => {
  const { lastTriedAt, confirmDuplicate } = await readJson(request);
  const id = requireId(params.id, 'delivery');
  const version = typeof lastTriedAt === 'string' ? lastTriedAt : null;
  await checkRepeats(database(), workspace);
  return { sent: await sendAgain(database(), workspace.id, id, version, confirmDuplicate === true) };
});
