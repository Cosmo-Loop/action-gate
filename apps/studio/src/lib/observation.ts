/**
 * How an observation is shown in the host's lane. An observation's `summary` is the text the model is given: the JSON of a
 * result, cut at 4000 characters with ` …[truncated]` at the end, or a sentence for a refusal or a failure. Who wrote it
 * depends on who ran the step: the server, for a step of its own loop; this browser's hook, for a command a person
 * confirmed (it has the whole result of that command and cuts the summary it feeds back). Nothing is added here: this only
 * lays the same data out as a few rows, and says truthfully what the rest is and where it is.
 */
export interface ObservationView {
  /** `object` and `array` when the summary parsed as JSON of that shape; `text` otherwise (also for a cut-off JSON) */
  shape: 'object' | 'array' | 'text';
  /** e.g. "7 fields", "3 rows", "text". For an object it counts the fields as they are listed here (flattened one level),
   *  so that the rows shown and "+N more" add up to it */
  size: string;
  /** For an object: its fields, flattened one level (`byGrade.DICTIONARY`). For an array of objects: the column names. */
  head: string[];
  /** For an object: one [key, value] row per field. For an array: one row of cell texts per item. For text: nothing. */
  rows: string[][];
  /** How many rows or fields are not in `rows` */
  more: number;
  /** For text: its first line, clipped */
  text?: string;
}

const MAX_ROWS = 3, MAX_COLS = 4, MAX_FIELDS = 4;
const cell = (v: unknown): string => {
  if (v === null) return 'null';
  if (typeof v === 'string') return v.length > 48 ? `${v.slice(0, 46)}…` : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  if (Array.isArray(v)) return `${v.length} item${v.length === 1 ? '' : 's'}`;
  if (typeof v === 'object') { const n = Object.keys(v as object).length; return `{${n} field${n === 1 ? '' : 's'}}`; }
  return String(v);
};
const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isScalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

export function viewObservation(summary: string): ObservationView {
  let data: unknown;
  try { data = JSON.parse(summary); } catch { data = undefined; }
  if (Array.isArray(data)) {
    const items = data;
    const size = `${items.length} row${items.length === 1 ? '' : 's'}`;
    const objects = items.filter(isPlain);
    if (objects.length === items.length && items.length > 0) {
      // columns: the scalar fields of the first rows, in the order the server wrote them
      const head: string[] = [];
      for (const o of objects.slice(0, MAX_ROWS)) for (const [k, v] of Object.entries(o)) if (isScalar(v) && !head.includes(k) && head.length < MAX_COLS) head.push(k);
      return { shape: 'array', size, head, rows: objects.slice(0, MAX_ROWS).map((o) => head.map((k) => (k in o ? cell(o[k]) : ''))), more: Math.max(0, items.length - MAX_ROWS) };
    }
    return { shape: 'array', size, head: [], rows: items.slice(0, MAX_ROWS).map((v) => [cell(v)]), more: Math.max(0, items.length - MAX_ROWS) };
  }
  if (isPlain(data)) {
    const fields: string[][] = [];
    for (const [k, v] of Object.entries(data)) {
      if (isPlain(v) && Object.keys(v).length > 0 && Object.keys(v).length <= 4 && Object.values(v).every(isScalar)) for (const [k2, v2] of Object.entries(v)) fields.push([`${k}.${k2}`, cell(v2)]);
      else fields.push([k, cell(v)]);
    }
    const n = fields.length;
    return { shape: 'object', size: `${n} field${n === 1 ? '' : 's'}`, head: fields.map((f) => f[0]), rows: fields.slice(0, MAX_FIELDS), more: Math.max(0, fields.length - MAX_FIELDS) };
  }
  if (typeof data === 'string' || typeof data === 'number' || typeof data === 'boolean') return { shape: 'text', size: 'text', head: [], rows: [], more: 0, text: clip(String(data)) };
  return { shape: 'text', size: 'text', head: [], rows: [], more: 0, text: clip(summary) };
}

const clip = (s: string): string => { const line = s.split('\n').find((l) => l.trim()) ?? ''; return line.length > 160 ? `${line.slice(0, 158)}…` : line; };

/** The whole summary for the "raw" view: JSON is indented, anything else is shown as it came. */
export function prettySummary(summary: string): string {
  try { return JSON.stringify(JSON.parse(summary), null, 2); } catch { return summary; }
}

/** What "the whole result" of a step opens, and what was cut on the way to the model.
 *   · A command a person confirmed (`exec`: the answer of the execute route, kept by this browser): the whole result as the
 *     server returned it. The model was given a summary of it, which this browser's hook cut when it was long.
 *   · A step the server ran itself: the observation as the server sent it. When the server cut it, the rest never reached
 *     this screen, and the row says so instead of calling it whole. */
export interface RawView {
  text: string;
  /** nothing of the result is missing from `text` */
  whole: boolean;
  /** who cut what, as a sentence part; empty when nothing was cut */
  cut: string;
  /** the text the lane lays its few rows out from (viewObservation): the whole result where this browser holds it, so
   *  that a long result of a confirmed command is still read as its fields and not as the head of a cut text */
  lane: string;
}
const count = (n: number) => `${n.toLocaleString('en-US')} character${n === 1 ? '' : 's'}`;
const pretty = (v: unknown): string => {
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v, null, 2) ?? String(v); } catch { return String(v); }
};
export function rawView(ob: { summary: string; omitted?: number }, exec?: { success: boolean; data?: unknown; code?: string; error?: string }): RawView {
  if (exec) {
    const text = exec.success ? pretty(exec.data) : pretty({ code: exec.code, error: exec.error, ...(exec.data !== undefined ? { data: exec.data } : {}) });
    let lane = ob.summary;
    if (exec.success && exec.data !== undefined && typeof exec.data !== 'string') { try { lane = JSON.stringify(exec.data) ?? ob.summary; } catch { /* the summary stands */ } }
    return { text, whole: true, cut: ob.omitted ? `the model was given a summary of it that this browser cut short (${count(ob.omitted)} left out)` : '', lane };
  }
  return { text: prettySummary(ob.summary), whole: !ob.omitted, cut: ob.omitted ? `${count(ob.omitted)} cut by the server before the model and this screen saw them` : '', lane: ob.summary };
}

/** Whether two inputs are the same data, whatever the order of their keys: a card whose input a person changed says so. */
export function sameInput(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameInput(v, b[i]));
  if (isPlain(a) && isPlain(b)) { const ka = Object.keys(a), kb = Object.keys(b); return ka.length === kb.length && ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameInput(a[k], b[k])); }
  return false;
}

/** One input value as the model wrote it, for a proposal's line: JSON, clipped (the whole value is in the title). */
export function inputValue(v: unknown, max = 120): { text: string; full: string } {
  let full: string;
  try { full = JSON.stringify(v) ?? String(v); } catch { full = String(v); }
  return { text: full.length > max ? `${full.slice(0, max - 1)}…` : full, full };
}

/** The entries of a proposed input, or null when it is not an object with fields. */
export function inputEntries(input: unknown): [string, unknown][] | null {
  return isPlain(input) && Object.keys(input).length ? Object.entries(input) : null;
}
