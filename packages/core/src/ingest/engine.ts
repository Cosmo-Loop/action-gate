// @cosmo-loop/action-gate core (ingest) — ingest execution engine. Deterministic, zero dependencies (node built-ins only). Never import adapters or host code (checked by scripts/build-check.mjs).
import { createHash } from 'crypto';
import type {
  Extractor, IngestEvent, IngestRun, Journal, KbNodeRecord, KbStore, NodeDraft, Provenance, SourceConnector, SourceUnit, UnitRecord,
} from './types';
import { originOf, promotionGate, sameOrigin } from './gate';

/** sha256 of a unit's content, in hex — the fingerprint the engine computes for a unit that brings none. */
export function fingerprintOf(content: string): string {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/** Options of `runIngest` / `collectIngest`. */
export interface IngestOptions {
  /** The source to read. */
  connector: SourceConnector;
  /** The extractors; every one that accepts a unit runs on it. */
  extractors: Extractor[];
  /** Where promoted nodes are written. */
  store: KbStore;
  /** The record of runs and units. */
  journal: Journal;
  /** The tiers a draft may carry. @default null — unrestricted */
  allowedTiers?: string[] | null;
  /** Reprocess even when the fingerprint is unchanged (after an extractor change). @default false */
  force?: boolean;
  /** Partial run (only some units captured) — skips the STALE pass, so units that were not looked at are not misjudged as stale. @default false */
  partial?: boolean;
  /** Widens link resolution — ids that exist outside this store (e.g. in another domain partition).
   *  Used only for the gate's dangling-link check (not for promotion or existence). The cross-partition link seam. */
  externalIds?: Set<string>;
  /** Clock returning an ISO timestamp, for tests. @default () => new Date().toISOString() */
  now?: () => string;
}

interface Pending { draft: NodeDraft; prov: Provenance; unitKey: string }

/**
 * runIngest — capture → extract → gate → promote as one run. Streams events (UI/SSE) and returns the run summary at the end.
 *  · Two phases: first capture and extract every unit to collect drafts (and the batch id set), then gate → promote.
 *    → Links between nodes of the same run are not misjudged as dangling.
 *  · A failing unit does not kill the run (failed count + event): an extractor that throws, or a gate / store that throws while one
 *    draft is promoted, fails that unit only and the journal keeps it failed so the next run retries it.
 *  · A connector that fails mid-capture fails the run, but the units captured before the failure are still promoted and journalled
 *    (their extraction is not thrown away); the STALE pass is skipped, as on a partial run.
 *  · Ownership: a node id belongs to the origin (source + unit) that produced it. A draft whose id is owned by another unit, or
 *    produced twice in one run, is rejected with `id-collision:<owner>` instead of overwriting.
 *  · STALE: a unit that the journal knows but this capture did not yield marks the nodes it still owns stale; a unit that was
 *    re-extracted but no longer produces a node it used to own marks that node stale too.
 *  · Cancellation: when the consumer stops iterating (return()), the run is finished in the journal as `cancelled`.
 *  · The generator throws only when the journal cannot open or close the run (`startRun`, the final `finishRun`). Any other
 *    failure — the connector, the store, a journal read or write in between — ends the run with status `failed` and its `error`,
 *    returned like any other summary.
 */
export async function* runIngest(opts: IngestOptions): AsyncGenerator<IngestEvent, IngestRun> {
  const now = opts.now || (() => new Date().toISOString());
  const { connector, store, journal } = opts;
  const run = await journal.startRun(connector.id);
  let finished = false;
  let thrown = false;
  try {
    yield { type: 'run-start', run };
    yield* ingestBody(opts, run, now);
    run.finishedAt = now();
    await journal.finishRun(run);
    finished = true;
    yield { type: 'run-end', run };
    return run;
  } catch (e) {
    thrown = true;
    throw e;
  } finally {
    if (!finished) {
      // Either the consumer stopped iterating (generator return()) or the journal itself failed. Never leave the run 'running'.
      if (thrown) { run.status = 'failed'; run.error = run.error || 'run aborted'; }
      else if (run.status === 'running') { run.status = 'cancelled'; run.error = run.error || 'cancelled by the consumer'; }
      run.finishedAt = run.finishedAt || now();
      try { await journal.finishRun(run); } catch { /* the journal is unavailable; nothing more can be recorded */ }
    }
  }
}

async function* ingestBody(opts: IngestOptions, run: IngestRun, now: () => string): AsyncGenerator<IngestEvent, void> {
  const { connector, store, journal } = opts;
  const origin = (unitKey: string) => ({ sourceId: connector.id, unitKey });

  const pendings: Pending[] = [];
  const unitNodeIds = new Map<string, string[]>();
  const unitFp = new Map<string, string>();
  const unitPrev = new Map<string, UnitRecord | null>();
  const unitDraftIds = new Map<string, Set<string>>();
  const failedUnits = new Set<string>(); // units whose extraction failed (journal keeps them as failed)
  const seenUnits = new Set<string>();
  let captureError: string | undefined;

  try {
    for await (const unit of connector.capture()) {
      run.counts.captured++;
      seenUnits.add(unit.key);
      const fp = unit.fingerprint || fingerprintOf(unit.content);
      unitFp.set(unit.key, fp);

      const prev = await journal.lastUnit(connector.id, unit.key);
      unitPrev.set(unit.key, prev);
      // If any node the journal lists is missing from the store (deleted by stale cleanup) or now belongs to another unit, re-extract
      // even with an equal fingerprint — the journal is not the store's authority.
      const prevNodes = prev ? await Promise.all(prev.nodeIds.map((id) => store.get(id))) : [];
      const allOwned = prevNodes.every((n) => !!n && sameOrigin(n.provenance, origin(unit.key)));
      if (!opts.force && prev && prev.fingerprint === fp && prev.status === 'processed' && allOwned) {
        unitNodeIds.set(unit.key, prev.nodeIds);
        // A unit whose source vanished and came back (same fingerprint): revive its nodes — content untouched (VERIFIED preserved), only the stale flag is cleared.
        // Only nodes ingest retired come back: a store does not return a node a person flagged stale by hand (the markdown store reads
        // such a file as not its own), so a missing node sends the unit to re-extraction above, where its write is refused.
        // A store that fails one revival fails this unit only: it is journalled failed, so the next run re-extracts it.
        let reviveError: string | undefined;
        for (const cur of prevNodes) {
          if (!cur || !cur.stale) continue;
          try {
            await store.upsert({ ...cur, stale: false, updatedAt: now() });
          } catch (e: any) {
            reviveError = `store-error:${String(e?.message ?? e)}`;
            run.counts.rejected++;
            yield { type: 'reject', id: cur.id, unitKey: unit.key, reasons: [reviveError] };
            continue;
          }
          run.counts.promoted++;
          yield { type: 'node', id: cur.id, grade: cur.grade, tier: cur.tier, nodeType: cur.type, title: cur.title, unitKey: unit.key, created: false };
        }
        if (reviveError) {
          failedUnits.add(unit.key);
          await journal.recordUnit(connector.id, { unitKey: unit.key, fingerprint: fp, nodeIds: prev.nodeIds, status: 'failed', runId: run.runId });
          yield { type: 'unit', unitKey: unit.key, status: 'failed', drafts: 0, error: reviveError };
          continue;
        }
        run.counts.unchanged++;
        yield { type: 'unit', unitKey: unit.key, status: 'unchanged', drafts: 0 };
        continue;
      }

      const drafts: Pending[] = [];
      let error: string | undefined;
      for (const ex of opts.extractors) {
        try {
          if (!ex.accepts(unit, connector)) continue;
          const out = await ex.extract(unit, connector);
          const prov: Provenance = {
            sourceId: connector.id, unitKey: unit.key, fingerprint: fp, capturedAt: now(), method: ex.method,
          };
          for (const d of out) drafts.push({ draft: d, prov: { ...prov, evidence: (d?.meta?.evidence as string) || prov.evidence }, unitKey: unit.key });
        } catch (e: any) {
          error = `${ex.id}: ${String(e?.message ?? e)}`;
          break;
        }
      }
      if (error) {
        run.counts.failed++;
        failedUnits.add(unit.key); // so the unit-journal pass below does not overwrite it as processed
        await journal.recordUnit(connector.id, { unitKey: unit.key, fingerprint: fp, nodeIds: prev?.nodeIds || [], status: 'failed', runId: run.runId });
        yield { type: 'unit', unitKey: unit.key, status: 'failed', drafts: 0, error };
        continue;
      }
      unitDraftIds.set(unit.key, new Set(drafts.map((p) => (p.draft && typeof p.draft.id === 'string' ? p.draft.id : ''))));
      run.counts.extracted += drafts.length;
      pendings.push(...drafts);
      yield { type: 'unit', unitKey: unit.key, status: 'processed', drafts: drafts.length };
    }
  } catch (e: any) {
    // The connector (or the journal lookup) failed mid-capture: keep what was extracted so far — it is promoted and journalled below.
    captureError = String(e?.message ?? e);
  }

  try {
    // ── Gate → promote
    const storeIds = new Set(await store.listIds());
    // Id set for link resolution = this store ∪ injected external ids (other partitions). Promotion / created verdicts use storeIds only.
    const linkIds = opts.externalIds?.size ? new Set([...storeIds, ...opts.externalIds]) : storeIds;
    const batchIds = new Set(pendings.map((p) => p.draft?.id).filter((id): id is string => typeof id === 'string'));
    const allowedTiers = opts.allowedTiers ? new Set(opts.allowedTiers) : null;
    const promotedByUnit = new Map<string, string[]>();
    const rejectedUnits = new Set<string>();
    const ownerInRun = new Map<string, string>(); // id → unit that already claimed it in this run
    /** Mark one node stale; a store that fails fails the owning unit only (rejection event, never the run). */
    const tryStale = async (id: string, unitKey: string): Promise<IngestEvent | null> => {
      try {
        const cur = await store.get(id);
        if (!cur || cur.stale || !sameOrigin(cur.provenance, origin(unitKey))) return null;
        await store.markStale(id, now());
      } catch (e: any) {
        run.counts.rejected++;
        rejectedUnits.add(unitKey);
        return { type: 'reject', id, unitKey, reasons: [`store-error:${String(e?.message ?? e)}`] };
      }
      run.counts.stale++;
      return { type: 'stale', id, unitKey };
    };
    const claim = (unitKey: string, id: string) => {
      const list = promotedByUnit.get(unitKey) || [];
      list.push(id);
      promotedByUnit.set(unitKey, list);
    };

    for (const p of pendings) {
      const id = p.draft && typeof p.draft.id === 'string' ? p.draft.id : String(p.draft?.id);
      let verdict: { ok: boolean; reasons: string[] };
      try {
        const owner = ownerInRun.get(id);
        if (owner !== undefined) verdict = { ok: false, reasons: [`id-collision:${originOf(origin(owner))}`] };
        else verdict = await promotionGate(p.draft, p.prov, { existing: (i) => store.get(i), batchIds, storeIds: linkIds, allowedTiers });
      } catch (e: any) {
        verdict = { ok: false, reasons: [`store-error:${String(e?.message ?? e)}`] };
      }
      if (verdict.ok || (verdict.reasons.length === 1 && verdict.reasons[0] === 'verified-protected')) ownerInRun.set(id, p.unitKey);
      if (!verdict.ok) {
        // VERIFIED protection (re-extraction of the same source with the same content, e.g. force): not a rejection but "keep the existing node".
        // The unit is sealed as processed so the next run does not extract and reject it again (a force run used to be followed by the same rejections every run).
        if (verdict.reasons.length === 1 && verdict.reasons[0] === 'verified-protected') {
          run.counts.protected++;
          claim(p.unitKey, id);
          yield { type: 'protected', id, unitKey: p.unitKey };
          continue;
        }
        run.counts.rejected++;
        rejectedUnits.add(p.unitKey);
        yield { type: 'reject', id, unitKey: p.unitKey, reasons: verdict.reasons };
        continue;
      }
      let rec: KbNodeRecord;
      let created: boolean;
      try {
        created = !storeIds.has(id);
        const prev = created ? null : await store.get(id);
        // A VERIFIED node whose source changed is being updated: clear the verification and keep its history in meta.reverify (marks a re-verification candidate).
        // The mark stays until a person decides: a node that carries it and is written again before anyone did (its source
        // changed once more, a forced run, a journal that was lost) keeps it, with the verification it came from.
        const carried = prev && prev.grade !== 'VERIFIED' ? (prev.meta as Record<string, unknown> | undefined)?.reverify : undefined;
        const reverify = prev && prev.grade === 'VERIFIED'
          ? { reverify: { previousVerifiedBy: prev.verifiedBy, previousVerifiedAt: prev.verifiedAt, previousFingerprint: prev.provenance.fingerprint } }
          : carried ? { reverify: carried } : {};
        rec = { ...p.draft, meta: { ...(p.draft.meta || {}), ...reverify }, provenance: p.prov, stale: false, updatedAt: now(), verifiedBy: undefined, verifiedAt: undefined };
        await store.upsert(rec);
      } catch (e: any) {
        // A store that refuses or fails one write fails that unit only (journalled as failed → retried next run).
        run.counts.rejected++;
        rejectedUnits.add(p.unitKey);
        yield { type: 'reject', id, unitKey: p.unitKey, reasons: [`store-error:${String(e?.message ?? e)}`] };
        continue;
      }
      storeIds.add(rec.id);
      run.counts.promoted++;
      claim(p.unitKey, rec.id);
      yield { type: 'node', id: rec.id, grade: rec.grade, tier: rec.tier, nodeType: rec.type, title: rec.title, unitKey: p.unitKey, created };
    }

    // ── Unit journal (every unit extracted in this run, even when the capture failed later; a unit with any rejection is not sealed
    //   as processed, so the next run retries it).
    //   Units whose extraction failed were already recorded as failed above — recording them here again would overwrite them as
    //   processed with nodeIds=[], and the next incremental run would skip them as "unchanged", never retrying
    //   (observed once when an LLM extractor ran out of credit mid-run and left hundreds of units in that state).
    for (const [unitKey, fp] of unitFp) {
      if (unitNodeIds.has(unitKey)) continue; // unchanged
      if (failedUnits.has(unitKey)) continue; // failures keep their failed record → retried next run
      const drafted = unitDraftIds.get(unitKey) || new Set<string>();
      const prevIds = unitPrev.get(unitKey)?.nodeIds || [];
      // Nodes this unit owned before and still drafted (even if rejected this time) stay in its record, so ownership is not lost.
      const nodeIds = [...new Set([...(promotedByUnit.get(unitKey) || []), ...prevIds.filter((id) => drafted.has(id))])];
      // A node the unit used to produce and no longer does is gone from its source: mark it stale when the unit still owns it.
      for (const id of prevIds) {
        if (drafted.has(id)) continue;
        const ev = await tryStale(id, unitKey);
        if (ev) yield ev;
      }
      const status = rejectedUnits.has(unitKey) ? 'failed' : 'processed';
      const rec: UnitRecord = { unitKey, fingerprint: fp, nodeIds, status, runId: run.runId };
      await journal.recordUnit(connector.id, rec);
      unitNodeIds.set(unitKey, nodeIds);
    }

    // ── STALE: units that existed before but were not captured this time (skipped on a partial run and after a capture failure).
    //   Only nodes the unit still owns are marked: a node another unit took over is not this unit's to retire.
    for (const prev of opts.partial || captureError !== undefined ? [] : await journal.unitsOf(connector.id)) {
      if (seenUnits.has(prev.unitKey)) continue;
      // A failure is retried by the next full run (the unit is still known and still not captured).
      for (const id of prev.nodeIds) {
        const ev = await tryStale(id, prev.unitKey);
        if (ev) yield ev;
      }
    }

    if (captureError !== undefined) { run.status = 'failed'; run.error = captureError; }
    else run.status = 'done';
  } catch (e: any) {
    run.status = 'failed';
    run.error = captureError !== undefined ? `${captureError}; ${String(e?.message ?? e)}` : String(e?.message ?? e);
  }
}

/** `runIngest`, run to the end: consumes the events and returns the summary (tests, command-line tools).
 *  @param onEvent called with every event, in order. @default none */
export async function collectIngest(opts: IngestOptions, onEvent?: (e: IngestEvent) => void): Promise<IngestRun> {
  const it = runIngest(opts);
  for (;;) {
    const r = await it.next();
    if (r.done) return r.value;
    onEvent?.(r.value);
  }
}
