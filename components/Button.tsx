import type { ButtonHTMLAttributes, Ref } from 'react';

interface Props extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  ref?: Ref<HTMLButtonElement>;
  primary?: boolean;
  /** Something is under way. The button keeps the keyboard focus, which `disabled` would drop. */
  busy?: boolean;
}

export function Button({ primary, busy, className, onClick, ...rest }: Props) {
  return (
    <button
      type="button"
      {...rest}
      className={['button', primary && 'primary', className].filter(Boolean).join(' ')}
      aria-disabled={busy || undefined}
      onClick={busy ? undefined : onClick}
    />
  );
}
