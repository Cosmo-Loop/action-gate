// @cosmo-loop/action-gate core (knowledge) — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Citation-enforcing gate + knowledge service — the factual axis of AI answers.
 *  Safety: inactive (KB never loaded) unless env `ACTIONGATE_KNOWLEDGE_ENABLED=true` and
 *  `ACTIONGATE_KB_PATH` are both set (these names only — there are no alias prefixes). The env service functions
 *  (gate / retrieve / kbStats) throw a clear error when knowledge is off instead of loading anyway; a host that holds its
 *  own KB passes it to gateAnswer / kbRetrieve / runCopilot({ kb }) and needs neither variable.
 *  The frontier model produces an answer plus citations (node ids); this deterministic gate checks
 *  them and refuses anything without evidence.
 *  Not a runHandler hook — a command carries no "claims". Consumed by copilot / chatbot response pipelines.
 *  Guarantee boundary (be honest about it): verifyClaim proves only that a claim **lexically cites**
 *     a verified node (token overlap); it does not prove the node **entails** the claim. The model
 *     controls both claim.text and cites, so padding a false claim with tokens from a verified node
 *     can pass the overlap threshold (lexical co-occurrence ≠ semantic grounding). The mitigation is
 *     that verified nodes are human-curated. Therefore never oversell this gate as a "fact guarantee":
 *     do not make a high-risk action autonomous just because its citation passed (keep requiresConfirm).
 *  Negation-asymmetry guard (second mitigation): if a GROUNDED claim introduces negation / prohibition
 *     markers that are absent from the cited node body, a meaning inversion is suspected →
 *     suspectInversion + requiresConfirm. Fails toward the human: a legitimate negative claim gets a
 *     confirmation request, not a rejection (false positives land on the safe side). Limit: synonyms
 *     and paraphrased negation are not detected.
 ******************************************************************************/
import { loadKB, loadKBAsync, kbWarnings, addKbWarning, retrieve as kbRetrieve, tokenize, isContentToken, canonText, readOptions, usableNode, isStale, tokenWeight, CODE_RE, KB, KbNode, RetrieveOptions, RetrievedNode } from './kb';
import { envOf } from '../runtime/runtime';

/** One sentence of an answer with the knowledge nodes it cites. It comes from an untrusted model: the gate judges any shape. */
export interface Claim {
  /** The sentence. */
  text: string;
  /** The ids of the nodes the sentence rests on. A claim that cites nothing is refused (`UNGROUNDED`). */
  cites?: string[];
}
/** An answer as the gate reads it: a list of claims. */
export interface Answer {
  /** The claims, in the order they were written. */
  claims: Claim[];
}

/** Audience → the tiers that audience may cite. A host with its own classification passes its policy to `tiersFor`,
 *  `runCopilot` or `runAgent`. */
export type TierPolicy = Readonly<Record<string, readonly string[]>>;
/** The default tier policy: `customer` → `framework` · `vendor` → `framework`, `vendor` · `tenant` → `framework`, `tenant`.
 *  It is the one piece of vocabulary the package ships, and only a default. The object and its arrays are frozen, so no code
 *  in the process can widen it for everyone else. */
export const TIER_POLICY: TierPolicy = Object.freeze({
  customer: Object.freeze(['framework']),
  vendor: Object.freeze(['framework', 'vendor']),
  tenant: Object.freeze(['framework', 'tenant']),
});
/** The tiers an audience may cite. `undefined` means "no restriction"; an array (possibly empty) is the complete allowed set.
 *  - No audience and no policy argument: `undefined` — the host does not use tiers, every tier is citable.
 *  - No audience under a policy the host passed (`TIER_POLICY` itself included): `[]`. A host that passes a policy has opted in to
 *    tiers, so a request that arrives without an audience is a request nobody classified, and it may cite nothing (fail closed).
 *    What opts in is passing the argument, not which object it is.
 *  - An audience the policy does not know gets the narrowest set: 'framework' under the default policy, nothing at all under a
 *    host policy (the core cannot know which of the host's tiers is the public one). A policy that is not an object knows no audience.
 *  Returns a fresh array of strings, so a caller that edits the result cannot change the policy.
 *  @param policy audience → tiers. @default TIER_POLICY, without opting in */
export function tiersFor(audience?: unknown, policy?: TierPolicy): string[] | undefined {
  const optedIn = policy !== undefined;
  const p: TierPolicy = policy === undefined ? TIER_POLICY : policy && typeof policy === 'object' ? policy : {};
  const builtIn = p === TIER_POLICY;
  if (audience === undefined || audience === null || audience === '') return optedIn ? [] : undefined;
  const key = typeof audience === 'string' ? audience : '';
  // own properties only — an inherited key such as 'constructor' used to return a function
  if (key && Object.prototype.hasOwnProperty.call(p, key)) { const t = p[key]; return Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : []; }
  return builtIn ? ['framework'] : [];
}

/** Is the env knowledge base configured? True only when `ACTIONGATE_KNOWLEDGE_ENABLED` is exactly `true` and
 *  `ACTIONGATE_KB_PATH` is set. It governs the env functions (`gate`, `retrieve`, `kbStats`) and `runCopilot` / `runAgent`
 *  when they get no `kb` option; functions that take a knowledge base as an argument do not consult it. */
export function isKnowledgeEnabled(): boolean {
  return envOf('KNOWLEDGE_ENABLED') === 'true' && !!envOf('KB_PATH');
}

let _kb: KB | null = null;
let _kbPath: string | undefined;
let _at = 0; // when the corpus was loaded or a refresh last failed — schedules the next background refresh
let _loadedAt = 0; // when the corpus being served was read — bounds how stale it may be
let _refresh: Promise<void> | null = null;
let _failedRefreshes = 0;
const MAX_FAILED_REFRESHES = 3;
// Read on every use, not at import: a host that loads its .env after importing the core must still get its TTL.
//  An invalid value falls back to the default (NaN used to make the cache permanent).
const ttl = () => ((v) => (Number.isFinite(v) && v > 0 ? v : 600000))(Number(envOf('KB_TTL_MS'))); // 10 min
// A corpus older than this many TTLs is not served: the call that finds it reloads synchronously (and throws if that fails). The
//  refresh only starts when a call comes, so without the bound a process that sat idle served a corpus as old as the idle time —
//  a node withdrawn on Friday was still shown on Monday's first request. The input guard uses the same bound for its profiles.
const MAX_STALE_TTLS = 10;
/** Drop the cached env knowledge base: the next env call loads it again, synchronously. Call it after the files under
 *  `ACTIONGATE_KB_PATH` changed and the change must be visible before the reload interval (`ACTIONGATE_KB_TTL_MS`). */
export function invalidateKB(): void { _kb = null; _refresh = null; _failedRefreshes = 0; }

// The env-path KB. The first load (and a load after the path changed or invalidateKB) is synchronous — there is nothing to serve yet.
//  After the TTL the current corpus keeps being served while a fresh one loads in the background without blocking the event loop
//  (stale-while-revalidate); the swap happens when it finishes. A corpus read more than MAX_STALE_TTLS TTLs ago is never served:
//  that call reloads synchronously and a refresh still in flight is discarded. A failed refresh keeps the last good corpus and records the error on it
//  (kbWarnings / kbStats().warnings) instead of failing every request — but only for MAX_FAILED_REFRESHES attempts in a row: after
//  that the old corpus is dropped and the next call reloads synchronously, so a root that was removed or made unreadable fails closed
//  (the call throws, as with knowledge off) instead of keeping withdrawn nodes citable for the life of the process. The cache is keyed
//  by the configured path.
function kb(): KB {
  if (!isKnowledgeEnabled()) {
    throw new Error('knowledge is off: set ACTIONGATE_KNOWLEDGE_ENABLED=true and ACTIONGATE_KB_PATH, or pass a KB to gateAnswer / kbRetrieve');
  }
  const path = envOf('KB_PATH') as string;
  const t = ttl();
  if (!_kb || _kbPath !== path || Date.now() - _loadedAt > t * MAX_STALE_TTLS) {
    _refresh = null; _kb = null; // a failed synchronous load leaves nothing to serve: the next call tries again
    _kb = loadKB(path); _kbPath = path; _at = _loadedAt = Date.now(); _failedRefreshes = 0; return _kb;
  }
  if (Date.now() - _at > t && !_refresh) {
    const served = _kb;
    const job: Promise<void> = loadKBAsync(path).then(
      (fresh) => { if (_refresh === job && _kbPath === path) { _kb = fresh; _at = _loadedAt = Date.now(); _failedRefreshes = 0; } },
      (e) => {
        if (_refresh !== job) return;
        _at = Date.now();
        const msg = e instanceof Error ? e.message : String(e);
        if (++_failedRefreshes >= MAX_FAILED_REFRESHES) {
          addKbWarning(served, { path, message: `reload failed ${_failedRefreshes} times in a row, corpus dropped — the next call reloads or fails: ${msg}` });
          if (_kb === served) _kb = null; // the next kb() call takes the synchronous path: it throws while the root stays unreadable
        } else {
          addKbWarning(served, { path, message: `reload failed, still serving the previous corpus: ${msg}` });
        }
      },
    ).finally(() => { if (_refresh === job) _refresh = null; });
    _refresh = job;
  }
  return _kb;
}
/** @internal — the env-path KB itself, for runCopilot: it re-filters what an injected retriever returned against the corpus that will
 *  judge the citations. Throws when knowledge is off, like the env service functions. Not part of the package entry. */
export function currentEnvKB(): KB { return kb(); }
/** @internal — test seam: resolves when a background refresh of the env KB (if any) has finished. */
export function _kbRefreshSettled(): Promise<void> { return _refresh ?? Promise.resolve(); }

// Negation / prohibition markers (negation-asymmetry guard). A closed list: an expression outside it is not flagged (declared in LIMITS).
//  Korean stems are matched on the canonical text before tokenize. A stem counts only where it is not the start of an unrelated word:
//  '막' needs a verb ending after it and must not be the tail of '마지막' ('마지막', '막대' used to hide a newly introduced '막는다');
//  '아니' is not '아니면' (or), '불가' is not '불가피' / '불가결' / '불가사의' / '불가리아', '없' is not '없애다' (remove). Without these a
//  node that merely said 'RELEASED 아니면 IN_PROGRESS' hid a claim's '아니다'. The endings are lookaheads rather than lists of inflected
//  forms so that every conjugation stays a marker. A stem whose last syllable takes a final consonant when it is conjugated is matched
//  as that syllable with any final consonant: 아니 / 아닌 / 아닐 / 아닙(니다), 되 / 된 / 될 / 됩(니다) / 돼 / 됐 after 안, 하 / 한 /
//  할 / 합(니다) / 해(요) / 했 after 못. Every imperative of 말다 is a marker too: 마라, 마세요, 마십시오, 마십쇼, 마시오, 맙시다, and
//  '-지 마' itself before an end of sentence, 요 or a space ('적지 마.', '적지 마요'). A form outside this (못 before another verb, 안
//  before a verb other than 되다, a marker split by a space) is not read (declared in LIMITS).
//  English markers match on word boundaries only. Every n't contraction counts, and so does a contraction written without its
//  apostrophe; 'no' alone is excluded because it is common in plain statements such as 'no error' ('no longer' is a marker).
const NEG_SRC = [
  '없(?![애앤앨앴앰])', '않', '못 ?[하-햏]', '불가(?!피|결|사의|리아)', '아[니-닣](?!면(?!서))', '아녜', '아냐', '금지', '말라', '말아', '마라', '말 것', '말것',
  '말자', '지 ?말고', '지 ?마(?=[.!?。요]|\\s|$)', '마세요', '마십[시쇼]', '마시오', '맙시', '안 ?[돼-됳]', '(?<!마지)막(?=[는아을힌혀히았다음고지기게으])',
  "\\bnot\\b", "\\bnever\\b", "\\bcannot\\b", "\\b[a-z]+n't\\b", "\\bwithout\\b", "\\bprohibited\\b", "\\bforbidden\\b", "\\bmust not\\b",
  "\\bno longer\\b", "\\bnone\\b", "\\bnobody\\b", "\\bneither\\b", "\\bnor\\b", "\\bunable\\b", "\\bimpossible\\b", "\\bdisallowed\\b",
  "\\b(?:do|does|did|is|are|was|were|has|have|had|ca|wo|should|would|could|must|need|might)nt\\b",
].join('|');
// Characters the reader does not see or sees as the same: default-ignorable code points (zero-width space and joiners, soft hyphen,
//  word joiner, BOM, variation selectors …) and the blank-looking U+2800, apostrophe look-alikes (read as "'"), and runs of white
//  space (NBSP, line breaks, several spaces — read as one space). Markers are matched after NFKC (full-width letters, decomposed
//  Hangul), in the claim and in the node alike (markerViews).
const IGNORABLE = /[\p{Default_Ignorable_Code_Point}\u2800]/gu;
const APOSTROPHES = /[\u2018\u2019\u201b\u02bc\u02b9\u2032\uff07`\u00b4]/g;
// Latin letters that print like a plain one but are another code point, which NFKC leaves alone: small capitals ('withᴏut'), dotless
//  i and j, script a and g. They are read as the plain letter when markers are matched.
const LOOKALIKE: Record<string, string> = {
  '\u1d00': 'a', '\u0299': 'b', '\u1d04': 'c', '\u1d05': 'd', '\u1d07': 'e', '\ua730': 'f', '\u0262': 'g', '\u029c': 'h', '\u026a': 'i',
  '\u1d0a': 'j', '\u1d0b': 'k', '\u029f': 'l', '\u1d0d': 'm', '\u0274': 'n', '\u1d0f': 'o', '\u1d18': 'p', '\ua7af': 'q', '\u0280': 'r',
  '\ua731': 's', '\u1d1b': 't', '\u1d1c': 'u', '\u1d20': 'v', '\u1d21': 'w', '\u028f': 'y', '\u1d22': 'z',
  '\u0131': 'i', '\u0237': 'j', '\u0251': 'a', '\u0261': 'g',
};
const LOOKALIKE_RE = new RegExp(`[${Object.keys(LOOKALIKE).join('')}]`, 'g');
const MARKS = /\p{M}/gu;
// Symbols drawn as Latin capitals that no normalisation turns into letters: the squared, negative circled and negative squared
//  capitals, and the regional indicator letters. They are read as the letter they draw ('🅽🅾🆃' is 'not').
const LETTER_SYMBOLS = /[\u{1F130}-\u{1F149}\u{1F150}-\u{1F169}\u{1F170}-\u{1F189}\u{1F1E6}-\u{1F1FF}]/gu;
const LETTER_SYMBOL_BASES = [0x1f130, 0x1f150, 0x1f170, 0x1f1e6];
const symbolLetter = (c: string) => {
  const cp = c.codePointAt(0) as number;
  const base = LETTER_SYMBOL_BASES.filter((b) => cp >= b).pop() as number;
  return String.fromCharCode(97 + cp - base);
};
// A word spelt in single letters set apart by one or two characters that are neither letters nor digits, whatever they are ('n o t',
//  'n-o-t', 'n. o. t.', 'n|o|t', 'n‧o‧t'), is read joined in a view of its own. Each letter must stand alone (no letter or digit after
//  it), so the match never backtracks over a run it has read: linear in the text.
// Markup a renderer removes from inside a word (HTML tags and comments, character references — also escaped once more as '&amp;#111;'
//  —, Markdown emphasis and empty links): the reader sees 'n<b>o</b>t', 'n<!-- -->ot', 'n&#111;t' and 'n**o**t' as 'not', so a view
//  reads the text with it removed.
const MARKUP = /<!--[^]{0,256}?-->|<\/?[a-z][^<>]{0,64}>|\*\*|__|~~|`|\[([^\[\]]{0,64})\]\([^()]{0,256}\)/gi;
const CHAR_REF = /&(?:amp;){0,4}#(x[0-9a-f]{1,6}|[0-9]{1,7});/gi;
/** A named character reference inside a word ('no&shy;t', 'n&ZeroWidthSpace;ot'). Which character a name stands for is the
 *  renderer's table, not ours: inside a word the reference is removed in the markup view, so whatever it draws — nothing, for the
 *  ones used to split a marker — the word is read whole. Removing it can only add a marker, never hide one. */
const NAMED_REF_IN_WORD = /(?<=\p{L})&(?:amp;){0,4}[A-Za-z][A-Za-z0-9]{1,31};(?=\p{L})/gu;
const fromRef = (_: string, v: string) => { const cp = v[0] === 'x' || v[0] === 'X' ? parseInt(v.slice(1), 16) : parseInt(v, 10); return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : ' '; };
const SPELLED = /(?<![\p{L}\p{N}])\p{L}(?:[^\p{L}\p{N}]{1,2}\p{L}(?![\p{L}\p{N}])){2,}/gu;
/** The texts markers are matched in. Accents are dropped ('withóut' reads as 'without'; Hangul is decomposed into jamo, not marks,
 *  and composed again), look-alike Latin letters and letter-drawing symbols folded. An invisible character inside a word is read both
 *  ways — removed ('with\u200bout' is 'without') and as a space ('not\u200bready' is 'not ready') — because the reader may see either;
 *  a word spelt in separated single letters is read joined as well. */
function markerViews(text: string): string[] {
  const fold = (t: string) => t.normalize('NFKD').replace(MARKS, '').replace(LOOKALIKE_RE, (c) => LOOKALIKE[c]).normalize('NFC');
  const base = String(text ?? '').normalize('NFKC').replace(APOSTROPHES, "'").replace(LETTER_SYMBOLS, symbolLetter);
  const joined = fold(base.replace(IGNORABLE, '')).replace(/\s+/g, ' ');
  const views = [joined, fold(base.replace(IGNORABLE, ' ')).replace(/\s+/g, ' ')];
  const spelled = joined.replace(SPELLED, (w) => w.replace(/[^\p{L}]/gu, ''));
  if (spelled !== joined) views.push(spelled);
  // a numeric reference can name an invisible character ('n&#8203;ot'): what it decodes to is removed like one written directly
  const unmarked = joined.replace(CHAR_REF, fromRef).replace(IGNORABLE, '').replace(NAMED_REF_IN_WORD, '').replace(MARKUP, (_, link) => link ?? '');
  if (unmarked !== joined) views.push(fold(unmarked.normalize('NFKC')));
  return views;
}
// A word that mixes Latin with a letter of another script ('withоut' with a Cyrillic o, 'withօut' with an Armenian one) reads as a
//  Latin word but matches no marker; so does one that mixes plain letters with a rarely used Latin letter (phonetic and IPA
//  extensions, Latin Extended-C/D/E) that the fold above does not know. NFKC does not fold such look-alikes, so the mix itself is
//  a marker, keyed by the word: only a node sentence that holds the same word vouches for it (a node that writes 'µm' vouches for
//  'µm', not for a claim's 'withоut'). Han, Hangul and kana beside Latin are ordinary mixed text ('LOT을'), not look-alikes.
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const LATIN = /\p{Script=Latin}/u;
const FOREIGN_LETTER = /[^\P{L}\p{Script=Latin}\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Common}\p{Script=Inherited}]/u;
const RARE_LATIN = /[\u0250-\u02af\u1d00-\u1dbf\u2c60-\u2c7f\ua720-\ua7ff\uab30-\uab6f]/u;
// Alphabets whose letters copy Latin ones: a word that mixes two of them ('ոоոе', Armenian with Cyrillic) is a look-alike even with
//  no Latin letter in it. A word written in one of them alone ('νοτ') is a word of that language and is not read (declared in LIMITS).
const ALPHABETS = [/\p{Script=Cyrillic}/u, /\p{Script=Greek}/u, /\p{Script=Armenian}/u, /\p{Script=Georgian}/u, /\p{Script=Cherokee}/u,
  /\p{Script=Coptic}/u, /\p{Script=Lisu}/u, /\p{Script=Canadian_Aboriginal}/u];
// A unit symbol is ordinary text, written after a number or on its own: micro (μm, μA, μs …) and ohm with its prefixes (Ω, kΩ, MΩ),
//  and after a number micro followed by any one to three Latin letters (μH, μmol). NFKC writes ㎛ and µm as μm and ㏀ as kΩ, which
//  would otherwise read as a word that mixes Latin with Greek.
const UNIT = /^(?:[\p{N}.]*(?:μ[mgsAVWFLlΩ]?|[kMGm]?Ω)|\p{N}[\p{N}.]*μ[A-Za-z]{1,3})$/u;
const MIXED = 'mixed-script word';
const mixedScripts = (w: string): boolean => {
  if (UNIT.test(w)) return false;
  if (LATIN.test(w)) return FOREIGN_LETTER.test(w) || RARE_LATIN.test(w);
  let n = 0;
  for (const a of ALPHABETS) if (a.test(w) && ++n > 1) return true;
  return false;
};
// Every conjugated form of a Korean marker is counted under its stem, so a node that writes the plain form vouches for a claim that
//  writes the polite one (아니다 / 아닙니다, 안 된다 / 안 됩니다, 못한다 / 못합니다 / 못해요, 말라 / 마세요) — with one exception. A form
//  that modifies the noun after it (아닌 / 아닐, 안 된 / 안 될, 못한 / 못할 followed by a space or a mark) does not state a negation:
//  'X 가 아닌 Y 의 권한이다' says whose it IS. It is counted under a key of its own: a node sentence that writes it vouches only for the
//  same modifying form in a claim, never for the claim's '아니다' (a node that names Y instead of X must not let 'Y 의 권한이 아니다'
//  through), while a node that states the negation vouches for both. English markers are keyed as written: 'not' somewhere in a node
//  sentence does not vouch for a claim's 'cannot' or 'won't', which say something else.
const MODIFIER = ' (modifier)';
const stemOf = (k: string, next: string): string => {
  const stem = /^아/.test(k) ? '아니' : /^안/.test(k) ? '안 되' : /^못/.test(k) ? '못 하' : /^(?:지 ?말|지 ?마|말|마|맙)/.test(k) ? '말다' : k;
  if (stem === k || stem === '말다') return stem;
  // the final consonant of the last syllable: ㄴ (4) or ㄹ (8) before anything that is not a Hangul syllable marks the modifying form
  const last = k.charCodeAt(k.length - 1) - 0xac00;
  const coda = last >= 0 && last < 11172 ? last % 28 : 0;
  return (coda === 4 || coda === 8) && !/[\uac00-\ud7a3]/.test(next || '') ? stem + MODIFIER : stem;
};
/** The markers of a text with how often each occurs (the largest count of the views). */
function negMarkers(text: string): Map<string, number> {
  const hits = new Map<string, number>();
  const views = markerViews(text);
  for (const src of views) {
    const seen = new Map<string, number>();
    const re = new RegExp(NEG_SRC, 'gi'); // exec loop instead of matchAll (es2020) — keeps the lib floor low
    let m: RegExpExecArray | null;
    while ((m = re.exec(src)) !== null) { const k = stemOf(m[0].toLowerCase(), src[re.lastIndex]); seen.set(k, (seen.get(k) || 0) + 1); }
    for (const [k, n] of seen) hits.set(k, Math.max(hits.get(k) || 0, n));
  }
  const words = views[0].match(WORD) || [];
  for (const w of words) {
    if (mixedScripts(w)) { const k = `${MIXED} '${w.length > 40 ? `${w.slice(0, 40)}…` : w}'`; hits.set(k, (hits.get(k) || 0) + 1); }
  }
  return hits;
}
const isNegToken = (t: string) => negMarkers(t).size > 0;
// A marker of the claim is "already in the node" only when ONE sentence of a cited node's body holds the same marker at least as
//  often as the claim's clause does and carries the content of that clause around it — not when the marker stands anywhere in the
//  node, and never through the id or title, which a claim can name to borrow a node. Counting matters: a faithful sentence with one
//  'cannot' must not vouch for a clause that adds a second, opposite 'cannot' ('… cannot release a lot, and QC cannot release it').
//  Node sentences end at . ! ? and line ends; claim clauses also at ; and : so that a sentence appended after the inverted one cannot
//  vouch for it. A clause with fewer than two content tokens of its own qualifies the clause before it and is judged together with it
//  (its markers are added to that clause's counts).
const sentencesOf = (body: string): string[] => String(body ?? '').split(/(?<=[.!?。！？])\s+|\n/).filter((x) => x.trim() !== '');
// split on NFKC text that still holds its invisible characters: markerViews reads each of them both removed and as a space
//  A mark after a letter that stands alone is not a clause end: 'n. o. t.' is one word spelt in initials, read joined (markerViews).
const clausesOf = (text: string): string[] => String(text ?? '').normalize('NFKC').replace(/\s+/g, ' ')
  .split(/(?<=[.!?;:。！？；：])(?<!(?:^|[^\p{L}\p{N}])\p{L}[.!?;:])(?=\s|$)|\n/u).filter((x) => x.trim() !== '');
/** The sentences of a node body that hold a marker, with their marker counts and tokens — computed once per node object. */
type MarkedSentence = { marks: Map<string, number>; tokens: Set<string>; node: ReadonlySet<string>; subject: Set<string> };
const markedCache = new WeakMap<KbNode, MarkedSentence[]>();
function markedSentences(n: KbNode): MarkedSentence[] {
  let v = markedCache.get(n);
  if (!v) {
    v = [];
    const subject = new Set([...tokenize(n.id), ...tokenize(n.title)]);
    for (const sentence of sentencesOf(n.body)) { const marks = negMarkers(sentence); if (marks.size) v.push({ marks, tokens: new Set(tokenize(sentence)), node: n.tokens, subject }); }
    markedCache.set(n, v);
  }
  return v;
}

/** The claim's distinct content tokens. tokenize emits a hyphenated code both whole and as fragments ('kt-20' plus 'kt', '20');
 *  counting both let one mention of a code meet the two-token threshold alone, so a code counts once here (the whole code) and its
 *  fragments are only counted where they also occur outside a code. Repeating a word does not add overlap either.
 *  `nodeCodes` are the codes of the cited nodes: a claim that writes one of them with another separator ('SOP 99', 'SOP/99' for
 *  SOP-99) is read as that code, so the separator does not decide whether the code counts once. */
function claimTokens(text: string, nodeCodes: ReadonlySet<string> = new Set()): string[] {
  const lower = joinCodes(canonText(text), nodeCodes);
  const codes = (lower.match(CODE_RE) || []).filter((c) => /\d/.test(c));
  const rest = lower.replace(CODE_RE, (c) => (/\d/.test(c) ? ' ' : c));
  return [...new Set([...tokenize(rest), ...codes])].filter(isContentToken);
}

// The longest code (in parts) that joinCodes looks for: codes are short identifiers, and the bound keeps the scan linear.
const MAX_CODE_PARTS = 6;
/** Rewrite runs of words that spell one of `codes` with any separators ('sop 99', 'sop / 99') as that code ('sop-99'). One pass over
 *  the words, at most MAX_CODE_PARTS candidates per word. */
function joinCodes(text: string, codes: ReadonlySet<string>): string {
  if (!codes.size) return text;
  const words: { w: string; start: number; end: number }[] = [];
  const re = /[\p{L}\p{N}]+/gu;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) words.push({ w: m[0], start: m.index, end: m.index + m[0].length });
  let out = '';
  let at = 0;
  for (let i = 0; i < words.length;) {
    let k = Math.min(MAX_CODE_PARTS, words.length - i);
    for (; k >= 2; k--) if (codes.has(words.slice(i, i + k).map((x) => x.w).join('-'))) break;
    if (k >= 2) {
      out += text.slice(at, words[i].start) + words.slice(i, i + k).map((x) => x.w).join('-');
      at = words[i + k - 1].end;
      i += k;
    } else i++;
  }
  return out + text.slice(at);
}
/** The codes a node holds (canonical, containing a digit), computed once per node object. */
const codeCache = new WeakMap<KbNode, string[]>();
function codesOf(n: KbNode): string[] {
  let c = codeCache.get(n);
  if (!c) {
    c = [...new Set((canonText(`${n.id} ${n.title} ${n.body}`).match(CODE_RE) || []).filter((x) => /\d/.test(x)))];
    codeCache.set(n, c);
  }
  return c;
}

// A node sentence vouches for a marker only when it carries at least half of the claim's own content tokens (negation tokens left
//  out, so the marker cannot vouch for itself): a few borrowed words of an unrelated sentence must not remove the confirmation.
const MAX_MARKED_CLAUSES = 32;
// The comparison of a claim's marked clauses with the cited nodes' marked sentences costs (clause tokens × candidate sentences). That
//  product is bounded per claim: once it would pass MAX_COMPARISONS the remaining markers are not searched and count as introduced
//  (a person looks). Without the bound one long clause against a node of many marked sentences took time in the square of the input.
const MAX_COMPARISONS = 100_000;
const carries = (hit: number, total: number) => hit >= 2 && total > 0 && hit / total >= 0.5;
// The clause's own words. A word of the clause that the vouching sentence lacks is borrowed, and where it comes from decides:
//  - the id or title of the sentence's node: not borrowed. It names what the node is about ('KT-20'), which a summary repeats.
//  - another cited node only: the clause was put together from two sources, the marked half from one and the rest from a statement
//    that said no such thing. One such word is enough: that sentence does not vouch (a person looks).
//  - another sentence of the same node: one is allowed (a summary joins a node's sentences: 'scrapped, not reworked' with the
//    'boil' of the sentence before), two are not — 'the quality department cannot release a lot' against 'production staff cannot
//    release a lot' takes the subject from one sentence and the negation from another.
//    Where the marker stands in comma-separated parts, only the words of those parts count here: the other parts may say more of
//    the same node ('…, they can only put it on hold').
//  Words of a comma-separated part that holds another marker, and not this one, are that part's: its marker is judged on its own
//  sentence, so they are not borrowed for this one ('… are not adjusted, and an order with shipped lots cannot be cancelled').
const MAX_SAME_NODE_BORROWED = 1;
// Where a clause is cut into parts for the same test: commas (Latin, full-width, ideographic).
const PART_BREAK = /[,，、]/;

/** Claims arrive from an untrusted model. The normaliser upstream already shapes them, but this is a public function: a claim that
 *  is not an object, has no text, or carries `cites` as a single string must be judged (or refused), never throw. */
function citesOfClaim(c: unknown): string[] {
  const v = c && typeof c === 'object' ? (c as { cites?: unknown }).cites : undefined;
  if (Array.isArray(v)) return v.filter((x) => typeof x === 'string' && x.trim() !== '') as string[];
  return typeof v === 'string' && v.trim() !== '' ? [v] : [];
}

/** Codes of a claim verdict. `GROUNDED` is the only one with `ok: true`. */
export type ClaimCode = 'GROUNDED' | 'MALFORMED' | 'UNGROUNDED' | 'FABRICATED' | 'UNVERIFIED' | 'TIER_DENIED' | 'MISMATCH';

/** The gate's verdict on one claim. Branch on `ok`, `code` and `requiresConfirm`; `msg` and `note` are for people and may change. */
export interface ClaimVerdict {
  /** True only for `GROUNDED`. */
  ok: boolean;
  /** The stable verdict code — branch on this. */
  code: ClaimCode;
  /** Human-readable account of the verdict. */
  msg: string;
  /** The node ids the claim cited, normalised (`[id] title` and `id — title` reduced to the id, duplicates removed). Present
   *  whenever the claim cited anything, also on a refusal — these are the ids the verdict was made on. */
  cites?: string[];
  /** How much of the claim the cited nodes share: `hits` distinct content tokens of the claim found in them, `ratio` = the share of
   *  the claim's distinct content tokens found, where a token longer than any word (more than 24 characters) counts once per eight
   *  characters. Present once every cited node was found citable (codes `GROUNDED` and `MISMATCH`). */
  overlap?: { hits: number; ratio: number };
  /** The claim introduces a negation the cited node lacks: accepted, but a person must confirm it. */
  suspectInversion?: true;
  /** Set together with `suspectInversion`: the claim must not be consumed without a person. */
  requiresConfirm?: true;
  /** Why the claim needs a person; present with `requiresConfirm`. */
  note?: string;
}

/** Judge one claim against a knowledge base: is it lexically grounded in the verified nodes it cites?
 *  Never throws. Refusals: `MALFORMED` (not a claim, or no text) · `UNGROUNDED` (cites nothing) · `FABRICATED` (a cited id does not
 *  exist) · `UNVERIFIED` (a cited node is not `verified`) · `TIER_DENIED` (a cited node is outside `opts.tiers`, or has no tier
 *  while tiers are restricted) · `MISMATCH` (the cited nodes share fewer than two distinct content tokens, or less than 20 %, with
 *  the claim). The first failing check decides. `GROUNDED` is lexical overlap, not entailment (see the header).
 *  Options that are not a plain object (tiers passed in their place, a string, null) allow no tier.
 *  @param opts.tiers the tiers this audience may cite. @default undefined — no restriction */
export function verifyClaim(kb: KB, claim: Claim, opts: { tiers?: string[] } = {}): ClaimVerdict {
  const text = claim && typeof claim === 'object' && typeof claim.text === 'string' ? claim.text : null;
  if (text === null || text.trim() === '') return { ok: false, code: 'MALFORMED', msg: 'claim has no text' };
  const cites = citesOfClaim(claim);
  if (cites.length === 0) return { ok: false, code: 'UNGROUNDED', msg: 'no citation (no evidence given)' };
  // allowed tiers: undefined = all tiers; a tiers value that is not an array, or options that are not a plain object (an array of
  //  tiers passed in their place, a string, null), allow none (readOptions)
  const tiers = readOptions(opts).tiers;
  const base: KB = kb && typeof kb === 'object' ? kb : {};
  // Notation normalisation (observed in benchmarks): a model may copy the prompt's "id — title" line verbatim or keep
  // the brackets; take the id part only. The existence and verified checks are unchanged.
  const has = (k: string) => Object.prototype.hasOwnProperty.call(base, k);
  const norm = (id: string) => { let s = String(id).trim(); const br = s.match(/^\[([^\]]+)\]/); if (br) s = br[1].trim(); if (has(s)) return s; const head = s.split(/\s|:|—/)[0]; return has(head) ? head : s; };
  const ids = [...new Set(cites.map(norm))];
  for (const id of ids) {
    const n: unknown = has(id) ? base[id] : undefined;
    // a node flagged stale is gone from its source: the loader never loads one, and one built by hand is treated alike
    if (!n || (typeof n === 'object' && isStale((n as KbNode).stale))) return { ok: false, code: 'FABRICATED', msg: `cited node does not exist: '${id}' (fabricated citation)`, cites: ids };
    if (!usableNode(n)) return { ok: false, code: 'UNVERIFIED', msg: `cited node is not a well-formed knowledge node: '${id}'`, cites: ids };
    if (n.status !== 'verified') return { ok: false, code: 'UNVERIFIED', msg: `cited node is not verified: '${id}'`, cites: ids };
    // A node without a tier is not citable under a restricted audience: the core cannot tell whether it was meant to be public.
    if (tiers && (!n.tier || !tiers.includes(n.tier))) return { ok: false, code: 'TIER_DENIED', msg: `citation '${id}' (tier=${n.tier || 'none'}) is outside the audience's tiers (${tiers.join('/') || 'none'})`, cites: ids };
  }
  const nodes = ids.map((id) => base[id]);
  // Overlap threshold is script-aware: two-character Korean nouns carry the information in Korean text, and a blanket
  //  len>=3 filter dropped all of them, so Korean claims were judged only on English / long tokens. Tokens containing
  //  Hangul count from 2 characters (content words); pure ASCII still needs >=3 (drops noise such as 'sp', 'db', 'ok').
  //  Both numbers are over DISTINCT tokens, and a code counts once however the claim separates its parts (see claimTokens).
  //  A token longer than a word counts by its length on both sides of the ratio (tokenWeight): a body glued into one token is not
  //  one word against the claim's true ones.
  const ct = claimTokens(text, new Set(nodes.flatMap(codesOf)));
  const union = new Set<string>();
  for (const n of nodes) for (const t of n.tokens) union.add(t);
  const found = ct.filter((t) => union.has(t));
  const hits = found.length;
  const weight = (l: string[]) => l.reduce((a, t) => a + tokenWeight(t), 0);
  const total = weight(ct);
  const ratio = total ? weight(found) / total : 0;
  const overlap = { hits, ratio };
  if (!(hits >= 2 && ratio >= 0.2)) return { ok: false, code: 'MISMATCH', msg: `citation does not support the claim (overlap ${hits} tokens · ${(ratio * 100).toFixed(0)}%)`, cites: ids, overlap };

  // Negation asymmetry: the claim introduces negation that the cited nodes lack → suspected inversion.
  //  The verdict stays ok, but requiresConfirm blocks autonomous acceptance (fail toward the human).
  //  Each clause of the claim is judged on its own markers: a marker is vouched for only by a sentence of a cited node that holds the
  //  same marker and carries at least half of the clause's content tokens (negation tokens left out, so the marker cannot vouch for
  //  itself), and which does not lack a word of the clause that only another cited node holds, nor more than one that its own node
  //  holds in another sentence (see MAX_SAME_NODE_BORROWED). A marker anywhere else in a cited node — another sentence, or a node the claim merely names — does not count.
  //  Repeating a marker is a new statement: a clause that says 'cannot' twice needs one node sentence that says it at least twice.
  //  Linear in the claim and the cited nodes: short clauses are merged into a set, and the clause × sentence comparison is bounded by
  //  MAX_MARKED_CLAUSES and MAX_COMPARISONS (past either, the markers count as introduced).
  const codes = new Set(nodes.flatMap(codesOf));
  const known = union;
  const byMarker = new Map<string, MarkedSentence[]>();
  for (const ms of nodes.flatMap(markedSentences)) for (const m of ms.marks.keys()) { const l = byMarker.get(m); if (l) l.push(ms); else byMarker.set(m, [ms]); }
  const introducedSet = new Set<string>();
  type Part = { marks: Map<string, number>; plain: Set<string> };
  const units: (Part & { parts: Part[] })[] = [];
  for (const clause of clausesOf(text)) {
    const plain = claimTokens(clause, codes).filter((t) => !isNegToken(t));
    const marks = negMarkers(clause);
    // the comma-separated parts of the clause that hold a marker, each with its own words (a part of fewer than two words is read
    //  with the clause only)
    const parts: Part[] = [];
    if (marks.size) {
      for (const part of clause.split(PART_BREAK)) {
        const pm = negMarkers(part);
        if (!pm.size) continue;
        const pp = claimTokens(part, codes).filter((t) => !isNegToken(t));
        if (pp.length >= 2 && pp.length < plain.length) parts.push({ marks: pm, plain: new Set(pp) });
      }
    }
    const last = units[units.length - 1];
    if (plain.length < 2 && last) { for (const [m, k] of marks) last.marks.set(m, (last.marks.get(m) || 0) + k); for (const t of plain) last.plain.add(t); }
    else units.push({ marks, plain: new Set(plain), parts });
  }
  let judged = 0;
  let spent = 0;
  for (const { marks, plain, parts } of units) {
    if (marks.size && ++judged > MAX_MARKED_CLAUSES) { marks.forEach((_, m) => introducedSet.add(m)); continue; }
    const hitsIn = new Map<MarkedSentence, { held: number; sameNode: number; otherNode: number }>(); // per clause and marker: what a sentence holds of its tokens
    const partsOf = new Map<string, Part[]>(); // marker → the parts of this clause that hold it, built once per clause
    for (const part of parts) for (const m of part.marks.keys()) { const l = partsOf.get(m); if (l) l.push(part); else partsOf.set(m, [part]); }
    const partWords = parts.reduce((a, p) => a + p.plain.size, 0);
    for (const [m, k] of marks) {
      let vouched = false;
      hitsIn.clear();
      // the words of the parts that hold other markers but not this one: judged with their own marker, not borrowed for this one
      //  (charged to the same bound: a clause of many parts and many distinct markers must not cost their product)
      const theirs = new Set<string>();
      if (parts.length && (spent += partWords) > MAX_COMPARISONS) { introducedSet.add(m); continue; }
      // where the marker stands in comma-separated parts, the same node's other sentences are counted in those parts only: the rest of
      //  the clause may say more of the node ('…, they can only put it on hold'), never anything of another node
      const own = partsOf.has(m) ? new Set<string>() : null;
      for (const part of parts) for (const t of part.plain) (part.marks.has(m) ? own : theirs)?.add(t);
      // a modifying form in the claim is vouched for by the same form or by a sentence that states the negation (see stemOf)
      const countIn = (ms: MarkedSentence) => Math.max(ms.marks.get(m) || 0, m.endsWith(MODIFIER) ? ms.marks.get(m.slice(0, -MODIFIER.length)) || 0 : 0);
      const candidates = m.endsWith(MODIFIER) ? [...(byMarker.get(m) ?? []), ...(byMarker.get(m.slice(0, -MODIFIER.length)) ?? [])] : byMarker.get(m) ?? [];
      for (const ms of candidates) {
        if (countIn(ms) < k) continue;
        let h = hitsIn.get(ms);
        if (h === undefined) {
          if ((spent += Math.max(1, plain.size)) > MAX_COMPARISONS) break;
          let held = 0; let sameNode = 0; let otherNode = 0;
          for (const t of plain) {
            if (ms.tokens.has(t)) held++;
            else if (theirs.has(t) || ms.subject.has(t)) continue;
            else if (ms.node.has(t)) { if (!own || own.has(t)) sameNode++; }
            else if (known.has(t)) otherNode++;
          }
          h = { held, sameNode, otherNode };
          hitsIn.set(ms, h);
        }
        if (h.otherNode > 0 || h.sameNode > MAX_SAME_NODE_BORROWED) continue;
        // Where the marker stands in a comma-separated part of the clause, that part is what the sentence must carry (all of its
        //  marked parts): half of a clause is not enough when the marked half is not the sentence's, and a part that is the sentence's
        //  is enough when the rest of the clause is the node's (the borrowed test above). Else the whole clause.
        const marked = partsOf.get(m) ?? [];
        let held = marked.length > 0;
        if (!held) held = carries(h.held, plain.size);
        for (const part of marked) {
          if ((spent += part.plain.size) > MAX_COMPARISONS) { held = false; break; }
          let ph = 0; for (const t of part.plain) if (ms.tokens.has(t)) ph++;
          if (!carries(ph, part.plain.size)) { held = false; break; }
        }
        if (held) { vouched = true; break; }
      }
      if (!vouched) introducedSet.add(m);
    }
  }
  const introduced = [...introducedSet];
  if (introduced.length > 0) {
    // A word that mixes scripts is not a negation the gate read: it is a word the gate cannot read, and the note says so.
    const mixed = introduced.filter((m) => m.startsWith(MIXED));
    const neg = introduced.filter((m) => !m.startsWith(MIXED));
    const why = [
      ...(neg.length ? [`the claim introduces negation absent from the cited node (${neg.join(',')}), a possible inversion`] : []),
      ...(mixed.length ? [`a word mixes scripts and cannot be read for negation (${mixed.map((m) => m.slice(MIXED.length + 1)).join(',')})`] : []),
    ];
    return {
      ok: true, code: 'GROUNDED',
      msg: `evidence: ${hits} overlapping tokens [${ids.join(', ')}]`,
      cites: ids, overlap,
      suspectInversion: true, requiresConfirm: true,
      note: `${why.join('; ')} — needs a human check`,
    };
  }
  return { ok: true, code: 'GROUNDED', msg: `evidence: ${hits} overlapping tokens [${ids.join(', ')}]`, cites: ids, overlap };
}

/** One claim's verdict inside an answer: the verdict plus the claim's text as given ('' when the entry had none). */
export type AnswerClaimVerdict = ClaimVerdict & { text: string };

/** The gate's verdict on a whole answer. */
export interface AnswerVerdict {
  /** With `enforce`: true only when every claim is grounded (no partial acceptance). Without it: always true — judge only. */
  accepted: boolean;
  /** Whether `enforce` was on. */
  enforced: boolean;
  /** One verdict per claim, in the order the claims were given. */
  results: AnswerClaimVerdict[];
  /** With `enforce`: the claims that were refused. Without it: empty. */
  refusedFor: AnswerClaimVerdict[];
  /** True when any claim was accepted with a suspected inversion: the answer must not be consumed without a person. */
  requiresConfirm: boolean;
}

/** Judge every claim of an answer with `verifyClaim`. Never throws. An answer that is not `{ claims: [...] }` (an array of claims,
 *  the model's `{ answerClaims }`, a string, null) is not read as "no claims": it gets one `MALFORMED` result and, with `enforce`,
 *  is not accepted. Only an empty `claims` array is an answer without claims.
 *  @param opts.enforce refuse the whole answer when any claim is refused. @default true — pass false to judge only
 *  @param opts.tiers the tiers this audience may cite (a citation outside them is `TIER_DENIED`; a value that is not an array allows
 *  none). @default undefined — no restriction */
export function gateAnswer(kbase: KB, answer: Answer, opts: { enforce?: boolean; tiers?: string[] } = {}): AnswerVerdict {
  // options that are not a plain object (tiers passed in their place, a string, null) are read as enforce on, no tier allowed
  const o = readOptions<{ enforce?: boolean; tiers?: string[] }>(opts);
  const enforce = o.enforce !== false;
  const readable = !!answer && typeof answer === 'object' && Array.isArray((answer as Answer).claims);
  // Array.from visits every index: a hole in a sparse claims array is a claim without text (MALFORMED), not a claim skipped
  const results: AnswerClaimVerdict[] = readable
    ? Array.from(answer.claims, (c) => ({ text: c && typeof c === 'object' && typeof c.text === 'string' ? c.text : '', ...verifyClaim(kbase, c, { tiers: o.tiers }) }))
    : [{ text: '', ok: false, code: 'MALFORMED', msg: 'answer is not { claims: [...] }' }];
  const bad = results.filter((r) => !r.ok);
  const requiresConfirm = results.some((r) => r.requiresConfirm === true);
  return { accepted: enforce ? bad.length === 0 : true, enforced: enforce, results, refusedFor: enforce ? bad : [], requiresConfirm };
}

// ── Service API (for copilot / chatbot pipelines) ──
/** `gateAnswer` over the env knowledge base. Throws when knowledge is off (see `isKnowledgeEnabled`). */
export function gate(answer: Answer, opts?: { enforce?: boolean; tiers?: string[] }): AnswerVerdict { return gateAnswer(kb(), answer, opts); }
/** `kbRetrieve` over the env knowledge base. Throws when knowledge is off (see `isKnowledgeEnabled`).
 *  @param k how many nodes at most. @default 5 */
export function retrieve(query: string, k = 5, opts?: RetrieveOptions): RetrievedNode[] { return kbRetrieve(kb(), query, k, opts); }
/** Counts of the env knowledge base. */
export interface KbStats {
  /** Nodes loaded, whatever their status. */
  total: number;
  /** Nodes whose status is `verified` — the only ones a claim may cite. */
  verified: number;
  /** Number of loader warnings (see `kbWarnings`), including failed background reloads. */
  warnings: number;
}
/** Counts of the env knowledge base. Throws when knowledge is off (see `isKnowledgeEnabled`). */
export function kbStats(): KbStats { const k = kb(); const all = Object.values(k); return { total: all.length, verified: all.filter((n) => n.status === 'verified').length, warnings: kbWarnings(k).length }; }
