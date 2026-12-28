import { deliveryVersion, readJson, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { dismiss } from '@/lib/engine/lane';

export const POST = route(async ({ workspace, params, request }) => ({
  dismissed: await dismiss(database(), workspace.id, requireId(params.id, 'delivery'), deliveryVersion((await readJson(request)).version)),
}));
