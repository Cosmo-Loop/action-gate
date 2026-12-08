/**
 * Long ids and titles on one line: one rule for every screen.
 *   · A long id is cut in the middle. Both ends tell ids apart: the namespace at the head, the section at the tail
 *     (`agdoc/section/api.md-s2` and `…-s5` differ only in their last characters).
 *   · A title written as a path, "A › B › C", keeps its last part: the heading the node is about.
 *   · The whole text is always in the title attribute of whatever shows the cut one.
 * Two forms of the same rule:
 *   middleEllipsis            a string of at most `max` characters, where width is counted in characters (a canvas label,
 *                             a line of a log, a title attribute)
 *   splitMiddle, splitTitle   the head that gives way and the tail that stays, for the MidEllipsis component
 *                             (components/MidEllipsis.tsx), where the width is whatever the layout leaves
 */

/** An id too long for its place keeps its head and its tail, where the telling parts are. */
export function middleEllipsis(s: string, max: number): string {
  if (s.length <= max) return s;
  const head = Math.max(4, Math.min(10, Math.floor((max - 1) * 0.38))); const tail = Math.max(4, max - 1 - head);
  return `${s.slice(0, head)}…${s.slice(s.length - tail)}`;
}

/** How many characters of an id's end always stay on screen. */
export const TAIL_CHARS = 14;
const SEPARATOR = /[-/._:#]/;

/** An id as the part that may give way and the part that stays. The tail starts at a separator when one is near, so that
 *  it does not begin inside a word. An id too short to need it comes back whole, as the head. */
export function splitMiddle(s: string, tail = TAIL_CHARS): { head: string; tail: string } {
  if (s.length <= tail + 4) return { head: s, tail: '' };
  let at = s.length - tail;
  for (let i = at; i < at + 5 && i < s.length - 4; i++) if (SEPARATOR.test(s[i]!)) { at = i; break; }
  return { head: s.slice(0, at), tail: s.slice(at) };
}

/** The separator of a title written as a path of headings. */
export const TITLE_SEPARATOR = ' › ';

/** The last part of a title "A › B › C": the heading the node is about. A title without a path is its own last part. */
export function lastPart(title: string): string {
  const at = title.lastIndexOf(TITLE_SEPARATOR);
  return at < 0 ? title : title.slice(at + TITLE_SEPARATOR.length);
}

/** A title as the path that may give way and the last part that stays (with the separator that leads to it). */
export function splitTitle(title: string): { head: string; tail: string } {
  const at = title.lastIndexOf(TITLE_SEPARATOR);
  return at < 0 ? { head: title, tail: '' } : { head: title.slice(0, at), tail: title.slice(at) };
}

/** A count with its noun: `1 claim`, `2 claims`. */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
