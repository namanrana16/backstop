import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { requirePractice, startOver } from '@/lib/practice/practice';

export const POST = route(async ({ workspace }) => {
  requirePractice(workspace);
  await startOver(database(), workspace.id);
  return { done: true };
});
