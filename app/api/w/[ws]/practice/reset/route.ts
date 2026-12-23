import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { emptyStore } from '@/lib/engine/lane';
import { requirePractice } from '@/lib/practice/practice';

export const POST = route(async ({ workspace }) => {
  requirePractice(workspace);
  await emptyStore(database(), workspace.id);
  return { done: true };
});
