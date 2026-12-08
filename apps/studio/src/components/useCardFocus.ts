/**
 * Focus is not lost when a card changes state. The control a person pressed is often gone a moment later (Confirm is
 * disabled while the command runs, Dismiss is replaced by Undo, a decision step closes), and the browser then drops the
 * focus to the document: the next Tab starts from the top of the page.
 *
 * `useCardFocus(state)` returns a ref for the card (give the card `tabIndex={-1}`). When `state` changes, and the focus was
 * inside the card or has just been dropped to the document, the card itself takes it: a screen reader reads the card's new
 * name, and the next Tab reaches the card's new first action. A person who moved on to another control keeps their place.
 * Nothing happens on the first render: a card that appears takes the focus only where its owner says so.
 */
import { useEffect, useRef, type RefObject } from 'react';

/** Whether a card may take the focus now: it was inside the card, or nowhere. */
export function mayTakeFocus(card: { contains(n: Node | null): boolean } | null, active: Element | null, body: Element | null): boolean {
  if (!card) return false;
  return !active || active === body || card.contains(active);
}

export function useCardFocus<T extends HTMLElement = HTMLElement>(state: string): RefObject<T | null> {
  const ref = useRef<T | null>(null);
  const prev = useRef(state);
  useEffect(() => {
    if (prev.current === state) return;
    prev.current = state;
    const el = ref.current;
    if (mayTakeFocus(el, document.activeElement, document.body)) el!.focus({ preventScroll: true });
  }, [state]);
  return ref;
}
