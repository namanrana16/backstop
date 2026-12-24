import { requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { tryNow } from '@/lib/engine/lane';
import { checkRepeats } from '@/lib/practice/practice';

export const POST = route(async ({ workspace, params }) => {
  await checkRepeats(database(), workspace);
  return { sent: await tryNow(database(), workspace.id, requireId(params.id, 'app')) };
});
