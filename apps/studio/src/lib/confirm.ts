/**
 * What a decision of a person is bound to, and how the input guard's verdict reads.
 * A decision is asked in the page, never in a native dialog: Nodes and Pipeline open a step that states what will happen
 * (components/DecisionCard.tsx, components/pipeline/AskStep.tsx), and a command the agent proposed is confirmed on its card.
 * The requests themselves are built in lib/review.ts (promoteRequest, withdrawRequest).
 */

/** The node a decision was opened on, as it was shown: the request carries its fingerprint, so the server refuses it if the node changed since. */
export interface PromoteTarget { id: string; title?: string; grade?: string; tier?: string; type?: string; path?: string; fingerprint?: string; provenance?: { sourceId?: string; unitKey?: string; method?: string } }

/** The guard's suspicion about a pending action's input, as one line per reason (empty when the gate raised none). The
 *  confirmation card shows it above its button (components/GuardNotice.tsx); a command is confirmed on that card and
 *  nowhere else, so there is no dialog text for it here. */
export const guardLines = (guard?: { level: string; reasons: string[] } | null): string[] =>
  guard ? [`Input guard: ${guard.level}${guard.reasons.length ? '' : ' (no reason given)'}`, ...guard.reasons.map((r) => `  - ${r}`)] : [];
