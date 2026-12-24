import { isLocal, sameDatabase } from '@/lib/connection.mjs';

type Env = Record<string, string | undefined>;

/** The database tests may empty. Refuses the live one, by whichever of its addresses. Never prints an address. */
export function testDatabaseUrl(env: Env = process.env): string {
  const url = env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set. Tests need a real Postgres they may wipe.');
  const live = [env.DATABASE_URL, env.DATABASE_URL_DIRECT].filter((address) => address !== undefined && address !== '');
  if (live.some((address) => sameDatabase(url, address!))) {
    throw new Error("TEST_DATABASE_URL is the live database, or can't be told apart from it. Tests wipe it.");
  }
  if (!live.length && !isLocal(url)) {
    throw new Error("TEST_DATABASE_URL isn't on this computer. Set DATABASE_URL_DIRECT too, so we can check it isn't the live one.");
  }
  return url;
}
