import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { asText, followUp } from '@/lib/followup';

/** Everyone on the list, as text to paste. The page itself shows only the first hundred. */
export const GET = route(async ({ request, workspace }) => {
  const { people } = await followUp(database(), workspace.id, null);
  return { text: asText(people, new URL(request.url).searchParams.get('tz') ?? undefined) };
});
