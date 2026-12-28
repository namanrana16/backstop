import { clock, retryOptions, type RequestError } from './live';
import styles from './Shell.module.css';

/** Says that the page is old, and why. Nothing while it is being kept up to date. */
export function Stale({ at, offline, error }: { at: string; offline: boolean; error?: RequestError }) {
  if (!offline && !error) return null;
  const why = offline ? "You're offline." : error!.status === 429 ? 'Too many requests.' : "Can't reach Backstop.";
  const next = offline ? "It updates by itself when you're back. Pages open again then too." : retryOptions.shouldRetryOnError(error!) ? 'Trying again.' : error!.message;
  return <p className={styles.stale} role="status">{`${why} This is how things stood at ${clock(at, true)}. ${next}`}</p>;
}
