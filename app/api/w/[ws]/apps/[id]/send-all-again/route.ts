import { Problem, readJson, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { sendAllAgain } from '@/lib/engine/lane';
import { checkRepeats } from '@/lib/practice/practice';

export const POST = route(async ({ request, workspace, params }) => {
  const { version } = await readJson(request);
  if (typeof version !== 'string') throw new Problem(400, 'Refresh to see which events still need you.');
  await checkRepeats(database(), workspace);
  return { sent: await sendAllAgain(database(), workspace.id, requireId(params.id, 'app'), version) };
});
