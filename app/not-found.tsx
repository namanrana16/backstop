import type { Metadata } from 'next';
import { connection } from 'next/server';
import styles from './page.module.css';

export const metadata: Metadata = { title: 'No such page · Backstop' };

/** For an address that leads nowhere. A link into a store that is gone gets the store's own message instead. */
export default async function NotFound() {
  // Without this the page is made once, when the site is built. Its scripts and styles then can't carry the
  // nonce made for each request (proxy.ts), and the browser blocks them all.
  await connection();
  return (
    <main className={styles.page}>
      <p className={styles.name}>Backstop</p>
      <div className={styles.words}>
        <h1>There is no page here.</h1>
        <p>Check the address. If someone sent you the link, part of it may be missing.</p>
        <a href="/">Go to the front page</a>
      </div>
    </main>
  );
}
