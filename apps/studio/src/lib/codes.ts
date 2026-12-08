/**
 * What each reason code of the gate means, in one line, for the title of a verdict. The codes are the core's
 * (docs/API.md, "Codes"; docs/HOST_CONTRACT.md); a code that is not listed here is shown as it is, without a gloss.
 */
/** A refused proposal (the core's ProposalRejectCode). The gate checks in this order; the first failure is the code. */
export const ACTION_CODES: Record<string, string> = {
  UNKNOWN_HANDLER: 'the action is not in the catalogue',
  HANDLER_INVALID: 'its catalogue entry breaks the declaration rules',
  INPUT_INVALID: 'the input does not match the declared input',
  SCOPE_PDP_OFF: 'the action is scoped and the host supplied no decision function',
  SCOPE_INPUT_MISSING: 'the scope value is missing',
  DENIED: 'the principal lacks the permission or the scope',
  GUARD: "the host's input guard blocked a value",
};
/** A dropped claim (knowledge-gate codes, observation codes). */
export const CLAIM_CODES: Record<string, string> = {
  UNGROUNDED: 'the claim cites nothing',
  MALFORMED: 'not a claim, or no text',
  FABRICATED: 'a cited knowledge node does not exist or is stale',
  UNVERIFIED: 'a cited knowledge node is not verified',
  TIER_DENIED: 'a cited knowledge node is in a tier this audience may not see',
  MISMATCH: 'the claim shares too few words with the node it cites',
  KNOWLEDGE_OFF: 'knowledge is off, so a node citation cannot be judged',
  OBS_NOT_FOUND: 'the cited step does not exist',
  OBS_FAILED: 'it reports a failed step as done',
  OBS_REFUSED: 'it rests on a refused proposal and does not say so',
  OBS_MISMATCH: 'what it states is not in the result it cites',
  UNJUDGED: 'no gate returned a verdict for it',
};
/** A failed execution (the core's ExecCode, and the loop's ABANDONED). */
export const EXEC_CODES: Record<string, string> = {
  DENIED: 'the executor refused: permission or scope',
  INVALID: 'the executor refused: the input does not match the declared input',
  GUARD: "the executor refused: the host's input guard blocked a value",
  HANDLER_INVALID: 'the executor refused: the catalogue entry breaks the declaration rules',
  ABORTED: 'the turn was stopped before the action started',
  ABANDONED: 'the loop stopped waiting; the outcome is unknown',
  ERROR: 'the action threw',
  NOT_FOUND: 'the action is not in the catalogue',
};
