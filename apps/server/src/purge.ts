/**
 * Stale and orphan cleanup — shared by DELETE /api/kb/stale and the agent's Kb.purgeStale / Kb.orphans.
 *  · Stale: ingest marked the node because its source unit vanished.
 *  · Orphan: (1) the node's source is no longer defined (retired or renamed), or (2) the source exists but the node id's ns
 *    prefix differs from the source's current ns (ids left after an ns rename). The source's run never marks these stale.
 *  · VERIFIED nodes are never deleted here. Re-extraction brings back a DICTIONARY/DRAFT node, never a person's verification
 *    (verified_by/at), so a mistyped source id or ns would otherwise erase review work silently. They are counted as kept;
 *    removing one is a deliberate act on that node, not part of a bulk cleanup.
 */
import type { KbNodeRecord } from '@cosmo-loop/action-gate/ingest';
import { loadSourceDefs } from './registry.js';
import { storeOf } from './domains.js';
import { invalidateKbCache } from './kbquery.js';

export function orphanTest(): (n: KbNodeRecord) => boolean {
  const defs = new Map(loadSourceDefs().map((d) => [d.id, d]));
  return (n) => { const def = defs.get(n.provenance.sourceId); return !def || !n.id.startsWith(`${def.ns}/`); };
}

export interface PurgeCounts { stale: number; orphans: number; keptVerified: number }

/** Delete stale nodes (and orphans when asked) in the given partitions; VERIFIED nodes are kept and counted */
export async function purgeStale(domains: string[], orphans: boolean): Promise<Record<string, PurgeCounts>> {
  const isOrphan = orphanTest();
  const byDomain: Record<string, PurgeCounts> = {};
  for (const d of domains) {
    const store = storeOf(d);
    const all = await store.all();
    const st = all.filter((n) => n.stale);
    const or = orphans ? all.filter((n) => !n.stale && isOrphan(n)) : [];
    const counts: PurgeCounts = { stale: 0, orphans: 0, keptVerified: 0 };
    for (const [list, key] of [[st, 'stale'], [or, 'orphans']] as const) {
      for (const n of list) {
        if (n.grade === 'VERIFIED') { counts.keptVerified++; continue; }
        if (await store.delete(n.id)) counts[key]++;
      }
    }
    byDomain[d] = counts;
  }
  invalidateKbCache();
  return byDomain;
}

/** Orphan preview: count per source, and how many of them are VERIFIED (kept by purgeStale) */
export function orphanSummary(nodes: KbNodeRecord[]) {
  const isOrphan = orphanTest();
  const or = nodes.filter((n) => isOrphan(n));
  const bySource = or.reduce<Record<string, number>>((m, n) => { m[n.provenance.sourceId] = (m[n.provenance.sourceId] || 0) + 1; return m; }, {});
  return { total: or.length, verified: or.filter((n) => n.grade === 'VERIFIED').length, bySource };
}
