import { request, RequestError } from './live';

/** The key in what she pasted: what follows /w/, or all of it if it is nothing else. Not any 40 characters: a commit has those too. */
export function linkIn(pasted: string): string | null {
  const text = pasted.trim().toLowerCase();
  return /\/w\/([0-9a-f]{40})(?![0-9a-z])/.exec(text)?.[1] ?? (/^[0-9a-f]{40}$/.test(text) ? text : null);
}

/** The key to workspace `id` out of what she pasted, once this device remembers it. Otherwise an error that says what to do. */
export async function tokenFor(id: string, pasted: string): Promise<string> {
  if (!pasted.trim()) throw new Error('Paste your Backstop link first.');
  const token = linkIn(pasted);
  if (!token) {
    throw new Error(/\/open\//i.test(pasted)
      ? 'That is the link from an alert, which holds no key. Yours has /w/ in it. It was given to you when Backstop was set up.'
      : "That isn't a whole Backstop link. It ends in /w/ and 40 letters and digits.");
  }
  try {
    await request(`/api/w/${token}/remember`, { method: 'POST', body: { id } });
  } catch (error) {
    if (!(error instanceof RequestError) || error.status !== 404) throw error;
    throw new Error("That link doesn't open anything. It may have been replaced, or part of it is missing. Ask whoever runs this Backstop for the current one.");
  }
  return token;
}

/** A message in the store's inbox: its words, and the id its link leads to. Never the address: anyone with the store's link can post one here. */
export function readAlert(text: string): { words: string; id?: string } {
  const [, words, id] = /^(.*?)\s*https?:\/\/\S+\/open\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/s.exec(text) ?? [];
  if (id) return { words: words!, id };
  // Messages used to hold the store's own link.
  return { words: text.replace(/\s*https?:\/\/\S+\/w\/\S+$/, '') };
}
