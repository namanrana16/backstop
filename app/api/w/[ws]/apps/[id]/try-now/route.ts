import { requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { tryNow } from '@/lib/engine/lane';

export const POST = route(async ({ workspace, params }) => ({
  sent: await tryNow(database(), workspace.id, requireId(params.id, 'app')),
}));
