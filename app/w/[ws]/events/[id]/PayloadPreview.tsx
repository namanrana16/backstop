import { useMemo } from 'react';
import { indentJson } from '@/lib/indent';
import styles from './event.module.css';

const PREVIEW_LIMIT = 300_000;

export function PayloadPreview({ body, wrap }: { body: string; wrap: boolean }) {
  const shown = useMemo(() => indentJson(body), [body]);
  if (!body) return <p>The body was empty.</p>;
  return (
    <>
      <pre className={wrap ? styles.wrapped : undefined} tabIndex={0} aria-label="Payload">
        {shown.slice(0, PREVIEW_LIMIT)}
      </pre>
      {shown.length > PREVIEW_LIMIT && <p>That is the start. &ldquo;Copy the original&rdquo; gives you all of it.</p>}
    </>
  );
}
