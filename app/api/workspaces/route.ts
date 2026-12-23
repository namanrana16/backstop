import { database } from '@/lib/db';
import { createPracticeStore } from '@/lib/workspaces';

/** More than any honest use, and few enough that a script can't fill the database with empty stores. */
const STORES_AN_HOUR = 500;

export async function POST() {
  try {
    const { rows } = await database().query<{ recent: number }>(
      `select count(*)::int as recent from workspaces where practice and created_at > now() - interval '1 hour'`);
    if (rows[0]!.recent >= STORES_AN_HOUR) {
      return Response.json({ error: 'Too many practice stores were opened in the last hour. Try again later.' }, { status: 429 });
    }
    return Response.json({ token: await createPracticeStore(database()) });
  } catch (error) {
    console.error('Could not create a practice store:', error);
    return Response.json({ error: "We couldn't open a practice store. Try again in a moment." }, { status: 500 });
  }
}
