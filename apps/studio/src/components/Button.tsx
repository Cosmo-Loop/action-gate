/**
 * Button. One component, six variants:
 *   primary    the ink block: the main action of a screen (Ask, Run all)
 *   secondary  an outline: everything else; with `pressed` it is a toggle and the pressed state is the ink block
 *   decide     the orange fill. It exists for one thing: a person deciding (confirm a command, promote a node)
 *   review     an orange frame: the way to such a decision (open what waits for a person)
 *   ghost      no frame: low-weight actions inside panels
 *   danger     a red label and a red outline, never a red fill: a destructive action (withdraw, delete, stop, close).
 *              It asks first, in the page. Red as a fill is a refusal or a failure and nothing else
 * States: hover, focus-visible, active and disabled come from the stylesheet; `loading` disables the button and shows a spinner.
 * An icon-only button (`icon`) is square and must carry `aria-label`.
 */
import type { ButtonHTMLAttributes, ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'decide' | 'review' | 'ghost' | 'danger';
export interface ButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'className'> {
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  /** Square, for a single icon. Give it an `aria-label`. */
  icon?: boolean;
  /** Makes the button a toggle and sets `aria-pressed`. */
  pressed?: boolean;
  /** Work started by this button is in flight: disabled, with a spinner before the label. */
  loading?: boolean;
  className?: string;
  children?: ReactNode;
}

export function Button({ variant = 'secondary', size = 'md', icon, pressed, loading, disabled, className = '', type = 'button', children, ...rest }: ButtonProps) {
  const cls = ['btn', `btn-${variant}`, size === 'sm' ? 'btn-sm' : '', icon ? 'btn-icon' : '', loading ? 'is-loading' : '', className].filter(Boolean).join(' ');
  return (
    <button type={type} disabled={disabled || loading} aria-pressed={pressed === undefined ? undefined : pressed} aria-busy={loading || undefined} className={cls} {...rest}>
      {loading && <span className="spin" aria-hidden="true" />}{children}
    </button>
  );
}
