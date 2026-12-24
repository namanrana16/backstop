import { isId, readMatch, route } from '@/lib/api';
import { database } from '@/lib/db';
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
  const canSend = filter.app && filter.state === 'needs_you' && !filter.before;
  const [page, turnedDown] = await Promise.all([
    listEvents(database(), workspace.id, filter),
    canSend ? countTurnedDown(database(), workspace.id, filter.app!, filter) : undefined,
  ]);
  return { ...page, turnedDown };
});
