// Shared by the app, the worker and the plain Node scripts.

/** @param {string} url @returns {import('pg').PoolConfig} */
export function connectionOptions(url) {
  const address = new URL(url);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(address.hostname);
  // Supabase signs its certificates with its own authority, which Node doesn't know.
  // The connection is encrypted; the server's identity is not checked. Listed in the README.
  address.searchParams.delete('sslmode');
  return { connectionString: address.href, ssl: local ? false : { rejectUnauthorized: false } };
}
