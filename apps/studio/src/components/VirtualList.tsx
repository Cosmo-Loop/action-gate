/**
 * VirtualList — a list of rows of one height that draws only the rows in view, so that ten thousand nodes cost what forty do.
 * It is a listbox: one tab stop, the arrow keys (and Home, End, Page Up, Page Down) move the choice, and the choice follows
 * the keyboard. A pointer picks a row by clicking it. The chosen row carries `aria-selected` and the 2 px ink bar.
 *
 *   <VirtualList items={rows} rowHeight={48} keyOf={(n) => n.id} selected={id} onSelect={(n) => open(n.id)} label="Nodes"
 *     render={(n) => <NodeRow n={n} />} />
 *
 * The list fills its parent, which must have a height (a flex child with min-height: 0, or a fixed height).
 */
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

export interface VirtualListProps<T> {
  items: readonly T[];
  /** The height of every row, in px */
  rowHeight: number;
  keyOf: (item: T) => string;
  render: (item: T, index: number) => ReactNode;
  /** The key of the chosen row */
  selected?: string | null;
  /** `via` tells a click from a key, so a screen can bring the detail into view after a click on a narrow screen */
  onSelect: (item: T, via: 'pointer' | 'key') => void;
  /** The accessible name of the list */
  label: string;
  /** Rows drawn beyond each edge of the view */
  overscan?: number;
  /** Set while the rows are being replaced */
  busy?: boolean;
  /** Extra class for a row, e.g. a mark for a row that waits for a person */
  rowClass?: (item: T) => string | undefined;
}

/** The first and last row to draw (inclusive) for a scroll position. Exported for the test. */
export function windowOf(scrollTop: number, viewHeight: number, rowHeight: number, count: number, overscan: number): { first: number; last: number } {
  if (count === 0 || rowHeight <= 0) return { first: 0, last: -1 };
  const first = Math.max(0, Math.floor(scrollTop / rowHeight) - overscan);
  const last = Math.min(count - 1, Math.ceil((scrollTop + Math.max(viewHeight, rowHeight)) / rowHeight) - 1 + overscan);
  return { first, last };
}

export function VirtualList<T>({ items, rowHeight, keyOf, render, selected, onSelect, label, overscan = 6, busy, rowClass }: VirtualListProps<T>) {
  const box = useRef<HTMLDivElement>(null);
  const uid = useId();
  const [top, setTop] = useState(0);
  const [height, setHeight] = useState(0);
  const frame = useRef(0);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => setHeight(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  const onScroll = useCallback(() => {
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => { if (box.current) setTop(box.current.scrollTop); });
  }, []);

  const count = items.length;
  const selIndex = selected == null ? -1 : items.findIndex((x) => keyOf(x) === selected);
  // a shorter list (a new filter) cannot keep a scroll position beyond its end
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const max = Math.max(0, count * rowHeight - el.clientHeight);
    if (el.scrollTop > max) { el.scrollTop = max; setTop(max); }
  }, [count, rowHeight]);

  const reveal = (i: number) => {
    const el = box.current;
    if (!el) return;
    const y = i * rowHeight;
    if (y < el.scrollTop) el.scrollTop = y;
    else if (y + rowHeight > el.scrollTop + el.clientHeight) el.scrollTop = y + rowHeight - el.clientHeight;
    setTop(el.scrollTop);
  };
  // the chosen row is brought into view when the choice arrives from outside (a deep link, a link of the detail)
  const lastSel = useRef<string | null | undefined>(undefined);
  useLayoutEffect(() => {
    if (selIndex >= 0 && lastSel.current !== selected) reveal(selIndex);
    if (selIndex >= 0 || selected == null) lastSel.current = selected;
  }, [selected, selIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (i: number) => {
    if (count === 0) return;
    const n = Math.max(0, Math.min(count - 1, i));
    reveal(n);
    lastSel.current = keyOf(items[n]);
    onSelect(items[n], 'key');
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const page = Math.max(1, Math.floor((box.current?.clientHeight ?? rowHeight) / rowHeight) - 1);
    const at = selIndex;
    const to = e.key === 'ArrowDown' ? at + 1 : e.key === 'ArrowUp' ? (at < 0 ? 0 : at - 1) : e.key === 'Home' ? 0 : e.key === 'End' ? count - 1
      : e.key === 'PageDown' ? (at < 0 ? 0 : at) + page : e.key === 'PageUp' ? (at < 0 ? 0 : at) - page : null;
    if (to === null) return;
    e.preventDefault();
    move(to);
  };

  const { first, last } = windowOf(top, height, rowHeight, count, overscan);
  const rows: ReactNode[] = [];
  for (let i = first; i <= last; i++) {
    const it = items[i];
    const k = keyOf(it);
    const sel = k === selected;
    rows.push(
      <div key={k} id={`${uid}-${i}`} role="option" aria-selected={sel} aria-posinset={i + 1} aria-setsize={count}
        className={`vl-row${sel ? ' is-sel' : ''}${rowClass?.(it) ? ` ${rowClass(it)}` : ''}`} style={{ height: rowHeight }}
        onClick={() => { lastSel.current = k; onSelect(it, 'pointer'); box.current?.focus({ preventScroll: true }); }}>
        {render(it, i)}
      </div>,
    );
  }
  const active = selIndex >= first && selIndex <= last ? `${uid}-${selIndex}` : undefined;

  return (
    <div ref={box} className="vl" role="listbox" tabIndex={0} aria-label={label} aria-busy={busy || undefined} aria-activedescendant={active}
      onScroll={onScroll} onKeyDown={onKeyDown}>
      <div className="vl-pad" role="presentation" style={{ height: count * rowHeight }}>
        <div className="vl-win" role="presentation" style={{ transform: `translateY(${first * rowHeight}px)` }}>{rows}</div>
      </div>
    </div>
  );
}
