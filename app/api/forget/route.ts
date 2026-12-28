import { Problem, requireSameOrigin } from '@/lib/api';
import { cookieOf } from '@/lib/opened';
import { publicUrl } from '@/lib/site';

/** Takes the way back off this device. The workspaces stay as they are. Needs no database, so it always works. */
export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
  } catch (error) {
    if (error instanceof Problem) return Response.json({ error: error.message }, { status: error.status });
    throw error;
  }
  return Response.json({ ok: true }, {
    headers: { 'set-cookie': cookieOf([], publicUrl(request).startsWith('https:')), 'cache-control': 'no-store' },
  });
}
