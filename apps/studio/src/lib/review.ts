/**
 * The rules of the Nodes screen, kept free of React so they can be tested in Node.
 *  · Which requests a filter becomes (GET /api/kb/nodes answers one grade at a time, sorted by id, cut at `limit`, and does
 *    not say how many matched), how several answers are merged, and when the total is known from /api/kb/stats.
 *  · Where a node stands for a person: it waits for one, one may act, one has decided. Only what the node's own fields say.
 *  · What "waits for a person" means, once, for every screen: pending review, or verify again (waitKindOf, waitingOf).
 *  · What a promotion, a rejection and a withdrawal do, stated before the click.
 *  · A node's history, from the timestamps the node carries.
 */
import type { NodeDetail, NodeSummary, Stats } from './api';
import type { PromoteTarget } from './confirm';

// ── the list ──
export type Queue = 'all' | 'pending' | 'reverify' | 'rejected' | 'stale';
export interface NodeFilter { queue: Queue; grade: string; type: string; tier: string; q: string }
export const NO_FILTER: NodeFilter = { queue: 'all', grade: '', type: '', tier: '', q: '' };
/** How many nodes one step of the list asks for. The list is drawn windowed, so the step bounds the payload, not the page. */
export const PAGE = 500;
/** The grades a person reviews: written by a model, or observed. DICTIONARY and VERIFIED are not subject to review. */
export const REVIEW_GRADES: readonly string[] = ['INFERRED', 'DRAFT'];

export const QUEUE_LABEL: Record<Queue, string> = { all: 'All', pending: 'Pending review', reverify: 'Verify again', rejected: 'Rejected', stale: 'Stale' };
export const QUEUE_HELP: Record<Queue, string> = {
  all: 'Every node of the active partitions',
  pending: 'INFERRED and DRAFT nodes nobody has reviewed: only a person promotes or rejects them',
  reverify: 'Nodes a person had verified whose source changed since: ingest wrote them again at the grade of its method, and they wait for a person',
  rejected: 'Drafts a person rejected. They return as new drafts when their source changes',
  stale: 'Nodes whose source is gone. They are kept, and neither retrieved nor cited',
};

/** INFERRED + DRAFT without the rejected ones, from the server's counts alone. waitingOf takes out what does not wait. */
export const pendingCount = (s?: Pick<Stats, 'byGrade' | 'rejected'>): number =>
  Math.max(0, (s?.byGrade?.INFERRED ?? 0) + (s?.byGrade?.DRAFT ?? 0) - (s?.rejected ?? 0));

export const queueCount = (q: Queue, s?: Stats, w?: Waiting): number | undefined =>
  !s ? undefined : q === 'all' ? s.total : q === 'pending' ? (w ? w.pending : pendingCount(s)) : q === 'reverify' ? (w ? w.reverify : s.reverify ?? 0) : q === 'rejected' ? s.rejected ?? 0 : s.stale;

/**
 * The requests a filter becomes: one set of query parameters per request. The pending queue is two grades and the server
 * filters one grade per request, so it is two requests. An empty list means the filter can match nothing (the pending queue
 * narrowed to a grade that is never reviewed) and nothing is asked. `limit` is asked plus one: the extra row only tells
 * whether more exist.
 */
export function nodeRequests(f: NodeFilter, scope: Record<string, string>, limit: number): Record<string, string>[] {
  const base: Record<string, string> = { ...scope, limit: String(limit + 1) };
  const q = f.q.trim();
  if (q) base.q = q;
  if (f.type) base.type = f.type;
  if (f.tier) base.tier = f.tier;
  if (f.queue === 'pending') {
    const grades = f.grade ? REVIEW_GRADES.filter((g) => g === f.grade) : REVIEW_GRADES;
    return grades.map((grade) => ({ ...base, grade, review: 'open' }));
  }
  if (f.grade) base.grade = f.grade;
  // a rejected node waits for nobody: the verify-again queue asks for the open ones, as the pending queue does
  if (f.queue === 'reverify') { base.reverify = 'true'; base.review = 'open'; }
  if (f.queue === 'rejected') base.review = 'rejected';
  if (f.queue === 'stale') base.stale = 'true';
  return [base];
}

/** The order of GET /api/kb/nodes: the server sorts ids with localeCompare (apps/server, routes/kb.ts). Code units order
 *  `_` and digits the other way round, so the comparison here is the server's own. */
const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);

/**
 * Merge the answers of nodeRequests. Each answer is in the server's order and may be cut (it holds limit + 1 rows when more
 * exist). The answers are walked together, each in the order it came in, so a row never changes place inside its own answer
 * whatever this browser thinks of the order; between two answers the server's comparison decides. A cut answer is complete
 * only up to its last kept row, so the walk stops when a cut answer has given all it has: beyond that a row of it may be
 * missing, and showing the others' rows there would leave silent gaps. `more` says the list is cut.
 */
export function mergePages(lists: NodeSummary[][], limit: number): { rows: NodeSummary[]; more: boolean } {
  if (lists.length === 1) return { rows: lists[0].slice(0, limit), more: lists[0].length > limit };
  const kept = lists.map((l) => l.slice(0, limit)); const cut = lists.map((l) => l.length > limit);
  const at = lists.map(() => 0); const rows: NodeSummary[] = [];
  for (;;) {
    if (kept.some((l, i) => cut[i] && at[i] >= l.length)) return { rows, more: true };
    let next = -1;
    for (let i = 0; i < kept.length; i++) if (at[i] < kept[i].length && (next < 0 || byId(kept[i][at[i]], kept[next][at[next]]) < 0)) next = i;
    if (next < 0) return { rows, more: false };
    rows.push(kept[next][at[next]++]);
  }
}

/**
 * How many nodes match a filter, when /api/kb/stats says it: no filter, or exactly one of grade, type, tier, or one of the
 * counted queues. A search text, or two filters at once, is counted by no endpoint: null (the list then says "more exist"
 * without a total).
 */
export function knownTotal(f: NodeFilter, s?: Stats, w?: Waiting): number | null {
  if (!s || f.q.trim()) return null;
  const dims = [f.grade, f.type, f.tier].filter(Boolean).length + (f.queue === 'all' ? 0 : 1);
  if (dims === 0) return s.total;
  if (dims > 1) return null;
  if (f.grade) return s.byGrade?.[f.grade] ?? 0;
  if (f.type) return s.byType?.[f.type] ?? 0;
  if (f.tier) return s.byTier?.[f.tier] ?? 0;
  if (f.queue === 'pending') return w ? w.pending : pendingCount(s);
  if (f.queue === 'reverify') return w ? w.reverify : s.reverify ?? 0;
  if (f.queue === 'stale') return s.stale;
  return null; // rejected: the list also holds rejected nodes that were promoted afterwards, the count does not
}

/** The filters that are on, for the line that shows them. `key` is the field to clear. */
export function activeFilters(f: NodeFilter): { key: keyof NodeFilter; label: string; value: string }[] {
  const out: { key: keyof NodeFilter; label: string; value: string }[] = [];
  if (f.queue !== 'all') out.push({ key: 'queue', label: 'queue', value: QUEUE_LABEL[f.queue] });
  if (f.grade) out.push({ key: 'grade', label: 'grade', value: f.grade });
  if (f.type) out.push({ key: 'type', label: 'type', value: f.type });
  if (f.tier) out.push({ key: 'tier', label: 'tier', value: f.tier });
  if (f.q.trim()) out.push({ key: 'q', label: 'search', value: f.q.trim() });
  return out;
}

// ── what waits for a person: one definition, used by the rail, the Nodes badge and queues, the Graph and the Pipeline ──
/** The two things that wait for a person, and nothing else: a draft or an observed node nobody has reviewed (pending
 *  review), and a node a person had verified whose source changed since (verify again). */
export type WaitKind = 'pending' | 'reverify';
export const WAITS = 'waits for a person';
export const WAIT_LABEL: Record<WaitKind, string> = { pending: 'pending review', reverify: 'verify again' };
/** `3 pending review · 1 verify again`: the kinds that have a count, in that order. */
export const waitWords = (w: Pick<Waiting, 'pending' | 'reverify'>): string =>
  (['pending', 'reverify'] as const).filter((k) => w[k] > 0).map((k) => `${w[k].toLocaleString('en-US')} ${WAIT_LABEL[k]}`).join(' · ');

/**
 * Does this node wait for a person, and as which of the two. `marked`: the node carries the verify-again mark (it is listed
 * by GET /api/kb/nodes?reverify=true; a list row does not carry the mark itself). The order is standingOf's: a VERIFIED, a
 * stale or a rejected node waits for nobody; a marked node is verify again whatever its grade; else INFERRED and DRAFT are
 * pending review. A node is never both.
 */
export function waitKindOf(n: Pick<NodeSummary, 'grade' | 'stale' | 'rejected'>, marked: boolean): WaitKind | null {
  if (n.grade === 'VERIFIED' || n.stale || n.rejected) return null;
  if (marked) return 'reverify';
  return REVIEW_GRADES.includes(n.grade) ? 'pending' : null;
}

/** The header of a card or a notice about a node that waits: the umbrella, then which of the two. */
export const DECISION_WORDS: Record<'pending' | 'reverify', string> = { pending: `Waits for a person · ${WAIT_LABEL.pending}`, reverify: `Waits for a person · ${WAIT_LABEL.reverify}` };

export interface Waiting { pending: number; reverify: number; total: number }
type Row = Pick<NodeSummary, 'grade' | 'stale' | 'rejected'>;
/**
 * How many nodes wait for a person, each counted once. /api/kb/stats counts by grade and by mark, and those counts overlap:
 * an INFERRED node that carries the verify-again mark is in both, and so is a stale draft, which waits for nobody. With the
 * two lists that tell (`marked`: the nodes of ?reverify=true; `stale`: the nodes of ?stale=true) the overlap is taken out.
 * A list that is not given is taken as empty: the server's own counts stand.
 */
export function waitingOf(s: Pick<Stats, 'byGrade' | 'rejected' | 'reverify'> | undefined, marked?: readonly Row[], stale?: readonly Row[]): Waiting {
  if (!s) return { pending: 0, reverify: 0, total: 0 };
  const again = marked ? marked.filter((n) => waitKindOf(n, true) === 'reverify') : null;
  const reverify = again ? again.length : s.reverify ?? 0;
  const both = again ? again.filter((n) => REVIEW_GRADES.includes(n.grade)).length : 0;
  const gone = stale ? stale.filter((n) => n.stale && REVIEW_GRADES.includes(n.grade) && !n.rejected).length : 0;
  const pending = Math.max(0, pendingCount(s) - both - gone);
  return { pending, reverify, total: pending + reverify };
}

/** Does this row wait for a person: the one definition, with the mark looked up in the verify-again list. Every row of the
 *  verify-again queue carries the mark (that is the queue). */
export const rowWaits = (n: Pick<NodeSummary, 'id' | 'grade' | 'stale' | 'rejected'>, queue: Queue, marked?: ReadonlySet<string>): WaitKind | null =>
  waitKindOf(n, queue === 'reverify' || !!marked?.has(n.id));

/** A filter value the options no longer offer (its partition was switched off) is not kept: the control would show
 *  "all" while the old value still filtered. Before the options are known nothing is dropped. */
export const stillOffered = (value: string, options: readonly string[] | undefined): string => (value && options && !options.includes(value) ? '' : value);

/** Why a list is empty, in the words of the filter that emptied it. */
export function emptyReason(f: NodeFilter): { title: string; text: string } {
  if (f.queue === 'pending' && f.grade && !REVIEW_GRADES.includes(f.grade)) return { title: `No ${f.grade} node is reviewed`, text: 'The review queue holds INFERRED and DRAFT nodes only: a model wrote them, or they were observed. Clear the grade to see the queue.' };
  const n = activeFilters(f).length;
  if (f.queue === 'pending' && n === 1) return { title: 'Nothing is pending review', text: 'INFERRED and DRAFT nodes arrive here when an observing or model-backed extractor is attached to a source. Until a person promotes one, no answer can cite it.' };
  if (f.queue === 'reverify' && n === 1) return { title: 'Verify again is empty', text: 'A VERIFIED node whose source changes is written again at the grade of its method and listed here, with who had verified it.' };
  if (f.queue === 'rejected' && n === 1) return { title: 'No rejected drafts', text: 'A rejected draft leaves the review queue and stays here until its source changes; then it returns as a new draft.' };
  if (f.queue === 'stale' && n === 1) return { title: 'No stale nodes', text: 'A node whose source disappears is kept and marked stale instead of being deleted. Stale nodes are neither retrieved nor cited.' };
  if (n === 0) return { title: 'No nodes yet', text: 'The active partitions hold no nodes. Run a source on the Pipeline screen, or switch a partition on in the rail.' };
  return { title: 'No node matches', text: 'Nothing in the active partitions matches every filter above. The search matches whole words of id, title and text, all of them.' };
}

// ── one node ──
type Meta = {
  review?: { status?: string; by?: string; at?: string; note?: string };
  reverify?: { previousVerifiedBy?: string; previousVerifiedAt?: string };
  verifiedFrom?: { grade?: string; method?: string; evidence?: string };
  unverified?: { by?: string; at?: string; reason?: string; verifiedBy?: string; verifiedAt?: string }[];
};
const metaOf = (n: Pick<NodeDetail, 'meta'>): Meta => (n.meta ?? {}) as Meta;

/** Where a node stands for a person. */
export type Standing =
  | { kind: 'verified'; by?: string; at?: string; was?: string; method?: string; canWithdraw: boolean }
  | { kind: 'stale' }
  | { kind: 'rejected'; by?: string; at?: string; note?: string }
  | { kind: 'reverify'; previousBy?: string; previousAt?: string }
  | { kind: 'pending' }
  | { kind: 'open' };

export function standingOf(n: NodeDetail): Standing {
  const m = metaOf(n);
  if (n.grade === 'VERIFIED') return { kind: 'verified', by: n.verifiedBy, at: n.verifiedAt, was: m.verifiedFrom?.grade, method: m.verifiedFrom?.method, canWithdraw: !!m.verifiedFrom };
  if (n.stale) return { kind: 'stale' };
  if (m.review?.status === 'rejected') return { kind: 'rejected', by: m.review.by, at: m.review.at, note: m.review.note };
  if (m.reverify) return { kind: 'reverify', previousBy: m.reverify.previousVerifiedBy, previousAt: m.reverify.previousVerifiedAt };
  if (REVIEW_GRADES.includes(n.grade)) return { kind: 'pending' };
  return { kind: 'open' };
}

/** A node waits for a person when nobody has reviewed its draft (pending review), or when its source changed after a
 *  person had verified it (verify again). The same rule as waitKindOf, read from the node's own fields. */
export const waitsForPerson = (s: Standing): s is Extract<Standing, { kind: 'pending' | 'reverify' }> => s.kind === 'pending' || s.kind === 'reverify';

/** What a person may do with the node, by the server's own rules: promotion for anything that is not VERIFIED and not stale;
 *  review (reject, undo) for INFERRED and DRAFT only; withdrawal only where the earlier grade was recorded. */
export function actionsOf(n: NodeDetail): { promote: boolean; reject: boolean; unreject: boolean; withdraw: boolean } {
  const m = metaOf(n);
  const reviewable = REVIEW_GRADES.includes(n.grade) && !n.stale;
  const rejected = m.review?.status === 'rejected';
  return {
    promote: n.grade !== 'VERIFIED' && !n.stale,
    reject: reviewable && !rejected,
    unreject: REVIEW_GRADES.includes(n.grade) && rejected,
    withdraw: n.grade === 'VERIFIED' && !!m.verifiedFrom,
  };
}

/** The node a promotion or a withdrawal is bound to: taken once, when the person opens the decision. What the card then shows
 *  and the fingerprint that is sent both come from this copy, so a background refetch cannot slip another version under it. */
export function snapshotOf(n: NodeDetail): PromoteTarget {
  return { id: n.id, title: n.title, grade: n.grade, tier: n.tier, type: n.type, path: n.path, fingerprint: n.fingerprint,
    provenance: { sourceId: n.provenance?.sourceId, unitKey: n.provenance?.unitKey, method: n.provenance?.method } };
}
/** The node on screen is no longer the one the decision was opened on: it has to be read again before anything is sent. */
export const snapshotOutdated = (snap: PromoteTarget, now?: Pick<NodeDetail, 'id' | 'fingerprint'>): boolean =>
  !!now && (now.id !== snap.id || now.fingerprint !== snap.fingerprint);

/** What a promotion sends: the id and the fingerprint of the copy the card showed. Null without a fingerprint: nothing can
 *  be bound to what was shown, so nothing is sent. */
export const promoteRequest = (snap: PromoteTarget): { id: string; expectedFingerprint: string } | null =>
  (snap.fingerprint ? { id: snap.id, expectedFingerprint: snap.fingerprint } : null);
/** What a withdrawal sends: the same, with the reason typed on the card (trimmed; null when it is too short). */
export const withdrawRequest = (snap: PromoteTarget, reason: string): { id: string; expectedFingerprint: string; reason: string } | null =>
  (snap.fingerprint && reasonOk(reason) ? { id: snap.id, expectedFingerprint: snap.fingerprint, reason: reason.trim() } : null);

export const sourceRef = (p?: { sourceId?: string; unitKey?: string }): string => (p?.sourceId ? `${p.sourceId}:${p.unitKey ?? ''}` : 'unknown source');
export const shortPrint = (fp?: string): string => (fp ? `${fp.slice(0, 12)}…` : 'none');

/** What each decision does, stated before the click. Every line is a rule of the server or the core (docs/API.md, ingest). */
export const EFFECTS = {
  promote: [
    'Answers may cite it: the citation gate accepts citations of VERIFIED nodes only.',
    'Ingest can no longer overwrite it. If its source changes, it is demoted and listed under Verify again.',
    'The server records who promoted it and when.',
    'The server refuses the promotion if the node changed since it was shown (content-changed).',
  ],
  reject: [
    'It leaves the review queue; your note is stored with the node.',
    'Runs that find its source unchanged leave it alone. When the source changes it returns as a new draft, without the rejection.',
    'Nothing is deleted: Unreject brings it back to the queue.',
  ],
  withdraw: [
    'It returns to the grade it had before it was promoted, and answers can no longer cite it.',
    'The reason is stored with the node, with who had verified it and when.',
  ],
  unreject: ['It returns to the review queue as it is.'],
} as const;

// ── the stale clean-up ──
export interface PurgePlan {
  /** what the request deletes, stated before the second click */
  text: string;
  /** the Confirm button */
  label: string;
  /** whether the request asks for the orphans too: only when their count was read and shown */
  orphans: boolean;
  /** nothing to delete */
  empty: boolean;
}
/**
 * What DELETE /api/kb/stale will do, and the request that does exactly that. `orphans` is the answer of /api/kb/orphans, or
 * null when it could not be read (or has not answered): then the orphans are left alone and the text says so, instead of a
 * count of zero and a request that deletes them anyway. `scope` names the partitions the request covers.
 */
export function purgePlan(stale: number, orphans: { total: number; verified: number } | null, scope: string): PurgePlan {
  const n = (k: number, word: string) => `${k.toLocaleString('en-US')} ${word}${k === 1 ? '' : 's'}`;
  const withOrphans = !!orphans && orphans.total > 0;
  const what = withOrphans ? `${n(stale, 'stale node')} and ${n(orphans.total, 'orphan node')} (no source definition)` : n(stale, 'stale node');
  const kept = withOrphans && orphans.verified ? ` ${orphans.verified} of the orphans ${orphans.verified === 1 ? 'is' : 'are'} VERIFIED and ${orphans.verified === 1 ? 'stays' : 'stay'}.` : '';
  const unknown = orphans ? '' : ' The orphan count could not be read, so orphans are left alone: this deletes stale nodes only.';
  return {
    text: `Delete ${what} in ${scope}. VERIFIED nodes are kept.${kept}${unknown} If a source comes back, the next run writes its nodes again.`,
    label: withOrphans ? `Confirm · Delete ${stale.toLocaleString('en-US')} stale + ${n(orphans.total, 'orphan')}` : `Confirm · Delete ${n(stale, 'stale node')}`,
    orphans: withOrphans, empty: stale + (withOrphans ? orphans.total : 0) === 0,
  };
}

/** The least a withdrawal reason must be, as the server requires. */
export const REASON_MIN = 3;
export const reasonOk = (r: string): boolean => r.trim().length >= REASON_MIN;
/** The longest note or reason the server accepts. */
export const NOTE_MAX = 500;

// ── the text of a node ──
/**
 * The lines ingest puts at the top of a node's text ("- path: …", "- type: …", "- words: …") say again what the node's
 * fields say. They are split off so the reader can fold them: the leading run of `- key: value` lines, up to the first
 * blank line. A text that does not begin with such a run is returned whole.
 */
export function splitHeader(body: string): { header: string[]; text: string } {
  const lines = (body ?? '').split('\n'); let i = 0;
  while (i < lines.length && /^- [\w .-]{1,40}:(\s|$)/.test(lines[i])) i++;
  if (i === 0) return { header: [], text: body ?? '' };
  let j = i; while (j < lines.length && lines[j].trim() === '') j++;
  // a text that is nothing but such lines is its own text: nothing is folded away to leave an empty reader
  if (j >= lines.length) return { header: [], text: body };
  return { header: lines.slice(0, i), text: lines.slice(j).join('\n') };
}

// ── history ──
export interface HistoryEvent { at?: string; kind: 'captured' | 'promoted' | 'withdrawn' | 'demoted' | 'rejected' | 'written'; who?: string; text: string }

/**
 * What happened to a node, from the timestamps it carries: when its source unit was captured, each promotion and withdrawal
 * that was recorded, a demotion after its source changed, a rejection, the last write. Oldest first; an event the node
 * records without a time comes last. Nothing is reconstructed: an event the node does not record is not listed.
 */
export function historyOf(n: NodeDetail): HistoryEvent[] {
  const m = metaOf(n);
  const ev: HistoryEvent[] = [];
  const seen = new Set<string>();
  const promoted = (at?: string, who?: string, was?: string) => {
    const k = `${at}|${who}`;
    if (!who || seen.has(k)) return;
    seen.add(k);
    ev.push({ at, kind: 'promoted', who, text: `promoted to VERIFIED${was ? ` (was ${was})` : ''}` });
  };
  const method = m.verifiedFrom?.method ?? n.provenance?.method;
  const from = `${sourceRef(n.provenance)}${method && method !== 'human' ? ` · ${method}` : ''}`;
  // A node that carries meta.reverify was written by the capture that found its source changed (the engine writes the mark and
  // the new provenance in one record), so that capture's time is the time of the demotion.
  if (m.reverify) {
    promoted(m.reverify.previousVerifiedAt, m.reverify.previousVerifiedBy);
    ev.push({ at: n.provenance?.capturedAt, kind: 'demoted', text: `its source changed: captured again from ${from}, and the verification did not carry over to the new text` });
  } else if (n.provenance?.capturedAt) ev.push({ at: n.provenance.capturedAt, kind: 'captured', text: `captured from ${from}` });
  for (const u of Array.isArray(m.unverified) ? m.unverified : []) {
    promoted(u.verifiedAt, u.verifiedBy);
    ev.push({ at: u.at, kind: 'withdrawn', who: u.by, text: `verification withdrawn${u.reason ? `: ${u.reason}` : ''}` });
  }
  if (m.review?.status === 'rejected') ev.push({ at: m.review.at, kind: 'rejected', who: m.review.by, text: `rejected${m.review.note ? `: ${m.review.note}` : ''}` });
  if (n.grade === 'VERIFIED') promoted(n.verifiedAt, n.verifiedBy, m.verifiedFrom?.grade);
  if (n.updatedAt && !ev.some((e) => e.at === n.updatedAt)) ev.push({ at: n.updatedAt, kind: 'written', text: 'last written' });
  const t = (e: HistoryEvent) => (e.at ? Date.parse(e.at) : NaN);
  return ev.map((e, i) => ({ e, i })).sort((a, b) => {
    const x = t(a.e), y = t(b.e);
    if (isNaN(x) && isNaN(y)) return a.i - b.i;
    if (isNaN(x)) return 1;
    if (isNaN(y)) return -1;
    return x - y || a.i - b.i;
  }).map((x) => x.e);
}
