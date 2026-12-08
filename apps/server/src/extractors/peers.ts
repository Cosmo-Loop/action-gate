/** Peer source (linkPeers) file existence check — the deterministic way for extractors to avoid dangling links to other sources' nodes.
 *  (Gate rule 7: a node is rejected entirely if a link target is not in store ∪ batch, so extractors link only to files that exist) */
import type { FsConnector } from '../connectors/fs.js';

const cache = new WeakMap<object, Map<string, Set<string>>>();

/** Key sets of own and peer sources (per ns). Connectors are rebuilt per run, so this refreshes naturally */
export function keySets(fs: FsConnector): Map<string, Set<string>> {
  let m = cache.get(fs);
  if (!m) {
    m = new Map();
    m.set(fs.ns, new Set(fs.keys()));
    for (const p of fs.peerConnectors()) { const s = m.get(p.ns) ?? new Set<string>(); for (const k of p.keys()) s.add(k); m.set(p.ns, s); }
    cache.set(fs, m);
  }
  return m;
}

/** Which source (own or peer) holds the key → ns (null if none). Case-insensitive matching supported */
export function ownerNs(fs: FsConnector, key: string, ci = false): string | null {
  for (const [ns, keys] of keySets(fs)) {
    if (keys.has(key)) return ns;
    if (ci) { const lk = key.toLowerCase(); for (const k of keys) if (k.toLowerCase() === lk) return ns; }
  }
  return null;
}

/** Search peers only (own source excluded) — for a source that reads the same files with another extractor (e.g. rule drafts) linking to the original nodes */
export function peerNs(fs: FsConnector, key: string, ci = false): string | null {
  for (const [ns, keys] of keySets(fs)) {
    if (ns === fs.ns) continue;
    if (keys.has(key)) return ns;
    if (ci) { const lk = key.toLowerCase(); for (const k of keys) if (k.toLowerCase() === lk) return ns; }
  }
  return null;
}

/** Look up by file name (basename with extension) → { ns, key } */
export function findByBasename(fs: FsConnector, base: string): { ns: string; key: string } | null {
  const lb = base.toLowerCase();
  for (const [ns, keys] of keySets(fs)) for (const k of keys) if ((k.split('/').pop() || '').toLowerCase() === lb) return { ns, key: k };
  return null;
}

/*
 * Secret redaction. Every pattern here runs on text an outsider can commit (source files, documents) on the server's event loop,
 * so each one is linear in the length of its input: a key name is taken as one whole token — it starts where no name character
 * precedes it and runs to the last name character — and only then judged by a test on that token alone. A pattern that lets the
 * secret word float inside the name (`[\w.-]*(?:pass|token)[\w.-]*`) backtracks cubically on a long run like `passpass…`.
 */

/** A key name is a run of these characters; the token starts where no name character precedes it */
const NAME = String.raw`(?<![A-Za-z0-9_.-])(["']?)([A-Za-z0-9_.-]+)\1`;
/** A quoted string literal. A backslash escapes the next character, so an escaped quote does not end it; single and double quotes
 *  stay on one line, a template literal may span lines. Each alternative reads one character per step, so a scan is linear. */
const LITERAL = String.raw`"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\`(?:[^\`\\]|\\[\s\S])*\``;
/** An unquoted value word, and the characters it is made of (a word ends where none of them follows). Capped so that a value read
 *  ahead of every `name=` in `a=a=a=…` stays a bounded scan. */
const WORD_CH = String.raw`[^\s"'\`,;)}\]]`;
const WORD = String.raw`${WORD_CH}{1,512}(?!${WORD_CH})`;

/** Names that mark a secret in code, matched anywhere in a key (prefixes and suffixes allowed: DB_PASSWORD, apiKey, GITEA_TOKEN,
 *  AWS_SECRET_ACCESS_KEY, dbPass), and the short forms `pw` and `creds` as a whole segment or a camelCase tail (pw, DB_PW, userCreds) */
const SECRET_WORD = /pass(?:wd|word|phrase)?|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|client[_-]?key|credentials?|authorization|auth[_-]?key|session[_-]?key|signing[_-]?key|salt|(?:^|[_.-])(?:pw|creds?)(?:$|[_.-])|[a-z0-9](?:Pw|Creds?)$/i;
/** A name whose last segment is a key (KEY, APP_KEY, encryption_key, encryptionKey) marks a secret when it is given a literal: an
 *  identifier or an expression on the right is code, and a bare lower-case `key` (a JSX attribute, a loop variable) is left out */
const KEY_TAIL = /(?:^|[_.-])KEY$|[_.-]key$|[a-z0-9]Key$/;
const isSecretName = (name: string) => SECRET_WORD.test(name);
const isKeyName = (name: string) => KEY_TAIL.test(name);
/** True when the name marks a secret under the code rule (the same test redact() applies); a key-named entry counts too */
export const secretNamed = (name: string) => isSecretName(name) || isKeyName(name);

const isLiteral = (v: string) => v[0] === '"' || v[0] === "'" || v[0] === '`';
const blank = (v: string) => (isLiteral(v) ? `${v[0]}[redacted]${v[0]}` : '[redacted]');
const alreadyRedacted = (v: string) => /^["'`]?\[redacted/.test(v);

/*
 * The assignment patterns consume only `name` and the separator and read the value ahead: a match on a name that marks no secret
 * (`notes: password=…`) must not swallow the text in which a secret-named assignment starts. Each match yields the span of the
 * value to blank; the spans are applied at once, an overlapped one skipped (the earlier span already covers it).
 */
/** `name = value`, `name: value`, `"name": "value"`, `name := 'value'`. A word after `:` that is itself followed by `=` is a type
 *  annotation (`API_KEY: string = '…'`), not the value — the annotated form below takes it. */
const SECRET_ASSIGN = new RegExp(String.raw`${NAME}\s*(?::=|[:=])\s*(?=(${LITERAL})|(${WORD})(?!\s*=(?![=>])))`, 'g');
/** `name: Type = value` — the annotation (at most 120 characters, no `=`, `;`, quote or line break) is kept, the value goes */
const ANNOTATED_ASSIGN = new RegExp(String.raw`${NAME}\s*:[^=;\n'"\`]{1,120}=(?![=>])\s*(?=(${LITERAL})|(${WORD}))`, 'g');
/** The head of a declaration or an entry: `name =`, `name :=`, `name:` and `name: Type =`, and the typed declarations of the
 *  other languages read here, where the type follows the name: `Dim name As String =` (Visual Basic), `name CONSTANT
 *  VARCHAR2(30) :=` and `name VARCHAR2(30) DEFAULT` (PL/SQL). When the name marks a secret, every string literal of its
 *  initialiser goes, to the end of the statement (see declarationLiterals): the fallback in `process.env.KEY ?? '…'`, a ternary
 *  branch, an array `['admin', '…']`, a concatenation over several lines, a template literal over several lines, a literal with
 *  a doubled quote (`'ab''cd'`, read as two adjacent literals). Over-redaction inside a secret-named declaration is the accepted
 *  error. Every type part is bounded, so a head is read in constant time past its name. */
const SQL_TYPE = String.raw`[ \t]+(?:constant[ \t]+)?[A-Za-z_][\w.]{0,120}`;
const SQL_SIZE = String.raw`(?:%(?:row)?type|[ \t]*\([ \t\w,]{1,40}\))`;
const SQL_NOT_NULL = String.raw`(?:[ \t]+not[ \t]+null)?`;
/** `DEFAULT` counts only after a type with a size or `%TYPE` (`v_pw VARCHAR2(30) DEFAULT`): after a bare word it is English
 *  (`passing the default policy`) */
const TYPED_HEAD = String.raw`[ \t]+as[ \t]+(?:new[ \t]+)?[A-Za-z_][\w.]{0,120}(?:\(\))?[ \t]*=` +
  String.raw`|${SQL_TYPE}${SQL_SIZE}?${SQL_NOT_NULL}[ \t]*:=|${SQL_TYPE}${SQL_SIZE}${SQL_NOT_NULL}[ \t]+default\b`;
const DECL_HEAD = new RegExp(String.raw`${NAME}(?:\s*(?::[^=;\n'"\`]{1,120}=|:=|[:=])|${TYPED_HEAD})(?![=>])\s*`, 'gi');

type Span = [start: number, end: number, to: string];
function applySpans(text: string, spans: Span[]): string {
  if (!spans.length) return text;
  spans.sort((a, b) => a[0] - b[0]);
  let out = ''; let pos = 0;
  for (const [s, e, to] of spans) { if (s < pos) continue; out += text.slice(pos, s) + to; pos = e; }
  return out + text.slice(pos);
}
/** The value spans of every assignment `re` finds whose name `secret(name, literal?)` accepts */
function assignmentSpans(text: string, re: RegExp, secret: (name: string, literal: boolean) => boolean, spans: Span[]) {
  for (const m of text.matchAll(re)) {
    const value = m[3] ?? m[4]; const lit = m[3] !== undefined;
    if (value === undefined || alreadyRedacted(value) || !secret(m[2], lit)) continue;
    const at = m.index! + m[0].length;
    spans.push([at, at + value.length, blank(value)]);
  }
}
/** Work counters of the declaration rule, read by the tests that pin its cost without a clock: `steps` counts the characters
 *  the declaration scans and the literal reads visit, `spans` the literal spans it emits. */
export const declarationWork = { steps: 0, spans: 0 };

/**
 * End (exclusive) of the string literal that opens at `i`. A backslash escapes the next character; a single- or double-quoted
 * literal that is not closed ends at the line break, a template literal that is not closed runs to the end of the text (the
 * accepted error is to blank too much).
 *
 * Whether a quote is escaped does not depend on where a read starts: a read starts on a quote, so every run of backslashes after
 * it is read from its own beginning. Two reads of the same quote kind therefore end at the same place once one passes over the
 * other's start, and every escaped quote a read steps over is remembered with that read's end. A later read that starts on, or
 * steps onto, a remembered quote stops there. Each character is read at most once per quote kind, however many heads reach it
 * and from wherever they start (an escaped quote `\'` read as the start of a literal included).
 */
function literalEnd(text: string, i: number, memo: Map<number, number>): number {
  const known = memo.get(i); if (known !== undefined) return known;
  const q = text[i]; let end = text.length; const passed: number[] = [];
  for (let j = i + 1; j < text.length; j++) {
    declarationWork.steps++;
    const ch = text[j];
    if (ch === '\\') {
      j++;
      if (text[j] === q) { const k = memo.get(j); if (k !== undefined) { end = k; break; } passed.push(j); }
      continue;
    }
    if (ch === q) { end = j + 1; break; }
    if (ch === '\n' && q !== '`') { end = j; break; }
  }
  memo.set(i, end);
  for (const p of passed) memo.set(p, end);
  return end;
}
/** Characters read after a head before the initialiser is cut, whatever the statement looks like. */
const DECL_SCAN = 400;
/** A line that ends with an operator, or a next line that starts with one, continues the statement (`'a' +` / `+ 'b'`, `??`, `?:`). */
const CONTINUES_AFTER = /[-+*/%?:=&|^~!<>(,[{]/;
const CONTINUES_BEFORE = /[-+*/%?:.&|]/;
const isSpace = (ch: string) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r' || ch === '\f' || ch === '\v' || /\s/.test(ch);
/** The first character that is not white space after the line break at `i`, remembered for every line break of the same run of
 *  white space, so a run is read once however many scans stop at it */
function nextNonSpace(text: string, i: number, memo: Map<number, number>): number {
  const known = memo.get(i); if (known !== undefined) return known;
  let k = i + 1; const breaks = [i];
  while (k < text.length && isSpace(text[k])) { declarationWork.steps++; if (text[k] === '\n') breaks.push(k); k++; }
  for (const b of breaks) memo.set(b, k);
  return k;
}
type ScanMemo = { literals: Map<number, number>; breaks: Map<number, number> };
/**
 * The string literals of the initialiser that starts at `from`, and where and how its scan ended. The initialiser ends at a `;`,
 * a `,` or a closing bracket outside the brackets it opens (`{ apiKey = '…', label = 'x' }` keeps `label`'s default), or at a
 * line break that does not continue the statement. Literals are skipped whole, escapes included, so nothing inside one ends it.
 * The scan is cut at the first position more than 2 × DECL_SCAN characters after `from` (at a top-level line break, after
 * DECL_SCAN), white space, brackets and literal starts included: a statement with no end in sight. The window is not widened
 * inside brackets: a secret-like name in a comment or a false hit (`proposalTtlMs` holds `salt`) would otherwise blank every
 * literal up to a closing bracket arbitrarily far away. A literal that starts inside the window is taken whole.
 */
function declarationLiterals(text: string, from: number, memo: ScanMemo): { literals: [number, number][]; end: number; cut: boolean } {
  const literals: [number, number][] = [];
  let depth = 0; let last = '';
  const done = (end: number, cut = false) => ({ literals, end, cut });
  for (let i = from; i < text.length; i++) {
    declarationWork.steps++;
    if (i - from > DECL_SCAN * 2) return done(i, true);
    const ch = text[i];
    if (ch === '"' || ch === "'" || ch === '`') {
      const e = literalEnd(text, i, memo.literals); literals.push([i, e]); i = e - 1; last = ch; continue;
    }
    if (ch === '\n' && depth === 0) {
      if (i - from > DECL_SCAN) return done(i, true);
      if (last && !CONTINUES_AFTER.test(last)) {
        const k = nextNonSpace(text, i, memo.breaks);
        if (k > i + 1 + DECL_SCAN || !CONTINUES_BEFORE.test(text[k] ?? '')) return done(i);
      }
      continue;
    }
    if (isSpace(ch)) continue;
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') { if (depth === 0) return done(i); depth--; }
    else if ((ch === ',' || ch === ';') && depth === 0) return done(i);
    last = ch;
  }
  return done(text.length);
}
/**
 * The literals in the initialiser of every secret-named declaration or entry. A key-named entry (`queryKey: ['health']`) is code
 * unless its value is a literal itself, as in the assignment rule; a key-named declaration (`const APP_KEY = …`) is judged by its
 * name alone.
 *
 * Cost. Every scan visits at most 2 × DECL_SCAN positions, and the literal and line-break reads are shared by all scans, so a
 * text of length n with h heads costs O(n + h × DECL_SCAN) steps and yields at most one span per literal. A head that starts
 * inside an initialiser whose scan ended at its own end (not cut) is not scanned again: its initialiser ends no later than the
 * enclosing one — it is at the same or a deeper bracket level, reads the same characters after its start, and a line break that
 * ends it ends the enclosing one too, since the enclosing scan has just read this head's `=` or `:` — so its literals are
 * already blanked.
 */
function declarationSpans(text: string, spans: Span[]) {
  const memo: ScanMemo = { literals: new Map(), breaks: new Map() };
  const emitted = new Set<number>();
  let coveredUntil = -1;
  for (const m of text.matchAll(DECL_HEAD)) {
    const from = m.index! + m[0].length;
    if (from < coveredUntil) continue;
    const entry = !m[0].trimEnd().endsWith('=');
    if (!(isSecretName(m[2]) || (isKeyName(m[2]) && (!entry || isLiteral(text[from] ?? ''))))) continue;
    const scan = declarationLiterals(text, from, memo);
    if (!scan.cut) coveredUntil = scan.end;
    for (const [s, e] of scan.literals) {
      if (emitted.has(s)) continue;
      emitted.add(s);
      const lit = text.slice(s, e);
      if (alreadyRedacted(lit)) continue;
      spans.push([s, e, blank(lit)]);
      declarationWork.spans++;
    }
  }
}

/*
 * A JWT is three dot-separated runs. A pattern that finds it by its `eyJ` start (`\beyJ[\w-]{8,}\.[\w-]{8,}\.…`) restarts at
 * every `-` inside a run and reads to the end of the run each time (quadratic on `eyJ-eyJ-…`). Instead the whole run of token
 * characters (dots included) is taken once, starting where no token character precedes it, and judged by a scan of its segments.
 */
const JWT_RUN = /(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]*eyJ[A-Za-z0-9_.-]*/g;
/** The run with every JWT in it redacted: a segment part that starts with `eyJ` at a word start and has 8 more characters, then
 *  a segment of at least 8 and one of at least 4 characters. Linear in the run. */
function redactJwtRun(run: string): string {
  const segs = run.split('.'); const out: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const s = segs[i];
    if (i + 2 < segs.length && segs[i + 1].length >= 8 && segs[i + 2].length >= 4) {
      let p = s.indexOf('eyJ');
      while (p > 0 && s[p - 1] !== '-') p = s.indexOf('eyJ', p + 1);   // a word start inside the segment: after `-` (`_` joins words)
      if (p >= 0 && s.length - p >= 11) { out.push(`${s.slice(0, p)}[redacted]`); i += 2; continue; }
    }
    out.push(s);
  }
  return out.join('.');
}

/** Well-known credential shapes that are secret wherever they appear. Every pattern starts where its own run cannot have started
 *  earlier, or needs nothing after an unbounded run, so a failed attempt never rereads a run from inside it. */
const SECRET_SHAPES: [RegExp, string | ((run: string) => string)][] = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted private key]'],
  // the scheme starts where no scheme character precedes it: a `\b` start would rescan every dotted segment of `a.a.a…`
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)([^\s/:@'"]+):([^\s/@'"]+)@/gi, '$1$2:[redacted]@'], // URL userinfo
  [/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{6,}/g, '$1 [redacted]'],
  [JWT_RUN, redactJwtRun], // JWT
  [/\b(?:sk|pk|rk)-[A-Za-z0-9_-]{12,}/g, '[redacted]'],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abprs])[-_][A-Za-z0-9_-]{12,}/g, '[redacted]'],
  [/\bA(?:KI|SI)A[0-9A-Z]{16}\b/g, '[redacted]'],
  [/\bAIza[0-9A-Za-z_-]{30,}/g, '[redacted]'], // Google API key
  [/\b[rsp]k_(?:live|test)_[0-9A-Za-z]{10,}/g, '[redacted]'], // Stripe key
  [/\bnpm_[A-Za-z0-9]{20,}/g, '[redacted]'], // npm access token
  [/((?:^|\s)(?:-u|--user)[ =]?)([^\s:'"]+):([^\s'"]+)/gm, '$1$2:[redacted]'], // curl -u user:password
];

/** Redact secrets — whenever source text is embedded in a node body. Over-redaction is the accepted error: node bodies reach
 *  the KB, its readers and the model provider, so a value that only looks like a secret is dropped too. Linear in the text. */
export function redact(text: string): string {
  let out = text;
  for (const [re, to] of SECRET_SHAPES) out = out.replace(re, to as string);
  const spans: Span[] = [];
  const codeSecret = (name: string, lit: boolean) => isSecretName(name) || (lit && isKeyName(name));
  assignmentSpans(out, ANNOTATED_ASSIGN, codeSecret, spans);
  assignmentSpans(out, SECRET_ASSIGN, codeSecret, spans);
  declarationSpans(out, spans);
  out = applySpans(out, spans);
  return out.replace(/\b(identified\s+by)\s+['"]?[^'";,\s)]+/gi, '$1 [redacted]');
}

/**
 * Prose key names. A name is secret when a secret word ends one of its words, wherever that word sits in the name: at the end
 * (PGPASSWORD, GITHUBTOKEN, jwtsecret, accessToken), before a separator (DB_PASSWORD_FILE, client.secret) or before a capital
 * that starts the next camelCase word (passwordFile, secretKeyBase). Where the name goes on in the same case the word is part of a
 * longer word and the name is not secret (maxTokens, tokenizer, secretary, passwords); `pass` alone is too common an English word
 * and counts only as a later segment (SMTP_PASS, db.pass — never a lone "Pass: 2 of 3", bypass, compass), and `pw` and `pwd` only
 * as a whole segment or a camelCase tail (DB_PW, dbPwd). Tested on the whole name in one pass of each word over it.
 */
/** The compounds come first: at one position the first alternative that matches is taken, and `secret` must not hide `secretkey` */
const PROSE_WORDS = /(?:api|access|private|auth|signing|session|client|secret)_?key|password|passwd|passphrase|secret|token|credentials?/g;
const PROSE_SHORT = /^(?:pw|pwd)$/;
const PROSE_CAMEL = /[A-Za-z0-9](?:Pass|Pw|Pwd)$/;
const isLowerAt = (s: string, i: number) => { const c = s.charCodeAt(i); return c >= 97 && c <= 122; };
const isUpperAt = (s: string, i: number) => { const c = s.charCodeAt(i); return c >= 65 && c <= 90; };
/** True when the secret word that ends at `end` in `name` (exclusive) is not continued by more letters of the same word */
function wordEndsAt(name: string, end: number): boolean {
  if (end >= name.length) return true;
  if (isLowerAt(name, end)) return false;                        // passwords, tokenizer, secretary
  if (isUpperAt(name, end)) return isLowerAt(name, end - 1);     // passwordFile: a new camelCase word; PASSWORDS: the same word
  return true;                                                   // a separator or a digit
}
function proseSecretName(name: string): boolean {
  if (PROSE_CAMEL.test(name)) return true;
  const lower = name.toLowerCase().replace(/-/g, '_');
  for (const m of lower.matchAll(PROSE_WORDS)) if (wordEndsAt(name, m.index! + m[0].length)) return true;
  const segs = lower.split(/[_.]/);
  for (let i = 0; i < segs.length; i++) {
    if (PROSE_SHORT.test(segs[i])) return true;
    if (segs[i] === 'pass' && i > 0 && segs[i - 1] !== '') return true;
  }
  return false;
}
/** The value stops at a backtick too, so inline code around it survives */
const PROSE_ASSIGN = new RegExp(String.raw`${NAME}(?![A-Za-z0-9_.-])\s*(?::=|[:=])\s*(?=("[^"\n]*"|'[^'\n]*')|(${WORD}))`, 'g');
/** Credential shapes in prose: the generic `Token <x>` form only after `Authorization:`, and a Bearer/Basic credential
 *  only when it is not a plain word ("Bearer tokens are …") */
const PROSE_SHAPES: [RegExp, string | ((run: string) => string)][] = [
  ...SECRET_SHAPES.filter(([re]) => !re.source.includes('Bearer')),
  [/\b(Bearer|Basic)\s+(?![A-Za-z]{1,19}\b)[A-Za-z0-9._~+/=-]{6,}/g, '$1 [redacted]'],
  [/\b(Authorization\s*:\s*Token)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 [redacted]'],
];

/** Redact secrets in prose (markdown): the same credential shapes and assignments as redact(), with key names matched as
 *  whole words so documentation keeps its facts (`maxTokens: 2048`, "Token budget per step", "salt: 2.5 g", "Pass: 2 of 3").
 *  Linear in the text. */
export function redactProse(text: string): string {
  let out = text;
  for (const [re, to] of PROSE_SHAPES) out = out.replace(re, to as string);
  const spans: Span[] = [];
  assignmentSpans(out, PROSE_ASSIGN, proseSecretName, spans);
  out = applySpans(out, spans);
  return out.replace(/\b(identified\s+by)\s+['"]?[^'";,\s)`]+/gi, '$1 [redacted]');
}

/**
 * Text of the first banner comment `/***…***\/` (opening and closing runs of at least minStars stars), or ''.
 * A scan with indexOf instead of /\/\*{3,}([\s\S]*?)\*{3,}\// — that regex backtracks polynomially on an unterminated
 * run of stars, and extraction runs on the server's event loop.
 */
export function bannerComment(src: string, minStars: number): string {
  const stars = '*'.repeat(minStars);
  const open = src.indexOf('/' + stars);
  if (open < 0) return '';
  let from = open + 1;
  while (src[from] === '*') from++;
  const close = src.indexOf(stars + '/', from);
  if (close < 0) return '';
  let end = close;
  while (end > from && src[end - 1] === '*') end--;
  return src.slice(from, end);
}
