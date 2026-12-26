import { Problem, readJson, route } from '@/lib/api';
import { database } from '@/lib/db';
import { cookieOf, openedBy, remember } from '@/lib/opened';
import { publicUrl } from '@/lib/site';

/** This device has opened the workspace, so an alert's link may lead straight to it. With `id`, only if it is that one. */
export const POST = route(async ({ request, workspace }) => {
  const { id } = await readJson(request);
  if (id !== undefined && String(id).toLowerCase() !== workspace.id) {
    throw new Problem(409, 'That link opens another workspace, not the one this alert is about.');
  }
  const tokens = await remember(database(), openedBy(request), workspace.token);
  return Response.json({ ok: true }, { headers: { 'set-cookie': cookieOf(tokens, publicUrl(request).startsWith('https:')) } });
});
