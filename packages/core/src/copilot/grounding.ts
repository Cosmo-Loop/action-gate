// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Observation grounding — the lexical reader behind `obs:N` citations.
 *  A sentence that cites an observation is accepted only when what it states can be found in what the action returned. This
 *  module reads both texts into tokens by the same rules and compares them; it knows nothing about the loop, the catalogue or
 *  the model. The loop (./agent) decides which text counts as evidence for a claim and what a verdict means for the answer.
 *  · Deterministic and lexical: the same two texts give the same verdict on every run. It establishes presence — this number,
 *    date, status or code is in that result — never meaning.
 *  · Deny-side: a token the reader cannot compare (characters that look like digits or Latin letters and are not, figures in
 *    a form it does not read) never counts as found. Where the evidence is real but ambiguous, the verdict is soft and the
 *    loop hands the sentence to a person instead of accepting or dropping it.
 *  · What it does not recognise is not waved through. A figure is a plain number only when what touches it is something the
 *    reader knows — nothing, a sign, a unit from a short closed list, a magnitude it can scale; a status in an observation is
 *    a whole value only where it stands free. Anything else beside a figure or a status puts the sentence in doubt. Where no
 *    rule can tell (numbers written in words, words between the parts of a figure, languages it does not read) nothing is
 *    read at all, and docs/LIMITS.md says so.
 *  · Linear: the observation is read once into an index, and a claim token is looked up, never searched for.
 ******************************************************************************/

/** Canonical number form — "45.0"→"45", "007"→"7", sign kept. Numbers with more digits than 2^53 allows are left as-is (precision loss would make different numbers equal) */
const canonNum = (t: string) => (t.replace(/[-.]/g, '').length > 15 ? t : String(Number(t)));

// Both sides are read as tokens, by the same reader (scan): every digit and every letter of a text belongs to exactly one token —
// a number, an ISO date, a numeric chain, a word or code — so none escapes the check by sitting next to punctuation, and a
// sentence that quotes a result reads the same way the result does. The observation is read once into sets (ObsIndex); a claim
// token is then looked up as a whole token, never searched for as a substring.

/** Superscript and subscript digits and vulgar fractions. NFKC would write them as plain digits glued to their neighbours (10² as
 *  102, 3½ as 31⁄2), so they are kept as they are: a claim that holds one holds a character the check cannot compare. */
const GLUED_NUMERIC = /[\u00B2\u00B3\u00B9\u2070-\u2079\u2080-\u2089\u00BC-\u00BE\u2150-\u215F\u2189]/;
const NOT_GLUED_NUMERIC = /[^\u00B2\u00B3\u00B9\u2070-\u2079\u2080-\u2089\u00BC-\u00BE\u2150-\u215F\u2189]+/g;
/** Characters a renderer draws nothing for: default-ignorable code points (zero-width and format characters, variation selectors,
 *  the combining grapheme joiner, Hangul fillers) and every control character but tab, line feed and carriage return (a
 *  vertical tab or a form feed between two digits is not a space anybody sees). */
const UNSEEN = /[\p{Default_Ignorable_Code_Point}\p{Cf}\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/gu;
/** Characters that are removed with the rest of UNSEEN although a person may see something else than the text without them:
 *  the direction controls (embeddings, overrides and isolates) change the order in which what follows is drawn — behind a
 *  right-to-left override "412" is drawn as 214 — and a Hangul filler is drawn as a blank by some fonts and as nothing by
 *  others ("48.2", a filler, "PASS" may read "48.2 PASS"). What is compared is then not what is shown, and no rule says which:
 *  the reader of a claim reports them (see readClaim). */
const DRAWN_OTHERWISE = /[\u202A-\u202E\u2066-\u2069\u115F\u1160\u3164\uFFA0]/g;
const DASHES = /[\p{Pd}\u2212\u2796\u02D7\u2043]/gu;
const LONG_DASH = '\u2014';
const LONG_DASHES = new Set(['\u2014', '\u2015', '\u2E3A', '\u2E3B']);
/** Dash punctuation that is neither a hyphen nor a minus (wave dashes, double hyphens) */
const NOT_A_HYPHEN = new Set(['-', '\u301C', '\u3030', '\u30A0', '\u2E40']);
/** The minus sign proper. Nobody sets a label off with it, so it is a minus also where white space separates it from its number */
const MINUS = '\u2212';
const MINUS_SIGNS = new Set(['\u2212', '\u2796', '\u02D7']);
/** NFKC, except that an accent on a plain letter or digit is dropped instead of being composed into one character: O, a combining
 *  diaeresis and K — or the precomposed \u00D6 and K — are drawn as OK with a mark on it, and must not be read as the single letter K */
const fold = (s: string) => s.normalize('NFKD').replace(/(?<=[0-9A-Za-z])\p{M}+/gu, '').normalize('NFC');

/** One written form for comparison, applied to both sides:
 *  - NFKC: full-width digits and compatibility letters are the same characters ('９９９' is 999);
 *  - characters nothing is drawn for are removed, and so is a combining mark on an ASCII letter or digit, composed with it or
 *    not: 9\u200B99, 9\u034F99 and 9\u000199 must not turn into two small numbers, nor S\u034FH\u034FI\u034FP into four letters
 *    nobody checks, nor \u00D6K into the one letter K;
 *  - every hyphen and minus sign is the hyphen-minus ("−100" is -100, "40–45" is the range 40-45, "WO\u2011240" is WO-240) — but a
 *    minus sign proper that white space separates from the number after it stays what it is, so that the reader of a claim can
 *    tell it from a dash that sets a label off; every long dash is one em dash, which never joins two words and is read as a
 *    possible minus sign directly before a digit; the ratio sign and the division and fraction slashes are the colon and the
 *    slash they are drawn as (10, U+2236, 30 is the time 10:30);
 *  - blank glyphs that are not white space are a space;
 *  - decimal digits of any script are ASCII digits ('٩٩٩' is 999) — Unicode keeps every script's digits in runs of ten, zero first. */
export function canonText(v: unknown): string {
  const raw = String(v ?? '');
  if (!/[^\t\n\r\x20-\x7E]/.test(raw)) return raw;   // printable ASCII has nothing to fold
  const s = GLUED_NUMERIC.test(raw) ? raw.replace(NOT_GLUED_NUMERIC, fold) : fold(raw);
  return s.replace(UNSEEN, '').replace(/[\u2800\u1680]/g, ' ')
    .replace(DASHES, (ch, at: number, all: string) => {
      if (LONG_DASHES.has(ch)) return LONG_DASH;
      if (NOT_A_HYPHEN.has(ch)) return ch;
      return MINUS_SIGNS.has(ch) && /^[^\S\n]{1,4}[0-9.]/.test(all.slice(at + 1, at + 6)) ? MINUS : '-';
    })
    .replace(/[\u2236\uA789\u02D0]/g, ':').replace(/[\u2215\u2044\u29F8\u2571]/g, '/')
    .replace(/[^\x00-\x7F]/gu, (ch) => {
      if (!/\p{Nd}/u.test(ch)) return ch;
      const cp = ch.codePointAt(0)!;
      let zero = cp;
      while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
      return String((cp - zero) % 10);
    })
    .replace(/(?<=[0-9A-Za-z])\p{M}+/gu, '');
}

/** A date or a time whose numbers are digits and whose parts are named — with the Korean words or the Chinese characters for
 *  year, month, day, hour, minute and second, the way a Korean locale prints a date, or with an English month name — is the date
 *  or the time: one token, never numbers that a year, a quantity and a count elsewhere in a result could stand for. Only digits
 *  are read: a date or a time written in Korean number words or Chinese numerals is prose to this reader.
 *  2026년 12월 2일, "2026. 12. 2.", "Dec 2, 2026" and "2nd December 2026" are 2026-12-02 · 12월 2일 and "December 2nd" are the
 *  month and day --12-02 (the ISO 8601 form of a date without its year: a token of its own, which the reader finds in any date
 *  of that month and day — unlike "12/2", which may as well be a fraction) · 오후 3시 5분 is 15:05 · 9시 40분 12초 is 09:40:12.
 *  A time rewritten from words is the clock time it states only when it says which half of the day it means: 오전 and 오후
 *  (and their Chinese forms) are read. With an hour from 1 to 12 and no such word ("9시 40분", also behind 밤 or 저녁, which
 *  are not read) it is 09:40 or 21:40: it is rewritten as the hour it names, and `open` collects it as a time with two
 *  readings. */
const two = (n: string | number) => String(n).padStart(2, '0');
const KO_YMD = /(?<![0-9A-Za-z_.])(\d{4})[년年] ?(\d{1,2})[월月] ?(\d{1,2})[일日]/g;
const DOT_YMD = /(?<![0-9A-Za-z_.])(\d{4})\. (\d{1,2})\. (\d{1,2})\.?(?![0-9A-Za-z_])/g;
const KO_MD = /(?<![0-9A-Za-z_.])(\d{1,2})[월月] ?(\d{1,2})[일日]/g;
/** The same clock time in the other half of the day: 09:40 and 21:40, 12:30 and 00:30 */
const otherHalfDay = (time: string): string => `${two((Number(time.slice(0, 2)) + 12) % 24)}${time.slice(2)}`;
/** A clock time followed by am or pm where the word moves the hour: "9:40 pm" is 21:40, "12:05 am" is 00:05. The reader does
 *  not apply the word — a time is compared as written — so the time before it is not what the sentence says. Returns the
 *  two in one written form ("9:40 pm"), which is what a result that writes the same holds; nothing where no such word
 *  follows or the hour stays what it is ("9:40 am", "21:40 pm"). `behind`: the text that follows the time. */
const CLOCK = /^(\d{1,2}):[0-5]\d(?::[0-5]\d)?$/;
const HALF_DAY_WORD = /^ ?([AaPp])(?:\.[Mm]\.?|[Mm])(?![0-9A-Za-z_])/;
function movedByHalfDay(run: string, behind: string): string | undefined {
  const time = CLOCK.exec(run);
  const word = time && HALF_DAY_WORD.exec(behind);
  if (!time || !word) return undefined;
  const pm = word[1] === 'p' || word[1] === 'P';
  return (pm ? Number(time[1]) < 12 : Number(time[1]) === 12) ? `${run} ${pm ? 'pm' : 'am'}` : undefined;
}
const KO_HMS = /(?:(오전|오후|午前|午後|上午|下午) ?)?(?<![0-9A-Za-z_.:])(\d{1,2})[시時时点] ?(\d{1,2})[분分](?: ?(\d{1,2})[초秒])?/g;
const AFTERNOON = new Set(['오후', '午後', '下午']);
const MORNING = new Set(['오전', '午前', '上午']);
const MONTH = 'Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const EN_MDY = new RegExp(String.raw`(?<![0-9A-Za-z_])(${MONTH})\.? (\d{1,2})(?:st|nd|rd|th)?(?:,? (\d{4}))?(?![0-9A-Za-z_])`, 'g');
const EN_DMY = new RegExp(String.raw`(?<![0-9A-Za-z_.])(\d{1,2})(?:st|nd|rd|th)? (${MONTH})\.?(?:,? (\d{4}))?(?![0-9A-Za-z_])`, 'g');
export function writtenDates(text: string, open?: Set<string>): string {
  if (!/[년월시年月時时点]|\d\. \d|[JFMASOND][aepuco]/.test(text)) return text;
  const dated = (y: string | undefined, month: number, day: string) => `${y ?? '-'}-${two(month)}-${two(day)}`;
  const monthOf = (name: string) => MONTHS.indexOf(name.slice(0, 3).toLowerCase()) + 1;
  return text
    .replace(KO_YMD, (_m, y: string, mo: string, day: string) => dated(y, Number(mo), day))
    .replace(DOT_YMD, (_m, y: string, mo: string, day: string) => dated(y, Number(mo), day))
    .replace(KO_MD, (_m, mo: string, day: string) => dated(undefined, Number(mo), day))
    .replace(KO_HMS, (_m, half: string | undefined, h: string, min: string, sec: string | undefined) => {
      const hour = AFTERNOON.has(half ?? '') && Number(h) < 12 ? Number(h) + 12 : MORNING.has(half ?? '') && Number(h) === 12 ? 0 : Number(h);
      const time = `${two(hour)}:${two(min)}${sec === undefined ? '' : `:${two(sec)}`}`;
      if (half === undefined && hour >= 1 && hour <= 12) open?.add(time);
      return time;
    })
    .replace(EN_MDY, (_m, name: string, day: string, y: string | undefined) => dated(y, monthOf(name), day))
    .replace(EN_DMY, (_m, day: string, name: string, y: string | undefined) => dated(y, monthOf(name), day));
}

/** Thousands separator inside a number ("1,234") — the claim side reads it wherever it can be one */
const THOUSANDS = /(\d),(?=\d{3}(?!\d))/g;
/** Where a grouped number may start: not inside a word or a decimal, not as the tail of a time, a fraction or a list
 *  ("10:30 100" is a time and a number), not behind a hyphen that belongs to a code or a range */
const GROUP_START = String.raw`(?<![0-9A-Za-z_.])(?<!\d[,:/])(?<![0-9A-Za-z_.]-)`;
/** White space a reader sees as one gap: spaces and tabs with at most one line break among them. Where text is laid out as
 *  HTML or Markdown, any such run is drawn as a single space; a blank line separates. */
const GAP = String.raw`(?:[^\S\n]+(?:\n[^\S\n]*)?|\n[^\S\n]*)`;
/** Separators some locales and typists put between groups of three: the apostrophe — typewriter, typographic, and what is typed
 *  for it: the left quote, the letter apostrophe, the prime — the middle dot and the Arabic thousands separator; and the
 *  underscore of program text. Nothing else these marks could mean joins two numbers, so the groups are one number outright.
 *  (Any other mark between two digits is one the check cannot read: see MARK_BETWEEN_DIGITS.) */
const GROUP_MARKS = String.raw`'\u2019\u2018\u02BC\u2032\u00B7\u066C`;
const QUOTED_GROUPS = String.raw`(?:[${GROUP_MARKS}]\d{3})+(?!\d)|(?:_\d{3})+(?![0-9A-Za-z_])`;
/** A number written in groups of three with white space, apostrophes or underscores between them ("1 000 000", "9'412",
 *  "45_000"). It is ONE number: its groups are never looked up separately (the 1 and the 000 of "1 000" are in almost every
 *  result). In a claim, two spaces, a tab or a line break between the groups read the same as one space, so they group the same. */
const GROUPED = new RegExp(String.raw`${GROUP_START}\d{1,3}(?:(?:${GAP}\d{3})+(?!\d)|${QUOTED_GROUPS})`, 'g');
/** The same on the observation side, where a number formatted in groups has exactly one space between them: tabs, runs of
 *  spaces and line breaks lay out columns and rows of separate values. */
const OBS_GROUPED = new RegExp(String.raw`${GROUP_START}\d{1,3}(?:(?: \d{3})+(?!\d)|${QUOTED_GROUPS})`, 'g');
/** Comma grouping on the observation side: a whole number of one to three digits followed by groups of three — and never an
 *  item of a list. A number that directly follows `[` or a comma is an item: `[5,100]` and `[-5,100]` hold two numbers,
 *  "L1,412,9,23" four fields. In JSON that leaves string values as the only place where a comma groups digits, which is where a
 *  host puts a formatted number; in plain text it leaves "total 1,234, of which 5 failed". */
const OBS_THOUSANDS = /(?<![0-9A-Za-z_.,[])(?<!\d[:/])(?<![0-9A-Za-z_.,[]-)\d{1,3}(?:,\d{3})+(?!\d|,\d)/g;
const SEPARATORS = new RegExp(String.raw`[\s${GROUP_MARKS}_,]`, 'g');
const ungroup = (m: string) => m.replace(SEPARATORS, '');
const ISO_DATE = String.raw`\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?`;
/** One alternative per token kind, in priority order:
 *   an `obs:N` reference written into a sentence (citation syntax, not a figure) ·
 *   an ISO date, optionally with a time (one token — its digits are not separate numbers) · a month and day without a year
 *   (--12-02, what writtenDates makes of "December 2nd") · an ISO week (2026-W49), a code ·
 *   a word or code (letters first; hyphenated and dotted codes stay whole, so the 240 of WO-240 is not a number) ·
 *   a figure: optionally signed, in exponent notation (2.5e-7) or as a run of digit groups, with what is glued to its end —
 *   letters alone are a unit ("999EA", "55kg") or a magnitude ("412K"); anything with a further digit makes the whole a code that
 *   merely starts with digits ("550e8400-e29b…", "24B017"). */
const TOKEN = new RegExp(
  String.raw`(?<![0-9A-Za-z_])[Oo][Bb][Ss]:(?<ref>\d+)`
  + String.raw`|(?<date>(?<![0-9A-Za-z_])${ISO_DATE}(?![0-9A-Za-z_]))`
  + String.raw`|(?<![0-9A-Za-z_-])--(?<monthday>\d{2}-\d{2})(?![0-9A-Za-z_]|-\d)`
  + String.raw`|(?<week>(?<![0-9A-Za-z_])\d{4}-W\d{2}(?:-\d)?(?![0-9A-Za-z_]))`
  + String.raw`|(?<word>[A-Za-z_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?)`
  + String.raw`|(?<sign>(?<![0-9A-Za-z_.-])-)?(?:(?<exp>\d+(?:\.\d+)?[eE][+-]?\d+)(?![0-9A-Za-z_]|[-.][0-9A-Za-z_])`
  + String.raw`|(?<run>(?:\d+|(?<![0-9A-Za-z_.])\.\d+)(?:[-:/.]\d+)*)(?<tail>[A-Za-z]+(?![0-9A-Za-z_])|[A-Za-z_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?)?)`,
  'g');
const ORDINAL = new Set(['st', 'nd', 'rd', 'th']);
/** The unit symbols the reader knows, in the letter case they are written in (kW is not KW, mg is not Mg). A figure with one of
 *  them glued to it is the plain number, and the unit itself is not compared. The list is short and closed on purpose: any other
 *  run of letters glued to a figure is something the reader cannot vouch for (see `Claim.tails`). It holds no symbol written
 *  only with the letters that also write a magnitude — k, K, m, M, B: "412m" is metres or millions, "412MM" millimetres or a
 *  million — so those are never taken for a unit. */
const UNITS = new Set<string>([
  'EA', 'ea', 'pc', 'pcs', 'PCS',                                              // pieces
  'g', 'kg', 'KG', 'mg', 't', 'lb', 'oz',                                      // mass
  'cm', 'nm', 'in', 'ft',                                                      // length
  'L', 'l', 'mL', 'ml',                                                        // volume
  's', 'ms', 'sec', 'secs', 'min', 'mins', 'h', 'hr', 'hrs', 'd',              // time
  'V', 'W', 'A', 'kW', 'kV', 'mA', 'mV', 'Hz', 'kHz', 'Wh', 'kWh',             // electricity
  'Pa', 'kPa', 'MPa', 'bar', 'psi', 'N', 'Nm', 'J', 'rpm', 'dB', 'ppm', 'C', 'F',
]);
/** The same symbols in small letters, for telling a unit written in another letter case ("9PPM") from a status */
const UNITS_ANY_CASE = new Set([...UNITS].map((u) => u.toLowerCase()));
/** Suffixes and words that multiply the number they follow. A figure written with one is the multiplied value: "412K" says 412000. */
const MAGNITUDE = new Map<string, number>([['k', 3], ['K', 3], ['M', 6], ['B', 9], ['bn', 9]]);
/** The same letters set apart from the number — "412 K", "$412 M", "412-K", "412 bn" — and "mn" in either place. Set apart, the
 *  letter may as well be a word of its own (a grade B, a size M, a team K; "mn" is also short for minutes): the figure is read as
 *  the multiplied value, and where only the bare number is found the sentence goes to a person. */
const LOOSE_MAGNITUDE = /^(k|K|M|B|[bB][nN]|[mM][nN])(?![\p{L}\p{N}_]|[-.][\p{L}\p{N}_])/u;
/** The power of ten a letter matched by LOOSE_MAGNITUDE stands for. The two-letter forms are read in any letter case: set
 *  apart, "Bn", "BN" and "bn" are one abbreviation. */
const looseExp = (letter: string): number => MAGNITUDE.get(letter) ?? (letter.toLowerCase() === 'bn' ? 9 : 6);
const SCALE_WORDS = new Map<string, number>([['hundred', 2], ['thousand', 3], ['lakh', 5], ['million', 6], ['crore', 7], ['billion', 9], ['trillion', 12]]);
/** A magnitude word, read where the gap (or the hyphen) after a number ends: "412 thousand", "412-thousand". It is a whole word:
 *  in "412 thousand5" and "412 thousand_units" the number is followed by another token, and nothing is split off that token. */
const SCALE_WORD = /^(hundred|thousand|lakh|million|crore|billion|trillion)s?(?![0-9A-Za-z_])/i;
/** The East Asian magnitudes, in Hangul and in the Chinese characters Korean, Japanese and Chinese share */
const KO_SMALL = new Map<string, number>([['십', 1], ['백', 2], ['천', 3], ['十', 1], ['百', 2], ['千', 3]]);
const KO_BIG = new Map<string, number>([['만', 4], ['억', 8], ['조', 12], ['경', 16], ['万', 4], ['萬', 4], ['億', 8], ['亿', 8], ['兆', 12], ['京', 16]]);
/** 십 백 천 만 억 조 경 (十 百 千 万 億 兆 京) after a number — 만 억 조 경 alone or behind 십 백 천 (5천만). "412만큼" is "as much as
 *  412", not a magnitude, and 千 before a unit is "kilo" (3千米 is three kilometres) */
const KO_SCALE = /^(?:([십백천十百千])?(만(?!큼)|[억조경万萬億亿兆京])|([십백천十百]|千(?![米克瓦卡焦帕赫伏安欧])))/;
const KO_NEXT = /^(\d+)(?:([십백천十百千])?(만(?!큼)|[억조경万萬億亿兆京])|([십백천十百]|千(?![米克瓦卡焦帕赫伏安欧])))/;
/** Magnitudes that are also the first syllable of everyday words: 3조 is three trillion, team 3, and the head of 3조각; 412경
 *  is 412 times ten to the sixteenth, and the head of 412경기 */
const KO_WORD_TOO = new Set(['조', '경']);
/** The power of ten a match of KO_SCALE (or the magnitude of KO_NEXT) stands for */
const koExp = (small: string | undefined, big: string | undefined, alone: string | undefined) => (alone ? KO_SMALL.get(alone)! : (KO_SMALL.get(small ?? '') ?? 0) + KO_BIG.get(big!)!);
/** "1.000", "12.345": a decimal with three places, or a thousand written with a point */
const POINT_GROUP = /^[1-9]\d{0,2}\.\d{3}$/;
/** "1.234.567": groups of three joined by points */
const POINT_GROUPS = /^[1-9]\d{0,2}(?:\.\d{3}){2,}$/;
/** A range of two numbers, "40-45" */
const RANGE = /^(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)$/;

/** The decimal number `num` (digits with at most one point) times ten to the `exp` */
function scaled(num: string, exp: number): string {
  const [int, frac = ''] = (num.startsWith('.') ? `0${num}` : num).split('.');
  const moved = frac.length <= exp ? int + frac + '0'.repeat(exp - frac.length) : `${int}${frac.slice(0, exp)}.${frac.slice(exp)}`;
  return canonNum(moved.replace(/^0+(?=\d)/, ''));
}

/** True when nothing but white space stands before `at` on its line. Reads back over that white space only. */
function opensLine(text: string, at: number): boolean {
  let i = at;
  while (i > 0 && text[i - 1] !== '\n' && /\s/.test(text[i - 1])) i--;
  return i === 0 || text[i - 1] === '\n';
}

/** Where the white space that starts at `from` ends, when a reader sees it as one gap (see GAP); `from` when it is none, or
 *  holds a blank line. */
function gapEnd(text: string, from: number): number {
  let i = from, breaks = 0;
  for (; i < text.length; i++) {
    if (text[i] === '\n') { if (++breaks > 1) return from; } else if (!/\s/.test(text[i])) break;
  }
  return i;
}

/** One token of a text, as `scan` hands it out. `start` is where the token begins (its sign included), `end` where it ends. */
type Token =
  | { kind: 'ref'; text: string; start: number; end: number }
  | { kind: 'date'; text: string; start: number; end: number }
  /** A month and a day without a year, as `MM-DD`. */
  | { kind: 'monthday'; text: string; start: number; end: number }
  | { kind: 'word'; text: string; start: number; end: number }
  /** `run`: the digits as written (a leading point completed to "0."); `shape`: an integer, a decimal, exponent notation, or a
   *  chain of digit groups; `unit`: letters glued to the end; `at`: where the digits begin. */
  | { kind: 'figure'; sign: string; run: string; shape: 'int' | 'dec' | 'exp' | 'chain'; unit: string; start: number; at: number; end: number }
  /** A figure with a magnitude: `text` as written (sign excluded, a gap before the magnitude written as one space, none before a
   *  Korean one), `value` multiplied out. `mantissa` is set when the magnitude may be an ordinary word instead. */
  | { kind: 'scaled'; sign: string; text: string; value: string; mantissa?: string; start: number; at: number; end: number }
  /** Digits followed by the letter O only ("1OO"): `value` is the number it looks like. */
  | { kind: 'zeros'; text: string; value: string; start: number; end: number }
  /** Digits that begin a longer alphanumeric token. */
  | { kind: 'code'; text: string; start: number; end: number }
  | { kind: 'ordinal'; text: string; start: number; end: number };

/** Read `text` (already in canonical form) token by token, in one pass. Linear in the length of the text. */
export function scan(text: string, see: (t: Token) => void): void {
  TOKEN.lastIndex = 0;
  for (let m = TOKEN.exec(text); m; m = TOKEN.exec(text)) {
    const g = m.groups!;
    const start = m.index;
    let end = start + m[0].length;
    if (g.ref !== undefined) { see({ kind: 'ref', text: g.ref, start, end }); continue; }
    if (g.date) { see({ kind: 'date', text: g.date, start, end }); continue; }
    if (g.monthday) { see({ kind: 'monthday', text: g.monthday, start, end }); continue; }
    if (g.week) { see({ kind: 'code', text: g.week, start, end }); continue; }
    if (g.word) { see({ kind: 'word', text: g.word, start, end }); continue; }
    const sign = g.sign ?? '';
    const at = start + sign.length;
    if (g.exp) { see({ kind: 'figure', sign, run: g.exp.toLowerCase(), shape: 'exp', unit: '', start, at, end }); continue; }
    const tail = g.tail ?? '';
    const shape = /^\d+$/.test(g.run) ? 'int' : /^\d*\.\d+$/.test(g.run) ? 'dec' : 'chain';
    const run = g.run.startsWith('.') ? `0${g.run}` : g.run;
    if (tail && !/^[A-Za-z]+$/.test(tail)) { see({ kind: 'code', text: g.run + tail, start: at, end }); continue; }
    if (shape !== 'chain') {
      // "0K": no thousands of nothing — a zero and a K, drawn like the verdict OK. A token of its own, found whole or not at all
      if (MAGNITUDE.has(tail) && /^[0.]+$/.test(run)) { see({ kind: 'code', text: g.run + tail, start: at, end }); continue; }
      if (MAGNITUDE.has(tail)) { see({ kind: 'scaled', sign, text: g.run + tail, value: scaled(run, MAGNITUDE.get(tail)!), start, at, end }); continue; }
      if (tail === 'mn') { see({ kind: 'scaled', sign, text: g.run + tail, value: scaled(run, 6), mantissa: run, start, at, end }); continue; }
      // "412thousand": the word that multiplies, glued to the digits, multiplies all the same
      const gluedWord = tail.length > 3 ? SCALE_WORDS.get(tail.toLowerCase().replace(/s$/, '')) : undefined;
      if (gluedWord !== undefined) { see({ kind: 'scaled', sign, text: g.run + tail, value: scaled(run, gluedWord), start, at, end }); continue; }
      if (shape === 'int' && /^[Oo]+$/.test(tail)) { see({ kind: 'zeros', text: g.run + tail, value: run + '0'.repeat(tail.length), start: at, end }); continue; }
      if (shape === 'int' && ORDINAL.has(tail.toLowerCase())) { see({ kind: 'ordinal', text: g.run + tail, start: at, end }); continue; }
      if (!tail) {
        // A magnitude may stand after a gap ("412 thousand", "412  만") or, as a word, after a hyphen ("412-thousand")
        const hyphen = text[end] === '-';
        const after = hyphen ? end + 1 : gapEnd(text, end);
        const word = SCALE_WORD.exec(text.slice(after, after + 12));
        if (word) {
          end = after + word[0].length;
          see({ kind: 'scaled', sign, text: `${g.run}${hyphen ? '-' : after > at + g.run.length ? ' ' : ''}${word[0]}`, value: scaled(run, SCALE_WORDS.get(word[1].toLowerCase())!), start, at, end });
          TOKEN.lastIndex = end;
          continue;
        }
        // "412 K", "412-K": the letter is a word of its own here, and perhaps the magnitude. On the same line only: a letter
        // that opens the next line is a label
        const letter = after > end && !text.slice(end, after).includes('\n') ? LOOSE_MAGNITUDE.exec(text.slice(after, after + 4)) : null;
        if (letter) {
          end = after + letter[0].length;
          see({ kind: 'scaled', sign, text: `${g.run}${hyphen ? '-' : ' '}${letter[0]}`, value: scaled(run, looseExp(letter[0])), mantissa: run, start, at, end });
          TOKEN.lastIndex = end;
          continue;
        }
        // Behind a gap a Hangul syllable that runs on into a word is two things at once: "412 만개" is 4,120,000 pieces,
        // "412 만들었다" is 412 and a verb, and no rule tells a counter from the rest of a word. The figure is read as the
        // multiplied value and keeps its bare number as the other reading, like a magnitude letter set apart. Only Hangul runs
        // on like that: a Chinese character after the magnitude is a counter or a currency ("412 万個" is a figure outright)
        const ko = hyphen ? null : KO_SCALE.exec(text.slice(after, after + 4));
        const runsOn = !!ko && after > end && /\p{Script=Hangul}/u.test(text[after + ko[0].length] ?? '');
        if (ko) {
          // "3억 5천만" is one figure: parts of falling magnitude add up. Only whole numbers are added; anything else stays apart
          let exp = koExp(ko[1], ko[2], ko[3]);
          let value = scaled(run, exp);
          let shown = g.run + ko[0];
          end = after + ko[0].length;
          while (shape === 'int' && /^\d+$/.test(value)) {
            const nextAt = gapEnd(text, end);
            const more = KO_NEXT.exec(text.slice(nextAt, nextAt + 24));
            const moreExp = more ? koExp(more[2], more[3], more[4]) : -1;
            if (!more || moreExp >= exp || more[1].length > exp - moreExp) break;
            value = String(BigInt(value) + BigInt(scaled(more[1], moreExp)));
            exp = moreExp;
            shown += ` ${more[0]}`;
            end = nextAt + more[0].length;
          }
          // 조 or 경 alone is a magnitude and a word (KO_WORD_TOO)
          const loose = shown === g.run + ko[0] && (runsOn || (KO_WORD_TOO.has(ko[2] ?? '') && !ko[1])) ? { mantissa: run } : {};
          see({ kind: 'scaled', sign, text: shown, value, ...loose, start, at, end });
          TOKEN.lastIndex = end;
          continue;
        }
      }
    }
    see({ kind: 'figure', sign, run, shape, unit: tail, start, at, end });
  }
}

/** Identifiers = tokens mixing digits, underscores, dots or capitals (codes, keys, procedure names). English prose words (Opened, the, records) are not false just because the observation lacks them */
const isIdent = (t: string) => /[0-9_.]/.test(t) || /^[A-Z]{2,}/.test(t) || /[a-z][A-Z]/.test(t);
/** Upper-case words that look like status/enum values (SHIPPED, IN_PROGRESS) — one missing makes the claim false */
const isEnumLike = (t: string) => /^[A-Z][A-Z_]{2,}$/.test(t);
/** Two-character tokens worth checking: an all-capitals pair (OK, NG) or anything with a digit in it (L2, x5). Other two-letter words are prose */
const isShortToken = (t: string) => /^[A-Z]{2}$/.test(t) || /\d/.test(t);
/** The status words inside a token that is not one itself: every all-capitals part of three or more letters of a hyphenated, dotted
 *  or underscored token (`now-SHIPPED`, `_SHIPPED_`, `PRE.SHIPPED`, `is_SHIPPED`), and every run of three or more capitals glued
 *  to small letters (`statusSHIPPED`, `SHIPPEDnow`). Decoration around a status does not change what it says. */
function statusParts(tok: string): string[] {
  const out: string[] = [];
  for (const part of tok.split(/[-.]/)) {
    const core = part.replace(/^_+|_+$/g, '');
    if (isEnumLike(core)) out.push(core);
    else for (const seg of core.split('_')) {
      // "QCResult" is QC and Result: three capitals before a small letter are an abbreviation and the head of a word
      for (const m of seg.matchAll(/[A-Z]{3,}/g)) if (m[0].length > 3 || !/[a-z]/.test(seg[m.index + m[0].length] ?? '')) out.push(m[0]);
    }
  }
  return out;
}

/** A word that is a status (`SHIPPED`, `OK`) or carries one (`now-SHIPPED`); a code with a digit is not */
export const isStatusWord = (tok: string) => !/\d/.test(tok) && (isEnumLike(tok) || /^[A-Z]{2}$/.test(tok) || statusParts(tok).length > 0);

/** What an observation text holds, read once. Every claim token is looked up in these sets as a whole token. */
export interface ObsIndex {
  /** Bare numbers: as written and, for decimals, in canonical form */
  nums: Set<string>;
  /** Figures with a magnitude, exactly as written ("412K", "412만") */
  written: Set<string>;
  /** The bare number of a figure whose magnitude may be an ordinary word ("412 K", "3조"): evidence for the number in doubt only */
  loose: Set<string>;
  /** Numbers the observation holds only with something attached that the reader cannot read: one or two letters that are no
   *  unit it knows ("5m", "12ab"), or the rest of a longer token they are the head of ("24-B017", "3.x", "100/day"). Evidence
   *  for the number in doubt only */
  attached: Set<string>;
  /** Both readings of a number written with a point before three digits ("1.250": 1.25 and 1250). Evidence in doubt only: the
   *  number as written is in `nums` */
  pointed: Set<string>;
  /** Numbers the observation writes in groups set apart by a space ("9 412"), joined */
  spaced: Set<string>;
  /** Status words that do not stand free in the observation: a mark or a letter of another script joins them to something
   *  ("NOT/SHIPPED", "status=SHIPPED", "PRD_CANCEL@L2"). Evidence in doubt only */
  beside: Set<string>;
  /** Status words of a text that states what was asked for, not what is (`Evidence.asked`). Evidence in doubt only */
  asked: Set<string>;
  /** Chains of digit groups as written, with their leading groups (10:30 of 10:30:00, 2026-12 of 2026-12-02); the time of a timestamp */
  chains: Set<string>;
  /** Times the observation writes without saying which half of the day ("9시 40분"), as the hour they name (09:40) */
  openTimes: Set<string>;
  /** ISO days */
  days: Set<string>;
  /** The month and day (`MM-DD`) of every date, and of a date written without its year */
  monthDays: Set<string>;
  /** ISO day, a space, and the time to each precision the observation gives */
  stamps: Set<string>;
  /** Whole words and codes as written, and in lower case */
  words: Set<string>;
  wordsLower: Set<string>;
  /** Lower-case runs of up to PART_SPAN consecutive parts of a word or code: what a token found only inside a longer one matches */
  parts: Set<string>;
}
export const newIndex = (): ObsIndex => ({ nums: new Set(), written: new Set(), loose: new Set(), attached: new Set(), pointed: new Set(), spaced: new Set(), beside: new Set(), asked: new Set(), chains: new Set(), openTimes: new Set(), days: new Set(), monthDays: new Set(), stamps: new Set(), words: new Set(), wordsLower: new Set(), parts: new Set() });
/** A set that can be asked whether it holds a value */
interface Lookup { has(value: string): boolean }
/** What `ground` reads of the evidence: one index, or several read as one (`indexView`) */
export type EvidenceView = { readonly [K in keyof ObsIndex]: Lookup };
const INDEX_KEYS = Object.keys(newIndex()) as (keyof ObsIndex)[];
/** Several indices read as one: a value is there when any of them holds it. Nothing is copied, so an observation that many
 *  claims cite — alone or together with others — is read once, and a claim token costs one lookup per index of the view.
 *  The caller therefore bounds the number of parts (the loop compares a claim with a fixed number of the observations it
 *  cites): over every observation of a long run each token would cost as many lookups as the run has steps. */
export function indexView(parts: ObsIndex[]): EvidenceView {
  if (parts.length === 1) return parts[0];
  const view = {} as { [K in keyof ObsIndex]: Lookup };
  for (const key of INDEX_KEYS) view[key] = { has: (value) => parts.some((ix) => ix[key].has(value)) };
  return view;
}
/** Add everything `from` holds to `into`. Linear in what `from` holds. */
export function mergeIndex(into: ObsIndex, from: ObsIndex): void {
  for (const key of INDEX_KEYS) for (const value of from[key]) into[key].add(value);
}
/** What may stand directly beside a status in an observation and leave it a value of its own: white space, a quote, a comma, a
 *  semicolon or a bracket (and the start or the end of the text) */
const FREE = String.raw`\s"'\x60,;\u3001\p{Ps}\p{Pe}\p{Pi}\p{Pf}`;
const STANDS_FREE = new RegExp(`[${FREE}]`, 'u');
/** Scripts that write a counter or a particle against the number it follows ("412개", "3件", "5つ"): a letter of one of them
 *  glued to a figure is the next word, not a suffix of the figure */
const COUNTER_SCRIPTS = String.raw`\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}`;
/** What follows a number that does not stand alone, read where its digits end (sticky): the rest of a longer token.
 *  - One or two marks that leave nothing free — anything but white space, a quote, a comma, a semicolon or a bracket — and
 *    then a letter of any script: "24-B017", "3.x", "7/A", "100/day", "99#abc", "24:B017", "24+B017", "24-가017". No list of
 *    marks says which of them join: every mark does, the way every mark beside a status does (see standsFree). Not among
 *    them: a percent or degree sign, which belongs to the figure ("50%RH", "48.2°C" hold 50 and 48.2), and the escape a
 *    JSON text writes for a line break, a tab or a quote.
 *  - A letter glued to the digits that is neither a plain Latin one (the reader takes those for a unit, a magnitude or a
 *    suffix) nor of a script that writes a counter against its number: "412μ", "412ʙ", "5º". */
const JOINED_TAIL = new RegExp(String.raw`(?!\\[nrt"\\/u]|[\u00B0%])(?:[^${FREE}\p{L}\p{N}]{1,2}[\p{L}_]|(?![\x00-\x7F${COUNTER_SCRIPTS}])\p{L})[\p{L}\p{N}_]*`, 'uy');
/** A period written without its day, on the observation side: the year behind an English month name ("Dec 2026") and the
 *  year and the month written with their Korean words or Chinese characters ("2026년 12월"). The reader does not take these
 *  for a date — in a claim the same words may hold a count ("in December 2026 good units were made") — but in a result
 *  the year and the month are no numbers of their own either: they are evidence in doubt. */
const MONTH_YEAR = new RegExp(String.raw`(?<![0-9A-Za-z_])(?:${MONTH})\.?,? (\d{4})(?![0-9A-Za-z_]|[-:/.]\d)`, 'g');
const KO_YEAR_MONTH = /(?<![0-9A-Za-z_.])(\d{4})[년年] ?(\d{1,2})[월月]/g;
/** The end of a sentence or of a label right behind a status, with nothing joined on behind it ("… is SHIPPED.", "SHIPPED: 3") —
 *  or the escape a JSON text writes for a line break, a tab or a quote inside a string value */
const CLOSES = new RegExp(String.raw`^(?:(?:[.!?\u3002]{1,3}|:)(?:$|[${FREE}])|\\[nrt"])`, 'u');
/** A status in an observation is a whole value only where it stands free. Any other mark beside it may join it to what stands
 *  on the far side, and no list of marks says which of them negate, qualify or continue a value: "NOT/SHIPPED", "NOT:SHIPPED",
 *  "SHIPPED+HOLD", "!SHIPPED" are other values, "status=SHIPPED" and "PRD_CANCEL@L2" the same value in a notation the reader
 *  does not read, and a status with a letter of another script glued to it may be either. Such a status grounds nothing; it is
 *  kept apart as evidence in doubt (`beside`), so that a sentence that names it goes to a person. */
function standsFree(text: string, start: number, end: number): boolean {
  if (start > 0 && !STANDS_FREE.test(text[start - 1])) return false;
  return end >= text.length || STANDS_FREE.test(text[end]) || CLOSES.test(text.slice(end, end + 5));
}
/** A text that is evidence. `namesOnly`: only its words and codes count, none of its figures (an input nobody confirmed as true).
 *  `noStatus`: nor do its status words — a value somebody proposed is not a state the system is in.
 *  `asked`: its status words are what a person asked for in a command that then failed — no evidence of a state, but not
 *  nothing either: a sentence that names one of them goes to a person.
 *  `skip`: figures and status words that do not count although the text holds them. */
export interface Evidence { text: string; namesOnly?: boolean; noStatus?: boolean; asked?: boolean; skip?: Set<string> }
const PART_SPAN = 6;
/** How many leading groups of a chain are indexed as a chain of their own */
const CHAIN_SPAN = 8;

/** Read one evidence text into the index. Linear in the length of the text: one pass of `scan`, and for every token a bounded
 *  number of set insertions (at most PART_SPAN runs per part of a word, CHAIN_SPAN leading groups per chain).
 *  - A grouped number is read only where it can be one (OBS_THOUSANDS): a comma between the items of a list separates them —
 *    `[5,100]` holds 5 and 100, never 5100.
 *  - A bare number is not part of a longer number, a code or a chain: '-' and '.' belong to the number (an observed -100, the 240
 *    of WO-240 ground neither 100 nor 240), and a digit group glued to another by '-', ':' or '/' belongs to a date, a time or a
 *    range. A unit the reader knows glued to the digits leaves the number (240EA is 240, 23min is 23). Any other letters make the
 *    token evidence as written only: digits that begin a longer alphanumeric token — a hash, a UUID — are not a number, and
 *    with one or two unknown letters behind them ("5m", "12ab") the number is evidence in doubt. So is a number that is the
 *    head of a longer token — joined to a letter by any mark that leaves nothing free ("24-B017", "3.x", "100/day", "99#abc",
 *    "24:B017"), or with a letter glued to it that the reader does not read ("412μ") — and the year and the month of a
 *    period written without its day ("Dec 2026", "2026년 12월"). Integers count as written, decimals also in canonical form
 *    ("45.0" is 45) unless the decimal could be a thousand written with a point ("1.000"): then both readings are evidence
 *    in doubt.
 *  - A word or code is whole when it is not joined to a letter, a digit or an underscore, directly or by '-' or '.'. A status
 *    (a word in capitals) is whole only where it stands free (see standsFree). */
export function readEvidence(ix: ObsIndex, ev: Evidence): void {
  const open = new Set<string>();
  const text = writtenDates(canonText(ev.text), open).replace(OBS_THOUSANDS, ungroup).replace(OBS_GROUPED, (m) => {
    const whole = ungroup(m);
    if (!ev.namesOnly && /\s/.test(m)) ix.spaced.add(whole);
    return whole;
  });
  if (!ev.namesOnly) for (const time of open) if (!ev.skip?.has(time)) ix.openTimes.add(time);
  // Where the digits of a period's year and month begin (what is left of a full date was rewritten above)
  const inPeriod = new Set<number>();
  if (!ev.namesOnly && /[JFMASOND][aepuco]/.test(text)) for (const m of text.matchAll(MONTH_YEAR)) inPeriod.add(m.index + m[0].length - 4);
  if (!ev.namesOnly && /[년年]/.test(text)) for (const m of text.matchAll(KO_YEAR_MONTH)) { inPeriod.add(m.index); inPeriod.add(m.index + m[0].length - 1 - m[2].length); }
  const word = (tok: string, start: number, end: number) => {
    const isStatus = isStatusWord(tok);
    if ((ev.noStatus && isStatus) || ev.skip?.has(tok)) return;
    if (ev.asked && isStatus) { ix.asked.add(tok); for (const part of statusParts(tok)) ix.asked.add(part); return; }
    const lower = tok.toLowerCase();
    // "9-SHIPPED", "2026-W49": joined to what stands before it, so not a whole token
    let joined = start >= 2 && (text[start - 1] === '-' || text[start - 1] === '.') && /[0-9A-Za-z_]/.test(text[start - 2]);
    // …and so is a status with any other mark beside it that may join it to something: it is kept as evidence in doubt
    if (!joined && isStatus && !standsFree(text, start, end)) { joined = true; ix.beside.add(tok); }
    if (!joined) { ix.words.add(tok); ix.wordsLower.add(lower); }
    const atoms = Array.from(lower.matchAll(/[0-9a-z]+/g));
    if (atoms.length === 1 && !joined && atoms[0][0].length === lower.length) return;   // the whole word is its only part
    for (let i = 0; i < atoms.length; i++) {
      for (let j = i; j < atoms.length && j < i + PART_SPAN; j++) ix.parts.add(lower.slice(atoms[i].index, atoms[j].index! + atoms[j][0].length));
    }
  };
  scan(text, (t) => {
    if (t.kind === 'word') { word(t.text, t.start, t.end); return; }
    if (t.kind === 'code') { if (!ev.namesOnly) word(t.text, t.start, t.end); return; }
    if (t.kind === 'ref' || t.kind === 'ordinal' || ev.namesOnly) return;
    if (t.kind === 'zeros') { ix.words.add(t.text); ix.wordsLower.add(t.text.toLowerCase()); return; }
    if (t.kind === 'date') {
      const d = t.text.toLowerCase();
      if (ev.skip?.has(d)) return;
      const day = d.slice(0, 10); const rest = d.slice(11);
      ix.days.add(day); ix.monthDays.add(day.slice(5)); ix.chains.add(day); ix.chains.add(day.slice(0, 7));
      // The time, to every precision it can be quoted at: a prefix that ends where no digit follows
      for (let p = 5; p <= rest.length; p++) {
        if (/\d/.test(rest[p] ?? '')) continue;
        const prefix = rest.slice(0, p);
        ix.stamps.add(`${day} ${prefix}`);
        if (/^[\d:.]+$/.test(prefix) && !(rest[p] === '.' && /\d/.test(rest[p + 1] ?? ''))) ix.chains.add(prefix);
      }
      return;
    }
    if (t.kind === 'monthday') { if (!ev.skip?.has(`--${t.text}`)) ix.monthDays.add(t.text); return; }
    // A figure that hangs on what stands before it ("--5", "x..5", the 5 of "10:5x") is not a number of its own, and a chain
    // that follows a separator is the tail of something longer
    const before = text[t.start - 1] ?? '';
    const hangs = (!t.sign && (before === '.' || before === '-')) || ((before === ':' || before === '/') && /\d/.test(text[t.start - 2] ?? ''));
    if (hangs || (t.kind === 'figure' && t.shape === 'chain' && (before === ':' || before === '/'))) return;
    // A figure with a magnitude is evidence for the same figure as written, nothing else: the letter may be a unit here
    // (300K is a temperature), so neither its mantissa nor a multiplied value is read out of it. Where the magnitude may be a
    // word of its own ("A 412 B 398" is two readings and two labels), the bare number is kept apart, as evidence in doubt
    if (t.kind === 'scaled') {
      if (ev.skip?.has(t.text.toLowerCase())) return;
      ix.written.add(t.text);
      if (t.mantissa !== undefined && !ev.skip?.has(t.mantissa)) { ix.loose.add(t.sign + t.mantissa); ix.loose.add(canonNum(t.sign + t.mantissa)); }
      return;
    }
    if (ev.skip?.has(t.run)) return;
    if (t.shape === 'chain') {
      ix.chains.add(t.run);
      // "9:40 pm": the time and the word that moves its hour, as one token — what a sentence that writes the same quotes
      const moved = t.unit ? undefined : movedByHalfDay(t.run, text.slice(t.end, t.end + 6));
      if (moved) ix.words.add(moved);
      let groups = 1;
      for (let i = 0; i < t.run.length && groups <= CHAIN_SPAN; i++) {
        const ch = t.run[i];
        if (ch !== '-' && ch !== ':' && ch !== '/' && ch !== '.') continue;
        if (groups > 1 && ch !== '.') ix.chains.add(t.run.slice(0, i));
        groups++;
      }
      return;
    }
    const n = t.sign + t.run;
    // Integers count as written, decimals and exponent notation also in canonical form — in doubt as in earnest
    const canonical = t.shape === 'exp' || (t.shape === 'dec' && !POINT_GROUP.test(t.run)) ? canonNum(n) : n;
    const addTo = (set: Set<string>) => { set.add(n); if (Number.isFinite(Number(canonical))) set.add(canonical); };
    // Letters after the digits that are no unit the reader knows: "5xyz" is evidence for "5xyz" as written, not for a bare 5.
    // Behind one or two such letters the number may still be one ("5m" is five metres or five million), so it is kept as
    // evidence in doubt; behind more, the digits begin a word or a hash
    if (t.unit && !UNITS.has(t.unit)) {
      ix.words.add(t.run + t.unit); ix.wordsLower.add((t.run + t.unit).toLowerCase());
      if (t.unit.length <= 2) addTo(ix.attached);
      return;
    }
    // "24-B017", "3.x", "100/day", "99#abc", "412μ": the digits are the head of a longer token. Evidence for that token as
    // written, and for the number in doubt
    if (!t.unit) {
      JOINED_TAIL.lastIndex = t.end;
      const rest = JOINED_TAIL.exec(text);
      if (rest) { ix.words.add(t.run + rest[0]); addTo(ix.attached); return; }
    }
    if (inPeriod.has(t.at)) { addTo(ix.attached); return; }
    addTo(ix.nums);
    // "1.250" is 1.25 or 1250: as written it is evidence, under either reading it is evidence in doubt
    if (t.shape === 'dec' && POINT_GROUP.test(t.run)) { ix.pointed.add(canonNum(n)); ix.pointed.add(t.sign + t.run.replace('.', '')); }
  });
}

/** Enumeration markers are not figures: "(1) … (2) … (3) …" and line-leading "1. 2. 3." — but only when they form the run
 *  1, 2, … n (n ≥ 2) in the order written and every marker stands before its item (a line-leading one: before its item on the
 *  same line). A lone "(1)", "HOLD (2), shipped (1)", a count that closes a clause ("open (1), held (2).") and a line that
 *  holds nothing but "1." are numbers.
 *  A run in parentheses is removed outright only where it can be nothing but a list: it is laid out as one — every marker
 *  begins the text or a line, like the line-leading "1." — or it opens one in running text — at the start of the text, or
 *  after a colon, a comma, a semicolon or the end of a sentence — and every marker stands directly before a code, the name
 *  of one thing, which no count stands before ("WO-240 lots: (1) LOT-0917, (2) LOT-0918"). Anywhere else — "has (1) lot on
 *  HOLD and (2) lots shipped", "the orders are (1) WO-101 and (2) WO-102" — and before anything else in running text —
 *  "WO-240: (1) rework order open, (2) shipments made" — the same numbers may be markers or counts, and nothing in the text
 *  says which. They stay in the text and `markers` names where their digits begin, so that the comparison can hand the
 *  sentence to a person when the observation does not hold them. */
const NAMES_ONE_THING = /^[^\S\n]{0,3}[A-Za-z][A-Za-z_.-]{0,40}\d/;
function stripEnumeration(text: string): { text: string; markers: Set<number> } {
  const ordered = (numbers: string[]) => numbers.length >= 2 && numbers.every((n, i) => Number(n) === i + 1);
  let out = text;
  const markers = new Set<number>();
  const inParens = Array.from(text.matchAll(/\((\d{1,2})\)/g));
  // A marker is followed by its item; a parenthesised number followed by punctuation, a line end or nothing closes a clause
  const leading = text.match(/\(\d{1,2}\)(?![^\S\n]*(?:[,.;:!?)\]}]|\n|$))/g)?.length ?? 0;
  const run = ordered(inParens.map((m) => m[1])) && leading === inParens.length;
  let opensList = false;
  if (run) {
    let i = inParens[0].index!;
    while (i > 0 && /[^\S\n]/.test(text[i - 1])) i--;
    opensList = i === 0 || /[\n:,;.!?\u3001\u3002]/.test(text[i - 1]);
  }
  const aList = run && (inParens.every((m) => opensLine(text, m.index))
    || (opensList && inParens.every((m) => NAMES_ONE_THING.test(text.slice(m.index + m[0].length, m.index + m[0].length + 48)))));
  if (aList) out = out.replace(/\(\d{1,2}\)/g, ' ');
  // Horizontal whitespace only after the line start: a pattern that may cross newlines backtracks quadratically on a text made of blank lines
  const LINE_MARKER = /(^|\n)([^\S\n]*)(\d{1,2})\.(?=[^\S\n]+\S)/g;
  if (ordered(Array.from(out.matchAll(LINE_MARKER), (m) => m[3]))) out = out.replace(LINE_MARKER, '$1$2 ');
  if (run && !aList) for (const m of out.matchAll(/\(\d{1,2}\)/g)) markers.add(m.index + 1);
  return { text: out, markers };
}

/** A number of the claim and the forms it may be found in */
interface ClaimNumber {
  /** As the claim wrote it — what a miss is reported as */
  text: string;
  /** Forms looked up among the observation's numbers */
  tries: string[];
  /** A figure with a magnitude, exactly as written ("412K") */
  written?: string;
  /** The digits and what is glued to them, as written: letters ("5min", "412Mn") or the rest of a token the digits are the
   *  head of ("24-B017", "100/day") */
  whole?: string;
  /** Digits followed by the letter O only, in lower case ("1oo") */
  wholeLower?: string;
  /** The other readings of a number written with a point before three digits ("1.250": the decimal 1.25, and 1250) */
  readings?: string[];
  /** Set for a number in parentheses that continues a run 1, 2, … n where no list opens: a list marker, or a count */
  marker?: boolean;
  /** Set when the sign cannot be read — an amount in parentheses, a number after a long dash, a triangle mark or another mark
   *  that may be meant as a minus sign */
  maybeMinus?: boolean;
  /** Set for a number behind a hyphen the reader did not take for its sign ("--999"): a decrement, a dash typed twice, or a
   *  minus — found with or without a minus sign, it is in doubt */
  signUnread?: boolean;
  /** The bare number, when what follows it may be a magnitude or an ordinary word (3조: three trillion, or team 3) */
  mantissa?: string;
  /** The digit groups as written, when white space joined them ("9 412"): each may be a number of its own in a list */
  groups?: string[];
}
/** A word or code of the claim. `status`: all-or-nothing, in the letter case written · `code` (contains a digit): all-or-nothing ·
 *  `name` (letters only): the 60 % rule · `disguised`: a token that is not a status but carries some (`parts`).
 *  `verdicts`: the two-capital parts of a name (`statusOK`, `result_NG`) — a verdict it may carry when it is not the observation's */
interface ClaimId { text: string; kind: 'status' | 'code' | 'name' | 'disguised'; parts?: string[]; verdicts?: string[] }
/** Letters glued to a figure that are no unit the reader knows (`whole`: the figure and the letters as written). A run of
 *  capitals is a status — three or more: all-or-nothing, two: like any two-character token. Anything else is a `suffix` the
 *  check cannot read: a unit it does not know, a magnitude (`412Mn`), a word, capitals that spell a unit of the list in
 *  another letter case (`9PPM`), a letter that is not a plain Latin one (`412μ`). */
interface ClaimTail { whole: string; tail: string; kind: 'status' | 'short' | 'suffix' }
interface Claim {
  nums: ClaimNumber[]; dates: string[]; chains: string[]; ids: ClaimId[]; shorts: string[];
  /** Dates written without a year, as `MM-DD` */
  monthDays: string[];
  /** Two numbers joined by a comma that is neither a thousands separator nor part of a list ("9,23"): indices into `nums` */
  commaPairs: [number, number][];
  /** Two numbers with a colon, a slash or a dash between them and white space on either side of it ("10 : 30", "10: 30",
   *  "9 / 23", "40 - 45"): written apart, read as one time, fraction or range. Indices into `nums`, and the mark. */
  spacedPairs: [number, number, string][];
  /** Words spelt in single capitals set apart ("S H I P P E D", "O K", "N.G", "S/H/I/P"), joined — and, where hyphens or points
   *  set the letters apart, the token as written. Two capitals count only one space apart; three or more with any marks or
   *  white space between them */
  spelled: { word: string; written?: string }[];
  tails: ClaimTail[];
  /** Times written without saying which half of the day ("9시 40분"), as the hour they name (09:40) */
  openTimes: Set<string>;
  /** Times followed by an am or pm that moves their hour ("09:40 pm"): the time as written, and the two as one token */
  movedTimes: { time: string; written: string }[];
  /** Characters and words the check cannot compare */
  unreadable: string[];
}
const ODD_NUMERIC = /[\p{No}\p{Nl}]/gu;
/** The longest stretch of marks and white space between two single capitals that still spell one word */
const SPELT_GAP = 12;
/** Symbols drawn as letters that no normalisation turns into letters: the negative circled and squared capitals, and the squared
 *  words (OK, NG, NEW …). A run of them is drawn as a word, one of the squared words is a verdict. */
const LETTER_SYMBOLS = /[\u{1F150}-\u{1F189}\u{1F191}-\u{1F19A}]+/gu;
/** Letters of other scripts drawn like Latin ones: all of Cyrillic, and the Greek letters that have a Latin twin — the capitals
 *  alpha, beta, epsilon, zeta, eta, iota, kappa, mu, nu, omicron, rho, tau, upsilon, chi, the small iota, kappa, nu, omicron,
 *  rho, upsilon, chi, and the lunate sigma and yot. Written as escapes: in a source file they could not be told from A, B, E. */
const LOOKALIKE = /[\p{Script=Cyrillic}\u0391\u0392\u0395\u0396\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A5\u03A7\u03B9\u03BA\u03BD\u03BF\u03C1\u03C5\u03C7\u03F2\u03F3\u03F9]/u;
/** Marks a table of accounts or a report puts before a number that went down: a long dash, a triangle (white or black, up or
 *  down, large or small — in East Asian accounts the upward one marks a negative amount), a downward arrow */
const SIGN_MARKS = new Set([LONG_DASH, '\u25B3', '\u25B2', '\u25BD', '\u25BC', '\u25B4', '\u25B5', '\u25BE', '\u25BF', '\u2193']);

/** Emphasis marks, a tag or a character reference between two digits: laid out as Markdown or HTML, "9**412**" and
 *  "9&nbsp;412" are drawn as one number. Two or more points between two digits ("10..30") are a range or an ellipsis, and what
 *  NFKC makes of a two-dot leader, which is drawn like a colon. An apostrophe between two digits that groups nothing — white
 *  space beside it, or not three digits after it ("9' 412", "5'11") — may still join them: the text is read after grouping, so
 *  an apostrophe that did group is gone. A comma behind white space ("9 ,412") is no comma of a list.
 *  Markup is whatever a renderer draws nothing for: emphasis marks, anything between angle brackets that starts like a tag (a
 *  comment and a processing instruction included), a character reference, a link without text — alone or several in a row,
 *  with or without a gap beside them, the gap a reader sees as one space ("9 **412**" is drawn as "9 412"). A tag or a
 *  reference is markup whatever its length, and a tag may run over several lines: no part of the pattern can match the
 *  character that ends it (a tag holds no angle bracket, a reference only letters and digits), so each is read in one pass
 *  and nothing is tried twice. */
const MARKUP = [
  String.raw`[*~\x60]+(?![*~\x60])`,              // emphasis marks, as one run
  String.raw`<[^\s<>][^<>]*>`,                    // a tag, a comment, a processing instruction
  String.raw`&#?[0-9A-Za-z]+;`,                   // a character reference
  String.raw`!?\[\]\([^()\n]*\)`,                 // a link or an image without text
].join('|');
const MARKUP_RUN = new RegExp(MARKUP, 'g');
const MARKUP_IN_NUMBER = new RegExp(String.raw`\d(?:(?:${GAP})?(?:${MARKUP}))+(?:${GAP})?\d|\d\.{2,}\d|\d[^\S\n]*'[^\S\n]*\d|\d[^\S\n]+,[^\S\n]*\d`, 'g');
/** A tag that opens directly behind a digit, wherever it ends: what a renderer draws behind the number is then not what the
 *  reader reads there ("9<b title="a>b">412" is drawn as 9412, and the pattern above loses the tag at the bracket inside
 *  its attribute). A tag starts with a letter, a slash, an exclamation mark or a question mark; "5<10" compares. */
const TAG_BEHIND_DIGIT = /\d<[A-Za-z/!?]/g;
/** A mark of plain ASCII between two digits that is no separator the reader knows: a backslash or a bar glued between them
 *  is drawn like a slash or a colon ("10\30", "10|30"), a caret raises to a power ("10^3"), a semicolon glued between them
 *  may be a list's or a typist's colon ("10;30"). A backslash separates nothing a reader knows, so it is such a mark also
 *  with white space beside it ("10 \ 30"). The separators the reader knows are - : / . , ' and _; the signs of a relation
 *  (+ = < >), a percent sign, brackets and quotes leave two numbers, and so do a bar with white space beside it, which
 *  sets the cells of a table apart ("| 412 | 9 |"), and a semicolon followed by white space, which closes a clause. */
const ASCII_MARK_BETWEEN_DIGITS = /\d(?:[\\|;^#@&$!?]{1,3}|[^\S\n]+\\{1,3}[^\S\n]*|\\{1,3}[^\S\n]+)\d/g;
/** A look-alike letter next to a digit: 1 followed by two Cyrillic O is drawn as 100 */
const LOOKALIKE_AT_DIGIT = new RegExp(String.raw`\d${LOOKALIKE.source}|${LOOKALIKE.source}\d`, 'gu');
/** The capitals of Cyrillic and Greek that have a Latin twin (A B E K M H O P C T Y X S I J Q W, Z N): a word written in these
 *  alone is drawn as a word in Latin capitals — the way a status is written. Escapes, for the reason given at LOOKALIKE. */
const TWIN_CAPITALS = new RegExp(String.raw`^[\u0410\u0412\u0415\u041A\u041C\u041D\u041E\u0420\u0421\u0422\u0423\u0425\u0405\u0406\u0408\u04AE\u04C0\u051A\u051C\u0391\u0392\u0395\u0396\u0397\u0399\u039A\u039C\u039D\u039F\u03A1\u03A4\u03A5\u03A7\u03F9\u037F]{2,}$`, 'u');
/** Signs that state a relation between two numbers and are drawn like no separator: arrows, the multiplication, plus-minus and
 *  comparison signs ("500 → 300" is two numbers) */
const ARROWS = String.raw`\u2190-\u21FF\u27F0-\u27FF\u2794\u279C\u27A1`;
const MATH_RELATIONS = String.raw`\u00D7\u00B1\u2260\u2264\u2265\u2248`;
const RELATION_SIGNS = ARROWS + MATH_RELATIONS;
/** A mark between two digits that is none of the separators the reader knows: any character that is not ASCII, not a letter of
 *  a word, not a digit and not white space (a prime, a dot operator, a raised colon, an Arabic decimal separator, a katakana
 *  middle dot, the accent NFKC writes as a space and a combining mark) — or a letter that is drawn as a mark: a modifier letter
 *  (the long-vowel mark, a turned comma), a Hangul letter outside a syllable block (the old middle dot), a Latin letter that is
 *  not a plain one (the saltillo is an apostrophe, a click letter a bar) or a letter of a script named in UNCASED_TWINS (the
 *  syllabics hold a middle dot). With or without
 *  white space around it, on one line, such a mark may join the two numbers into one figure, time or fraction for a reader, and
 *  the check cannot tell. Not among them: the long dash and the minus sign, which the reader of a claim handles, and the signs
 *  of a relation. */
const UNCASED_TWINS = String.raw`\p{Script=Lisu}\p{Script=Canadian_Aboriginal}\p{Script=Runic}\p{Script=Old_Italic}\p{Script=Tifinagh}`;
const MARK = String.raw`(?![${RELATION_SIGNS}\u2014\u2212])(?:[^\x00-\x7F\p{L}\p{N}\s]|\p{Lm}|[\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF${UNCASED_TWINS}]|(?![\x00-\x7F])\p{Script=Latin})`;
const MARK_BETWEEN_DIGITS = new RegExp(String.raw`\d[^\S\n]*(?:${MARK}){1,3}[^\S\n]*\d`, 'gu');

const UNCASED_WORD = new RegExp(`^[${UNCASED_TWINS}]+$`, 'u');
const UNCASED_LETTER = new RegExp(`[${UNCASED_TWINS}]`, 'u');
/** A mark glued to a number, in front of it or behind it, that the reader cannot read as a sign or as anything else: any
 *  symbol that is no currency sign and no comparison or arithmetic sign (a box-drawing line, a triangle, an arrow of any
 *  direction, a macron — NFKC writes it as a space and a combining mark), a modifier letter (the long-vowel mark), a Hangul
 *  letter outside a syllable block (the vowel drawn as a dash). Any of them may be meant, or read, as a minus sign or a
 *  mark of a fall. No list says which symbols are: every symbol the reader does not know is one. An arrow with a number on
 *  its far side states a relation between the two ("500→300") and is left to them, and a degree sign behind a number is
 *  its unit. Punctuation is not among the marks: a wave dash says "about", a bullet opens an item, a quote opens a
 *  quotation. */
const MARK_BESIDE = new RegExp(String.raw`^(?![${MATH_RELATIONS}])(?:[^\x00-\x7F\p{L}\p{N}\p{P}\p{Sc}\s]|\p{Lm}|[\u1100-\u11FF\uA960-\uA97F\uD7B0-\uD7FF])$`, 'u');
const DEGREE = '\u00B0';
/** A hyphen or a minus sign that the reader did not read as the sign of the number behind it, with nothing but brackets, a
 *  currency sign and white space between the two, and at least one bracket or currency sign among them — "(-)48.2",
 *  "(-) 48.2", "-$ 48.2", "- $48.2", "-(48.2)". A hyphen set apart by white space alone is a dash, and so is one that
 *  opens a line (a list item). The same behind the number: a minus sign in brackets ("48.2(-)"). */
const SIGN_SET_OFF = /(?:^|[^0-9A-Za-z_\p{L}])-((?:[^\S\n]|[()[\]]|\p{Sc}){1,4})$/u;
const SIGN_SET_OFF_BEHIND = /^[^\S\n]?[([]-[)\]]/;

/** A word the check cannot compare because of the letters it is written in:
 *  - Latin letters mixed with look-alikes of another script (Cyrillic, the Greek twins, or one of the scripts named below
 *    whose letters imitate Latin capitals);
 *  - only Cyrillic or Greek capitals that have a Latin twin (the word is drawn as Latin capitals, the way a status is written);
 *  - shaped like a status or a code — no plain small letter — with Latin letters that are not the plain ones (a stroked O
 *    before K, a word in small capitals);
 *  - only capitals of some other script that has capitals: no table says which of them are drawn like Latin ones;
 *  - only letters of a script without capitals whose letters were modelled on Latin capitals or are widely used to imitate them
 *    (Lisu, Canadian syllabics, runes, Old Italic, Tifinagh).
 *  A word with plain small letters, and a word of Cyrillic or Greek letters that have no twin, is prose in some language. */
function inDisguise(word: string): boolean {
  const letters = word.replace(/\p{M}+/gu, '');
  if (!/[^\x00-\x7F]/.test(letters)) return false;
  if (/\p{Script=Latin}/u.test(letters) && (LOOKALIKE.test(letters) || UNCASED_LETTER.test(letters))) return true;
  if (Array.from(letters).length < 2 || /[a-z]/.test(letters)) return false;
  if (TWIN_CAPITALS.test(letters)) return true;
  if (/^\p{Script=Latin}+$/u.test(letters)) return true;
  if (UNCASED_WORD.test(letters)) return true;
  return /^\p{Lu}+$/u.test(letters) && !/[\p{Script=Cyrillic}\p{Script=Greek}]/u.test(letters);
}

/** What a claim cannot be compared on, after canonical folding: a numeric character that is not a decimal digit (a dingbat or
 *  superscript digit, a fraction, a Roman numeral sign), symbols drawn as letters, a word written in letters that pass for
 *  others (see inDisguise), a look-alike letter set against a digit, digits with nothing but markup or points between them, and
 *  two digits with a mark between them that is no separator the reader knows. `text`: the claim in canonical form, its grouped numbers already joined
 *  (a grouping apostrophe is a separator the reader knows). */
function unreadableIn(text: string): string[] {
  const odd = new Set<string>();
  // named with the numbers around it, a few digits of each: the two whole numbers say more to a person than their nearest digits
  const withNumbers = (m: RegExpMatchArray) => {
    let from = m.index!, to = m.index! + m[0].length;
    while (from > 0 && m.index! - from < 12 && /\d/.test(text[from - 1])) from--;
    while (to < text.length && to - m.index! - m[0].length < 12 && /\d/.test(text[to])) to++;
    odd.add(text.slice(from, to));
  };
  // markup of any length: named by how it starts and by the digit behind it
  for (const m of text.matchAll(MARKUP_IN_NUMBER)) odd.add(m[0].length > 48 ? `${m[0].slice(0, 40)}…${m[0].slice(-1)}` : m[0]);
  for (const m of text.matchAll(ASCII_MARK_BETWEEN_DIGITS)) withNumbers(m);
  if (text.includes('<')) for (const m of text.matchAll(TAG_BEHIND_DIGIT)) withNumbers(m);
  if (/[^\x00-\x7F]/.test(text)) {
    for (const m of text.matchAll(ODD_NUMERIC)) odd.add(m[0]);
    for (const m of text.matchAll(LETTER_SYMBOLS)) odd.add(m[0]);
    for (const m of text.matchAll(/[\p{L}\p{M}]+/gu)) if (inDisguise(m[0])) odd.add(m[0]);
    for (const m of text.matchAll(LOOKALIKE_AT_DIGIT)) odd.add(m[0]);
    for (const m of text.matchAll(MARK_BETWEEN_DIGITS)) withNumbers(m);
  }
  return [...odd];
}

/** Read a claim into the tokens that must be found. `cited`: the steps the claim cites — an `obs:N` written into the sentence is
 *  citation syntax only for one of those; any other N is a number like every other.
 *  - Digit groups joined by a grouping separator (a comma, white space, an apostrophe, an underscore before groups of three) are one
 *    number. Groups joined by white space are also kept as written: a list of three-digit numbers looks the same.
 *  - A digit group with a leading zero that follows another figure across white space or a few marks ("1 00", "1, 000", "1·000")
 *    is compared as written: shortening 000 to 0 would let any zero in a result stand for it.
 *  - A figure with a magnitude suffix or word is the multiplied value; its bare mantissa never grounds it.
 *  - Letters glued to a figure are a unit only when the reader knows the unit (UNITS). A run of capitals is a status and is
 *    looked up as one; any other letters are a suffix the check cannot read (`tails`) — a letter of any script but those
 *    that write a counter against its number (Hangul, Chinese characters, kana).
 *  - A symbol glued to a figure that the reader does not know, and a hyphen it did not read as the sign, may be a minus
 *    sign (`maybeMinus`).
 *  - A time rewritten from words without its half of the day has two readings (`openTimes`), and a time before an am or
 *    pm that moves its hour is not the time the sentence states (`movedTimes`).
 *  - Ordinals (1st, 25th) are not figures. */
export function readClaim(text: string, cited?: ReadonlySet<number>): Claim {
  const spaced = new Map<string, { groups: string[]; times: number }>();
  const open = new Set<string>();
  const canonical = writtenDates(canonText(text), open);
  // "(1,234)", "($1,234)": a number in parentheses written in groups is an amount, the way a ledger writes a negative one.
  // Remembered by its digits, because the commas are gone when the figures are read
  const groupedInParens = new Set<string>();
  for (const m of canonical.matchAll(/\([ \p{Sc}]{0,2}(\d{1,3}(?:,\d{3})+)(?![\d,])/gu)) groupedInParens.add(m[1].replace(/,/g, ''));
  const joined = canonical.replace(THOUSANDS, '$1').replace(GROUPED, (m) => {
    const whole = ungroup(m);
    if (/\s/.test(m)) { const seen = spaced.get(whole); if (seen) seen.times++; else spaced.set(whole, { groups: m.split(/\s+/), times: 1 }); }
    return whole;
  });
  const { text: body, markers } = stripEnumeration(joined);
  const c: Claim = { nums: [], dates: [], monthDays: [], chains: [], ids: [], shorts: [], commaPairs: [], spacedPairs: [], spelled: [], tails: [], openTimes: open, movedTimes: [], unreadable: unreadableIn(joined) };
  // A direction control or a Hangul filler is gone from the canonical form, and with it what a person sees: named by its code
  // point, since the character itself shows nothing
  for (const ch of new Set(String(text ?? '').match(DRAWN_OTHERWISE) ?? [])) c.unreadable.push(`U+${ch.codePointAt(0)!.toString(16).toUpperCase()}`);
  const forms = (n: string) => { const canonical = canonNum(n); return canonical === n || !Number.isFinite(Number(canonical)) ? [n] : [n, canonical]; };
  let figureEnd = -1;            // where the previous figure ended
  let plain = -1;                // its index in `nums` when it was a plain number without a unit, else -1
  let list: number[] = [];       // indices of the integers of a run joined by single commas
  let listEnd = -1;
  const closeList = () => { if (list.length === 2) c.commaPairs.push([list[0], list[1]]); list = []; listEnd = -1; };
  // Single capitals in a row with nothing but marks and white space between them spell a word. Two of them only when one
  // space apart ("O K"): "A/B", "A, B" and "I/O" are pairs of letters. Three or more however they are set apart — more
  // spaces, a tab, a slash, a comma, emphasis marks, one letter per line. Markup between two letters is drawn as nothing
  // ("S<b>H</b>I", "S&shy;H"): what is written inside it neither ends the word nor counts towards the gap
  let spelt = '';
  let speltEnd = -1;
  let oneSpaceApart = true;
  const closeSpelt = () => { if (spelt.length >= 3 || (spelt.length === 2 && oneSpaceApart)) c.spelled.push({ word: spelt }); spelt = ''; speltEnd = -1; oneSpaceApart = true; };
  const markup = /[<&]|\[\]\(/.test(body) ? Array.from(body.matchAll(MARKUP_RUN), (m) => [m.index, m.index + m[0].length]) : [];
  let nextMarkup = 0;
  const inMarkup = (start: number, end: number) => {
    while (nextMarkup < markup.length && markup[nextMarkup][1] <= start) nextMarkup++;
    return nextMarkup < markup.length && markup[nextMarkup][0] <= start && end <= markup[nextMarkup][1];
  };
  scan(body, (t) => {
    if (spelt && markup.length && inMarkup(t.start, t.end)) { /* drawn as nothing: the spelt word goes on behind it */ }
    else if (t.kind === 'word' && /^[A-Z]$/.test(t.text)) {
      if (spelt) {
        // a long gap is read only where markup may account for its length; the gaps of a text do not overlap, so reading
        // them is linear over the text
        const far = t.start - speltEnd > SPELT_GAP;
        let gap = far && !markup.length ? undefined : body.slice(speltEnd, t.start);
        if (gap !== undefined && markup.length) gap = gap.replace(MARKUP_RUN, '');
        if (gap === undefined || gap.length > SPELT_GAP || /[\p{L}\p{N}]/u.test(gap)) closeSpelt();
        else if (gap !== ' ') oneSpaceApart = false;
      }
      spelt += t.text; speltEnd = t.end;
    } else closeSpelt();
    if (t.kind === 'figure' && t.shape === 'int' && !t.sign && listEnd === t.at - 1 && body[listEnd] === ',' && list.length) list.push(c.nums.length);
    else { closeList(); if (t.kind === 'figure' && t.shape === 'int' && !t.sign) list = [c.nums.length]; }
    switch (t.kind) {
      case 'ref': if (cited && !cited.has(Number(t.text))) c.nums.push({ text: t.text, tries: forms(t.text) }); break;
      case 'date': c.dates.push(t.text); break;
      case 'monthday': c.monthDays.push(t.text); break;
      case 'ordinal': break;
      case 'code': c.ids.push({ text: t.text, kind: 'code' }); break;
      case 'zeros': c.nums.push({ text: t.text, tries: [t.value], wholeLower: t.text.toLowerCase() }); break;
      case 'word': {
        const w = t.text;
        if (w.length === 2) { if (isShortToken(w)) c.shorts.push(w); break; }
        if (w.length < 2) break;
        if (/^[A-Z](?:[-.][A-Z])+$/.test(w)) { c.spelled.push({ word: w.replace(/[-.]/g, ''), written: w }); break; }
        if (/\d/.test(w)) { c.ids.push({ text: w, kind: 'code' }); break; }
        if (isEnumLike(w)) { c.ids.push({ text: w, kind: 'status' }); break; }
        const parts = statusParts(w);
        if (parts.length) c.ids.push({ text: w, kind: 'disguised', parts });
        else if (isIdent(w)) {
          // "statusOK", "result_NG": a name the observation may not hold, ending in — or made with — a two-letter verdict
          const verdicts = w.split(/[-._]/).flatMap((seg) => (/^[A-Z]{2}$/.test(seg) ? [seg] : /[a-z][A-Z]{2}$/.test(seg) ? [seg.slice(-2)] : []));
          c.ids.push({ text: w, kind: 'name', ...(verdicts.length ? { verdicts } : {}) });
        }
        // "now-OK": a two-letter verdict behind a hyphen is still a two-letter verdict
        else if (/[-._]/.test(w)) for (const seg of w.split(/[-._]/)) if (/^[A-Z]{2}$/.test(seg)) c.shorts.push(seg);
        break;
      }
      case 'scaled': case 'figure': {
        // What stands directly in front of the digits, as one character (an emoji is two code units)
        const low = body.charCodeAt(t.at - 1), high = body.charCodeAt(t.at - 2);
        const mark = low >= 0xDC00 && low <= 0xDFFF && high >= 0xD800 && high <= 0xDBFF ? body.slice(t.at - 2, t.at) : body[t.at - 1] ?? '';
        const bare = t.kind === 'scaled' || !t.unit;
        const front = body.slice(Math.max(0, t.at - 3), t.at);
        const behind = body.slice(t.end, t.end + 4);
        // "(48.2)", "(48.2%)", "($48.2)", "(1,234)": the way a ledger writes a negative amount. An amount is written as one — with
        // a point, a currency or percent sign, in groups, with a magnitude. A bare whole number in parentheses is a count
        // ("Equipment on L1 (2):", "RELEASED (2)") and is compared as the number it is
        const inParens = bare && /\([ \p{Sc}]{0,2}$/u.test(front) && /^ ?(?:% ?)?\)/.test(behind);
        // What stands directly behind the token, as one character
        const next = String.fromCodePoint(body.codePointAt(t.end) ?? 0x20);
        const amount = t.kind === 'scaled' || t.shape !== 'int' || /\p{Sc}/u.test(front) || /^ ?%/.test(behind) || groupedInParens.has(t.run) || spaced.has(t.run);
        const marker = t.kind === 'figure' && markers.has(t.at);
        const ledger = inParens && amount && !marker;
        // "− 48.2", "▼ 48.2": a minus sign proper or a mark of a fall, set apart from its number (a long dash set apart is a dash)
        const apart = /([^\s])[^\S\n]+$/.exec(body.slice(Math.max(0, t.at - 5), t.at))?.[1] ?? '';
        const markApart = apart === MINUS || (apart !== LONG_DASH && SIGN_MARKS.has(apart));
        // "48.2-": the way some ledgers print a negative amount · "48.2↓", "48.2▼", "48.2↘": a mark behind the number that the
        // reader cannot read — unless a number follows it, which makes it a mark between two numbers ("500→300")
        const minusBehind = (next === '-' && !/[\p{L}\p{N}_]/u.test(body[t.end + 1] ?? ''))
          || (next !== DEGREE && MARK_BESIDE.test(next) && !/^[^\S\n]{0,2}\d/.test(body.slice(t.end + next.length, t.end + next.length + 3)))
          || SIGN_SET_OFF_BEHIND.test(body.slice(t.end, t.end + 4));
        // What the reader did not take for a sign and a person may: a hyphen behind another hyphen or a point ("--48.2"), a
        // minus sign or a mark of a fall in front of the currency sign ("-$48.2"), any other mark glued in front that it cannot
        // read ("ㅡ48.2", "─48.2", "↘48.2"; between two digits such a mark is reported as unreadable or states a relation),
        // a hyphen with only brackets or a currency sign between it and the number ("(-)48.2", "- $48.2")
        const beforeMark = body[t.at - mark.length - 1] ?? '';
        const signedCurrency = /\p{Sc}/u.test(mark) && (beforeMark === '-' || beforeMark === MINUS || SIGN_MARKS.has(beforeMark));
        const markInFront = MARK_BESIDE.test(mark) && !/\d[^\S\n]{0,2}$/.test(body.slice(Math.max(0, t.at - mark.length - 3), t.at - mark.length));
        const setOff = SIGN_SET_OFF.exec(body.slice(Math.max(0, t.at - 6), t.at));
        const signSetOff = !!setOff && /[()[\]\p{Sc}]/u.test(setOff[1]) && !opensLine(body, t.at - setOff[1].length - 1);
        const signUnread = !t.sign && mark === '-';
        const maybeMinus = !t.sign && !signUnread && (ledger || SIGN_MARKS.has(mark) || markApart || minusBehind || signedCurrency || markInFront || signSetOff);
        if (t.kind === 'scaled') { c.nums.push({ text: t.sign + t.text, tries: [t.sign + t.value], written: t.text, ...(t.mantissa ? { mantissa: t.sign + t.mantissa } : {}), ...(maybeMinus ? { maybeMinus } : {}), ...(signUnread ? { signUnread } : {}) }); break; }
        // Letters glued to the figure that are no unit the reader knows. Capitals are a status — unless they spell a unit of
        // the list in another letter case ("9PPM", "23MIN"): a unit or a status, and nothing says which
        if (t.unit && !UNITS.has(t.unit)) c.tails.push({ whole: t.run + t.unit, tail: t.unit, kind: /^[A-Z]{2}$/.test(t.unit) ? 'short' : /^[A-Z]{3,}$/.test(t.unit) && !UNITS_ANY_CASE.has(t.unit.toLowerCase()) ? 'status' : 'suffix' });
        // The figure and what is glued to it, as the observation may write it too: its letters, or the rest of a token it heads
        let whole = t.unit ? t.run + t.unit : undefined;
        if (!t.unit) {
          JOINED_TAIL.lastIndex = t.end;
          const rest = JOINED_TAIL.exec(body);
          if (rest) {
            whole = t.run + rest[0];
            // "412μ", "412ʙ": a letter glued to the digits that the reader does not read is a suffix like any other
            if (/^\p{L}/u.test(rest[0])) c.tails.push({ whole, tail: rest[0], kind: 'suffix' });
          }
        }
        if (t.shape === 'chain') {
          const moved = t.unit ? undefined : movedByHalfDay(t.run, body.slice(t.end, t.end + 6));
          if (moved) c.movedTimes.push({ time: t.run, written: moved });
          c.chains.push(t.run);
          break;
        }
        const n = t.sign + t.run;
        // "1 00", "1\t000", "1, 000", "1·000": what stands between this group and the figure before it is white space or a few marks
        const gap = figureEnd >= 0 && t.at - figureEnd <= 8 ? body.slice(figureEnd, t.at) : '';
        const afterGroup = t.shape === 'int' && !t.sign && /^0\d/.test(t.run) && /^(?:\s+|[^0-9A-Za-z]{1,3})$/u.test(gap);
        // "1.250" is the text as written; whether it says 1.25 or 1250 the reader cannot tell, so neither reading grounds it outright
        const pointed = t.shape === 'dec' && POINT_GROUP.test(t.run);
        const tries = pointed || afterGroup ? [n] : forms(n);
        // "10 : 30", "10: 30", "10 /30": a colon, a slash or a dash between two numbers with white space on either side of it, on one
        // line (a dash that opens the next line is a bullet); with none the two are one chain already. A colon followed by white
        // space is also how a label ends ("shift 1: 412 good") — there the two are a pair only if they have the shape of a time
        const sep = plain >= 0 && !t.sign && t.start - figureEnd <= 8 ? /^([^\S\n]*)([:/\u2014\u2212-])([^\S\n]*)$/.exec(body.slice(figureEnd, t.start)) : null;
        const label = !!sep && sep[2] === ':' && !sep[1] && !(/^\d{1,2}$/.test(c.nums[plain].text) && /^[0-5]\d$/.test(t.run));
        if (sep && (sep[1] || sep[3]) && !label) c.spacedPairs.push([plain, c.nums.length, sep[2]]);
        c.nums.push({ text: n, tries, ...(whole ? { whole } : {}), ...(pointed ? { readings: [canonNum(n), t.sign + t.run.replace('.', '')] } : {}), ...(marker ? { marker } : {}), ...(maybeMinus ? { maybeMinus } : {}), ...(signUnread ? { signUnread } : {}) });
        if (t.shape === 'int' && !t.sign && !t.unit) listEnd = t.end; else if (list.length) closeList();
        break;
      }
    }
    if (t.kind === 'figure' || t.kind === 'scaled') { figureEnd = t.end; plain = t.kind === 'figure' && t.shape !== 'chain' && !t.unit ? c.nums.length - 1 : -1; }
  });
  closeList(); closeSpelt();
  // Groups are a list only where every occurrence of the number is written in groups: "9412 … 9 412" says 9412 twice
  if (spaced.size) {
    const written = new Map<string, ClaimNumber[]>();
    for (const n of c.nums) if (spaced.has(n.text)) { const same = written.get(n.text); if (same) same.push(n); else written.set(n.text, [n]); }
    for (const [whole, same] of written) { const { groups, times } = spaced.get(whole)!; if (same.length === times) for (const n of same) n.groups = groups; }
  }
  return c;
}

/** What `groundInObservation` returns. */
export interface ObservationGrounding {
  /** True when every checked token was found as written and nothing about the sentence is in doubt. */
  ok: boolean;
  /** Every token not found as written, including the names the 60 % rule tolerated and the tokens listed in `soft`. */
  missing: string[];
  /** Number of tokens compared — two-character tokens and numbers in parentheses that may be list markers not counted.
   *  0 = nothing to check, which is not the same as correct. */
  checked: number;
  /** Set (with `ok: false`) when nothing in the sentence is refuted but something in it is in doubt: hand the sentence to a
   *  person instead of dropping it. It lists the tokens (or characters) in doubt. */
  soft?: string[];
  /** Present with `soft`: one human-readable sentence per kind of doubt, naming the tokens. For display — it contains text the
   *  model wrote. */
  reasons?: string[];
  /** The missing tokens the observation holds in another letter case. */
  otherCase?: string[];
}

/** One reason a sentence that nothing refutes still cannot be accepted as it stands */
interface Doubt { label: string; tokens: string[]; note: string }
export type Grounding = ObservationGrounding & { doubts?: Doubt[] };
const listed = (toks: string[]) => { const d = [...new Set(toks)]; return d.length > 5 ? `${d.slice(0, 5).join(', ')} and ${d.length - 5} more` : d.join(', '); };

/** Compare a claim that has been read with evidence that has been read: a bounded number of lookups per claim token (one per
 *  form of the token and per index of the view). */
export function ground(c: Claim, ix: EvidenceView): Grounding {
  const inNums = (n: ClaimNumber, minus = '') => n.tries.some((v) => ix.nums.has(minus + v));
  const asWritten = (n: ClaimNumber) => (n.written !== undefined && ix.written.has(n.written)) || (n.whole !== undefined && ix.words.has(n.whole)) || (n.wholeLower !== undefined && ix.wordsLower.has(n.wholeLower));
  // Digit groups set apart by white space could be numbers of their own unless one of them starts with a zero ("1 000")
  const couldBeSeparate = (n: ClaimNumber) => n.groups !== undefined && !n.groups.slice(1).some((part) => part.startsWith('0'));
  // found · found only as the one number its groups make, where they could be separate numbers · found only without the minus
  // sign it may carry · found only as the number before a word that may be a magnitude · found only as the separate numbers its
  // groups may be, each as written (the 000 of "1 000" is not the 0 of a result) · found only under one reading of a point
  // before three digits · found only where the observation holds the number in doubt · a possible list marker · missing
  const state = c.nums.map((n) => {
    if (n.signUnread) return inNums(n, '-') || inNums(n) || asWritten(n) ? 'sign unread' : 'missing';
    if (n.maybeMinus ? inNums(n, '-') : inNums(n) || asWritten(n)) {
      // "9 412" over a result that holds 9412: one number, or a 9 and a 412 the result does not hold. Without doubt only when
      // the result writes the groups the same way, or holds them as separate numbers too
      return couldBeSeparate(n) && !ix.spaced.has(n.text) && !n.groups!.every((part) => ix.nums.has(part)) ? 'joined' : 'found';
    }
    if (n.maybeMinus && (inNums(n) || asWritten(n))) return 'unsigned';
    if (n.mantissa !== undefined && (ix.nums.has(n.mantissa) || ix.nums.has(canonNum(n.mantissa)))) return 'unscaled';
    if (n.groups?.every((part) => ix.nums.has(part))) return 'separate';
    // "1.250" over a result that holds 1.25 or 1250 (with both, whichever is meant is there), and 1.25 or 1250 over a result
    // that holds "1.250"
    if (n.readings?.every((v) => ix.nums.has(v))) return 'found';
    if (n.readings?.some((v) => ix.nums.has(v)) || (n.written === undefined && n.tries.some((v) => ix.pointed.has(v)))) return 'reading';
    // the observation holds the number only before a letter that may multiply it ("412 K"): neither there nor missing
    if (!n.maybeMinus && n.written === undefined && n.tries.some((v) => ix.loose.has(v))) return 'loose';
    // …or only with letters or the rest of a code attached ("5m", "24-B017")
    if (n.written === undefined && n.tries.some((v) => ix.attached.has(v))) return 'attached';
    return n.marker ? 'marker' : 'missing';
  });
  const commas: string[] = [];
  for (const [a, b] of c.commaPairs) {
    const decimal = `${c.nums[a].text}.${c.nums[b].text}`;
    if (ix.nums.has(decimal) || ix.nums.has(canonNum(decimal))) { state[a] = 'found'; state[b] = 'found'; }
    else if (state[a] !== 'missing' && state[b] !== 'missing') commas.push(`${c.nums[a].text},${c.nums[b].text}`);
  }
  // "10 : 30" over a result that holds 10 and 30: each number is there, the time (or fraction, or range) they are written as is not
  const apart: string[] = [];
  for (const [a, b, mark] of c.spacedPairs) {
    if (ix.chains.has(`${c.nums[a].text}${mark === LONG_DASH || mark === MINUS ? '-' : mark}${c.nums[b].text}`)) { state[a] = 'found'; state[b] = 'found'; }
    else if (state[a] === 'found' && state[b] === 'found') apart.push(`${c.nums[a].text} ${mark} ${c.nums[b].text}`);
  }
  const inState = (s: string) => c.nums.filter((_, i) => state[i] === s);
  const missNum = inState('missing').map((n) => n.text);
  const unsigned = inState('unsigned').map((n) => n.text);
  const unscaled = inState('unscaled').map((n) => n.text);
  const separate = inState('separate');
  const joined = inState('joined').map((n) => n.groups!.join(' '));
  const readings = inState('reading').map((n) => n.text);
  const loose = inState('loose').map((n) => n.text);
  const attached = inState('attached').map((n) => n.text);
  const markers = inState('marker').map((n) => `(${n.text})`);
  // A time written without its half of the day ("9시 40분") is 09:40 or 21:40. Found — as a time `held` reports — without
  // doubt only where the observation writes it the same open way or holds both; with one of the two it is in doubt, with
  // neither it is missing
  const halfDays: string[] = [];
  const openTime = (time: string, held: (t: string) => boolean): boolean => {
    const other = otherHalfDay(time);
    if (held(time) ? ix.openTimes.has(time) || held(other) : !held(other)) return held(time);
    halfDays.push(time);
    return true;
  };
  const missDate = c.dates.filter((date) => {
    const d = date.toLowerCase();
    if (d.length <= 10) return !ix.days.has(d);
    const day = d.slice(0, 10), time = d.slice(11);
    return !(c.openTimes.has(time) ? openTime(time, (t) => ix.stamps.has(`${day} ${t}`)) : ix.stamps.has(`${day} ${time}`));
  });
  // A date written without its year is found in any date of that month and day
  for (const md of c.monthDays) if (!ix.monthDays.has(md)) missDate.push(`--${md}`);
  // A chain is evidence as written, as a whole token. One exception, and only for a person: a range of two numbers whose ends
  // the observation holds separately (40-45 over {"low":40,"high":45})
  const ranges: string[] = []; const missChain: string[] = [];
  for (const chain of c.chains) {
    if (c.openTimes.has(chain)) { if (!openTime(chain, (t) => ix.chains.has(t))) missChain.push(chain); continue; }
    if (ix.chains.has(chain) || (POINT_GROUPS.test(chain) && ix.nums.has(chain.replace(/\./g, '')))) continue;
    const r = RANGE.exec(chain);
    const end = (e: string) => ix.nums.has(e) || (!/^0\d/.test(e) && ix.nums.has(canonNum(e)));
    if (r && end(r[1]) && end(r[2])) ranges.push(chain); else missChain.push(chain);
  }
  // Words and codes. A status (and a two-character token) must be there in the letter case the claim wrote: results are full of
  // lower-case field names made of the same letters — "ok":true, "shipped":false, "l2":0 — and a field name is not the value the
  // sentence states. Codes and names are found in any letter case: no field name spells WO-240 or totalGood by accident.
  const refuted: string[] = []; const cased: string[] = []; const inside: string[] = []; const missId: string[] = [];
  const names: string[] = []; const lostNames: string[] = [];
  // A status the observation holds only with a mark beside it, or only as what a failed command was asked to set, is neither
  // there nor refuted
  const beside: string[] = []; const asked: string[] = [];
  const inDoubt = (tok: string) => (ix.beside.has(tok) ? (beside.push(tok), true) : ix.asked.has(tok) ? (asked.push(tok), true) : false);
  const status = (tok: string) => {
    if (ix.words.has(tok)) return;
    missId.push(tok);
    if (inDoubt(tok)) return;
    if (ix.wordsLower.has(tok.toLowerCase())) cased.push(tok); else refuted.push(tok);
  };
  const missShort: string[] = []; const short: string[] = [];
  const twoLetters = (tok: string) => {
    if (ix.words.has(tok)) return;
    missShort.push(tok);
    if (inDoubt(tok)) return;
    if (ix.wordsLower.has(tok.toLowerCase())) cased.push(tok); else short.push(tok);
  };
  for (const id of c.ids) {
    if (id.kind === 'status') { status(id.text); continue; }
    if (id.kind === 'disguised') { if (!ix.words.has(id.text)) id.parts!.forEach(status); continue; }
    if (id.kind === 'name') names.push(id.text);
    const lower = id.text.toLowerCase();
    if (ix.wordsLower.has(lower)) continue;
    missId.push(id.text);
    // A name the observation does not hold may be a verdict glued to a label ("statusOK"): its two capitals are checked
    id.verdicts?.forEach(twoLetters);
    // "_WO-240_": underscores written around a token are decoration; without them it is the observation's token, or part of one
    const bare = lower.replace(/^_+|_+$/g, '');
    if (ix.parts.has(bare) || (bare !== lower && ix.wordsLower.has(bare))) inside.push(id.text);
    else if (id.kind === 'name') lostNames.push(id.text);
    else refuted.push(id.text);
  }
  c.shorts.forEach(twoLetters);
  // Letters glued to a figure. Where the observation writes the same token nothing is in doubt; otherwise capitals are
  // looked up as the status they are, and any other letters are a suffix nobody can vouch for
  const suffixes: string[] = [];
  for (const t of c.tails) {
    if (ix.words.has(t.whole)) continue;
    if (t.kind === 'status') status(t.tail); else if (t.kind === 'short') twoLetters(t.tail); else suffixes.push(t.whole);
  }
  // Letter-only names (camelCase, dotted or underscored keys) are the one place a miss is tolerated: at least 60 % of them must be
  // there, counted by occurrence and by distinct name — writing a real name three times does not buy a false one
  const share = (all: string[], lost: string[]) => (all.length === 0 ? 1 : (all.length - lost.length) / all.length);
  const namesOk = Math.min(share(names, lostNames), share([...new Set(names)], [...new Set(lostNames)])) >= 0.6;
  const hardOk = missNum.length === 0 && missDate.length === 0 && missChain.length === 0 && refuted.length === 0 && namesOk;
  const doubts: Doubt[] = [];
  const doubt = (label: string, tokens: string[], note: (list: string) => string) => { if (tokens.length) doubts.push({ label, tokens, note: note(listed(tokens)) }); };
  doubt('letter case', cased, (l) => `found in the observation only in another letter case: ${l} — that may be a field name or a word rather than the value the sentence states, needs a human check`);
  doubt('short tokens', short, (l) => `short token(s) not found in the observation: ${l} — a two-character token is too ambiguous to refute, needs a human check`);
  doubt('joined statuses', beside, (l) => `found in the observation only with a mark or a letter joined to it: ${l} — that may be another value (NOT/SHIPPED, SHIPPED+HOLD) or the same one in a notation the check does not read, needs a human check`);
  doubt('asked values', asked, (l) => `found only in the input of a command that failed: ${l} — that is what was asked for, not what the system holds, needs a human check`);
  doubt('longer tokens', inside, (l) => `found in the observation only inside a longer token: ${l} — that may be another object or field than the one the sentence names (a token written between underscores is compared without them), needs a human check`);
  doubt('range ends', ranges, (l) => `the ends of the range were found separately, not the range as written: ${l} — needs a human check`);
  doubt('signs', unsigned, (l) => `found only without a minus sign: ${l} — an amount in parentheses, or a number with a dash, a triangle or a mark the check cannot read beside it, may be meant as negative, needs a human check`);
  doubt('signs', inState('sign unread').map((n) => n.text), (l) => `stands behind a hyphen that is not read as its sign: ${l} — a hyphen typed twice may be a dash, a decrement or a minus sign, needs a human check`);
  doubt('suffixes', suffixes, (l) => `letters glued to a number are no unit the check knows: ${l} — they may be a unit, a magnitude (a thousand or a million times as much) or a word, needs a human check`);
  doubt('number readings', readings, (l) => `found only under one reading of a point before three digits: ${l} — it may be a decimal point or a thousands separator, needs a human check`);
  doubt('half days', halfDays, (l) => `a time that does not say which half of the day it means: ${l} — the observation holds the morning hour or the evening hour, not both, and the sentence may mean either, needs a human check`);
  // "09:40 pm" over a result that holds 09:40 and does not write it with the same word
  const moved = c.movedTimes.filter((m) => ix.chains.has(m.time) && !ix.words.has(m.written)).map((m) => m.written);
  doubt('half days', moved, (l) => `a time followed by an am or pm that moves its hour: ${l} — the check compares the time as written and does not apply the word (09:40 pm is 21:40), needs a human check`);
  doubt('attached numbers', attached, (l) => `found in the observation only with something attached that the check cannot read: ${l} — letters that are no unit it knows, the rest of a longer code, or the other half of a year and month, needs a human check`);
  doubt('list markers', markers, (l) => `numbers in parentheses that count 1, 2, … are not in the observation: ${l} — they may be list markers or counts, needs a human check`);
  doubt('magnitudes', unscaled, (l) => `found only as the bare number: ${l} — a letter set apart, or 경 or 조 after a number may be a magnitude (a thousand, a million, a billion, a trillion) or a word (a grade, a team, a piece, a match), needs a human check`);
  doubt('magnitudes', loose, (l) => `found in the observation only before a letter or word that may be a magnitude: ${l} — the observation may state a thousand or a million times as much, needs a human check`);
  doubt('spaced groups', separate.map((n) => n.groups!.join(' ')), (l) => `found only as separate numbers: ${l} — digit groups set apart by white space may be read as one number, needs a human check`);
  doubt('spaced groups', joined, (l) => `found only as one number: ${l} — digit groups set apart by white space may also be separate numbers, needs a human check`);
  doubt('spaced marks', apart, (l) => `two numbers the observation holds separately stand around a colon, a slash or a dash: ${l} — that may be read as one time, fraction or range, needs a human check`);
  doubt('decimal commas', commas, (l) => `two numbers the observation holds separately are joined by a comma: ${l} — that may be read as one decimal number, needs a human check`);
  doubt('spaced letters', c.spelled.filter((s) => !ix.words.has(s.word) && !(s.written !== undefined && ix.words.has(s.written))).map((s) => s.word), (l) => `single letters set apart spell a word the observation does not hold: ${l} — that may be read as a status or a code, needs a human check`);
  doubt('unreadable characters', c.unreadable, (l) => `holds characters the check cannot compare: ${l} — a numeric character that is not a plain digit, a word written in look-alike letters, or a mark or markup between two digits, needs a human check`);
  const ok = hardOk && doubts.length === 0;
  return {
    ok, missing: [...missNum, ...separate.map((n) => n.text), ...missDate, ...missChain, ...ranges, ...halfDays, ...moved, ...missId, ...missShort],
    // a number that may be a list marker is looked up, but finding it does not make the sentence one that was checked
    checked: c.nums.filter((n) => !n.marker).length + c.dates.length + c.monthDays.length + c.chains.length + c.ids.reduce((n, id) => n + (id.parts?.length ?? 1), 0) + c.tails.filter((t) => t.kind === 'status').length,
    ...(hardOk && !ok ? { soft: doubts.flatMap((d) => d.tokens), reasons: doubts.map((d) => d.note), doubts } : {}),
    ...(cased.length ? { otherCase: cased } : {}),
  };
}

/** Deterministic observation-grounding check. Both texts are read into tokens by the same rules, and each token of the claim must
 *  be present in the observation as a whole token:
 *  - every number: sign kept; decimal notation normalised ("45.0" is 45); digit groups joined by a grouping separator (a comma, a
 *    space, an apostrophe or a mark typed for one, an underscore — before groups of three) read as ONE number, never group by
 *    group; a number with a magnitude (`412K`, `2 million`, `4 hundred`, `412만`, `412万`) as the multiplied value or exactly as
 *    written, never by its mantissa; a unit glued to a number is not compared when it is one of a short closed list of unit
 *    symbols, written in their own letter case (`412EA`, `55kg`, `23min`, `9ppm`) — the list holds none written only with
 *    the letters that also write a magnitude (k, K, m, M, B), so `5m`, `5mm` and `4KB` are not on it;
 *  - every ISO date and every numeric chain (a time, a slash date, a version, a hyphenated number) as written — never assembled
 *    from its digit groups; a date or a time whose numbers are digits and whose parts are named — with the Korean words or the
 *    Chinese characters for year, month, day, hour and minute (`2026년 12월 2일`, `오전 9시 40분`, `2026年12月2日`), as a
 *    Korean locale prints it (`2026. 12. 2.`), or with an English month name (`Dec 2, 2026`, `2nd December`) — is read as
 *    that date or time on both sides; a date written without its year (`December 2nd`, `12월 2일`) is found in any date of
 *    that month and day. A number, a date or a time written in number words or Chinese numerals is not read;
 *  - every upper-case status token (`SHIPPED`, `IN_PROGRESS`), in capitals, also when it is dressed up inside another token
 *    (`now-SHIPPED`, `_SHIPPED_`, `statusSHIPPED`) or glued to a figure (`48.2PASS`, `09:40DOWN`), and only as a whole status:
 *    `NOT_SHIPPED`, `SHIPPED-PARTIAL` and `SHIPPED_QTY` are other tokens;
 *  - every code that contains a digit (`WO-240`, `x9999`), in any letter case;
 *  - at least 60 % of the letter-only names of three or more characters (camelCase, dotted or underscored keys), in any letter case;
 *  - every two-character token (`OK`, `NG`, `L2`), in the letter case it was written in.
 *
 *  Some results do not refute the claim, because the evidence is ambiguous rather than absent. Then `ok` is false, `soft` lists
 *  the tokens in doubt and `reasons` says why, so the caller can hand the sentence to a person instead of dropping it:
 *  - a two-character token that is not there — also two capitals glued to a figure (`45OK`) or closing a name the observation
 *    does not hold (`statusNG`); a status or two-character token the observation holds only in another letter case (`OK` over
 *    `"ok":true` — also listed in `otherCase`), or only with a mark or a letter of another script joined to it (`SHIPPED` over
 *    `NOT/SHIPPED`, `status=SHIPPED`, `PRD_CANCEL@L2`); a code or name found only inside a longer token (`WO-240` in `WO-240-B`);
 *  - letters glued to a figure that are neither a unit on the list nor capitals (`412Mn`, `$412m`, `5mm`), capitals that
 *    spell a unit of the list in another letter case (`9PPM`, `23MIN`), and a glued letter that is not a plain Latin one
 *    (`412μ`, `5Ω` — a counter in Hangul, Chinese characters or kana is the next word): a unit the check does not know, a
 *    magnitude or a word — unless the observation writes the same token;
 *  - a time written with the Korean words or the Chinese characters for hour and minute, an hour from 1 to 12 and no word
 *    for the half of the day (`9시 40분`, also behind `밤` or `저녁`, which are not read): the morning hour or the evening
 *    hour, of which the observation holds one — clean only with `오전`/`오후`, where the observation writes the time the
 *    same open way, or where it holds both hours; and a time followed, one space apart, by an `am` or `pm` that moves its
 *    hour (`09:40 pm`, `12:05 am`), which the check does not apply — unless the observation writes the same;
 *  - a figure that matches only under one of two readings: a point before three digits (`1.250`) over an observation that
 *    holds 1.25 or 1250 but not `1.250` as written, and either of those numbers over an observation that writes `1.250`;
 *    digit groups set apart by white space (`9 412`) found only as the one number they make where they could be numbers of
 *    their own (no group starts with a zero, and the observation does not write the groups the same way), or found only as
 *    separate numbers; a range of two numbers whose ends are there separately (`40-45` over `{"low":40,"high":45}`); two
 *    numbers joined by a comma (`9,23`), or with a colon, a slash or a dash between them and white space on either side of it
 *    (`10 : 30`, `10: 30`, `9 / 23`), found only separately — a colon followed by white space after a label's number
 *    (`shift 1: 412`) is a pair only when the two have the shape of a time;
 *  - a number that may be negative — an amount in parentheses (written with a point, a currency or percent sign, in groups or
 *    with a magnitude; a bare whole number in parentheses is a count), after a long dash, a triangle mark or a minus sign
 *    set apart from it, behind a minus sign and a currency sign (`-$48.2`), with a symbol glued in front of it or behind it
 *    that the check does not know (a box-drawing line, an arrow of any direction, a Hangul vowel drawn as a dash — not a
 *    currency, comparison, arithmetic or degree sign, and not an arrow between two numbers), behind a hyphen with only
 *    brackets or a currency sign between the two (`(-)48.2`, `- $48.2`; not at the start of a line), before a minus sign,
 *    also one in brackets (`48.2-`, `48.2(-)`) — found only without a minus sign; a number behind a hyphen typed twice
 *    (`--48.2`), found with or without one;
 *  - a number followed by `조` or `경`, by a magnitude letter set apart from it (`412 K`, `412-K`, `412 bn`, `412 Bn`) or,
 *    after a gap, by a Korean magnitude that runs on into a word (`412 억원`, `412 만개` — and `412 만들었다`), found only as
 *    the bare number — and a bare number the observation holds only before such a letter;
 *  - a number the observation holds only with something attached that the check cannot read: one or two letters that are no
 *    unit on the list (`"5m"`), the rest of a longer token — a letter joined to the digits by any mark but white space, a
 *    quote, a comma, a semicolon, a bracket, a percent or a degree sign (`"24-B017"`, `"3.x"`, `"100/day"`, `"99#abc"`,
 *    `"24:B017"`), or glued to them and not a plain Latin letter or an East Asian counter (`"412μ"`) — or as the year or
 *    the month of a period written without its day (`"Dec 2026"`, `"2026년 12월"`);
 *  - numbers in parentheses that count 1, 2, … in running text and are not in the observation: list markers, or counts —
 *    unless every marker stands directly before a code where a list opens (`lots: (1) LOT-0917, (2) LOT-0918`); a run laid
 *    out with every marker at the start of a line is a list;
 *  - a word spelt in single capitals set apart — two of them one space apart (`O K`), three or more however they are set
 *    apart (`S H I P P E D`, `S/H/I/P/P/E/D`, `S<b>H</b>I…`) — that the observation does not hold;
 *  - characters the check cannot compare: a numeric character that is not a decimal digit (a dingbat or superscript digit, a
 *    fraction), a symbol drawn as a letter, a word that mixes Latin letters with look-alikes of another script (or sets one
 *    against a digit), a word written wholly in capitals that pass for Latin ones or in Latin letters that are not the plain
 *    ones, digits with only markup or points between them (`9**412**`, `9<!-- -->412`, `9 <b>412</b>`, `10..30` — a tag or
 *    a character reference of any length), a tag that opens directly behind a digit, wherever it ends (`9<b title="a>b">412`,
 *    `<b>412</b>`), two digits with a mark between them that is no separator the check knows (a
 *    prime variant, a dot operator, a raised colon, an apostrophe that groups nothing, a bar, a caret or a semicolon glued
 *    between them, a backslash with or without white space beside it), and a direction control or a Hangul filler anywhere
 *    in the text (named by code point: what is compared is then not what is drawn).
 *
 *  On the observation side a number counts only where it stands alone: the digits of a date, a time, a chain or a code, digits
 *  that begin a longer alphanumeric token (a hash, a UUID), and the mantissa of exponent notation ground nothing by themselves.
 *  Grouped numbers are read where they can be one: a comma between the items of a list separates them (`[5,100]` holds 5 and 100,
 *  `"L1,412,9,23"` four fields), so in JSON a comma groups digits only inside a string value (`"1,234"` is 1234). A status is a
 *  whole value where it stands free: between white space, quotes, commas, semicolons, brackets, the ends of the text, or
 *  before the punctuation that closes a sentence or a label.
 *  Plain prose is not checked: `checked` counts the tokens compared, and 0 means "nothing to check", not "correct". Two-character
 *  tokens are compared but not counted: a sentence whose only checkable token is `OK` or `L1` is still prose. Nor are
 *  numbers in parentheses that may be list markers: found or not, they do not make a list of plain words a checked sentence.
 *
 *  Pure and synchronous; never throws on any text. Cost: linear in the length of the claim plus the length of the observation —
 *  each text is read once (no token is compiled into a pattern or searched for in the other text), and every claim token costs a
 *  bounded number of set lookups.
 *  @param text the claim, as the model wrote it.
 *  @param obsText the evidence: the result text of the cited observation(s). */
export function groundInObservation(text: string, obsText: string): ObservationGrounding {
  const ix = newIndex();
  readEvidence(ix, { text: obsText });
  const { doubts: _doubts, ...verdict } = ground(readClaim(text), ix);
  return verdict;
}
