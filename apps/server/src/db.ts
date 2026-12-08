import type { Journal } from '@cosmo-loop/action-gate/ingest';
import { MemoryJournal } from '@cosmo-loop/action-gate/ingest';
import { config } from './config.js';
import { PgJournal } from './pg-journal.js';

let journal: Journal | null = null;
export let journalKind: 'pg' | 'memory' = 'memory';

export async function getJournal(): Promise<Journal> {
  if (journal) return journal;
  if (config.dbUrl) {
    try {
      const pj = await PgJournal.connect(config.dbUrl, config.dbSchema);
      journal = pj; journalKind = 'pg';
      return journal;
    } catch (e: any) {
      console.warn('[db] PG journal connection failed → in-memory fallback:', e?.message ?? e);
    }
  }
  journal = new MemoryJournal();
  return journal;
}
