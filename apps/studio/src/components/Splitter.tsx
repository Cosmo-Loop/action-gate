/**
 * Splitter — the divider a person drags to give the panel after it more or less room. It stands in the gap between the
 * two sides and draws nothing until the pointer or the keyboard is on it.
 *  · Pointer: drag; double-click gives the panel the width it had before anyone changed it.
 *  · Keyboard (it is a tab stop, a `separator` with a value): Left and Right move it, with Shift farther; Home and End
 *    give the panel its least and its most; Enter resets.
 * The panel never takes more than three fifths of the two sides together. The parent lays the sides out (the Graph screen
 * sets a CSS variable from `value`); `onCommit` is called when a change is finished, to keep the width.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { clampSplit, splitKey, type SplitRange } from '../lib/split';

export interface SplitterProps {
  /** the width of the panel after the divider, in CSS pixels */
  value: number;
  range: SplitRange;
  onChange(px: number): void;
  onCommit?(px: number): void;
  /** what the divider sets, for assistive technology: "Width of the node panel" */
  label: string;
  /** the id of the panel it sets */
  controls?: string;
  className?: string;
}
/** The share of both sides the panel may take. */
export const SPLIT_SHARE = 0.6;

export function Splitter({ value, range, onChange, onCommit, label, controls, className = '' }: SplitterProps) {
  const ref = useRef<HTMLDivElement>(null); const dragging = useRef(false); const [on, setOn] = useState(false);
  const sides = () => ref.current?.parentElement?.getBoundingClientRect() ?? null;
  const room = () => { const b = sides(); return b ? b.width * SPLIT_SHARE : Infinity; };
  /** the width the panel has when the middle of the divider is under the pointer */
  const at = (clientX: number): number => { const b = sides(), own = ref.current?.offsetWidth ?? 0; return b ? clampSplit(b.right - clientX - own / 2, range, b.width * SPLIT_SHARE) : value; };
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault(); try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* a synthetic pointer has nothing to capture */ }
    dragging.current = true; setOn(true);
  };
  const move = (e: PointerEvent<HTMLDivElement>) => { if (dragging.current) onChange(at(e.clientX)); };
  const up = (e: PointerEvent<HTMLDivElement>, kept: boolean) => {
    if (!dragging.current) return; dragging.current = false; setOn(false);
    const px = kept ? at(e.clientX) : value; onChange(px); onCommit?.(px);
  };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const next = splitKey(e.key, e.shiftKey, value, range, room()); if (next === null) return;
    e.preventDefault(); onChange(next); onCommit?.(next);
  };
  const reset = () => { const px = clampSplit(range.base, range, room()); onChange(px); onCommit?.(px); };
  return (
    <div ref={ref} className={`split${on ? ' is-on' : ''}${className ? ` ${className}` : ''}`} role="separator" aria-orientation="vertical" aria-label={label} aria-controls={controls}
      aria-valuemin={range.min} aria-valuemax={range.max} aria-valuenow={value} aria-valuetext={`${value} pixels`} tabIndex={0} title="Drag to resize · double-click resets"
      onPointerDown={down} onPointerMove={move} onPointerUp={(e) => up(e, true)} onPointerCancel={(e) => up(e, false)} onDoubleClick={reset} onKeyDown={key} />
  );
}
