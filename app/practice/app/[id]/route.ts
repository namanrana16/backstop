import { isId } from '@/lib/api';
import { database } from '@/lib/db';
import { sign } from '@/lib/engine/send';
import type { PracticeMode } from '@/lib/types';

// A pretend app. It checks signatures the way Riya's developers should, then does as it was told.

export const maxDuration = 30;

const SLOW_MS = 8_000;
const ANSWERS: Record<PracticeMode, [status: number, text: string]> = {
  working: [200, 'Saved.'],
  slow: [200, 'Saved, slowly.'],
  failing: [503, 'The app is down.'],
  turning_down: [422, "The currency field isn't one we know, so this can't be saved."],
  refusing: [401, 'Bad signature.'],
};

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { rows } = isId(id)
    ? await database().query<{ mode: PracticeMode; secret: string }>(
        `select case when practice_until > now() then practice_mode else 'working' end as mode, signing_secret as secret
         from apps where id = $1 and practice_mode is not null`, [id])
    : { rows: [] };
  const app = rows[0];
  if (!app) return Response.json({ message: 'There is no practice app here.' }, { status: 404 });

  const body = Buffer.from(await request.arrayBuffer());
  const { 'webhook-id': eventId = '', 'webhook-timestamp': timestamp = '', 'webhook-signature': signature } = Object.fromEntries(request.headers);
  if (signature !== `v1,${sign(app.secret, eventId, Number(timestamp), body)}`) {
    return Response.json({ message: 'Bad signature.' }, { status: 401 });
  }

  if (app.mode === 'slow') await new Promise((resolve) => setTimeout(resolve, SLOW_MS));
  const [status, message] = ANSWERS[app.mode];
  return Response.json({ message }, { status });
}
