import { useMemo } from 'react';
import { indentJson } from '@/lib/indent';
import styles from './event.module.css';

const PREVIEW_LIMIT = 300_000;

export function PayloadPreview({ body, wrap }: { body: string; wrap: boolean }) {
  const { text, cut } = useMemo(() => indentJson(body, PREVIEW_LIMIT), [body]);
  if (!body) return <p>The body was empty.</p>;
  return (
    <>
      <pre className={wrap ? styles.wrapped : undefined} tabIndex={0} aria-label="Payload">
        {text}
      </pre>
      {cut && <p>That is the start. &ldquo;Copy the original&rdquo; gives you all of it.</p>}
    </>
  );
}
