import { Problem, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { readBody } from '@/lib/events';

export const GET = route(async ({ workspace, params }) => {
  const body = await readBody(database(), workspace.id, requireId(params.id, 'event'));
  if (!body) throw new Problem(404, 'There is no such event here.');
  // Never as a web page: the content comes from outside.
  return new Response(new Uint8Array(body), {
    headers: { 'content-type': 'text/plain; charset=utf-8', 'x-content-type-options': 'nosniff', 'cache-control': 'private, max-age=3600' },
  });
});
