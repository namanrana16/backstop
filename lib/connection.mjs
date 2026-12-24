// Shared by the app, the worker and the plain Node scripts.

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

/** @param {string} url @returns {import('pg').PoolConfig} */
export function connectionOptions(url) {
  const address = URL.parse(url);
  // Not the error Node gives, which holds the whole address and its password.
  if (!address) throw new Error("The database address can't be read. Characters such as # in a password must be escaped.");
  // Supabase signs its certificates with its own authority, which Node doesn't know.
  // The connection is encrypted; the server's identity is not checked. Listed in the README.
  address.searchParams.delete('sslmode');
  return { connectionString: address.href, ssl: LOCAL.includes(address.hostname) ? false : { rejectUnauthorized: false } };
}

/** @param {string} url */
export const isLocal = (url) => whichDatabase(url)?.startsWith('localhost/') ?? false;

/**
 * Whether two addresses lead to the same database. True if that can't be told: tests ask this
 * before they wipe one.
 * @param {string} a @param {string} b
 */
export function sameDatabase(a, b) {
  const [first, second] = [whichDatabase(a), whichDatabase(b)];
  return !first || !second || first === second;
}

/** A name for the database an address leads to, or null if that can't be told. @param {string} url */
function whichDatabase(url) {
  try {
    const address = new URL(url);
    // The driver lets these options overrule the rest of the address.
    if (['host', 'user', 'database'].some((option) => address.searchParams.has(option))) return null;
    const host = address.hostname.toLowerCase().replace(/\.$/, '');
    const user = decodeURIComponent(address.username);
    // Supabase has a direct host, db.<project>.supabase.co, and shared poolers, where the user is postgres.<project>.
    const direct = /^db\.(\w+)\.supabase\.co$/.exec(host)?.[1];
    if (direct) return `supabase ${direct}`;
    if (host.endsWith('.pooler.supabase.com')) {
      const project = user.split('.')[1];
      return project ? `supabase ${project}` : null;
    }
    // Not the port: elsewhere a pooler is often the same server on another one.
    return `${LOCAL.includes(host) ? 'localhost' : host}/${decodeURIComponent(address.pathname.slice(1)) || user}`;
  } catch {
    return null;
  }
}
