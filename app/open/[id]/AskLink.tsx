'use client';

import { useState } from 'react';
import { Button } from '@/components/Button';
import { tokenFor } from '@/components/links';
import { useAction } from '@/components/live';
import styles from '../../page.module.css';

export default function AskLink({ id, later }: { id: string; later: boolean }) {
  const [pasted, setPasted] = useState('');
  const open = useAction(async () => {
    const token = await tokenFor(id, pasted);
    window.location.assign(`/w/${token}`);
    // Stay busy until the next page is here.
    await new Promise((resolve) => setTimeout(resolve, 5_000));
  });

  return (
    <main className={styles.page}>
      <p className={styles.name}>Backstop</p>
      <div className={styles.words}>
        <h1>{later ? "Backstop can't look this up right now." : 'Use your Backstop link once on this device.'}</h1>
        <p>
          {later
            ? 'Try again in a moment.'
            : 'After that, alerts open your workspace straight away here. Never had a link? Ask a teammate who uses Backstop, or whoever runs it.'}
        </p>
        <form className={styles.ask} onSubmit={(event) => { event.preventDefault(); if (!open.busy) open.run(); }}>
          <label htmlFor="link">Your Backstop link</label>
          {/* No name: a form sent before this page's script runs must not carry the link into an address. */}
          <input id="link" type="text" inputMode="url" autoComplete="off" autoCapitalize="off" spellCheck={false} placeholder="https://…/w/…"
            value={pasted} onChange={(event) => setPasted(event.target.value)}
            aria-invalid={open.error ? true : undefined} aria-describedby={open.error ? 'problem' : undefined} />
          {open.error && <p id="problem" role="alert">{open.error}</p>}
          <Button primary busy={open.busy} onClick={open.run}>{open.busy ? 'Opening' : 'Open'}</Button>
        </form>
        <p className="quiet small">
          Lost it? Whoever runs this Backstop can look it up. Asked again on the same phone? Slack and other apps may open links in a
          browser of their own, which asks once too.
        </p>
      </div>
    </main>
  );
}
