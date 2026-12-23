import { route } from '@/lib/api';
import { database } from '@/lib/db';
import { asText, followUp } from '@/lib/followup';

/** Everyone still outstanding, as text to paste. The page itself shows only the first hundred. */
export const GET = route(async ({ workspace }) => ({ text: asText((await followUp(database(), workspace.id, 5_000)).people) }));
