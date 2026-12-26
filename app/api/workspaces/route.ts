import { Problem, requireSameOrigin } from '@/lib/api';
import { database } from '@/lib/db';
import { visitorOf } from '@/lib/visitor';
import { createPracticeStore } from '@/lib/workspaces';

export async function POST(request: Request) {
  try {
    requireSameOrigin(request);
    const token = await createPracticeStore(database(), visitorOf(request.headers));
    return Response.json({ token }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof Problem) return Response.json({ error: error.message }, { status: error.status });
    console.error('Could not create a practice store:', error instanceof Error ? error.name : 'Unknown error');
    return Response.json({ error: "We couldn't open a practice store. Try again in a moment." }, { status: 500 });
  }
}
