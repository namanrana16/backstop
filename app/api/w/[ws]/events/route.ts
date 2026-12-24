import { isId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { listEvents, type EventFilter } from '@/lib/events';

const STATES = ['open', 'needs_you', 'accepted', 'extra_failed', 'dismissed'];

export const GET = route(({ request, workspace }) => {
  const query = new URL(request.url).searchParams;
  const [app, state, before] = ['app', 'state', 'before'].map((name) => query.get(name));
  return listEvents(database(), workspace.id, {
    app: isId(app) ? app : undefined,
    state: STATES.includes(state ?? '') ? (state as EventFilter['state']) : undefined,
    before: isId(before) ? before : undefined,
    search: query.get('q')?.slice(0, 200),
  });
});
