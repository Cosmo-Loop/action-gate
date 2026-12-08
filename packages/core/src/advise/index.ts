// @cosmo-loop/action-gate/advise — the non-blocking advice layer. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Entry `@cosmo-loop/action-gate/advise`: turns input-guard verdicts into questions for a person, collects the answers as
 *  labels, and measures them. Nothing here can block an action; the guard itself is in the package root.
 ******************************************************************************/
export { advise, newAdviceSession, adviceKey, recordOutcome, acceptanceRate, evaluatePromotion, applyLabelsToEvents } from '../guard/advise';
export type { AdviceItem, AdvicePolicy, AdviceSession, AdviceOutcome, AdviceLabel, AcceptanceRate, PromotionEvaluation } from '../guard/advise';
