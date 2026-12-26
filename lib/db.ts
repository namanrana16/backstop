import pg from 'pg';
import { connectionOptions } from './connection.mjs';
import { DATABASE_TIMEOUT_MS } from './engine/policy';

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

export function openPool(url: string, max: number, timeoutMs = DATABASE_TIMEOUT_MS): pg.Pool {
  // Without query_timeout, a connection that stays open but goes silent would be waited on for ever.
  const pool = new pg.Pool({ ...connectionOptions(url), max, connectionTimeoutMillis: 5_000, query_timeout: timeoutMs });
  // An idle connection that drops must not end the process. The next query opens a new one.
  const lost = (error: Error) => console.error('Database connection lost:', error.message);
  pool.on('error', lost);
  // The pool listens only to idle connections. One lost during a transaction would end the process.
  pool.on('connect', (client) => client.on('error', lost));
  return pool;
}

/** Runs `work` in one transaction: all of it happens, or none of it. */
export async function transaction<T>(pool: pg.Pool, work: (db: pg.PoolClient) => Promise<T>, mode: 'write' | 'snapshot' = 'write'): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    // If we vanish without a goodbye, the database ends the transaction itself and frees its locks.
    const begin = mode === 'snapshot' ? 'begin isolation level repeatable read read only' : 'begin';
    await client.query(`${begin}; set local idle_in_transaction_session_timeout = ${pool.options.query_timeout ?? DATABASE_TIMEOUT_MS}`);
    const result = await work(client);
    await client.query('commit');
    return result;
  } catch (error) {
    // A silent connection would only make the rollback wait as long again. Closing it does the same job.
    if (isTimeout(error)) broken = error;
    else await client.query('rollback').catch((rollbackError: Error) => {
      broken = rollbackError;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}

/** The driver gives this no code, only a message. */
const isTimeout = (error: unknown): error is Error => error instanceof Error && error.message === 'Query read timeout';

/** Postgres' own classes for a query that was wrong or lost a race. It answered, so it can be reached. */
const ANSWERED = /^(0A|22|23|40|42|55|P0)/;

/** Whether this error means that the database can't be used now, and not that one query was wrong. */
export const isUnreachable = (error: Error & { code?: string }) => !(error instanceof pg.DatabaseError && ANSWERED.test(error.code ?? ''));
