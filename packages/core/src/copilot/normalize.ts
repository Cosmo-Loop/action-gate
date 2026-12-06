// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
// One place that turns whatever a model adapter returned into the shape the gate works on. The model is untrusted: its output may be
// any JSON (or not an object at all). Nothing here judges content — it only guarantees the shape, so that no later step throws on it.

/** A claim after shape-normalisation. */
export interface NormalizedClaim {
  /** The sentence, exactly as the model wrote it (never blank). */
  text: string;
  /** What it cites; always an array of non-blank strings, possibly empty. */
  cites: string[];
}
/** A proposed action after shape-normalisation. */
export interface NormalizedAction {
  /** The handler name as the model wrote it (never blank). Whether it exists is the gate's question. */
  name: string;
  /** The proposed input; always a plain object, possibly empty. */
  input: Record<string, unknown>;
}
/** What `normalizeProposal` returns: a proposal whose shape can be relied on. Its content is still untrusted. */
export interface NormalizedProposal {
  /** The claims, in the order the model wrote them. */
  answerClaims: NormalizedClaim[];
  /** The proposed action, or null. */
  proposedAction: NormalizedAction | null;
  /** how many entries of the raw output were dropped or reshaped (a malformed claim, a non-object input …) — 0 for a well-formed proposal */
  malformed: number;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Shape-normalise a raw model proposal: whatever a model function returned — any JSON value, or not an object at all — becomes
 *  a proposal later steps can read without guarding. It judges nothing; `runCopilot` and `runAgent` apply it to every model
 *  output before the gate reads it, and a host that inspects model output itself should use the same function. Never throws.
 *  - answerClaims: an array of `{ text, cites }`; entries without a non-empty string `text` are dropped; `cites` becomes a string array
 *    (a single string is wrapped, non-string entries are dropped).
 *  - proposedAction: `null` unless it is an object with a non-empty string `name`; `input` is the given plain object, otherwise `{}`. */
export function normalizeProposal(raw: unknown): NormalizedProposal {
  let malformed = 0;
  const r = isPlainObject(raw) ? raw : (malformed++, {} as Record<string, unknown>);
  const claims: NormalizedClaim[] = [];
  const rawClaims = r.answerClaims;
  if (Array.isArray(rawClaims)) {
    for (const c of rawClaims) {
      if (!isPlainObject(c) || typeof c.text !== 'string' || c.text.trim() === '') { malformed++; continue; }
      let cites: string[] = [];
      if (Array.isArray(c.cites)) { cites = c.cites.filter((x): x is string => typeof x === 'string' && x.trim() !== ''); if (cites.length !== c.cites.length) malformed++; }
      else if (typeof c.cites === 'string' && c.cites.trim() !== '') cites = [c.cites];
      else if (c.cites !== undefined && c.cites !== null) malformed++;
      claims.push({ text: c.text, cites });
    }
  } else if (rawClaims !== undefined && rawClaims !== null) malformed++;
  let proposedAction: NormalizedAction | null = null;
  const pa = r.proposedAction;
  if (isPlainObject(pa) && typeof pa.name === 'string' && pa.name.trim() !== '') {
    const input = isPlainObject(pa.input) ? pa.input : (pa.input === undefined || pa.input === null ? {} : (malformed++, {}));
    proposedAction = { name: pa.name, input };
  } else if (pa !== undefined && pa !== null) malformed++;
  return { answerClaims: claims, proposedAction, malformed };
}
