import { isId, readMatch, route } from '@/lib/api';
import { database, transaction } from '@/lib/db';
import { countTurnedDown, listEvents, type EventFilter } from '@/lib/events';

const STATES = ['open', 'needs_you', 'accepted', 'late', 'extra_failed', 'dismissed'];

export const GET = route(async ({ request, workspace }) => {
  const query = new URL(request.url).searchParams;
  const [app, state, before] = ['app', 'state', 'before'].map((name) => query.get(name));
  const filter: EventFilter = {
    app: isId(app) ? app : undefined,
    state: STATES.includes(state ?? '') ? (state as EventFilter['state']) : undefined,
    before: isId(before) ? before : undefined,
    ...readMatch(Object.fromEntries(query)),
  };
  const appId = filter.app;
  if (!appId || filter.state !== 'needs_you' || filter.before) return listEvents(database(), workspace.id, filter);
  return transaction(database(), async (db) => {
    const page = await listEvents(db, workspace.id, filter);
    const turnedDown = await countTurnedDown(db, workspace.id, appId, filter);
    return { ...page, turnedDown };
  }, 'snapshot');
});
