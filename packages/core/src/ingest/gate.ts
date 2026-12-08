// @cosmo-loop/action-gate core (ingest) — promotion gate. Deterministic, zero dependencies. Never import adapters or host code (checked by scripts/build-check.mjs).
import { createHash } from 'crypto';
import type { Grade, KbNodeRecord, Method, NodeDraft, Provenance, PromotionVerdict } from './types';
import { GRADE_OF_METHOD } from './types';
import { frontMatterValue } from '../knowledge/kb';

/** Node id = at least two '/'-separated segments of [a-z0-9._-], each starting with a letter or digit (so '.' and '..' can never be a
 *  segment). Bounded length: at most 240 characters overall and 120 per segment, so an id always maps to a file name the file system
 *  accepts. The id is also the store's file path, which is why every store method checks it. */
export const NODE_ID_RE = /^(?=.{3,240}$)(?!.*[^/]{121})[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)+$/;

/** Link relation names: a short word, no separators that could be confused with the file format. */
export const LINK_REL_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Deterministic node id — the same input always yields the same id, and the result always satisfies NODE_ID_RE. */
export function nodeId(ns: string, type: string, key: string): string {
  return `${slug(ns)}/${slug(type)}/${slug(key)}`;
}

const SLUG_MAX = 100;

/** One id segment. ASCII letters, digits and . _ - survive; other characters become '-'. When information is lost — non-ASCII text
 *  (e.g. Hangul or CJK keys), an input that slugs to nothing, or an over-long input — a short hash of the original is appended, so
 *  different keys do not collapse into the same id. */
export function slug(s: string): string {
  const src = String(s ?? '').trim();
  const lower = src.toLowerCase();
  let out = lower
    .replace(/[\\]/g, '/')
    .replace(/\.(tsx?|mjs|cjs|jsx?|sql|md)$/i, '')
    .replace(/[^a-z0-9/._-]+/g, '-')
    .replace(/\/+/g, '.')
    .replace(/-+/g, '-')
    .replace(/^[-._]+/, '')
    .replace(/[-.]+$/, '');
  let lossy = /[^\x00-\x7f]/.test(lower) || (!out && !!src);
  if (out.length > SLUG_MAX) { out = out.slice(0, SLUG_MAX).replace(/[-._]+$/, ''); lossy = true; }
  if (lossy) out = `${out ? `${out}-` : ''}${createHash('sha256').update(src, 'utf8').digest('hex').slice(0, 8)}`;
  return out || 'x';
}

/** Line terminators and other control characters. A single-line stored field (frontmatter value) never contains them. */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g;
const HAS_CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** @internal — the value a single-line field is stored as: control characters folded to a space, then trimmed. The gate judges emptiness on
 *  this form so that what it accepts is what a store writes and a loader reads back. */
export function foldLine(s: unknown): string { return String(s ?? '').replace(CONTROL_RE, ' ').trim(); }

type Origin = Pick<Provenance, 'sourceId' | 'unitKey' | 'legacySource'>;
const legacyMatch = (x: Origin, y: Origin) => x.legacySource !== undefined && !!y.sourceId && x.legacySource === `${y.sourceId}:${y.unitKey}`;

/** @internal — two records share an origin when they came from the same source and unit. An id belongs to its origin. A record read from a
 *  legacy file (only the joined `source` form) matches the origin whose joined form is the same. */
export function sameOrigin(a: Origin, b: Origin): boolean {
  if (!!a.sourceId && a.sourceId === b.sourceId && a.unitKey === b.unitKey) return true;
  return legacyMatch(a, b) || legacyMatch(b, a);
}

/** @internal — display form of an origin, for reasons and events. */
export function originOf(p: Pick<Provenance, 'sourceId' | 'unitKey'>): string {
  return p.sourceId ? `${p.unitKey}@${p.sourceId}` : '(unknown origin)';
}

/** Fingerprint of what a reviewer sees of a node: content, links, tier, grade and where it came from. Not the stale flag, timestamps
 *  or meta (a review note must not invalidate a pending verification). promoteToVerified compares it to the fingerprint the reviewer
 *  was shown, so a node that changed in between is never verified under the reviewer's name. */
export function nodeFingerprint(rec: KbNodeRecord): string {
  const p = rec.provenance || ({} as Provenance);
  const canon = JSON.stringify([
    rec.id, rec.type, rec.title, rec.body, rec.tier, rec.grade,
    (rec.links || []).map((l) => [l.rel, l.to]),
    [p.sourceId, p.unitKey, p.fingerprint, p.method, p.evidence ?? null],
  ]);
  return createHash('sha256').update(canon, 'utf8').digest('hex');
}

/** What the promotion gate needs to know about the store and the run. `runIngest` builds it; a host that calls
 *  `promotionGate` directly supplies its own. */
export interface PromotionContext {
  /** Look up an existing node in the store — for the VERIFIED-protection and ownership checks. */
  existing: (id: string) => Promise<KbNodeRecord | null>;
  /** Ids waiting for promotion in this run — for link resolution. */
  batchIds: Set<string>;
  /** Ids already in the store — for link resolution. */
  storeIds: Set<string>;
  /** Allowed tiers (null = unrestricted). */
  allowedTiers: Set<string> | null;
}

const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const isStr = (v: unknown): v is string => typeof v === 'string';

/**
 * Promotion rules (all deterministic):
 *  0 the draft has the declared shape (strings where strings are expected — extractor output, e.g. model JSON, is not trusted)
 *  1 id format, title, body, type and tier are required (judged as stored: control characters folded) · the tier holds no control
 *    character (it would be stored as a different value than the one allowed) and is a value the knowledge loader reads back
 *    exactly as written (`bad-tier-format` otherwise: surrounding spaces, a quoted value, a trailing ' # comment')
 *  2 provenance is complete (sourceId · unitKey · fingerprint · capturedAt · method)
 *  3 grade equals the grade the method dictates (no automatic upgrade) · the human method is not allowed through ingest
 *  4 observed / llm require evidence
 *  5 tier must be in the allow list
 *  6 an existing VERIFIED node cannot be overwritten by ingest (`verified-protected`; when it belongs to another origin or to none,
 *    also `verified-foreign:<origin>`)
 *  7 no dangling or malformed links (the target must exist in the store ∪ this batch)
 *  8 an id belongs to one origin: a node owned by another source or unit is not overwritten (unless that node is stale and not
 *    VERIFIED — its origin is gone, so a new owner may take the id over)
 *  Every violated rule is reported, not only the first (`PromotionVerdict.reasons`). A refusal is always a verdict, never an
 *  exception; the returned promise rejects when `ctx.existing` does.
 */
export async function promotionGate(draft: NodeDraft, prov: Provenance, ctx: PromotionContext): Promise<PromotionVerdict> {
  const reasons: string[] = [];
  if (!draft || typeof draft !== 'object') return { ok: false, reasons: ['bad-draft'] };
  for (const k of ['id', 'title', 'body', 'type', 'tier', 'grade'] as const) {
    if (draft[k] !== undefined && draft[k] !== null && !isStr(draft[k])) reasons.push(`bad-draft:${k}`);
  }
  if (draft.links !== undefined && draft.links !== null && !Array.isArray(draft.links)) reasons.push('bad-draft:links');
  if (draft.meta !== undefined && draft.meta !== null && (typeof draft.meta !== 'object' || Array.isArray(draft.meta))) reasons.push('bad-draft:meta');
  if (prov.evidence !== undefined && prov.evidence !== null && !isStr(prov.evidence)) reasons.push('bad-draft:evidence');
  if (reasons.length) return { ok: false, reasons };

  if (!NODE_ID_RE.test(draft.id)) reasons.push(`bad-id:${draft.id}`);
  // Single-line fields are judged as they will be stored (folded), not as the extractor wrote them.
  if (!foldLine(draft.title)) reasons.push('no-title');
  if (!draft.body?.trim()) reasons.push('no-body');
  if (!foldLine(draft.type)) reasons.push('no-type');
  // The tier decides who may read the node: it is stored exactly or not at all. A node without a tier is citable only where
  // tiers are not restricted, so ingest never creates one; a control character would be folded into a different value than the
  // one allowed here; and a value the knowledge loader reads differently from how it is written (surrounding spaces, a quoted
  // value, a trailing ' # comment') would be judged here as one tier and served as another.
  if (!foldLine(draft.tier)) reasons.push('no-tier');
  else if (HAS_CONTROL_RE.test(draft.tier)) reasons.push('bad-control-char:tier');
  else if (frontMatterValue('tier', draft.tier) !== draft.tier) reasons.push('bad-tier-format');

  for (const k of ['sourceId', 'unitKey', 'fingerprint', 'capturedAt', 'method'] as (keyof Provenance)[]) {
    if (!prov[k]) reasons.push(`no-provenance:${k}`);
  }
  if (prov.method === 'human') reasons.push('human-method-not-ingestable');
  else {
    const expect: Grade | undefined = isStr(prov.method) && hasOwn(GRADE_OF_METHOD, prov.method)
      ? GRADE_OF_METHOD[prov.method as Exclude<Method, 'human'>] : undefined;
    if (!expect) reasons.push(`bad-method:${prov.method}`);
    else if (draft.grade !== expect) reasons.push(`grade-mismatch:${prov.method}->${draft.grade}`);
  }
  if ((prov.method === 'observed' || prov.method === 'llm') && !foldLine(prov.evidence)) reasons.push('no-evidence');

  if (ctx.allowedTiers && !ctx.allowedTiers.has(draft.tier)) reasons.push(`tier-not-allowed:${draft.tier}`);

  const prev = await ctx.existing(draft.id);
  if (prev && prev.grade === 'VERIFIED') {
    // Verification is bound to the fingerprint (the content): ingest cannot overwrite a node a human verified — except when
    // **the same origin (source + unit) changed its content**. Then the node is updated with the new content, but its grade is
    // recomputed from the method (e.g. DICTIONARY), making it a re-verification candidate.
    // A different source / unit arriving under the same id, or the same fingerprint arriving again (force), is still rejected.
    const changed = prev.provenance.fingerprint !== prov.fingerprint;
    if (!(sameOrigin(prev.provenance, prov) && changed)) reasons.push('verified-protected');
    // A VERIFIED node of another origin (or of none — written by hand) is a conflict a person has to resolve, reported as such.
    if (!sameOrigin(prev.provenance, prov)) reasons.push(`verified-foreign:${originOf(prev.provenance)}`);
  } else if (prev && !sameOrigin(prev.provenance, prov) && !prev.stale) {
    reasons.push(`id-collision:${originOf(prev.provenance)}`);
  }

  for (const l of draft.links || []) {
    if (!l || typeof l !== 'object' || !isStr(l.to) || !isStr(l.rel) || !LINK_REL_RE.test(l.rel) || !NODE_ID_RE.test(l.to)) { reasons.push('bad-link'); continue; }
    if (!ctx.storeIds.has(l.to) && !ctx.batchIds.has(l.to)) reasons.push(`dangling-link:${l.to}`);
  }
  return { ok: reasons.length === 0, reasons };
}

/** Options of `promoteToVerified`. */
export interface PromoteOptions {
  /** nodeFingerprint() of the record the reviewer was shown. Required: the promotion is refused when the node changed since. */
  expectedFingerprint: string;
  /** The verification time, as an ISO timestamp. @default now */
  at?: string;
}

/**
 * Human promotion — the only path that produces VERIFIED. The ingest engine never calls this function.
 *  The reviewer's approval is bound to what they saw: `expectedFingerprint` (nodeFingerprint of the record shown) must equal the
 *  current record's, otherwise `content-changed:<id>` — a re-extraction between reading and approving cannot be verified under the
 *  reviewer's name. A node already VERIFIED is refused (`already-verified:<id>`), so the first verifier is never replaced silently.
 *  The extraction method, grade and evidence the node had are kept in meta.verifiedFrom.
 *  Rejects with an Error whose message is one of `bad-id:<id>`, `verifier-required`, `fingerprint-required:<id>`,
 *  `node-not-found:<id>`, `stale-node-cannot-verify:<id>`, `already-verified:<id>`, `content-changed:<id>` — nothing is written
 *  in any of these cases.
 *  @param get reads the current record (for example `(id) => store.get(id)`).
 *  @param upsert writes the verified record (for example `(rec) => store.upsert(rec)`).
 *  @param by who verified — a non-empty name; it is stored with the node.
 *  @param opts `PromoteOptions`; `expectedFingerprint` is required. A JavaScript caller that omits it, or passes anything but an
 *  object, is refused with `fingerprint-required`.
 */
export async function promoteToVerified(
  get: (id: string) => Promise<KbNodeRecord | null>,
  upsert: (rec: KbNodeRecord) => Promise<void>,
  id: string, by: string, opts: PromoteOptions,
): Promise<KbNodeRecord> {
  if (!isStr(id) || !NODE_ID_RE.test(id)) throw new Error(`bad-id:${id}`);
  if (!isStr(by) || !by.trim()) throw new Error('verifier-required');
  // Checked at run time as well: an untyped caller must not reach the store without the fingerprint the reviewer saw.
  const o: Partial<PromoteOptions> = opts && typeof opts === 'object' ? opts : {};
  if (!isStr(o.expectedFingerprint) || !o.expectedFingerprint) throw new Error(`fingerprint-required:${id}`);
  const at = o.at || new Date().toISOString();
  const rec = await get(id);
  if (!rec) throw new Error(`node-not-found:${id}`);
  if (rec.stale) throw new Error(`stale-node-cannot-verify:${id}`);
  if (rec.grade === 'VERIFIED') throw new Error(`already-verified:${id}`);
  if (nodeFingerprint(rec) !== o.expectedFingerprint) throw new Error(`content-changed:${id}`);
  const verifiedFrom = { grade: rec.grade, method: rec.provenance.method, evidence: rec.provenance.evidence };
  const next: KbNodeRecord = { ...rec, grade: 'VERIFIED', verifiedBy: by, verifiedAt: at, updatedAt: at,
    meta: { ...(rec.meta || {}), verifiedFrom },
    provenance: { ...rec.provenance, method: 'human', evidence: `verified by ${by} (was ${rec.grade})` } };
  await upsert(next);
  return next;
}
