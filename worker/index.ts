import { openPool } from '../lib/db';
import { Worker } from './worker';

const { DATABASE_URL_DIRECT, PUBLIC_URL } = process.env;
if (!DATABASE_URL_DIRECT || !PUBLIC_URL) {
  console.error('The worker needs DATABASE_URL_DIRECT and PUBLIC_URL.');
  process.exit(1);
}

const pool = openPool(DATABASE_URL_DIRECT, 10);
const worker = new Worker(pool, PUBLIC_URL.replace(/\/$/, ''));

let stopping = false;
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  // Wrappers such as npm can pass the same signal on twice. The second must not cut the first short.
  process.on(signal, async () => {
    if (stopping) return;
    stopping = true;
    console.log('Stopping: finishing the requests already sent.');
    await worker.stop();
    await pool.end();
    process.exit(0);
  });
}

console.log('Worker started.');
await worker.run();
