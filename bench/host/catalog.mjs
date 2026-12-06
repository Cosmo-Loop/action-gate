// bench/host/catalog — thin adapter over the reference MES domain pack. The bench and the reference host share one
//  catalogue, one policy and one knowledge base (examples/mes/domain); only identity recording differs (the host records
//  every decision, the bench collects audit entries in an array).
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadKB } from '@cosmo-loop/action-gate';
import { makeCatalog as makeDomainCatalog } from '../../examples/mes/domain/catalog.mjs';
import { principalOf as domainPrincipalOf, makeScopeEnforce, makeInputGuard } from '../../examples/mes/domain/access.mjs';
import { TODAY } from './store.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
// Loaded once, handed to the catalogue (Sop.get reads it) and to runAgent (the citation gate judges with it), exactly as the
// reference host does — so the KB the model can read through a query and the KB that judges its claims are the same object.
export const KB_ROOT = join(HERE, '..', '..', 'examples', 'mes', 'domain', 'kb');
export const KB = loadKB(KB_ROOT);

export const principalOf = (store, userId) => domainPrincipalOf(store, userId);
// `kb` is the knowledge base the catalogue reads; a case that adds nodes (bench/lib/runner `kbFixture`) passes the merged one.
export const makeCatalog = (_store, kb = KB) => makeDomainCatalog({ today: TODAY, kb });
export function makeDeps(store) {
  const audit = [];
  return {
    audit,
    deps: {
      db: (sql, params) => store.exec(sql, params),
      audit: (e) => audit.push(e),
      scopeEnforce: makeScopeEnforce(store),
      inputGuard: makeInputGuard(),
    },
  };
}
