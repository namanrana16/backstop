import { Problem, readJson, readMatch, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { sendTheseAgain } from '@/lib/engine/lane';
import { readInstant } from '@/lib/time';

export const POST = route(async ({ request, workspace, params }) => {
  const body = await readJson(request);
  if (!readInstant(body.asOf)) throw new Problem(400, 'Refresh to see which events still need you.');
  // As it came: reading it into a Date would drop the microseconds.
  return { sent: await sendTheseAgain(database(), workspace.id, requireId(params.id, 'app'), body.asOf as string, readMatch(body)) };
});
