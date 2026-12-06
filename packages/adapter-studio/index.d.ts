// Type declarations for @cosmo-loop/action-gate-adapter-studio (plain ESM in src/).
import type { HandlerDef, HandlerCatalog, Principal } from '@cosmo-loop/action-gate';
export const PERM: Readonly<{ READ: 'kb:read'; RUN: 'kb:run'; PURGE: 'kb:purge' }>;
export const EXEMPT: string;

type Out = unknown | Promise<unknown>;
/**
 * The functions a host injects; each catalogue action calls exactly one. The names and arguments follow the Studio server
 * (apps/server/src/agent.ts) and change with it: this is the seam of one application, not a stable API for other hosts.
 * Return values are passed to the model as observations; the adapter does not inspect them.
 */
export interface StudioPorts {
  stats(domains?: string[]): Out;
  query(q: string, k: number, domains?: string[], filter?: { grade?: string }): Out;
  node(id: string): Out;
  /** Orphan nodes (source gone or ns changed); a host should report how many are VERIFIED */
  orphans(domains?: string[]): Out;
  sources(): Out;
  runs(): Out;
  batch(): Out;
  run(sourceId: string, force: boolean): Out;
  runAll(domain: string | undefined, force: boolean): Out;
  cancelBatch(): Out;
  drafts(domains?: string[]): Out;
  draftProc(proc: string): Out;
  /** Delete stale (and orphan) nodes. A host must keep VERIFIED nodes: re-extraction never restores a person's verification */
  purgeStale(domains: string[] | undefined, orphans: boolean): Out;
  sourceList(sourceId: string, pattern: string | undefined, limit: number): Out;
  sourceFind(sourceId: string, name: string, limit: number): Out;
  /** Runs without a click with a model-written pattern: a host must bound its cost (pattern length, time budget) */
  sourceSearch(sourceId: string, q: string, opts: { regex: boolean; limit: number; pattern?: string }): Out;
  sourceRead(sourceId: string, key: string, offset: number, limit: number): Out;
  dbTemplates(): Out;
  dbSelect(template: string, params: Record<string, unknown>, db?: string): Out;
}

/** Every action is declared whatever ports are given; an action whose port is missing fails when it runs (runHandler reports the error) */
export function buildCatalog(ports: Partial<StudioPorts>): HandlerDef[];
export function toStudioPrincipal(operator: { id?: string | number; perms?: string[] } | null | undefined, ip?: string): Principal;
export function catalogView(defs: HandlerDef[]): HandlerCatalog;
