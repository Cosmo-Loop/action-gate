/**
 * A panel whose width a person sets by dragging the divider before it: the arithmetic, and the place the width is kept.
 * The divider itself is components/Splitter.tsx.
 */

/** The narrowest the panel can be read at, the widest it is useful at, and the width it has until a person changes it. */
export interface SplitRange { min: number; max: number; base: number }

/** A width within the range, and never more than `room` (what the layout can give: the other side needs its share). */
export const clampSplit = (px: number, r: SplitRange, room = Infinity): number => Math.round(Math.max(r.min, Math.min(r.max, Math.max(r.min, room), Number.isFinite(px) ? px : r.base)));

/** One press of an arrow moves the divider by this much; with Shift, by four times as much. */
export const SPLIT_STEP = 16;
/**
 * What a key does to the width of the panel after the divider, as a window splitter does: Left moves the divider left
 * (the panel grows), Right moves it right, Home gives the panel its least, End its most, Enter the width it had before
 * anyone changed it. null for any other key.
 */
export function splitKey(key: string, shift: boolean, cur: number, r: SplitRange, room = Infinity): number | null {
  const step = SPLIT_STEP * (shift ? 4 : 1);
  if (key === 'ArrowLeft') return clampSplit(cur + step, r, room);
  if (key === 'ArrowRight') return clampSplit(cur - step, r, room);
  if (key === 'Home') return clampSplit(r.min, r, room);
  if (key === 'End') return clampSplit(r.max, r, room);
  if (key === 'Enter') return clampSplit(r.base, r, room);
  return null;
}

/** The width a person left the panel at, or the base width. Storage is a convenience: without it the width lasts for the visit. */
export function readSplit(key: string, r: SplitRange): number {
  try { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? clampSplit(v, r) : r.base; } catch { return r.base; }
}
export function saveSplit(key: string, px: number): void {
  try { localStorage.setItem(key, String(Math.round(px))); } catch { /* the width lasts for this visit */ }
}
