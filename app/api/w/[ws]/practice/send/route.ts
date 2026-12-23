import { Problem, readJson, route } from '@/lib/api';
import { database } from '@/lib/db';
import type { SampleKind } from '@/lib/practice/payloads';
import { requirePractice, SAMPLES, sendOne } from '@/lib/practice/practice';
import { publicUrl } from '@/lib/site';

export const POST = route(async ({ request, workspace }) => {
  requirePractice(workspace);
  const { kind } = await readJson(request);
  if (!SAMPLES.includes(kind as SampleKind)) throw new Problem(400, 'There is no such sample.');
  return sendOne(database(), workspace, kind as SampleKind, publicUrl(request));
});
