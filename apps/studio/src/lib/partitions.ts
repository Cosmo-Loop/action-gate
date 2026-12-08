/**
 * Partition hues. Partitions are whatever a deployment declares, so a hue cannot belong to a name: a partition takes the
 * hue of its place in the server's order (GET /api/kb/partitions, the order of the rail). The same partition keeps its hue
 * on every screen and across reloads for as long as the server's order stands.
 *  · Six hues exist (--p-1 … --p-6 in styles/tokens.css, measured in both themes). A seventh partition starts again at the
 *    first hue: a hue is never the only thing that tells two partitions apart, the name is always beside it.
 *  · A partition the server did not list (a node of a partition that was removed) has no hue and is drawn neutral.
 */
import { useMemo } from 'react';
import { useDomains } from './domains';

export const PARTITION_HUES = 6;
/** 1-based hue slot of the partition at this 0-based place in the server's order; 0 for "not listed". */
export const partitionSlot = (index: number): number => (Number.isInteger(index) && index >= 0 ? (index % PARTITION_HUES) + 1 : 0);
/** The token name of that slot (`--p-3`), or the neutral text token when the partition is not listed. */
export const partitionToken = (index: number): string => { const s = partitionSlot(index); return s ? `--p-${s}` : '--text-3'; };
/** A CSS colour for inline styles: `var(--p-3)`. */
export const partitionHue = (index: number): string => `var(${partitionToken(index)})`;
/** The hue of a partition id given the server's ordered list. */
export const hueOf = (all: readonly string[], id: string): string => partitionHue(all.indexOf(id));
export const tokenOf = (all: readonly string[], id: string): string => partitionToken(all.indexOf(id));

/** Hue lookup for the partitions the server lists now: `hue(id)` is a CSS colour, `token(id)` the token name (for a canvas). */
export function usePartitionHues(): { hue: (id: string) => string; token: (id: string) => string; all: string[] } {
  const { all } = useDomains();
  const key = all.join('\n');
  return useMemo(() => ({ hue: (id: string) => hueOf(all, id), token: (id: string) => tokenOf(all, id), all }), [key]); // eslint-disable-line react-hooks/exhaustive-deps
}
