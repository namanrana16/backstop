import { Problem, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { readEarlierAttempts } from '@/lib/events';

export const GET = route(async ({ request, workspace, params }) => {
  const query = new URL(request.url).searchParams;
  const event = requireId(params.id, 'event');
  const delivery = requireId(query.get('delivery'), 'delivery');
  const before = Number(query.get('before'));
  if (!Number.isInteger(before) || before < 1 || before > 2_147_483_647) {
    throw new Problem(400, 'Expected an attempt number.');
  }
  return readEarlierAttempts(database(), workspace.id, event, delivery, before);
});
