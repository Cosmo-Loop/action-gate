/**
 * One tab stop for a long list of buttons. The event log can hold hundreds of node ids and the run history dozens of runs:
 * as tab stops of their own they would stand between the keyboard and everything after them. So the list is a single stop,
 * and inside it the arrow keys (and Home and End) move the focus from one button to the next; Enter and Space act on the
 * focused one as on any button. The buttons carry tabIndex -1, except the one the list is entered at when it names one.
 */
import type { KeyboardEvent } from 'react';

/** Which button the keys move to: from `at` (-1: none of them has the focus) among `n`, or null when the key is not ours. */
export function roveTo(key: string, at: number, n: number): number | null {
  if (n === 0) return null;
  switch (key) {
    case 'ArrowDown': return Math.min(n - 1, at + 1);
    case 'ArrowUp': return at < 0 ? n - 1 : Math.max(0, at - 1);
    case 'Home': return 0;
    case 'End': return n - 1;
    default: return null;
  }
}

/** A keydown handler for the container of the list; `selector` names its buttons. */
export const rove = (selector: string) => (e: KeyboardEvent<HTMLElement>): void => {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>(selector)];
  const next = roveTo(e.key, items.indexOf(document.activeElement as HTMLElement), items.length);
  if (next === null) return;
  e.preventDefault();
  items[next].focus();
};
