// @cosmo-loop/action-gate core (ingest) — in-memory store and journal (tests, small corpora). The reference implementation of the contracts. Never import adapters or host code (checked by scripts/build-check.mjs).
import type { IngestRun, Journal, KbNodeRecord, KbStore, UnitRecord } from './types';

/** A `KbStore` in memory — for tests and small corpora, and the reference for what the interface means. Nothing is validated
 *  and nothing persists. */
export class MemoryKbStore implements KbStore {
  /** The records, by node id. */
  readonly nodes = new Map<string, KbNodeRecord>();
  async get(id: string) { return this.nodes.get(id) || null; }
  async upsert(rec: KbNodeRecord) { this.nodes.set(rec.id, { ...rec }); }
  async markStale(id: string, at: string) { const n = this.nodes.get(id); if (n) { n.stale = true; n.updatedAt = at; } }
  async listIds() { return [...this.nodes.keys()]; }
  async delete(id: string) { return this.nodes.delete(id); }
}

/** A `Journal` in memory — for tests and one-off runs. A process restart forgets every fingerprint, so the next run
 *  re-extracts everything. */
export class MemoryJournal implements Journal {
  /** Every run, in start order. */
  readonly runs: IngestRun[] = [];
  /** The latest record of each unit: sourceId → unitKey → record. */
  readonly units = new Map<string, Map<string, UnitRecord>>();
  private seq = 0;
  async startRun(sourceId: string): Promise<IngestRun> {
    const run: IngestRun = {
      runId: `run-${++this.seq}`, sourceId, startedAt: new Date().toISOString(), status: 'running',
      counts: { captured: 0, unchanged: 0, extracted: 0, promoted: 0, rejected: 0, protected: 0, stale: 0, failed: 0 },
    };
    this.runs.push(run);
    return run;
  }
  async finishRun(run: IngestRun) { const i = this.runs.findIndex((r) => r.runId === run.runId); if (i >= 0) this.runs[i] = { ...run }; }
  async lastUnit(sourceId: string, unitKey: string) { return this.units.get(sourceId)?.get(unitKey) || null; }
  async recordUnit(sourceId: string, rec: UnitRecord) {
    if (!this.units.has(sourceId)) this.units.set(sourceId, new Map());
    this.units.get(sourceId)!.set(rec.unitKey, { ...rec });
  }
  async unitsOf(sourceId: string) { return [...(this.units.get(sourceId)?.values() || [])]; }
}
