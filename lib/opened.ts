import type pg from 'pg';
import { isId, nameOf } from './api';

// Section 14 of the spec, "The way back". The cookie is a memory of links, never a key: the API doesn't read it.

export const COOKIE = 'backstop_opened';
const ROOM = 8;
const OFFERED = 3;
const DAYS = 180;

/** The links this device has opened, the latest first. Whatever else a hand-made cookie holds is left out. */
export const readOpened = (value: string | undefined): string[] =>
  (value ?? '').slice(0, 2_000).split('.').filter((token) => /^[0-9a-f]{40}$/.test(token)).slice(0, ROOM);

/** The cookie out of a plain request's header. */
export const openedBy = (request: Request): string[] =>
  readOpened(request.headers.get('cookie')?.split(/; */).find((one) => one.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1));

/** Lax and not Strict: Strict would leave it out when she comes from Slack. */
export const cookieOf = (tokens: string[], secure: boolean): string =>
  `${COOKIE}=${tokens.join('.')}; Path=/; Max-Age=${tokens.length ? DAYS * 86_400 : 0}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;

interface Opened { id: string; token: string; name: string; practice: boolean; events: number; createdAt: Date }

/** Those that still open something, in the order given. */
async function known(pool: pg.Pool, tokens: string[]): Promise<Opened[]> {
  if (!tokens.length) return [];
  const { rows } = await pool.query<Opened>(
    `select id, token, name, practice, used_events as events, created_at as "createdAt" from workspaces
     where token = any($1::text[]) order by array_position($1::text[], token)`, [tokens]);
  return rows;
}

/** What the device remembers once `token` has been opened too. */
export async function remember(pool: pg.Pool, opened: string[], token: string): Promise<string[]> {
  const others = await known(pool, opened.filter((one) => one !== token));
  while (others.length >= ROOM) {
    const oldestPractice = others.findLastIndex(({ practice }) => practice);
    others.splice(oldestPractice, 1);
  }
  return [token, ...others.map((other) => other.token)];
}

/**
 * Where an alert's link leads on this device. `dest` is what the browser wants the answer for: only a page it opens
 * may be sent on, so that no script can fetch the address and read the link it leads to.
 */
export async function wayTo(pool: () => pg.Pool, id: string, opened: string[], dest: string | null): Promise<{ to: string } | { ask: 'link' | 'later' }> {
  if (!isId(id) || !opened.length || (dest && dest !== 'document')) return { ask: 'link' };
  try {
    const found = (await known(pool(), opened)).find((one) => one.id === id.toLowerCase());
    return found ? { to: `/w/${found.token}` } : { ask: 'link' };
  } catch (error) {
    console.error('Could not look up a workspace:', nameOf(error));
    return { ask: 'later' };
  }
}

export interface Offer { id: string; name: string; practice: boolean; events: number; createdAt: string }

/** For the front page: real workspaces first, and never a link. */
export async function offers(pool: pg.Pool, opened: string[]): Promise<Offer[]> {
  const found = await known(pool, opened);
  return [...found.filter(({ practice }) => !practice), ...found.filter(({ practice }) => practice)].slice(0, OFFERED)
    .map(({ id, name, practice, events, createdAt }) => ({ id, name, practice, events, createdAt: createdAt.toISOString() }));
}
