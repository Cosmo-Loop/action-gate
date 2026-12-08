/**
 * What waits for a person in the partitions in scope, counted once for every screen (the rule is lib/review.ts waitingOf).
 * /api/kb/stats gives the counts; the two lists that take the overlaps out are asked for only when the counts say there is
 * something to take out (a verify-again mark, or stale nodes beside drafts), so a knowledge base where nothing waits costs
 * no request beyond the stats. `visible` stops the polling while the screen that asks is not the one on show.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, type NodeSummary, type Stats } from './api';
import { domainQ } from './domains';
import { REVIEW_GRADES, waitingOf, waitKindOf, type Waiting } from './review';

/** No cut: the lists are counted, and a cut list would count short. (The graph route returns every node in one answer too.) */
const ALL = '100000';
/** The nodes that carry the verify-again mark. One key and one request for every screen that needs them. */
export const markedQuery = (param: string) => ({
  queryKey: ['nodes', 'reverify', param] as const,
  queryFn: (): Promise<NodeSummary[]> => api.nodes({ ...domainQ(param), reverify: 'true', limit: ALL }),
});

export interface WaitingNow extends Waiting {
  /** ids that wait as verify again: a list row does not carry the mark itself */
  again: ReadonlySet<string>;
  /** the verify-again nodes themselves (id, source, grade), for a screen that groups them */
  againRows: readonly NodeSummary[];
  /** the lists the counts need have answered: until then the counts are the server's own, and a screen that sorts the
   *  waiting nodes by source does not yet know them all */
  ready: boolean;
}

export function useWaiting(param: string, stats: Stats | undefined, visible = true): WaitingNow {
  const anyMarked = (stats?.reverify ?? 0) > 0;
  const staleDrafts = (stats?.stale ?? 0) > 0 && (stats?.byGrade?.INFERRED ?? 0) + (stats?.byGrade?.DRAFT ?? 0) > 0;
  const marked = useQuery({ ...markedQuery(param), enabled: anyMarked, refetchInterval: visible ? 15000 : false });
  const stale = useQuery({ queryKey: ['nodes', 'stale', param], queryFn: () => api.nodes({ ...domainQ(param), stale: 'true', limit: ALL }), enabled: staleDrafts, refetchInterval: visible ? 30000 : false });
  return useMemo(() => {
    const rows = anyMarked ? marked.data : [];
    const againRows = (rows ?? []).filter((n) => waitKindOf(n, true) === 'reverify');
    return { ...waitingOf(stats, rows, staleDrafts ? stale.data : []), again: new Set(againRows.map((n) => n.id)), againRows,
      ready: !!stats && (!anyMarked || marked.data !== undefined) && (!staleDrafts || stale.data !== undefined) };
  }, [stats, anyMarked, staleDrafts, marked.data, stale.data]);
}

/** What waits on one source: the ids of both kinds, verify again and pending review. */
export interface SourceWaits { pending: string[]; reverify: string[] }
/**
 * What waits for a person, source by source, for the Pipeline's rows. The drafts and observed nodes nobody has reviewed are
 * asked for only when the counts say there are any; the verify-again nodes are the ones `useWaiting` already holds. The same
 * rule decides (waitKindOf), so the rows add up to what the rail counts, as far as every node's source is a row.
 */
export function useWaitingBySource(param: string, stats: Stats | undefined, waiting: WaitingNow, visible = true): { by: Map<string, SourceWaits>; /** every waiting node is in `by` */ ready: boolean } {
  const drafts = (stats?.byGrade?.INFERRED ?? 0) + (stats?.byGrade?.DRAFT ?? 0) > 0;
  const open = useQuery({
    queryKey: ['nodes', 'pending', param],
    queryFn: async () => (await Promise.all(REVIEW_GRADES.map((grade) => api.nodes({ ...domainQ(param), grade, review: 'open', limit: ALL })))).flat(),
    enabled: drafts, refetchInterval: visible ? 15000 : false,
  });
  return useMemo(() => {
    const by = new Map<string, SourceWaits>();
    const at = (source: string) => { let w = by.get(source); if (!w) by.set(source, w = { pending: [], reverify: [] }); return w; };
    for (const n of waiting.againRows) at(n.source).reverify.push(n.id);
    for (const n of drafts ? open.data ?? [] : []) if (waitKindOf(n, waiting.again.has(n.id)) === 'pending') at(n.source).pending.push(n.id);
    return { by, ready: waiting.ready && (!drafts || open.data !== undefined) };
  }, [drafts, open.data, waiting.again, waiting.againRows, waiting.ready]);
}
