'use client';

import { Button } from '@/components/Button';
import { useStore } from '@/components/Shell';
import styles from './now.module.css';

/**
 * What shows in place of a page that threw. The Shell around it, with its links and panel, still works.
 * Next.js offers a softer `retry`, but the data that broke the page is still cached, so it breaks again.
 */
export default function PageError() {
  const { token } = useStore();
  return (
    <section className={styles.lead} role="alert">
      <h1>This page couldn&apos;t be shown.</h1>
      <p className={styles.detail}>
        Something on it broke in your browser. Your events aren&apos;t affected: they are saved and sent on our side, not by this page.
      </p>
      <div className={styles.actions}>
        <Button primary onClick={() => window.location.reload()}>Load it again</Button>
        {/* Not Link: that does nothing when the broken page is the one it leads to. */}
        <a href={`/w/${token}`}>Now</a>
        <a href={`/w/${token}/events`}>All events</a>
      </div>
    </section>
  );
}
