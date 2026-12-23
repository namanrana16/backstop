import pg from 'pg';
import { connectionOptions } from './connection.mjs';

export type Db = pg.Pool | pg.PoolClient;

let shared: pg.Pool | undefined;

/** The site's pool, opened on first use so that building needs no database. */
export function database(): pg.Pool {
  if (shared) return shared;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is not set.');
  shared = openPool(url, 5);
  return shared;
}

export function openPool(url: string, max: number): pg.Pool {
  const pool = new pg.Pool({ ...connectionOptions(url), max, connectionTimeoutMillis: 5_000 });
  // An idle connection that drops must not end the process. The next query opens a new one.
  const lost = (error: Error) => console.error('Database connection lost:', error.message);
  pool.on('error', lost);
  // The pool listens only to idle connections. One lost during a transaction would end the process.
  pool.on('connect', (client) => client.on('error', lost));
  return pool;
}

/** Runs `work` in one transaction: all of it happens, or none of it. */
export async function transaction<T>(pool: pg.Pool, work: (db: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('begin');
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch((rollbackError: Error) => {
      broken = rollbackError;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
