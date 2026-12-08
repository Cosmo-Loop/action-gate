// @cosmo-loop/action-gate core (knowledge) — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Authoring citation service — wires the knowledge gate into authoring.
 *  Verifies that AI-authored artifacts (a UI shell, handlers, a front+back handoff) **cite verified
 *  knowledge**: on top of the structural axis (types / safety / contracts) it adds an *evidence* axis
 *  (documented patterns). Reuses kb.ts as the single source of truth.
 *  Shadow (observe only) vs. enforce (reject ungrounded output) is the caller's decision.
 *  Grounding here is structural (pattern → node exists and is verified); free-text token overlap
 *  (MISMATCH) is gate.ts's job.
 ******************************************************************************/
import { KB } from './kb';

/** A citation rule: when `test` matches the stripped source, the source "uses" `used`, which must be grounded in `node` (a verified KB node id).
 *  Rules are the host's vocabulary (its component names, its handler patterns) — the core ships none. */
export interface CiteRule {
  /** The name of the pattern, for the report. */
  used: string;
  /** Matched against the source with comments removed. Its `g` and `y` flags are ignored, so the verdict does not depend on earlier calls. */
  test: RegExp;
  /** The id of the knowledge node that documents the pattern. An empty id reports the pattern as `unmapped`. */
  node: string;
}

/** What a citation check found. */
export interface CiteResult {
  /** Patterns in use whose node exists and is `verified`. */
  grounded: { used: string; node: string }[];
  /** Patterns in use whose node is missing (`reason` starts with `FABRICATED`) or not verified (`UNVERIFIED(<status>)`). */
  ungrounded: { used: string; node: string; reason: string }[];
  /** Patterns in use whose rule names no node. */
  unmapped: string[];
  /** The ids of the verified nodes the source rests on, without duplicates. */
  cites: string[];
  /** True when nothing is ungrounded and nothing is unmapped. With no rules there is nothing to check, and this is true. */
  ok: boolean;
}

/** What `citeHandoff` returns: the check of the shell, of each handler, and their union. */
export interface CiteHandoffResult {
  /** The check of the UI shell source. */
  shell: CiteResult;
  /** One check per handler source, in the order given. */
  handlers: CiteResult[];
  /** The ids of every verified node cited anywhere, without duplicates. */
  cites: string[];
  /** True when the shell and every handler are ok. */
  ok: boolean;
}

/** Judge every rule that matched, one by one. Two rules may share `used` and point at different nodes: each is grounded on its own
 *  node (a map from used → node let the second rule's node vouch for the first rule's match). Node lookups are own-property only. */
function ground(matched: CiteRule[], kb: KB): CiteResult {
  const grounded: CiteResult['grounded'] = [];
  const ungrounded: CiteResult['ungrounded'] = [];
  const unmapped = new Set<string>();
  const cited = new Set<string>();
  const seen = new Set<string>();
  for (const r of matched) {
    const key = `${r.used}\u0000${r.node}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!r.node) { unmapped.add(r.used); continue; }
    const n = Object.prototype.hasOwnProperty.call(kb, r.node) ? kb[r.node] : undefined;
    if (!n) ungrounded.push({ used: r.used, node: r.node, reason: 'FABRICATED (node does not exist)' });
    else if (n.status !== 'verified') ungrounded.push({ used: r.used, node: r.node, reason: `UNVERIFIED(${n.status})` });
    else { grounded.push({ used: r.used, node: r.node }); cited.add(r.node); }
  }
  return { grounded, ungrounded, unmapped: [...unmapped], cites: [...cited], ok: ungrounded.length === 0 && unmapped.size === 0 };
}

// Characters after which a '/' starts a regular expression literal rather than a division.
const REGEX_PREV = new Set(['', '(', ',', '=', ':', '[', '!', '&', '|', '?', '{', ';', '+', '-', '*', '%', '<', '>', '~', '^']);
// Where the scanner cannot know which a '/' is: after '}' (the end of a block, or of an object literal), after a keyword that may be an
//  identifier ('of', 'yield', 'await'), after '++' / '--'. Both readings are scanned (see citeSource).
const AMBIGUOUS_PREV = new Set(['}']);
const REGEX_KEYWORDS = /(?:^|[^\w$.])(?:return|typeof|instanceof|in|of|new|delete|void|throw|case|do|else|yield|await)$/;
// The keywords that may also be plain identifiers: after them a '/' is ambiguous. A keyword after '.' is a property name (division).
const SOFT_KEYWORDS = /(?:^|[^\w$.])(?:of|yield|await)$/;
// A '(' after these keywords opens a statement head: after its ')' a '/' starts a regular expression (`if (ok) /re/.test(s)`), not
//  a division. Reading it as a division let a '/*' or '//' inside that regular expression open a comment and hide the code after it.
const STATEMENT_HEAD = /(?:^|[^\w$.])(?:if|while|for(?:\s+await)?|with)\s*$/;
// JavaScript ends a line comment at LF, CR, U+2028 and U+2029. The scanner works on LF only, so the other three are read as LF first:
//  otherwise code after an invisible U+2028 ran but was scanned as part of the comment.
const LINE_ENDS = /\r\n?|[\u2028\u2029]/g;
const WS = /\s/;
// How much code before a '/' or a '(' the decisions above look at: the longest keyword plus its separator ('for await', 'instanceof').
const TAIL = 24;

/** @internal — remove comments from JS/TS source, leaving string, template and regular-expression literals intact. A plain regex replace treated
 *  '//' and '/*' inside a string ("http://x") as a comment and erased the code after it, hiding a use from the rules. Every
 *  JavaScript line terminator (LF, CR, CRLF, U+2028, U+2029) ends a line comment; the result has LF line ends.
 *  Where a '/' may be a division or the start of a regular expression and the scanner cannot tell (see AMBIGUOUS_PREV), `regexFirst`
 *  decides; citeSource scans both ways. Linear in the input: the output is collected in pieces and the decisions read a short tail of
 *  the code before the current character, never the output itself. */
export function stripComments(input: string, regexFirst = false): string {
  const src = String(input ?? '').replace(LINE_ENDS, '\n');
  const pieces: string[] = [];
  let tail = ''; // the last TAIL characters of code up to and including the last non-space one (a run of white space read as one)
  let gap = false; // white space followed the tail
  const emit = (t: string) => {
    if (!t) return;
    pieces.push(t);
    // where the trailing white space starts, counted back from the end: a regular expression anchored at the end ('\s*$') retries at
    //  every position of a white-space run inside a long literal, which is quadratic in the run
    let k = t.length;
    while (k > 0 && WS.test(t[k - 1])) k--;
    if (k > 0) { const lead = /^\s/.test(t) || gap ? ' ' : ''; tail = (tail + lead + t.slice(Math.max(0, k - TAIL), k).replace(/\s+/g, ' ')).slice(-TAIL); }
    gap = k < t.length ? true : k > 0 ? false : gap;
  };
  let i = 0;
  const n = src.length;
  const braces: number[] = []; // brace depth at each open template `${`
  let depth = 0;
  let prev = ''; // last significant (non-space) code character, for the regex-or-division decision
  let postfix = false; // the last significant code is a '++' or '--'
  const parens: boolean[] = []; // for each open '(': does it open a statement head (if / while / for / with)
  const skipString = (q: string) => { // copies a quoted string starting at src[i] === q
    let j = i + 1;
    while (j < n && src[j] !== q && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1;
    emit(src.slice(i, j + 1)); i = j + 1; prev = q; postfix = false;
  };
  const skipTemplate = () => { // copies template text from src[i] up to the closing '`' or an interpolation '${'
    let j = i;
    while (j < n && src[j] !== '`' && !(src[j] === '$' && src[j + 1] === '{')) j += src[j] === '\\' ? 2 : 1;
    if (j < n && src[j] === '$') { emit(src.slice(i, j + 2)); i = j + 2; braces.push(depth); depth++; prev = '{'; }
    else { emit(src.slice(i, j + 1)); i = j + 1; prev = '`'; }
    postfix = false;
  };
  const regexAt = (): boolean => {
    if (postfix || AMBIGUOUS_PREV.has(prev)) return regexFirst;
    if (REGEX_PREV.has(prev)) return true;
    if (prev !== 'a') return false;
    if (SOFT_KEYWORDS.test(tail)) return regexFirst;
    return REGEX_KEYWORDS.test(tail);
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') {
      const e = src.indexOf('*/', i + 2);
      if (e < 0) { emit(src.slice(i)); break; } // unterminated: keep the rest rather than hide it
      pieces.push(' '); i = e + 2; continue;
    }
    if (c === '"' || c === "'") { skipString(c); continue; }
    if (c === '`') { i++; emit('`'); skipTemplate(); continue; }
    if (c === '/' && regexAt()) {
      let j = i + 1; let cls = false;
      while (j < n && src[j] !== '\n' && (cls || src[j] !== '/')) { if (src[j] === '\\') j++; else if (src[j] === '[') cls = true; else if (src[j] === ']') cls = false; j++; }
      emit(src.slice(i, j + 1)); i = j + 1; prev = 'a'; postfix = false; continue;
    }
    // the keyword is looked for before the white space that precedes '(' (any amount of it): the tail ends at the last non-space
    if (c === '(') parens.push(STATEMENT_HEAD.test(tail));
    if (c === ')' && parens.pop() === true) { emit(c); i++; prev = '('; postfix = false; continue; } // a regular expression may follow
    if (c === '{') depth++;
    if (c === '}') {
      depth--;
      if (braces.length && braces[braces.length - 1] === depth) { braces.pop(); emit(c); i++; skipTemplate(); continue; }
    }
    emit(c); i++;
    if (!/\s/.test(c)) {
      postfix = (c === '+' || c === '-') && prev === c && !postfix;
      prev = postfix ? 'a' : /[\w$.)\]]/.test(c) ? 'a' : c;
    }
  }
  return pieces.join('');
}

/** Check one source text against the host's citation rules: every rule that matches must point at a verified node. No rules = nothing to check (ok).
 *  A rule's RegExp is tested on a copy without the g / y flags: a global or sticky regex carries lastIndex between calls, so the same
 *  source used to alternate between matched and not matched (and a sticky one never matched mid-source).
 *  Comments are removed before matching by a scanner that keeps string, template and regular-expression literals; text after an
 *  unterminated block comment is kept. Where a '/' may be a division or a regular expression, both readings are scanned and a rule
 *  that matches either is in use. Linear in the source. The scanner does not know JSX. Never throws on any source text; a `rules` value that is
 *  not an array is read as no rules.
 *  @param src JavaScript or TypeScript source text.
 *  @param kb the knowledge base the rules' nodes are looked up in (own properties only).
 *  @param rules the host's rules. */
export function citeSource(src: string, kb: KB, rules: CiteRule[]): CiteResult {
  // Two readings where a '/' may be either a division or a regular expression: a rule that matches either reading counts as used, so a
  //  misread '/' cannot hide code from the rules (the closed side: an extra match must be grounded, a hidden one would not be).
  const text = String(src ?? '');
  const readings = [stripComments(text, false), stripComments(text, true)];
  const matched = (Array.isArray(rules) ? rules : []).filter((r) => { const re = new RegExp(r.test.source, r.test.flags.replace(/[gy]/g, '')); return readings.some((code) => re.test(code)); });
  return ground(matched, kb);
}
/** UI-shell source — the same check as `citeSource`; the rules describe the host's UI vocabulary. @param rules @default [] */
export function citeShell(src: string, kb: KB, rules: CiteRule[] = []): CiteResult { return citeSource(src, kb, rules); }
/** Handler source — the same check as `citeSource`; the rules describe the host's handler patterns. @param rules @default [] */
export function citeHandler(src: string, kb: KB, rules: CiteRule[] = []): CiteResult { return citeSource(src, kb, rules); }

/** Handoff: combine the citations of one UI shell plus its handlers (the whole front+back output of one request).
 *  @param rules the rule set for the shell and the one for the handlers. @default {} — nothing is checked */
export function citeHandoff(shellSrc: string, handlerSrcs: string[], kb: KB, rules: { shell?: CiteRule[]; handler?: CiteRule[] } = {}): CiteHandoffResult {
  const shell = citeShell(shellSrc, kb, rules.shell ?? []);
  const handlers = handlerSrcs.map((s) => citeHandler(s, kb, rules.handler ?? []));
  const allCites = handlers.reduce<string[]>((a, h) => a.concat(h.cites), shell.cites.slice());
  const cites = Array.from(new Set(allCites));
  const ok = shell.ok && handlers.every((h) => h.ok);
  return { shell, handlers, cites, ok };
}
