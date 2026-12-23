import styles from './event.module.css';

const PREVIEW_LIMIT = 300_000;

/** Parsing JSON here would round large numeric ids and change the sender's text. */
export function PayloadPreview({ body, wrap }: { body: string; wrap: boolean }) {
  if (!body) return <p>The body was empty.</p>;
  return (
    <>
      <pre className={wrap ? styles.wrapped : undefined} tabIndex={0} aria-label="Payload">
        {body.slice(0, PREVIEW_LIMIT)}
      </pre>
      {body.length > PREVIEW_LIMIT && <p>That is the start. &ldquo;Copy the original&rdquo; gives you all of it.</p>}
    </>
  );
}
