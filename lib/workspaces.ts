import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { Problem } from './api';
import { transaction } from './db';
import { STORES_PER_VISITOR_A_DAY, STORES_PER_WINDOW, STORES_WINDOW_MINUTES } from './engine/policy';
import type { SourceKind } from './types';

/** An unguessable address part. It is the only key to a workspace, so 20 random bytes. */
export const newToken = () => randomBytes(20).toString('hex');

/** Standard Webhooks secrets are 24 to 64 random bytes in base64 after "whsec_". */
export const newSecret = () => `whsec_${randomBytes(32).toString('base64')}`;

const SOURCES: { kind: SourceKind; name: string }[] = [
  { kind: 'stripe', name: 'Stripe' },
  { kind: 'shopify', name: 'Shopify' },
  { kind: 'github', name: 'GitHub' },
  { kind: 'custom', name: 'Custom' },
];

/** A private store with four senders and two pretend apps. Returns its token, or throws a Problem at a limit. */
export function createPracticeStore(pool: pg.Pool, visitor: string | null = null): Promise<string> {
  return transaction(pool, async (db) => {
    // Once before queuing for the lock, so that a flood that is refused anyway doesn't hold up the others.
    await checkLimits(db, visitor);
    // One store opens at a time, so that two presses can't both be the tenth.
    await db.query(`select pg_advisory_xact_lock(hashtext('open a practice store'))`);
    await checkLimits(db, visitor);
    const token = newToken();
    const { rows } = await db.query<{ id: string }>(
      `insert into workspaces (token, name, practice, visitor) values ($1, 'Practice store', true, $2) returning id`,
      [token, visitor],
    );
    const workspaceId = rows[0]!.id;
    for (const { kind, name } of SOURCES) {
      await db.query(`insert into sources (workspace_id, kind, name, token, secret) values ($1, $2, $3, $4, $5)`, [
        workspaceId, kind, name, newToken(), kind === 'custom' ? null : newSecret(),
      ]);
    }
    await db.query(
      `insert into apps (workspace_id, name, signing_secret, colour, customers_notice, practice_mode, created_at)
       values ($1, 'Orders app', $2, 'canary', true, 'working', now()),
              ($1, 'Analytics app', $3, 'pink', false, 'working', now() + interval '1 millisecond')`,
      [workspaceId, newSecret(), newSecret()],
    );
    return token;
  });
}

async function checkLimits(db: pg.PoolClient, visitor: string | null) {
  const { rows } = await db.query<{ recent: number; theirs: number }>(
    `select (select count(*)::int from workspaces where practice and created_at > now() - make_interval(mins => $1)) as recent,
            (select count(*)::int from workspaces where practice and visitor = $2 and created_at > now() - interval '24 hours') as theirs`,
    [STORES_WINDOW_MINUTES, visitor],
  );
  if (rows[0]!.theirs >= STORES_PER_VISITOR_A_DAY) {
    throw new Problem(429, `You've opened ${STORES_PER_VISITOR_A_DAY} practice stores from this connection in the last 24 hours. Go back to one of them, or try again tomorrow.`);
  }
  if (rows[0]!.recent >= STORES_PER_WINDOW) {
    throw new Problem(429, `Too many practice stores were opened in the last ${STORES_WINDOW_MINUTES} minutes. Try again in a few minutes.`);
  }
}
