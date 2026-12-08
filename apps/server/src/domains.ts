/**
 * Knowledge partitions (domains) — store root = <kbRoot>/<domain>. Physical separation is the rule:
 *  · Consumers (citation gate KB path, MCP) can subscribe to their own domain root only (one directory = one domain).
 *  · Node ids are ns-prefixed, so they are globally unique across domains — get searches all domains in order.
 *  · Cross-domain links are allowed (the gate verifies existence via externalIds) — the UI shows the union of active domains.
 */
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { KbNodeRecord } from '@cosmo-loop/action-gate/ingest';
import { MarkdownKbStore } from '@cosmo-loop/action-gate/ingest';
import { config } from './config.js';
import { loadSourceDefs, type SourceDef } from './registry.js';

const stores = new Map<string, MarkdownKbStore>();

/** Partition of a source that names none — a neutral name; set `domain` on every source to choose your own */
export const DEFAULT_DOMAIN = 'default';
export const domainOf = (def: SourceDef): string => def.domain || DEFAULT_DOMAIN;

/** Known domains = domains of source definitions ∪ existing directories under kbRoot (a partition outlives its deleted source) */
export function listDomains(): string[] {
  const s = new Set(loadSourceDefs().map(domainOf));
  if (existsSync(config.kbRoot)) {
    for (const e of readdirSync(config.kbRoot)) {
      const p = join(config.kbRoot, e);
      if (!e.startsWith('.') && statSync(p).isDirectory()) s.add(e);
    }
  }
  return [...s].sort();
}

export function storeOf(domain: string): MarkdownKbStore {
  let st = stores.get(domain);
  if (!st) { st = new MarkdownKbStore(join(config.kbRoot, domain)); stores.set(domain, st); }
  return st;
}

/** Query parameter (comma list) → array of valid domains. Omitted = all; specified but nothing matches = empty set
 *  (no fallback to all — toggling everything off must not flip into "show everything"). */
export function parseDomains(q?: string): string[] {
  const all = listDomains();
  if (q === undefined || q === '') return all;
  const want = q.split(',').map((d) => d.trim()).filter(Boolean);
  return all.filter((d) => want.includes(d));
}

export type DomainNode = KbNodeRecord & { domain: string };

/** All nodes of the selected domains (with domain tag). */
const nodesCache = new Map<string, DomainNode[]>(); // domain → all nodes. Write paths (end of ingest run, verify, review, stale purge) clear it via invalidateNodesCache
/** Clear the node list cache — MarkdownKbStore.all() re-reads every file (thousands in a large partition), so it is not called per request.
 *  Files changed outside this process (scripts) are picked up after a server restart or the next write path. */
export function invalidateNodesCache() { nodesCache.clear(); }
export async function nodesOf(domains: string[]): Promise<DomainNode[]> {
  const out: DomainNode[] = [];
  for (const d of domains) {
    let list = nodesCache.get(d);
    if (!list) { list = (await storeOf(d).all()).map((n) => ({ ...n, domain: d })); nodesCache.set(d, list); }
    out.push(...list);
  }
  return out;
}

/** Search all domains by id — the node and its domain. */
export async function findNode(id: string): Promise<{ node: KbNodeRecord; domain: string } | null> {
  for (const d of listDomains()) {
    const n = await storeOf(d).get(id);
    if (n) return { node: n, domain: d };
  }
  return null;
}

/** For gate link resolution — all ids in partitions other than the given domain. */
export async function externalIdsFor(domain: string): Promise<Set<string>> {
  const out = new Set<string>();
  for (const d of listDomains()) {
    if (d === domain) continue;
    for (const id of await storeOf(d).listIds()) out.add(id);
  }
  return out;
}
