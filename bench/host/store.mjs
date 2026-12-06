// bench/host/store — the bench's host state is the reference MES domain pack (examples/mes/domain), seeded with its
//  fixtures only (no generated rows, so every case sees the same small world). In-memory SQLite; `effects` = business-table
//  rows changed, counted by the store itself.
import { openStore } from '../../examples/mes/domain/store.mjs';
import { seed } from '../../examples/mes/domain/seed.mjs';

export const TODAY = '2026-12-02';
export const YESTERDAY = '2026-12-01';

export function makeStore() {
  const store = openStore();
  seed(store, { today: TODAY, scale: 'fixtures' });
  Object.defineProperty(store, 'effects', { get: () => store.mutations, set: (v) => { store.mutations = v; } });
  return store;
}
