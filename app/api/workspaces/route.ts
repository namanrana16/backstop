import { Problem } from '@/lib/api';
import { database } from '@/lib/db';
import { visitorOf } from '@/lib/visitor';
import { createPracticeStore } from '@/lib/workspaces';

export async function POST(request: Request) {
  try {
    return Response.json({ token: await createPracticeStore(database(), visitorOf(request.headers)) });
  } catch (error) {
    if (error instanceof Problem) return Response.json({ error: error.message }, { status: error.status });
    console.error('Could not create a practice store:', error);
    return Response.json({ error: "We couldn't open a practice store. Try again in a moment." }, { status: 500 });
  }
}
