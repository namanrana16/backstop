#!/usr/bin/env node
// Applies migrations/*.sql in name order, each once.
// Usage: npm run migrate            the live database (DATABASE_URL_DIRECT)
//        npm run migrate -- --test  the test database (TEST_DATABASE_URL)
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import pg from 'pg';
import { connectionOptions } from '../lib/connection.mjs';

const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url));
const LOCK = 727_001; // any fixed number: stops two people migrating at once

export async function migrate(connectionString, dir = MIGRATIONS) {
  const client = new pg.Client(connectionOptions(connectionString));
  await client.connect();
  const applied = [];
  try {
    await client.query('select pg_advisory_lock($1)', [LOCK]);
    await client.query(`create table if not exists schema_migrations (
      name text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    const { rows } = await client.query('select name, checksum from schema_migrations');
    const done = new Map(rows.map((row) => [row.name, row.checksum]));

    for (const name of (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort()) {
      const sql = (await readFile(`${dir}/${name}`, 'utf8')).replaceAll('\r\n', '\n');
      const checksum = createHash('sha256').update(sql).digest('hex');
      if (done.get(name) === checksum) continue;
      if (done.has(name)) throw new Error(`${name} was changed after it ran. Add a new migration instead.`);
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into schema_migrations (name, checksum) values ($1, $2)', [name, checksum]);
        await client.query('commit');
      } catch (error) {
        await client.query('rollback');
        throw new Error(`${name} failed and was rolled back: ${error.message}`);
      }
      applied.push(name);
    }
  } finally {
    await client.end();
  }
  return applied;
}

async function main() {
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  const variable = process.argv.includes('--test') ? 'TEST_DATABASE_URL' : 'DATABASE_URL_DIRECT';
  const url = process.env[variable];
  if (!url) throw new Error(`${variable} is not set. Add it to .env.local.`);
  const applied = await migrate(url);
  console.log(applied.length ? `Applied: ${applied.join(', ')}` : 'Nothing to apply.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
