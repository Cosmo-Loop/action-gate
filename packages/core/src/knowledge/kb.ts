// @cosmo-loop/action-gate core (knowledge) — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Knowledge engine — loader and search over a corpus of markdown nodes. Deterministic, zero dependencies.
 *  loadKB reads every node (markdown + front matter) under the KB directory, whatever its status: curation tools need to see drafts.
 *  Only `status: verified` nodes are the factual axis — retrieve returns verified nodes unless asked otherwise, and the claim gate
 *  refuses a citation of anything else.
 ******************************************************************************/
import { readdirSync, statSync, lstatSync, realpathSync, readlinkSync, openSync, closeSync, fstatSync, readSync, constants as fsc, promises as fsp } from 'fs';
import { join, relative, sep } from 'path';

const STOP = new Set(['그', '및', '의', '을', '를', '은', '는', '이', '가', '에', '로', '와', '과', '도', '수', '것', '더',
  'the', 'a', 'an', 'of', 'to', 'is', 'are', 'and', 'or', 'for', 'in', 'on', 'with', 'as', 'by', 'be']);

// Korean particles / endings, longest first. Applied identically to nodes and queries → better recall on natural Korean queries.
//  Stripped only when the remaining stem is >=2 characters (avoids mangling short words). Recall aid only: the verdict is the deterministic gate's.
const PARTICLES = ['으로서', '이라는', '시키는', '으로', '에서', '에게', '한테', '부터', '까지', '처럼', '보다', '라는',
  '시킨', '하는', '되는', '되어', '하여', '들의', '들을', '들이', '들은',
  '은', '는', '이', '가', '을', '를', '의', '에', '도', '만', '와', '과', '로', '들', '된', '한'];

function stripParticle(t: string): string {
  if (!/[가-힣]$/.test(t)) return t; // only tokens that end in Hangul
  for (const p of PARTICLES) {
    if (t.length > p.length && t.endsWith(p)) {
      const stem = t.slice(0, -p.length);
      if (stem.length >= 2) return stem;
    }
  }
  return t;
}

/** Lightweight English suffix stripping — without it "execute a command" could not find a node saying "commands are never executed".
 *  The rules are deterministic and short: ies→y · sses→ss · drop ing/ed · drop 'es' only after s/x/z/ch/sh, otherwise drop 's' ·
 *  drop a trailing e (a five-letter -ses/-zes word drops only its 's': cases → case, sizes → size). Only ASCII tokens of 5+ characters, and the result keeps at least 3. Applied alike to nodes, queries and claims,
 *  so both sides meet in the same form. Dropping 'es' everywhere split the commonest nouns from their plurals (line → line but
 *  lines → lin; code/codes, rule/rules, date/dates), so a correct claim in the plural missed a node written in the singular. */
function stemEn(t: string): string {
  if (!/^[a-z][a-z0-9]*$/.test(t) || t.length < 5) return t;
  let s = t;
  if (s.endsWith('ies')) s = s.slice(0, -3) + 'y';
  else if (s.endsWith('sses')) s = s.slice(0, -2);
  else if (s.endsWith('ing') && s.length - 3 >= 3) s = s.slice(0, -3);
  else if (s.endsWith('ed') && s.length - 2 >= 3) s = s.slice(0, -2);
  // five letters ending in -ses/-zes are mostly a four-letter singular in -se/-ze (cases, sizes, doses), which is not stemmed: drop 's' only
  else if (/[sz]es$/.test(s) && s.length === 5) s = s.slice(0, -1);
  else if (/(?:[sxz]|ch|sh)es$/.test(s) && s.length - 2 >= 3) s = s.slice(0, -2);
  else if (s.endsWith('s') && !s.endsWith('ss') && !s.endsWith('us') && !s.endsWith('is')) s = s.slice(0, -1);
  if (s.endsWith('e') && s.length >= 5) s = s.slice(0, -1);
  return s.length >= 3 ? s : t;
}
/** Hyphenated codes (KT-20 · WO-101 · L1-A) lose their meaning when split — emit the whole code as a token too (a claim such as "KT-20 is built on L2" used to be a MISMATCH). */
export const CODE_RE = /\b[a-z]+\d*-[a-z0-9]+(?:-[a-z0-9]+)*\b|\b\d+-[a-z][a-z0-9]*\b/g;

// Dash variants (hyphen, non-breaking hyphen, figure dash, en/em dash, minus, small and full-width hyphen-minus) read as '-':
//  'SOP–99' is the code SOP-99, not the two tokens 'sop' and '99'.
const DASHES = /[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g;
/** @internal — the canonical form every comparison of the knowledge gate starts from: NFKC (full-width letters, composed Hangul),
 *  lower case, dash variants as '-', '_' as a space (so '_SOP-99' still holds the code). Linear in the length of the text. */
export function canonText(text: unknown): string {
  return String(text ?? '').normalize('NFKC').toLowerCase().replace(DASHES, '-').replace(/_/g, ' ');
}
// What separates words: everything that is not a letter, a digit or '-' (codes are cut at '-' afterwards).
//  A fixed list of punctuation used to leave '+', '~', '&', arrows, invisible characters (U+200B, U+2060) and blank-looking
//  characters (U+2800) inside one token, so a sentence joined by them counted as a single word. Hangul fillers (U+115F, U+1160,
//  U+3164, U+FFA0) are letters to Unicode but print as blanks, so they separate too, and so does every other default-ignorable code
//  point: variation selectors (U+FE0F, U+E0100, U+180B) and the combining grapheme joiner (U+034F) are marks to Unicode, so a false
//  sentence joined by them was one token and passed the overlap ratio. They separate rather than vanish, so that two words joined by
//  one are not read as a third word. Combining marks separate as well: after NFKC an accent that belongs to its letter is already part of
//  it (é, Hangul), and the marks that remain can be strung between words (a combining low line prints like an underscore), which made
//  a whole false sentence one token. Scripts that write vowels as marks are cut at them on both sides of every comparison alike.
const SEPARATORS = /[^\p{L}\p{N}-]+|[\u115f\u1160\u3164\uffa0\p{Default_Ignorable_Code_Point}]+/gu;

/** The tokeniser shared by loading, retrieval and the claim gate, so both sides of every comparison meet in the same form:
 *  NFKC and lower case, every character that is not a letter, digit or mark as a separator, a split at Latin/Hangul boundaries, Korean particles and light English suffixes
 *  stripped, stop words and one-character tokens dropped. A hyphenated code that contains a digit (`KT-20`, `WO-101`) is
 *  emitted whole in addition to its parts. Deterministic; never throws (a missing value is read as '').
 *  The result may contain duplicates. */
export function tokenize(text: string): string[] {
  const lower = canonText(text || '');
  const codes = (lower.match(CODE_RE) || []).filter((c) => /\d/.test(c));
  return lower
    // every character that is not part of a word separates (quotes, CJK punctuation, symbols, invisible and blank-looking ones);
    //  then '-' — codes were taken whole above
    .replace(SEPARATORS, ' ').replace(/-/g, ' ')
    // split at Latin/digit ↔ Hangul boundaries: 'input창의' → 'input 창의', 'getapi는' → 'getapi 는' (the particle then drops as a stop word)
    .replace(/([a-z0-9])([가-힣])/g, '$1 $2')
    .replace(/([가-힣])([a-z0-9])/g, '$1 $2')
    .split(/\s+/).map((s) => s.trim())
    .map(stripParticle) // drop particles / endings: '속성을' → '속성', '통일시키는' → '통일'
    .map(stemEn)
    .filter((t) => t.length >= 2 && !STOP.has(t))
    .concat(codes);
}
/** @internal — how many words a token of the overlap ratio stands for. A word is short; a token longer than any word is text the
 *  ratio cannot read as one (a sentence glued by camelCase, digits, hyphens after a code, or a letter that prints like punctuation),
 *  so it counts by its length, one per eight characters. Without it a long glued body was one token against the claim's two true
 *  words and passed the 20 % ratio. */
export function tokenWeight(t: string): number { return t.length <= MAX_WORD_CHARS ? 1 : Math.ceil(t.length / 8); }
const MAX_WORD_CHARS = 24;
/** Is this a content token for the verdict — Hangul-containing >=2 · ASCII >=3 · two characters allowed when they contain a digit (L2 · 4k; line and spec codes used to be dropped wholesale). 'sp', 'ok', 'db' stay excluded. */
export function isContentToken(t: string): boolean {
  if (/[가-힣]/.test(t)) return t.length >= 2;
  return t.length >= 3 || (t.length === 2 && /\d/.test(t));
}

/** One knowledge node. Every string field is always a string: a missing front-matter key becomes '' (title falls back to the id),
 *  so consumers can call string methods without guarding. An empty status is not 'verified', so such a node is never citable;
 *  an empty tier is outside every audience policy, so it is retrievable and citable only when the audience is unrestricted. */
export interface KbNode {
  /** The node id — what a claim cites. */
  id: string;
  /** The title (the id when the file gives none). */
  title: string;
  /** The status as written. Only exactly `verified` makes a node citable. */
  status: string;
  /** Where the node came from, as written. */
  source: string;
  /** The node type, as written. */
  type: string;
  /** The tier, or '' for none. */
  tier: string;
  /** The markdown body after the front matter. */
  body: string;
  /** The tokens of id, title and body (`tokenize`), for retrieval and the overlap check. */
  tokens: Set<string>;
  /** The source of the node disappeared. A loaded knowledge base never contains a stale node: the loader skips them. A node built
   *  by hand with `stale: true` is neither retrieved nor citable. */
  stale?: boolean;
}
/** A knowledge base in memory: node id → node. A loaded one has no prototype, so an id such as `constructor` is an ordinary
 *  key; look nodes up as own properties. */
export type KB = Record<string, KbNode>;

/** Something loadKB skipped or resolved instead of failing: a duplicate id (the first file in path order wins), an unreadable entry,
 *  a file whose front matter could not be read as a node. The corpus still loads; the host decides whether to surface these. */
export interface KbWarning {
  /** The file or directory the warning is about. */
  path: string;
  /** What happened, for a person. Not a contract. */
  message: string;
}
const warningsOf = new WeakMap<object, KbWarning[]>();
/** Warnings recorded while this KB was loaded (and later, e.g. a failed background reload of the env KB). Empty for a KB built by hand. */
export function kbWarnings(kb: KB): KbWarning[] { return warningsOf.get(kb) ?? []; }
/** @internal — attaches a warning to an already loaded KB (used by the env-KB cache when a reload fails and the old corpus stays). */
export function addKbWarning(kb: KB, w: KbWarning): void { const l = warningsOf.get(kb); if (l) l.push(w); else warningsOf.set(kb, [w]); }

// Front matter is a flat 'key: value' list, not full YAML. An indented line is never a key: in YAML it belongs to the value
//  above it ('review:' then '  status: verified'), and reading it as a top-level key let a nested value stand in for the real one. Tolerated, because hand-written vault notes use them: a UTF-8 BOM, CRLF line
//  ends, blank lines before the opening '---', trailing spaces on the fences, a file that ends at the closing fence, values wrapped in
//  quotes, and a trailing ' # comment' on the short keyword fields below. Free-text fields (title, source …) keep a '#' as written:
//  'Issue #42' is a title, not a comment.
const KEYWORD_FIELDS = new Set(['id', 'status', 'tier', 'type', 'stale']);
// Both fences must stand on their own line: a value that ends in '---' ('title: Section A ---') used to close the block mid-line and
//  push every later key (status, tier) into the body. An empty block ('---' directly after '---') is allowed.
const FRONT_MATTER = /^(?:[ \t]*\n)*---[ \t]*\n(?:([\s\S]*?)\n)?---[ \t]*(?:\n([\s\S]*))?$/;

/** How the loader reads one front-matter value: trimmed, a fully quoted value unquoted, and on the short keyword fields a
 *  trailing ' # comment' removed. Exported for the ingest gate, which refuses to store a tier this reading would change. */
export function frontMatterValue(key: string, raw: string): string {
  let v = raw.trim();
  const q = v[0];
  if ((q === '"' || q === "'") && v.length >= 2) {
    const end = v.indexOf(q, 1);
    // a quoted value, optionally followed by a comment: "verified"  # note
    if (end > 0 && (end === v.length - 1 || /^\s+#/.test(v.slice(end + 1)))) return v.slice(1, end);
  }
  if (KEYWORD_FIELDS.has(key)) {
    // the first whitespace followed by '#' starts the comment. A search for two characters, not /\s+#.*$/: that pattern retried
    //  from every position of a long whitespace run, so one line of spaces took time in the square of its length.
    const c = /\s#/.exec(v);
    if (c) v = v.slice(0, c.index).trim();
  }
  return v;
}

/** The front-matter keys a node is built from. */
const NODE_FIELDS = new Set(['id', 'title', 'status', 'tier', 'type', 'source', 'stale']);

// The fields whose value decides whether and for whom a node is citable. Written twice with two different values, the file is
//  ambiguous — the loader would read the first, a YAML tool the last — so the node is read without a status (not citable).
const DECIDING_FIELDS = new Set(['id', 'status', 'tier']);

/** @internal — is a node's `stale` value set: true, 1, or the text true / yes / on / 1 in any case (front matter, a node built by hand
 *  or rebuilt from JSON). A curator who marks a node stale must not see it stay alive because of how the value was spelled. */
export function isStale(v: unknown): boolean {
  return v === true || v === 1 || (typeof v === 'string' && /^\s*(?:true|yes|on|1)\s*$/i.test(v));
}
/** A front-matter key as YAML reads it: `"status"` and `'status'` are the key `status`, and so are the escaped spellings YAML
 *  decodes inside double quotes (`"st\x61tus"`, `"st\u0061tus"`) and the doubled quote inside single ones. Reading such a spelling as
 *  another key let `"status": draft` stand beside `status: verified` without counting as the conflict it is. An escape YAML does not
 *  define is read as the character after the backslash, so it can only create a conflict, never hide one. */
export function frontMatterKey(raw: string): string {
  const k = raw.trim();
  if (k.length < 2 || (k[0] !== '"' && k[0] !== "'") || k[k.length - 1] !== k[0]) return k;
  const inner = k.slice(1, -1);
  if (k[0] === "'") return inner.replace(/''/g, "'").trim();
  return inner.replace(/\\(?:x([0-9a-fA-F]{2})|u([0-9a-fA-F]{4})|U([0-9a-fA-F]{8})|([^]))/g, (_m, x, u, U, c) => {
    const hex = x ?? u ?? U;
    if (hex !== undefined) { const cp = parseInt(hex, 16); return cp <= 0x10ffff ? String.fromCodePoint(cp) : ''; }
    return c ?? '';
  }).trim();
}

/** Parse one markdown file. null = not a node (no front matter). A node without an id is returned with id '' and rejected by the loader.
 *  A key written twice keeps its FIRST value — the rule of the ingest store's reader (parseFrontMatter), so the loader and the
 *  store never read two different statuses or tiers out of one file — except that id, status or tier written twice with different
 *  values leaves the node without a status. `onDuplicate` is told about a repeated node field and whether its values differ. */
function parseNode(raw: string, onDuplicate?: (key: string, conflicting: boolean) => void, onIndented?: (key: string) => void, onExplicitKey?: () => void): KbNode | null {
  const m = String(raw).replace(/^﻿/, '').replace(/\r\n?/g, '\n').match(FRONT_MATTER);
  if (!m) return null;
  const fm: Record<string, string> = Object.create(null);
  let ambiguous = false;
  for (const line of (m[1] ?? '').split('\n')) {
    // YAML's explicit-key form ('? status' on one line, ': draft' on the next) defines a key this flat reader does not read.
    //  Skipping it would keep the plain value while a YAML reader takes the other one, so a block that uses the form has no
    //  status at all (not citable), and the loader says why.
    if (/^[?:](?:\s|$)/.test(line)) { ambiguous = true; onExplicitKey?.(); continue; }
    const i = line.indexOf(':');
    if (i <= 0 || /^\s*#/.test(line)) continue;
    // any white space counts as indentation, not only ' ' and tab: a line indented with NBSP or an ideographic space (YAML copied
    //  from a web page) is nested to the reader, and trim() would otherwise turn it into a top-level key
    if (/^\s/.test(line)) { const k = frontMatterKey(line.slice(0, i)); if (NODE_FIELDS.has(k)) onIndented?.(k); continue; }
    const key = frontMatterKey(line.slice(0, i));
    if (key in fm) {
      const differs = frontMatterValue(key, line.slice(i + 1)) !== fm[key];
      if (differs && DECIDING_FIELDS.has(key)) ambiguous = true;
      if (NODE_FIELDS.has(key)) onDuplicate?.(key, differs && DECIDING_FIELDS.has(key));
      continue;
    }
    fm[key] = frontMatterValue(key, line.slice(i + 1));
  }
  const body = m[2] ?? '';
  const id = fm.id || '';
  return {
    id, title: fm.title || id, status: ambiguous ? '' : fm.status || '', source: fm.source || '', type: fm.type || '',
    // Tier: framework (public to customer-facing AI) · vendor (vendor-internal) · tenant (domain). Unset = '' (no tier): such a node
    //  is retrievable and citable only when the audience is unrestricted — defaulting it to the most public tier let an internal note
    //  that forgot its tier reach a customer-facing answer.
    tier: fm.tier || '', body,
    // stale (source disappeared; flagged by ingest) is excluded from the consumer's factual axis — neither retrievable nor citable. Ingest clears the flag if the source returns.
    //  'True', 'yes', 'on' and '1' count too: a curator who marks a node stale by hand must not see it stay alive.
    stale: isStale(fm.stale),
    tokens: new Set([...tokenize(id), ...tokenize(fm.title || ''), ...tokenize(body)]),
  };
}

/** Collects nodes for loadKB / loadKBAsync. The first file (in sorted path order) that claims an id keeps it; later ones are reported.
 *  The node map has no prototype, so an id such as '__proto__' or 'constructor' is an ordinary key. */
function collector() {
  const nodes: KB = Object.create(null);
  const warnings: KbWarning[] = [];
  const seen = new Map<string, string>(); // id → path of the file that holds it
  const warn = (path: string, message: string) => { warnings.push({ path, message }); };
  const add = (path: string, raw: string) => {
    const repeated = new Set<string>();
    const conflicting = new Set<string>();
    const nested = new Set<string>();
    let explicitKey = false;
    const n = parseNode(raw, (key, differs) => (differs ? conflicting : repeated).add(key), (key) => nested.add(key), () => { explicitKey = true; });
    if (explicitKey) warn(path, "front matter uses YAML's explicit key form ('? key') — it is not read; the node is read without a status and cannot be cited");
    if (repeated.size) warn(path, `front matter repeats ${[...repeated].map((k) => `'${k}'`).join(', ')} — the first value is used`);
    if (conflicting.size) warn(path, `front matter gives ${[...conflicting].map((k) => `'${k}'`).join(', ')} two different values — the node is read without a status and cannot be cited`);
    if (nested.size) warn(path, `front matter has indented ${[...nested].map((k) => `'${k}'`).join(', ')} — nested values are not read, only unindented keys count`);
    if (!n) { if (/^﻿?\s*---/.test(raw)) warn(path, 'front matter could not be read — file skipped'); return; }
    if (!n.id) { warn(path, 'front matter has no id — file skipped'); return; }
    const first = seen.get(n.id);
    if (first !== undefined) { warn(path, `duplicate id '${n.id}' — already defined by ${first}; this file is ignored`); return; }
    if (n.stale) return; // a stale copy does not claim the id: the live file with the same id still loads
    seen.set(n.id, path);
    nodes[n.id] = n;
  };
  const done = () => { warningsOf.set(nodes, warnings); return nodes; };
  return { add, warn, done };
}
const errText = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : String(e));
// Hidden entries (.git, .obsidian, .trash …) are tooling, not knowledge: a note a curator deleted into .trash must stop being citable.
const hidden = (name: string) => name.startsWith('.');
// A directory is identified by its real path, not by dev:ino — some file systems report no inode (0) or one wider than a Number holds,
//  which made two different directories look alike and silently dropped the second. A directory reached again through a symlink alias
//  (or a loop back to an ancestor) is skipped and reported.
const ALIAS = 'already walked under its real path (symlink alias or loop) — skipped';

/** Options of `loadKB` / `loadKBAsync`. */
export interface LoadKBOptions {
  /** The largest node file read, in bytes; a larger file is skipped and reported. @default 1048576 (1 MiB) */
  maxFileBytes?: number;
}
/** The default bound on one node file. A knowledge node is a page of prose; a file a thousand times larger is not one. */
const MAX_FILE_BYTES = 1024 * 1024;
const fileCap = (o?: LoadKBOptions) => { const v = Number(o?.maxFileBytes); return Number.isFinite(v) && v >= 0 ? Math.floor(v) : MAX_FILE_BYTES; };
// Opening without blocking: a FIFO opened for reading would otherwise wait for a writer forever. The type is then checked on the
//  open descriptor, so the file that is read is the file that was checked.
const OPEN_FLAGS = fsc.O_RDONLY | (fsc.O_NONBLOCK ?? 0);
const LEAVES_ROOT = 'symbolic link leaves the knowledge base root — skipped';
const INTO_HIDDEN = 'symbolic link into a hidden folder — skipped';
const NOT_REGULAR = 'not a regular file — skipped';
const tooLarge = (cap: number) => `larger than ${cap} bytes — skipped`;

/** Where a symbolic link may lead: inside the real root, and not into a hidden folder (an alias such as archive -> .trash must not
 *  bring deleted notes back). Returns the reason to skip it, or '' when it may be followed. */
function linkVerdict(rootReal: string, real: string): string {
  if (real !== rootReal && !real.startsWith(rootReal.endsWith(sep) ? rootReal : rootReal + sep)) return LEAVES_ROOT;
  return relative(rootReal, real).split(sep).some(hidden) ? INTO_HIDDEN : '';
}

type ReadAt = (buf: Buffer, at: number, len: number) => number;
/** Read one node file: a regular file of at most `cap` bytes, else a reason to skip it. The buffer is sized by the file, grown only
 *  if the file grows while it is read, and never beyond `cap + 1` bytes. */
function readCapped(size: number, cap: number, read: ReadAt): { text: string } | { skip: string } {
  if (size > cap) return { skip: tooLarge(cap) };
  let buf = Buffer.alloc(size + 1);
  let got = 0;
  for (;;) {
    if (got === buf.length) {
      if (buf.length > cap) return { skip: tooLarge(cap) };
      const bigger = Buffer.alloc(Math.min(cap + 1, buf.length * 2)); buf.copy(bigger, 0, 0, got); buf = bigger;
    }
    const r = read(buf, got, buf.length - got);
    if (r <= 0) break;
    got += r;
  }
  return { text: buf.toString('utf8', 0, got) };
}
// Where an open descriptor really is. The path a walk checked can be swapped for a link (or a directory on it for a link to elsewhere)
//  between the check and the open, so the place is read from the descriptor itself: /proc/self/fd where the system has it, else the
//  real path of the name compared by device and inode with the descriptor (a mismatch is no place at all). null = unknown.
function openedAt(fd: number, p: string, st: { dev: number; ino: number }): string | null {
  try { return readlinkSync(`/proc/self/fd/${fd}`); } catch { /* no procfs: compare the name's real path with the descriptor */ }
  try { const real = realpathSync(p); const s = statSync(real); return s.dev === st.dev && s.ino === st.ino ? real : null; } catch { return null; }
}
async function openedAtAsync(fd: number, p: string, st: { dev: number; ino: number }): Promise<string | null> {
  try { return await fsp.readlink(`/proc/self/fd/${fd}`); } catch { /* no procfs */ }
  try { const real = await fsp.realpath(p); const s = await fsp.stat(real); return s.dev === st.dev && s.ino === st.ino ? real : null; } catch { return null; }
}
const placeVerdict = (rootReal: string | undefined, at: string | null) =>
  rootReal === undefined ? '' : at === null ? 'its real place could not be read — skipped' : linkVerdict(rootReal, at);

/** @internal — read one node file the way the loader does: opened without blocking (a FIFO never waits for a writer), the type checked
 *  on the open descriptor (only a regular file is read), at most `cap` bytes. Returns the text, or the reason the file was not read.
 *  With `rootReal` the file that was opened must lie inside that real root and outside hidden folders, judged on the open descriptor:
 *  a link swapped in after the caller checked the name is not followed out of the root. Throws what open throws (a missing file, no
 *  permission). Shared with the ingest store, which reads the same files.
 *  @param cap the largest file read, in bytes. @default 1048576 (1 MiB)
 *  @param rootReal the real path of the root the file must be in. @default no check */
export function readNodeFile(p: string, cap: number = MAX_FILE_BYTES, rootReal?: string): { text: string } | { skip: string } {
  const fd = openSync(p, OPEN_FLAGS);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { skip: NOT_REGULAR };
    const why = placeVerdict(rootReal, rootReal === undefined ? null : openedAt(fd, p, st));
    if (why) return { skip: why };
    return readCapped(st.size, cap, (buf, at, len) => readSync(fd, buf, at, len, null));
  } finally { closeSync(fd); }
}
async function readNodeFileAsync(p: string, cap: number, rootReal: string): Promise<{ text: string } | { skip: string }> {
  const h = await fsp.open(p, OPEN_FLAGS);
  try {
    const st = await h.stat();
    if (!st.isFile()) return { skip: NOT_REGULAR };
    const why = placeVerdict(rootReal, await openedAtAsync(h.fd, p, st));
    if (why) return { skip: why };
    if (st.size > cap) return { skip: tooLarge(cap) };
    // the same bounded read, one awaited chunk at a time
    let buf = Buffer.alloc(st.size + 1);
    let got = 0;
    for (;;) {
      if (got === buf.length) {
        if (buf.length > cap) return { skip: tooLarge(cap) };
        const bigger = Buffer.alloc(Math.min(cap + 1, buf.length * 2)); buf.copy(bigger, 0, 0, got); buf = bigger;
      }
      const { bytesRead } = await h.read(buf, got, buf.length - got, null);
      if (bytesRead <= 0) break;
      got += bytesRead;
    }
    return { text: buf.toString('utf8', 0, got) };
  } finally { await h.close(); }
}

/** Load every node under root (sync). Only a missing or unreadable root throws: one bad entry below it (a symlink loop, a file without
 *  read permission, a removed file) is skipped and reported through kbWarnings, so it never takes the whole knowledge base down.
 *  The walk stays inside the root: a symbolic link is followed only when its real path is inside the root's real path and outside
 *  hidden folders, and every file is judged again on its open descriptor (a link swapped in after the check is not followed out of the
 *  root; a directory whose real path left the root is not walked); an entry that is not a regular file (a device, a FIFO, a socket) and a file larger than `opts.maxFileBytes` are
 *  skipped and reported, before anything is read from them. */
export function loadKB(root: string, opts?: LoadKBOptions): KB {
  const c = collector();
  const cap = fileCap(opts);
  const visited = new Set<string>(); // real directories already walked — a symlink back to an ancestor is walked once
  statSync(root); // a missing root throws
  const rootReal = realpathSync(root);
  const walk = (dir: string) => {
    const real = realpathSync(dir);
    if (dir !== root) { const why = linkVerdict(rootReal, real); if (why) { c.warn(dir, why); return; } }
    if (visited.has(real)) { c.warn(dir, ALIAS); return; }
    visited.add(real);
    let entries: string[];
    try { entries = readdirSync(dir).sort(); } catch (e) { if (dir === root) throw e; c.warn(dir, `unreadable directory (${errText(e)}) — skipped`); return; }
    for (const e of entries) {
      if (hidden(e)) continue;
      const p = join(dir, e);
      try {
        const l = lstatSync(p, { throwIfNoEntry: false });
        if (!l) continue; // removed mid-walk
        if (l.isSymbolicLink()) {
          let target: string;
          try { target = realpathSync(p); } catch (err) { if (errText(err) === 'ENOENT') continue; throw err; } // a dangling link is skipped quietly
          const why = linkVerdict(rootReal, target);
          if (why) { c.warn(p, why); continue; }
        }
        const s = statSync(p, { throwIfNoEntry: false });
        if (!s) continue;
        if (s.isDirectory()) walk(p);
        else if (e.endsWith('.md')) { const r = readNodeFile(p, cap, rootReal); if ('skip' in r) c.warn(p, r.skip); else c.add(p, r.text); }
      } catch (err) { c.warn(p, `unreadable entry (${errText(err)}) — skipped`); }
    }
  };
  walk(root);
  return c.done();
}

/** loadKB without blocking the event loop — the same result and the same warnings, under the same rules, read with fs.promises.
 *  Use it to (re)load a large corpus inside a server; the env-path service in gate.ts refreshes its cache with it in the background. */
export async function loadKBAsync(root: string, opts?: LoadKBOptions): Promise<KB> {
  const c = collector();
  const cap = fileCap(opts);
  const visited = new Set<string>();
  await fsp.stat(root);
  const rootReal = await fsp.realpath(root);
  const walk = async (dir: string): Promise<void> => {
    const real = await fsp.realpath(dir);
    if (dir !== root) { const why = linkVerdict(rootReal, real); if (why) { c.warn(dir, why); return; } }
    if (visited.has(real)) { c.warn(dir, ALIAS); return; }
    visited.add(real);
    let entries: string[];
    try { entries = (await fsp.readdir(dir)).sort(); } catch (e) { if (dir === root) throw e; c.warn(dir, `unreadable directory (${errText(e)}) — skipped`); return; }
    for (const e of entries) {
      if (hidden(e)) continue;
      const p = join(dir, e);
      try {
        let l;
        try { l = await fsp.lstat(p); } catch (err) { if (errText(err) === 'ENOENT') continue; throw err; }
        if (l.isSymbolicLink()) {
          let target: string;
          try { target = await fsp.realpath(p); } catch (err) { if (errText(err) === 'ENOENT') continue; throw err; }
          const why = linkVerdict(rootReal, target);
          if (why) { c.warn(p, why); continue; }
        }
        let s;
        try { s = await fsp.stat(p); } catch (err) { if (errText(err) === 'ENOENT') continue; throw err; }
        if (s.isDirectory()) await walk(p);
        else if (e.endsWith('.md')) { const r = await readNodeFileAsync(p, cap, rootReal); if ('skip' in r) c.warn(p, r.skip); else c.add(p, r.text); }
      } catch (err) { c.warn(p, `unreadable entry (${errText(err)}) — skipped`); }
    }
  };
  await walk(root);
  return c.done();
}

/** @internal — the tiers argument as the gate reads it: `undefined` (no restriction), or the strings of an array. Any other value
 *  (a string, a Set, null, an object) allows no tier: a caller that meant to restrict must never get an unrestricted answer. */
export function readTiers(t: unknown): string[] | undefined {
  if (t === undefined) return undefined;
  return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : [];
}
/** @internal — can this value stand as a node in a verdict: an object whose status is a string and whose tokens are a Set, and that
 *  is not flagged stale (`isStale`: true, 1, 'true', 'yes', 'on', '1'). A knowledge base built by hand (or rebuilt from JSON) may hold anything; what cannot be read is not evidence. */
export function usableNode(n: unknown): n is KbNode {
  return !!n && typeof n === 'object' && typeof (n as KbNode).status === 'string' && (n as KbNode).tokens instanceof Set && !isStale((n as KbNode).stale);
}
/** @internal — the options argument of a public gate function as the gate reads it. `undefined` is no options. A plain object is read
 *  for its fields. Anything else (an array of tiers passed where the options go, a string, null, a class instance) is an argument the
 *  gate cannot read: it allows no tier, so a caller that meant to restrict never gets an unrestricted answer. */
export function readOptions<T extends object>(opts: unknown): Partial<T> & { tiers?: string[] } {
  if (opts === undefined) return {};
  const plain = !!opts && typeof opts === 'object' && !Array.isArray(opts) && (Object.getPrototypeOf(opts) === Object.prototype || Object.getPrototypeOf(opts) === null);
  if (!plain) return { tiers: [] } as unknown as Partial<T> & { tiers?: string[] };
  return { ...(opts as T), tiers: readTiers((opts as { tiers?: unknown }).tiers) } as Partial<T> & { tiers?: string[] };
}
// The nodes of a knowledge base that retrieval may consider (see usableNode); none when the argument is not an object.
const nodesOf = (kb: unknown): KbNode[] => (kb && typeof kb === 'object' ? Object.values(kb as KB).filter(usableNode) : []);

// ── idf (inverse document frequency) — down-weights tokens that are common across the corpus (BM25 idf formula).
//  Background: a plain overlap count lets generic tokens ('extend', 'plan', 'register' …) pull unrelated nodes to the top;
//  observed live with a real model — unrelated queries ranked unrelated nodes as top evidence candidates.
//  The KB object is a reused load cache, so the df table is tied to its lifetime (WeakMap).
const dfCache = new WeakMap<object, Map<string, number>>();
function dfMap(kb: KB): Map<string, number> {
  let m = dfCache.get(kb);
  if (m) return m;
  m = new Map();
  for (const n of nodesOf(kb)) for (const t of n.tokens) m.set(t, (m.get(t) || 0) + 1);
  dfCache.set(kb, m);
  return m;
}
// The id and title tokens of a node, computed once per node object instead of on every query.
const headTokCache = new WeakMap<KbNode, { id: Set<string>; title: Set<string> }>();
function headTokens(n: KbNode) {
  let h = headTokCache.get(n);
  if (!h) { h = { id: new Set(tokenize(n.id)), title: new Set(tokenize(n.title)) }; headTokCache.set(n, h); }
  return h;
}

/** Options of `kbRetrieve` / `retrieve`. */
export interface RetrieveOptions {
  /** Allowed tiers (per audience) — only nodes in these tiers are candidates; a node without a tier never is. Unset = every tier;
   *  a value that is not an array allows no tier. */
  tiers?: string[];
  /** Allowed statuses. Default ['verified']: only citable nodes reach the model as evidence (a draft in the prompt is unapproved text
   *  the model can repeat under a verified node's id). 'all' = every status — for curation tools that must show drafts. */
  statuses?: string[] | 'all';
}

/** One retrieval hit. */
export interface RetrievedNode {
  /** The node id. */
  id: string;
  /** The node title. */
  title: string;
  /** The retrieval score (higher = better). Comparable within one call only. */
  score: number;
  /** The beginning of the body on one line, at most `SNIPPET_CHARS` (240) characters — what the model is shown of the node. */
  snippet: string;
}

/** How many characters of a node the model is shown at most. One bound for the core's retrieval and for what an injected
 *  retriever returns (runCopilot cuts a longer snippet), so the size of the evidence block does not depend on who retrieved. */
export const SNIPPET_CHARS = 240;

/** The beginning of a text as the model is shown it: its first `SNIPPET_CHARS` characters, one fewer when the cut would fall
 *  inside a surrogate pair. Half a pair is not a character and has no UTF-8 encoding; whether a model API accepts a request
 *  that carries one is the API's choice, so the core never produces one. A text within the bound is returned as it is. */
export function snippetHead(text: string): string {
  if (text.length <= SNIPPET_CHARS) return text;
  const last = text.charCodeAt(SNIPPET_CHARS - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? SNIPPET_CHARS - 1 : SNIPPET_CHARS);
}

/** Lexical retrieval over a knowledge base (exported from the package as `kbRetrieve`): the `k` best nodes for a query, best first.
 *  Score = idf-weighted token overlap (body 1× · id 2× · title 1×). No term frequency and no length normalisation, deliberately:
 *  tokens are a set, so "BM25-lite (idf only)" is the honest name. Semantic search is not the core's job — inject a
 *  `CopilotRetriever` instead. Retrieval decides what the model is shown, never whether a claim is accepted.
 *  Only `verified` nodes are returned unless `opts.statuses` says otherwise; a node without a tier is never returned when
 *  `opts.tiers` is set, and nothing is when `opts.tiers` is not an array. A node flagged `stale`, or one that is not a well-formed
 *  `KbNode` (its `tokens` not a Set), is never returned. A node that shares no token with the query is not returned, so the result may be shorter than `k`.
 *  @param k how many nodes at most. @default 5 */
export function retrieve(kb: KB, query: string, k = 5, opts: RetrieveOptions = {}): RetrievedNode[] {
  const qt = tokenize(query);
  const o = readOptions<RetrieveOptions>(opts);
  const tiers = o.tiers;
  const st = o.statuses;
  // anything other than 'all' or an array is treated as the default — an unexpected value must not widen what the model sees
  const statuses = st === 'all' ? undefined : Array.isArray(st) ? st : ['verified'];
  const nodes = nodesOf(kb);
  if (!nodes.length) return [];
  const dfm = dfMap(kb);
  const N = nodes.length;
  const idf = (t: string) => { const df = dfm.get(t) || 0; return Math.log(1 + (N - df + 0.5) / (df + 0.5)); };
  return nodes
    .filter((n) => (!tiers || (!!n.tier && tiers.includes(n.tier))) && (!statuses || statuses.includes(n.status)))
    .map((n) => {
      let s = 0; const h = headTokens(n);
      for (const t of qt) {
        const w = idf(t);
        if (n.tokens.has(t)) s += w;
        if (h.id.has(t)) s += 2 * w;
        if (h.title.has(t)) s += w;
      }
      return { n, score: s };
    })
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(0, k))
    // snippet: the model must see the body to cite its content — given only titles it invents content or answers "no evidence"
    //  (observed in benchmarks). The beginning of the body on one line — built for the returned nodes only, not for the whole corpus.
    .map(({ n, score }) => ({ id: n.id, title: n.title, score, snippet: snippetHead(String(n.body ?? '').replace(/\s+/g, ' ').trim()) }));
}
