import type pg from 'pg';
import { afterAll, beforeEach } from 'vitest';
import { openPool } from '@/lib/db';
import type { SourceKind } from '@/lib/types';
import { createPracticeStore } from '@/lib/workspaces';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('TEST_DATABASE_URL is not set. Tests need a real Postgres they may wipe.');
if (url === process.env.DATABASE_URL_DIRECT) throw new Error('The test database is the live one. Tests wipe it.');

export interface Store {
  workspaceId: string;
  token: string;
  sources: Record<SourceKind, { id: string; token: string; secret: string | null }>;
  orders: string;
  analytics: string;
}

/** One pool per test file, with every table emptied before each test. */
export function useDatabase(): pg.Pool {
  const pool = openPool(url!, 10);
  beforeEach(async () => {
    await pool.query('truncate workspaces, worker_status cascade');
  });
  afterAll(() => pool.end());
  return pool;
}

export async function createStore(pool: pg.Pool): Promise<Store> {
  const token = await createPracticeStore(pool);
  const { rows: sources } = await pool.query(
    `select s.*, w.id as workspace from sources s join workspaces w on w.id = s.workspace_id where w.token = $1`, [token]);
  const { rows: apps } = await pool.query(
    `select a.id, a.name from apps a join workspaces w on w.id = a.workspace_id where w.token = $1`, [token]);
  return {
    workspaceId: sources[0].workspace,
    token,
    sources: Object.fromEntries(sources.map((s) => [s.kind, { id: s.id, token: s.token, secret: s.secret }])) as Store['sources'],
    orders: apps.find((app) => app.name === 'Orders app').id,
    analytics: apps.find((app) => app.name === 'Analytics app').id,
  };
}

const TIMES: Record<string, string[]> = {};

/**
 * Lets time pass without waiting: every stored time moves into the past.
 * The database clock itself is never faked, so the code under test runs unchanged.
 */
export async function elapse(pool: pg.Pool, seconds: number): Promise<void> {
  if (!Object.keys(TIMES).length) {
    const { rows } = await pool.query(
      `select table_name, column_name from information_schema.columns
       where table_schema = 'public' and data_type = 'timestamp with time zone' and table_name <> 'schema_migrations'`);
    for (const { table_name, column_name } of rows) (TIMES[table_name] ??= []).push(column_name);
  }
  for (const [table, columns] of Object.entries(TIMES)) {
    const changes = columns.map((column) => `${column} = ${column} - make_interval(secs => $1)`).join(', ');
    await pool.query(`update ${table} set ${changes}`, [seconds]);
  }
}
