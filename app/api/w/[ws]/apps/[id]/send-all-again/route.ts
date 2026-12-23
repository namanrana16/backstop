import { requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { sendAllAgain } from '@/lib/engine/lane';

export const POST = route(async ({ workspace, params }) => ({
  sent: await sendAllAgain(database(), workspace.id, requireId(params.id, 'app')),
}));
