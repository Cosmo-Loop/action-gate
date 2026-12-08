// @cosmo-loop/action-gate/cite — citation check for generated source. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Entry `@cosmo-loop/action-gate/cite`: checks that generated source text uses only patterns grounded in verified knowledge
 *  nodes. The rules are the host's; the package ships none.
 ******************************************************************************/
export { citeSource, citeShell, citeHandler, citeHandoff } from '../knowledge/cite';
export type { CiteRule, CiteResult, CiteHandoffResult } from '../knowledge/cite';
