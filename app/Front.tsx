'use client';

import { useRouter } from 'next/navigation';
import { Button } from '@/components/Button';
import { request, useAction } from '@/components/live';
import { Stamp } from '@/components/Mark';
import styles from './page.module.css';

export default function Front({ configured }: { configured: boolean }) {
  const router = useRouter();
  const open = useAction(async () => {
    const { token } = await request<{ token: string }>('/api/workspaces', { method: 'POST' });
    router.push(`/w/${token}`);
    // Stay busy until the next page is here.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  });

  return (
    <main className={styles.page}>
      <p className={styles.name}>Backstop</p>
      <div className={styles.words}>
        <h1>Your server was down for 20 minutes. What did you miss?</h1>
        <p>
          Backstop takes the webhooks Stripe, Shopify and GitHub send you, keeps each one until your apps have it, and tells you
          which customers to write to.
        </p>
        {configured ? (
          <>
            <Button primary busy={open.busy} onClick={open.run}>
              {open.busy ? 'Opening your store' : 'Open a practice store'}
            </Button>
            <p className="quiet small" role={open.error ? 'alert' : undefined}>
              {open.error ?? 'No account needed. The customers in it are made up.'}
            </p>
          </>
        ) : (
          <p role="status">This deployment needs a database connection before you can open a practice store.</p>
        )}
      </div>

      <figure className={styles.docket}>
        <div className={`${styles.sheet} ${styles.white}`}>
          <span>Payment from Kavya Shah</span>
          <span className="quiet small">Order #1042, from Stripe</span>
        </div>
        <div className={`${styles.sheet} ${styles.canary}`}>
          <span>Orders app</span>
          <Stamp>Accepted 08:41</Stamp>
        </div>
        <div className={`${styles.sheet} ${styles.pink}`}>
          <span>Analytics app</span>
          <Stamp>Accepted 08:21</Stamp>
        </div>
        <figcaption className="quiet small">Example of one event, a copy for each app, stamped when the app takes it.</figcaption>
      </figure>
    </main>
  );
}
