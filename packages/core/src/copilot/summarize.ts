// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Shortening text the model and the grounding check will read — one rule for every place the core cuts a text:
 *  an observation summary (runAgent), the older observations of the model's copy and their inputs (compactHistory).
 *  A cut must never invent evidence. Two things could: half a token left at the end (98 of 98765, SHIPPED of SHIPPED_PARTIAL
 *  reads as a different value), and a figure written by the loop itself ("+6576 chars"). So a text is cut only where a token
 *  ends, the mark is a fixed literal without digits, and the number of characters left out is returned beside the text.
 ******************************************************************************/

/** The literal that ends a text the core has cut. It carries no digits and no fragment of the text. */
export const TRUNCATED = ' …[truncated]';

/** A token ends only next to whitespace or JSON punctuation: everything between two of these is one token (a number with its sign
 *  and decimals, a date, a code, a word in any script), so no rule about what a token looks like can be incomplete. */
const BOUNDARY = /[\s"{}[\],]/;
/** Three characters count as white space in a pattern although nothing is drawn for them and the grounding check removes them
 *  (9\uFEFF99 is read as 999): the zero-width no-break space, the vertical tab and the form feed. They do not end a token. */
const NOT_DRAWN = /[\u000B\u000C\uFEFF]/;
const isWhite = (ch: string | undefined) => ch !== undefined && !NOT_DRAWN.test(ch) && /\s/.test(ch);
const endsToken = (ch: string) => !NOT_DRAWN.test(ch) && BOUNDARY.test(ch);
const THREE_DIGITS = /^\d{3}(?!\d)/;
const SCALE_WORD = /^(?:hundred|thousand|lakh|million|crore|billion|trillion)/i;
/** A magnitude letter set apart from its number ("412 K", "412 bn"): the grounding check reads the two as one figure */
const SCALE_LETTER = /^(?:k|K|M|B|bn|mn)(?![\p{L}\p{N}_]|[-.][\p{L}\p{N}_])/u;
/** The East Asian magnitudes, in Hangul and in Chinese characters */
const KO_MAGNITUDE = /^[십백천만억조十百千万萬億亿兆]/;
/** The power of ten such a magnitude stands for: 십 백 천 alone, 만 억 조 alone or behind one of the three (천만) */
const KO_SMALL: Record<string, number> = { 십: 1, 백: 2, 천: 3, 十: 1, 百: 2, 千: 3 };
const KO_BIG: Record<string, number> = { 만: 4, 억: 8, 조: 12, 万: 4, 萬: 4, 億: 8, 亿: 8, 兆: 12 };
const koExp = (small: string | undefined, big: string | undefined) => (small ? KO_SMALL[small] : 0) + (big ? KO_BIG[big] : 0);
/** The magnitude a part of such a figure ends with, and the part that may follow it across white space */
const KO_HEAD = /([십백천十百千])?([만억조万萬億亿兆])$|([십백천十百千])$/;
const KO_NEXT = /^(\d{1,4})(?:([십백천十百千])?([만억조万萬億亿兆])|([십백천十百千]))/;
/** The parts of a date or time written out (2026년 12월 2일, the same in Chinese characters, "2026. 12. 2.", 10시 30분): a part
 *  and the part that follows it */
const DATE_PART = /\d[년월시분年月時时点分.]$/;
const DATE_NEXT = /^\d{1,2}[월일분초月日分秒.]/;
const DAY = /\d(?:st|nd|rd|th)?$/;
const MONTH_NAME = /^(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)/;

/** Where to try next when a cut before index `i` would split a token; `i` itself when the cut is fine. */
function retreat(s: string, i: number): number {
  const a = s[i - 1], b = s[i];
  // A comma between digit groups is a thousands separator, not JSON punctuation: "1,234" must not be left as "1" or "1,"
  if (b === ',' && /\d/.test(a) && THREE_DIGITS.test(s.slice(i + 1, i + 5))) return i - 1;
  if (a === ',' && i >= 2 && /\d/.test(s[i - 2]) && THREE_DIGITS.test(s.slice(i, i + 4))) return i - 1;
  // White space does not always end a token either. A single space between digit groups groups them ("1 000 000", with any
  // kind of space — tabs and runs of spaces lay out columns of separate values), and a figure is one with the word or letter
  // that multiplies it, whatever white space lies between ("412 thousand", "412 K", "412 만", "3억 5천만"): what a cut there
  // left behind would be a different number. `from`..`to` is the run of white space the cut falls into; a cut that may not fall there
  // moves in front of the figure
  let from = i, to = i;
  while (from > 0 && isWhite(s[from - 1])) from--;
  while (to < s.length && isWhite(s[to])) to++;
  if (to > from && from > 0) {
    const before = s[from - 1], after = s.slice(to, to + 9);
    const oneSpace = to - from === 1 && !/[\t\n\r]/.test(s[from]);
    if (/\d/.test(before) && ((oneSpace && THREE_DIGITS.test(after)) || SCALE_WORD.test(after) || SCALE_LETTER.test(after) || KO_MAGNITUDE.test(after))) return from - 1;
    // "3억 5천만" is one figure: a part belongs to the part before it when its magnitude is smaller and its digits fit under
    // that one — the grounding check adds up exactly these. "1만 2만 3만" are three figures, and a cut may fall between them
    const head = KO_HEAD.exec(s.slice(Math.max(0, from - 2), from));
    const next = head ? KO_NEXT.exec(after) : null;
    if (head && next) {
      const high = koExp(head[1] ?? head[3], head[2]), low = koExp(next[2] ?? next[4], next[3]);
      if (low < high && next[1].length <= high - low) return from - 1;
    }
    // …and a date or a time written out in parts is one token too: what is left of "2026년 12월 2일" must not read as 2026,
    // nor what is left of "2 Dec 2026" as 2
    if (oneSpace && DATE_PART.test(s.slice(Math.max(0, from - 2), from)) && DATE_NEXT.test(after)) return from - 1;
    if (oneSpace && DAY.test(s.slice(Math.max(0, from - 3), from)) && MONTH_NAME.test(after)) return from - 1;
  }
  return !endsToken(a) && !endsToken(b) ? i - 1 : i;
}

/** Cut `s` to at most `max` characters, the mark included, at a token boundary. A text within the limit is returned as it is.
 *  `omitted` is the number of characters left out; it is kept out of the text on purpose (a number written by the core must not
 *  be mistaken for part of the text). A single token longer than the limit is dropped whole, which can leave the mark alone —
 *  the mark is never shortened, so for a `max` below its length (or one that is not a number) the result is the mark. Linear in
 *  `max`: every character is looked at a bounded number of times on the way back to a boundary. */
export function cutAtTokenBoundary(s: string, max: number): { text: string; omitted?: number } {
  if (s.length <= max) return { text: s };
  // `room > 0` is false for NaN as well: a limit that is not a number leaves the mark alone, like any limit too small for it
  const room = Math.floor(max) - TRUNCATED.length;
  let cut = room > 0 ? room : 0;
  for (let next = cut > 0 ? retreat(s, cut) : cut; next !== cut; next = cut > 0 ? retreat(s, cut) : cut) cut = Math.max(0, next);
  return { text: s.slice(0, cut) + TRUNCATED, omitted: s.length - cut };
}

/** Turn an action result into the text an observation carries (what the model sees and what claims are checked against):
 *  the value's JSON, or the string itself. A text longer than `max` characters is cut at a token boundary — never in the middle
 *  of a number, a date, a code or a word — and ends with the literal ` …[truncated]`; the summary is then at most `max`
 *  characters, mark included, and `omitted` says how many characters were left out (the loop's figure, not the action's).
 *  Never throws: a value JSON cannot express (a cycle) becomes a fixed text, a BigInt is written as its digits.
 *  @param max longest summary in characters. @default 4000 (also used when `max` is not a finite number of at least 1) */
export function summarizeObservation(value: unknown, max = 4000): { summary: string; omitted?: number } {
  let s: string | undefined;
  try { s = typeof value === 'string' ? value : JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)); }
  catch { return { summary: '[result could not be serialised]' }; }
  if (s === undefined) s = 'undefined';
  const limit = typeof max === 'number' && Number.isFinite(max) && max >= 1 ? Math.floor(max) : 4000;
  const { text, omitted } = cutAtTokenBoundary(s, limit);
  return omitted === undefined ? { summary: text } : { summary: text, omitted };
}
