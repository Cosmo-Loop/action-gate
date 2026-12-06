// @cosmo-loop/action-gate-authoring — deterministic, domain-agnostic handler authoring generator.
//  natural language → (model) → hreq spec → [validateHreq input gate] → [genHandler: re-check + generation] → [verifyHandler regression check] → adoption.
//  The LLM proposes, the gates decide. The catalog (wl/perms), schema name and emit path are injected by the domain.
export { genHandler } from './genHandler.mjs';
export { validateHreq } from './validateHreq.mjs';
export { verifyHandler } from './verifyHandler.mjs';
export { compileGraph, NODE_TYPES } from './compileGraph.mjs'; // visual node graph → hreq (wiring = declaration)
export { NAME_RE, OPS, INPUT_TYPES } from './grammar.mjs';
