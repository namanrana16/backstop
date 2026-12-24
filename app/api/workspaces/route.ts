import { Problem } from '@/lib/api';
import { database } from '@/lib/db';
import { visitorOf } from '@/lib/visitor';
import { createPracticeStore } from '@/lib/workspaces';

export async function POST(request: Request) {
  try {
    // Browsers say where a request comes from. Another website must not use up a visitor's stores behind their back.
    if (request.headers.get('sec-fetch-site') === 'cross-site') throw new Problem(403, "Open a practice store from Backstop's own page.");
    const token = await createPracticeStore(database(), visitorOf(request.headers));
    return Response.json({ token }, { headers: { 'cache-control': 'no-store' } });
  } catch (error) {
    if (error instanceof Problem) return Response.json({ error: error.message }, { status: error.status });
    console.error('Could not create a practice store:', error);
    return Response.json({ error: "We couldn't open a practice store. Try again in a moment." }, { status: 500 });
  }
}
