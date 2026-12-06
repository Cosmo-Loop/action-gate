// @cosmo-loop/action-gate/ingest — knowledge capture. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Entry `@cosmo-loop/action-gate/ingest`: connector → extractor → deterministic promotion gate → store.
 *  The grade of a node is decided by how it was produced; only a person produces VERIFIED (promoteToVerified).
 *  Every name is listed here on purpose: what this entry exports is a contract, so nothing becomes public by being added to a module.
 ******************************************************************************/
export { GRADE_OF_METHOD } from './types';
export type {
  Grade, Method, Provenance, SourceUnit, SourceConnector, LinkDraft, NodeDraft, Extractor, KbNodeRecord, KbStore,
  UnitStatus, UnitRecord, IngestRun, IngestCounts, Journal, PromotionVerdict, IngestEvent,
} from './types';
export { promotionGate, promoteToVerified, nodeId, slug, nodeFingerprint, NODE_ID_RE, LINK_REL_RE } from './gate';
export type { PromotionContext, PromoteOptions } from './gate';
export { runIngest, collectIngest, fingerprintOf } from './engine';
export type { IngestOptions } from './engine';
export { MemoryKbStore, MemoryJournal } from './memory';
export { MarkdownKbStore, serializeNode, parseNodeFile, parseFrontMatter } from './markdown-store';
export type { FrontMatter } from './markdown-store';
