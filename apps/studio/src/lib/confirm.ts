/**
 * Confirmation texts for the actions a person takes in the Studio, and the rules that tie what is sent to what was shown.
 * Promotion to VERIFIED is the one input of the curation axis (only verified nodes are citable facts): the dialog names exactly
 * what is promoted, and the request carries the fingerprint of that same node so the server refuses it if the node changed since.
 */
import { reportFailure } from './errors';

export interface PromoteTarget { id: string; title?: string; grade?: string; tier?: string; type?: string; path?: string; fingerprint?: string; provenance?: { sourceId?: string; unitKey?: string; method?: string } }

export function promoteMessage(n: PromoteTarget): string {
  const src = n.provenance?.sourceId ? `${n.provenance.sourceId}:${n.provenance.unitKey ?? ''}` : 'unknown source';
  return [
    'Promote to VERIFIED?',
    '',
    n.id,
    n.title ? `"${n.title}"` : '(no title)',
    `${n.grade ?? '?'} → VERIFIED · ${n.type ?? '?'} · ${n.tier ?? '?'} · ${src}${n.provenance?.method ? ` (${n.provenance.method})` : ''}`,
    '',
    'Verified nodes are cited as fact by the copilot and the agent, and ingest can no longer overwrite this one.',
    'If the node changed since this screen loaded it, the server refuses the promotion (content-changed); reload and review again.',
    `Undo with [Withdraw verification] on this screen (a reason is required)${n.path ? `; the node file is ${n.path}` : ''}.`,
  ].join('\n');
}

/**
 * Promote exactly the node the reviewer was shown. The target is taken once, when the button is clicked: the dialog text and the
 * fingerprint sent both come from that one snapshot, so a background refetch cannot slip a different version under the confirmation.
 * Without a fingerprint nothing is sent (the server would refuse it anyway) and a failure notice says so. Returns whether the request was sent.
 */
export function confirmPromote(n: PromoteTarget, send: (req: { id: string; expectedFingerprint: string }) => void, ask: (m: string) => boolean = (m) => window.confirm(m)): boolean {
  const snap = { ...n, provenance: n.provenance && { ...n.provenance } };
  if (!snap.fingerprint) { reportFailure('Promote to VERIFIED', `${snap.id}: the node has no fingerprint — reload it and review again`); return false; }
  return confirmThen(promoteMessage(snap), () => send({ id: snap.id, expectedFingerprint: snap.fingerprint! }), ask);
}

/**
 * Withdraw a verification: asks for the reason (at least three characters, as the server requires) and sends the fingerprint shown.
 * Cancelling the prompt sends nothing silently; a missing fingerprint or a too-short reason sends nothing and leaves a failure notice.
 */
export function confirmUnverify(n: PromoteTarget, send: (req: { id: string; expectedFingerprint: string; reason: string }) => void, prompt: (m: string) => string | null = (m) => window.prompt(m, '')): boolean {
  if (!n.fingerprint) { reportFailure('Withdraw verification', `${n.id}: the node has no fingerprint — reload it and try again`); return false; }
  const reason = prompt(`Withdraw the verification of ${n.id}?\nThe node returns to the grade it had before it was promoted and stops being cited as fact. Reason (required):`);
  if (reason === null) return false;
  if (reason.trim().length < 3) { reportFailure('Withdraw verification', `${n.id}: a reason of at least 3 characters is required — nothing was sent`); return false; }
  send({ id: n.id, expectedFingerprint: n.fingerprint, reason: reason.trim() });
  return true;
}

/**
 * Inheriting verification from a source's own status: verified mark. The mark is a declaration anyone who can write the source can
 * make, so only the candidates the person opened and ticked are sent, each with the fingerprint shown; one that changed since is
 * skipped and reported, not promoted.
 */
export const INHERIT_CONFIRM_IDS = 20;
export const inheritMessage = (source: string, ids: readonly string[], listed: number): string => {
  const shown = ids.slice(0, INHERIT_CONFIRM_IDS).map((id) => `  ${id}`).join('\n');
  const more = ids.length > INHERIT_CONFIRM_IDS ? `\n  … and ${ids.length - INHERIT_CONFIRM_IDS} more ticked in the list` : '';
  return `${source}: promote the ${ids.length} ticked of ${listed} listed candidates to VERIFIED, recorded as your action:\n${shown}${more}\n\n`
    + "Their source marks them status: verified, but whoever can write the source can write that mark — tick only what you have checked. "
    + 'A candidate that changed after this list was loaded is skipped and reported, not promoted.';
};

export const stopBatchMessage = (remaining: number): string =>
  `Stop the batch? The ${remaining} queued source${remaining === 1 ? '' : 's'} will not run; the run in progress finishes.`;

/** A forced run re-extracts units whose fingerprint did not change: drafts are rewritten and model-backed extractors are called again. */
export const forceMessage = (what: string): string =>
  `Force re-extraction of ${what}? Every unit is extracted again even when unchanged: unreviewed drafts are rewritten and model-backed extractors are called (and billed) again. VERIFIED nodes are not overwritten.`;

/** Stale and orphan cleanup. VERIFIED nodes are never deleted by it (the server keeps them and reports keptVerified). */
export const purgeMessage = (stale: number, orphans: number, verifiedOrphans = 0): string =>
  `Delete ${stale} stale nodes + ${orphans} orphan nodes (no source definition) in the active partitions? VERIFIED nodes are kept`
  + `${verifiedOrphans ? ` (${verifiedOrphans} of the orphans are VERIFIED and stay)` : ''}. If a source comes back, the next run re-extracts its nodes.`;

/** The guard's suspicion about a pending action's input, as one line per reason (empty when the gate raised none). */
export const guardLines = (guard?: { level: string; reasons: string[] } | null): string[] =>
  guard ? [`Input guard: ${guard.level}${guard.reasons.length ? '' : ' (no reason given)'}`, ...guard.reasons.map((r) => `  - ${r}`)] : [];

/** The confirmation dialog of a pending command: what runs, with which input, and the gate's suspicion about that input. */
export function executeMessage(pa: { name: string; note?: string; guard?: { level: string; reasons: string[] } }, input: Record<string, unknown>): string {
  const g = guardLines(pa.guard);
  return [`Execute ${pa.name}?`, JSON.stringify(input).slice(0, 600), ...(g.length ? ['', ...g, 'The gate allowed this input but marked it as unusual: check it before confirming.'] : []), ...(pa.note ? ['', pa.note] : [])].join('\n');
}

/** Ask, then act only on an explicit yes. `ask` is injectable so the rule can be tested without a browser. */
export function confirmThen(message: string, act: () => void, ask: (m: string) => boolean = (m) => window.confirm(m)): boolean {
  if (!ask(message)) return false;
  act();
  return true;
}
