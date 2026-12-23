import { Problem, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { readEvent } from '@/lib/events';

export const GET = route(async ({ workspace, params }) => {
  const event = await readEvent(database(), workspace.id, requireId(params.id, 'event'));
  if (!event) throw new Problem(404, 'There is no such event here.');
  return event;
});
