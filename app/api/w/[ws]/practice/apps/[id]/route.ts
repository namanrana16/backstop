import { Problem, readJson, requireId, route } from '@/lib/api';
import { database } from '@/lib/db';
import { MODES, requirePractice, setMode } from '@/lib/practice/practice';
import type { PracticeMode } from '@/lib/types';

export const PATCH = route(async ({ request, workspace, params }) => {
  requirePractice(workspace);
  const { mode } = await readJson(request);
  if (!MODES.includes(mode as PracticeMode)) throw new Problem(400, 'There is no such mode.');
  await setMode(database(), workspace.id, requireId(params.id, 'app'), mode as PracticeMode);
  return { mode };
});
