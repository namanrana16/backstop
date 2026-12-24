import type { DeliveryState } from '@/lib/types';
import styles from './Mark.module.css';

export type MarkState = DeliveryState | 'held' | 'trying';

const WORDS: Record<MarkState, string> = {
  accepted: 'Accepted',
  waiting: 'Waiting',
  sending: 'Sending',
  trying: 'Trying again',
  held: 'On hold',
  needs_you: 'Needs you',
  dismissed: 'Handled by you',
};

/** What a removed app was never given, or never took. Nobody handled it: the app was gone. */
export const NEVER_ACCEPTED = 'Never accepted';

/** A state, always as a shape and words, so it never depends on colour. */
export function Mark({ state, children, late }: { state: MarkState; children?: React.ReactNode; late?: boolean }) {
  return (
    <span className={`${styles.mark} ${styles[state]}`}>
      <svg className={styles.shape} viewBox="0 0 12 12" aria-hidden="true">
        {shapeOf(state)}
      </svg>
      <span>{children ?? (late && state === 'accepted' ? 'Accepted late' : WORDS[state])}</span>
    </span>
  );
}

function shapeOf(state: MarkState) {
  switch (state) {
    case 'accepted':
      return <path d="M1.5 6.5 4.5 9.5 10.5 2.5" fill="none" stroke="currentColor" strokeWidth="2" />;
    case 'needs_you':
      return <rect x="1" y="1" width="10" height="10" fill="currentColor" />;
    case 'dismissed':
      return <path d="M1 6h10" stroke="currentColor" strokeWidth="2" />;
    case 'held':
      return <path d="M3.5 1v10M8.5 1v10" stroke="currentColor" strokeWidth="2.5" />;
    default:
      return <circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" strokeWidth="2" />;
  }
}

/** The mark an app makes when it takes an event. The one loud thing on the page. */
export function Stamp({ children }: { children: React.ReactNode }) {
  return <span className={styles.stamp} data-stamp>{children}</span>;
}
