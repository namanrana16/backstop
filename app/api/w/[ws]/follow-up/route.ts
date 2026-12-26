import { Problem, route } from '@/lib/api';
import { database } from '@/lib/db';
import { asText, followUp } from '@/lib/followup';

/** Everyone on the list, as text to paste. The page itself shows only the first hundred. */
export const GET = route(async ({ request, workspace }) => {
  const { people, outstanding, late } = await followUp(database(), workspace.id, 10_000);
  const tooLarge = new Problem(413, 'The whole list is too large to copy. Use Events to review smaller groups by app or date.');
  if (outstanding + late > people.length) throw tooLarge;
  const text = asText(people, new URL(request.url).searchParams.get('tz') ?? undefined);
  if (Buffer.byteLength(JSON.stringify({ text })) > 4 * 1024 * 1024) throw tooLarge;
  return { text };
});
