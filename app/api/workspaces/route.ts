import { database } from '@/lib/db';
import { createPracticeStore } from '@/lib/workspaces';

export async function POST() {
  try {
    return Response.json({ token: await createPracticeStore(database()) });
  } catch (error) {
    console.error('Could not create a practice store:', error);
    return Response.json({ error: "We couldn't open a practice store. Try again in a moment." }, { status: 500 });
  }
}
