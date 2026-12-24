'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from './Button';

interface Props {
  /** What it is about, for a screen reader. */
  label: string;
  yes: string;
  no: string;
  onYes: () => void;
  onNo: () => void;
  busy?: boolean;
  disabled?: boolean;
  className?: string;
  children: ReactNode;
}

/** What is being asked, if anything, and the button that asks it. When the question goes, that button gets the focus back. */
export function useQuestion<T>() {
  const [asked, ask] = useState<T | null>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const wasAsked = useRef(false);
  // In an effect, because the button is back only after the page has been drawn without the question.
  useEffect(() => {
    if (asked === null && wasAsked.current) opener.current?.focus();
    wasAsked.current = asked !== null;
  }, [asked]);
  return { asked, ask, leave: () => ask(null), opener };
}

/** Asks before something that can't be taken back in one press. The safe answer has the focus, and Escape gives it. */
export function Question({ label, yes, no, onYes, onNo, busy, disabled, className, children }: Props) {
  return (
    <div
      className={className}
      role="group"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        // It would close the panel as well.
        event.stopPropagation();
        if (!busy) onNo();
      }}
    >
      <p>{children}</p>
      <Button primary busy={busy} disabled={disabled} onClick={onYes}>{yes}</Button>
      <Button autoFocus busy={busy} onClick={onNo}>{no}</Button>
    </div>
  );
}
