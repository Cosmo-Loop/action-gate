/** Refusals that mean "this candidate is no longer the one listed" (it moved on, it is gone, it is verified already): skipped, not fatal. */
const SKIP_RE = /^(already-verified|stale-node-cannot-verify|content-changed|node-not-found):/;

export interface PromoteEachResult {
  promoted: number;
  skipped: { id: string; reason: string }[];
  /** Set when an unexpected failure stopped the loop; the candidates before it stay promoted and are counted in `promoted`. */
  error?: string;
}

/**
 * Promote candidates one by one. A candidate refused with a skip reason is reported and does not stop the others; any other
 * failure stops the loop and is returned together with what was already promoted, so a partial promotion is never silent.
 * Never rejects.
 */
export async function promoteEach(ids: string[], promote: (id: string) => Promise<unknown>): Promise<PromoteEachResult> {
  let promoted = 0;
  const skipped: { id: string; reason: string }[] = [];
  for (const id of ids) {
    try { await promote(id); promoted++; }
    catch (e) {
      const reason = String((e as Error)?.message ?? e);
      if (!SKIP_RE.test(reason)) return { promoted, skipped, error: reason };
      skipped.push({ id, reason });
    }
  }
  return { promoted, skipped };
}
