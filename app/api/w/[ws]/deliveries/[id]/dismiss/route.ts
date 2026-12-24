import { requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { dismiss } from '@/lib/engine/lane';

export const POST = route(async ({ workspace, params }) => ({
  dismissed: await dismiss(database(), workspace.id, requireId(params.id, 'delivery')),
}));
