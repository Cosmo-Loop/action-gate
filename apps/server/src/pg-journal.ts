/** PgJournal — ingest run/unit journal in PostgreSQL. Idempotent DDL (CREATE IF NOT EXISTS at boot). */
import pg from 'pg';
import type { IngestRun, Journal, UnitRecord } from '@cosmo-loop/action-gate/ingest';

export class PgJournal implements Journal {
  private constructor(private pool: pg.Pool, private schema: string) {}

  static async connect(url: string, schema: string): Promise<PgJournal> {
    const pool = new pg.Pool({ connectionString: url, max: 4 });
    const j = new PgJournal(pool, schema);
    await j.migrate();
    return j;
  }

  private q<T = any>(sql: string, params: any[] = []) { return this.pool.query(sql, params).then((r) => r.rows as T[]); }

  async migrate() {
    const s = this.schema;
    await this.q(`CREATE SCHEMA IF NOT EXISTS ${s}`);
    await this.q(`CREATE TABLE IF NOT EXISTS ${s}.ingest_run (
      run_id text PRIMARY KEY, source_id text NOT NULL, started_at timestamptz NOT NULL, finished_at timestamptz,
      status text NOT NULL, counts jsonb NOT NULL DEFAULT '{}', error text)`);
    await this.q(`CREATE TABLE IF NOT EXISTS ${s}.ingest_unit (
      source_id text NOT NULL, unit_key text NOT NULL, fingerprint text NOT NULL, node_ids jsonb NOT NULL DEFAULT '[]',
      status text NOT NULL, run_id text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (source_id, unit_key))`);
    await this.q(`CREATE INDEX IF NOT EXISTS ix_ingest_run_source ON ${s}.ingest_run (source_id, started_at DESC)`);
  }

  async ping() { await this.q('SELECT 1'); }

  async startRun(sourceId: string): Promise<IngestRun> {
    const run: IngestRun = {
      runId: `${sourceId}-${Date.now().toString(36)}`, sourceId, startedAt: new Date().toISOString(), status: 'running',
      counts: { captured: 0, unchanged: 0, extracted: 0, promoted: 0, rejected: 0, protected: 0, stale: 0, failed: 0 },
    };
    await this.q(`INSERT INTO ${this.schema}.ingest_run (run_id, source_id, started_at, status, counts) VALUES ($1,$2,$3,$4,$5)`,
      [run.runId, sourceId, run.startedAt, run.status, JSON.stringify(run.counts)]);
    return run;
  }
  async finishRun(run: IngestRun) {
    await this.q(`UPDATE ${this.schema}.ingest_run SET finished_at=$2, status=$3, counts=$4, error=$5 WHERE run_id=$1`,
      [run.runId, run.finishedAt, run.status, JSON.stringify(run.counts), run.error ?? null]);
  }
  async lastUnit(sourceId: string, unitKey: string) {
    const r = await this.q(`SELECT unit_key, fingerprint, node_ids, status, run_id FROM ${this.schema}.ingest_unit WHERE source_id=$1 AND unit_key=$2`, [sourceId, unitKey]);
    return r[0] ? rowToUnit(r[0]) : null;
  }
  async recordUnit(sourceId: string, rec: UnitRecord) {
    await this.q(`INSERT INTO ${this.schema}.ingest_unit (source_id, unit_key, fingerprint, node_ids, status, run_id)
      VALUES ($1,$2,$3,$4,$5,$6)
      ON CONFLICT (source_id, unit_key) DO UPDATE SET fingerprint=EXCLUDED.fingerprint, node_ids=EXCLUDED.node_ids, status=EXCLUDED.status, run_id=EXCLUDED.run_id, updated_at=now()`,
      [sourceId, rec.unitKey, rec.fingerprint, JSON.stringify(rec.nodeIds), rec.status, rec.runId]);
  }
  async unitsOf(sourceId: string) {
    const r = await this.q(`SELECT unit_key, fingerprint, node_ids, status, run_id FROM ${this.schema}.ingest_unit WHERE source_id=$1`, [sourceId]);
    return r.map(rowToUnit);
  }
  async listRuns(limit = 50): Promise<IngestRun[]> {
    const r = await this.q(`SELECT * FROM ${this.schema}.ingest_run ORDER BY started_at DESC LIMIT $1`, [limit]);
    return r.map((x) => ({ runId: x.run_id, sourceId: x.source_id, startedAt: new Date(x.started_at).toISOString(),
      finishedAt: x.finished_at ? new Date(x.finished_at).toISOString() : undefined, status: x.status, counts: x.counts, error: x.error ?? undefined }));
  }
}
function rowToUnit(x: any): UnitRecord { return { unitKey: x.unit_key, fingerprint: x.fingerprint, nodeIds: x.node_ids, status: x.status, runId: x.run_id }; }
