/**
 * What the citation gate would say about a search hit, kept free of React so it can be tested in Node.
 *
 * The Query screen lists what the gate's retriever finds at every grade; an answer can rest only on what the gate accepts as a
 * citation. The verdict here repeats the knowledge gate's own order (packages/core, verifyClaim): a stale node is gone from
 * its source and a citation of it is dropped as FABRICATED, whatever its grade; a node that is not VERIFIED is refused
 * UNVERIFIED; a VERIFIED node outside the tiers the audience may cite is refused TIER_DENIED. The server's query
 * route knows no audience, so a tier verdict is given only when the operator names the tiers to judge against; with none
 * named, no tier is denied (the gate's own rule for a host that does not use tiers).
 */
import { CLAIM_CODES } from './codes';

export type CiteCode = 'FABRICATED' | 'UNVERIFIED' | 'TIER_DENIED';
export interface Citable { grade: string; tier: string; /** its source is gone (a search hit is never stale; a node opened by a link may be) */ stale?: boolean }

/** null: an answer could cite the node. Otherwise the code a claim citing it would be dropped with. */
export function citeVerdict(hit: Citable, tiers?: readonly string[] | null): CiteCode | null {
  if (hit.stale) return 'FABRICATED';
  if (hit.grade !== 'VERIFIED') return 'UNVERIFIED';
  if (tiers && tiers.length > 0 && (!hit.tier || !tiers.includes(hit.tier))) return 'TIER_DENIED';
  return null;
}

/** The one-line meaning of a code, in the words the rest of the Studio uses for a dropped claim. */
export const citeGloss = (code: CiteCode): string => CLAIM_CODES[code];

export interface CiteCount { hits: number; citable: number; FABRICATED: number; UNVERIFIED: number; TIER_DENIED: number }
export function citeCount(hits: readonly Citable[], tiers?: readonly string[] | null): CiteCount {
  const c: CiteCount = { hits: hits.length, citable: 0, FABRICATED: 0, UNVERIFIED: 0, TIER_DENIED: 0 };
  for (const h of hits) { const v = citeVerdict(h, tiers); if (v) c[v]++; else c.citable++; }
  return c;
}

/**
 * The words of a text that begin with a query token, for marking them in a hit's excerpt. Tokens are what the server returned
 * for the query (lower case, particles and light suffixes stripped), so a word is marked when it equals a token, or begins
 * with one and adds only a short ending (`cancel` marks "Cancelling"; a token under four letters marks itself and its plural
 * only, so `wo` does not mark "work"). It is an aid for the eye: the score is the retriever's, computed on the whole node.
 */
export function markTokens(text: string, tokens: readonly string[]): { text: string; hit: boolean }[] {
  const toks = [...new Set(tokens.map((t) => t.toLowerCase()).filter(Boolean))];
  if (!text || toks.length === 0) return text ? [{ text, hit: false }] : [];
  const hits = (word: string): boolean => {
    const w = word.toLowerCase();
    return toks.some((t) => w === t || (t.length >= 4 ? w.startsWith(t) && w.length - t.length <= 4 : w === `${t}s`));
  };
  const out: { text: string; hit: boolean }[] = [];
  const push = (s: string, hit: boolean) => {
    if (!s) return;
    const last = out[out.length - 1];
    if (last && last.hit === hit) last.text += s; else out.push({ text: s, hit });
  };
  // a word is a run of letters, digits and inner hyphens (so a code such as WO-311 is one word)
  const re = /[\p{L}\p{N}]+(?:-[\p{L}\p{N}]+)*/gu;
  let at = 0;
  for (const m of text.matchAll(re)) {
    const i = m.index ?? 0;
    push(text.slice(at, i), false);
    const word = m[0];
    if (hits(word)) push(word, true);
    else if (word.includes('-')) {
      // a hyphenated word that is not a token as a whole: its parts are judged one by one
      let k = 0;
      for (const part of word.split('-')) { if (k > 0) push('-', false); push(part, hits(part)); k++; }
    } else push(word, false);
    at = i + word.length;
  }
  push(text.slice(at), false);
  return out;
}

/**
 * Why a search found nothing, the real cause first: no partition is on (nothing was searched), nothing was left of the
 * query, the grade filter hides what other grades hold, and only then "no node shares a token". Partitions that are
 * switched off are named before the explanation of the search, because the search did not look there.
 */
export function emptySearch(o: { active: number; off: readonly string[]; tokens: number; grade: string; otherGrades: number }): { title: string; text: string; showAll?: boolean } {
  const many = (n: number, one: string, more: string) => (n === 1 ? one : more);
  if (o.active === 0) return { title: 'Every partition is switched off', text: `The search runs over the partitions switched on in the rail, and none is${o.off.length ? ` (${o.off.join(', ')})` : ''}. Switch one on to search it.` };
  if (o.tokens === 0) return { title: 'Nothing was left of the query', text: 'Stop words (the, of, is…) and single characters are dropped before the search. Add a word that names the thing: a term, a code, an identifier.' };
  if (o.grade && o.otherGrades > 0) return { title: `No ${o.grade} node matches`, showAll: true,
    text: `${o.otherGrades} ${many(o.otherGrades, 'node', 'nodes')} at other grades ${many(o.otherGrades, 'matches', 'match')} the same tokens.${o.grade === 'VERIFIED' ? ' None of them is VERIFIED, so an answer could cite nothing here: a claim resting on them is dropped as UNVERIFIED.' : ''}` };
  const off = o.off.length ? `${o.off.length} ${many(o.off.length, 'partition is', 'partitions are')} switched off in the rail (${o.off.join(', ')}): the search did not look there. ` : '';
  return { title: o.off.length ? 'No node of the partitions switched on shares a token with this query' : 'No node shares a token with this query',
    text: `${off}The search is lexical: a node is found only when it contains one of the tokens above, in its id, its title or its text. Try the words the source itself uses.` };
}

/** The tiers to judge against, from the operator's ticks: none ticked means no restriction. */
export const tiersOrNone = (ticked: readonly string[]): string[] | null => (ticked.length ? [...ticked] : null);
