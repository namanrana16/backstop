import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import { transaction } from './db';
import type { SourceKind } from './types';

/** An unguessable address part. It is the only key to a workspace, so 24 random bytes. */
export const newToken = () => randomBytes(24).toString('base64url');

/** Standard Webhooks secrets are 24 to 64 random bytes in base64 after "whsec_". */
export const newSecret = () => `whsec_${randomBytes(32).toString('base64')}`;

const SOURCES: { kind: SourceKind; name: string }[] = [
  { kind: 'stripe', name: 'Stripe' },
  { kind: 'shopify', name: 'Shopify' },
  { kind: 'github', name: 'GitHub' },
  { kind: 'custom', name: 'Custom' },
];

/** A private store with four senders and two pretend apps. Returns its token. */
export function createPracticeStore(pool: pg.Pool): Promise<string> {
  return transaction(pool, async (db) => {
    const token = newToken();
    const { rows } = await db.query<{ id: string }>(
      `insert into workspaces (token, name, practice) values ($1, 'Practice store', true) returning id`,
      [token],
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
