import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { requirePractice, simulateOutage } from '@/lib/practice/practice';
import { publicUrl } from '@/lib/site';

/** Sending is spread over many seconds, all inside this one request. */
export const maxDuration = 60;

export const POST = route(async ({ request, workspace }) => {
  requirePractice(workspace);
  return simulateOutage(database(), workspace, publicUrl(request));
});
