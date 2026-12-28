'use client';

import { useRouter } from 'next/navigation';
import { useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/Button';
import { request, useAction } from '@/components/live';
import { Stamp } from '@/components/Mark';
import { Question, useQuestion } from '@/components/Question';
import type { Offer } from '@/lib/opened';
import { count } from '@/lib/sentence';
import styles from './page.module.css';

interface Props {
  configured: boolean;
  /** What this device has opened before. */
  back: Offer[];
  /** Also true when it couldn't be looked up, so that it can still be forgotten. */
  remembers: boolean;
}

export default function Front({ configured, back, remembers }: Props) {
  const router = useRouter();
  const [forgotten, setForgotten] = useState(false);
  // They all have the same name. The latest comes first.
  const practices = back.filter(({ practice }) => practice);
  const practiceName = (id: string) => (practices.length === 1 ? 'your practice store' : id === practices[0]!.id ? 'your latest practice store' : 'an earlier practice store');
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
        {back.length > 0 && (
          <ul className={styles.back}>
            {back.map(({ id, name, practice, events, createdAt }, index) => (
              <li key={id}>
                {/* Not Link: that would fetch the address ahead of time, and it answers only a browser that opens it. */}
                <a className={index ? 'button' : 'button primary'} href={`/open/${id}`}>
                  Go back to {practice ? practiceName(id) : name}
                </a>
                <span className="quiet small">{count(events, 'event')}, {practice ? 'opened' : 'made'} <LocalTime at={createdAt} /></span>
              </li>
            ))}
          </ul>
        )}
        {configured ? (
          <>
            <Button primary={!back.length} busy={open.busy} onClick={open.run}>
              {open.busy ? 'Opening your store' : back.length ? 'Open a new practice store' : 'Open a practice store'}
            </Button>
            <p className="quiet small" role={open.error ? 'alert' : undefined}>
              {open.error ?? 'No account needed. The customers in it are made up.'}
            </p>
            {(remembers || forgotten) && <Forget done={forgotten} onDone={() => setForgotten(true)} />}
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

/** This device keeps the way back to what it opened. On a shared one that should be easy to end. */
function Forget({ done, onDone }: { done: boolean; onDone: () => void }) {
  const router = useRouter();
  const { asked, ask, leave, opener } = useQuestion<true>();
  const forget = useAction(async () => {
    await request('/api/forget', { method: 'POST' });
    leave();
    onDone();
    router.refresh();
  });
  // The button is gone by then, and the focus would be too.
  if (done) return <p ref={focusOnce} tabIndex={-1} role="status" className="small">Forgotten. This device offers nothing any more.</p>;
  if (!asked) return <p className="small">Not your computer? <Button ref={opener} className={styles.forget} onClick={() => ask(true)}>Forget what was opened here</Button></p>;
  return (
    <Question className={styles.question} label="Forget what was opened here" yes="Forget" no="Keep" busy={forget.busy} onYes={forget.run} onNo={leave}>
      Forget what was opened on this device? Nothing is deleted, but the links are then the only way back in.
      {forget.error && <span role="alert"> {forget.error}</span>}
    </Question>
  );
}

/** Kept outside, so that it runs when the line appears and not each time the page is drawn. */
const focusOnce = (line: HTMLElement | null) => line?.focus();

const never = () => () => {};

/** The server doesn't know her time zone, so it leaves the time to the browser. */
function LocalTime({ at }: { at: string }) {
  const text = useSyncExternalStore(never, () => new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }), () => '');
  return <time dateTime={at}>{text}</time>;
}
