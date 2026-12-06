// The Studio agent's catalogue passes the core's handler lint: a definition the core would refuse at proposal or execution time
//  (HANDLER_INVALID — a command without an input spec, a scope without a permission, …) fails here instead of in a live turn.
//  Both catalogues are checked: adapter-studio (always loaded) and adapter-dev (loaded when actiongate.repos.json exists).
//  Run: npx tsx apps/server/test/catalog.test.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counter } from './helpers.js';

const { chk, end } = counter();
const require = createRequire(import.meta.url);
const core = require('@cosmo-loop/action-gate') as typeof import('@cosmo-loop/action-gate');
const studio = require('@cosmo-loop/action-gate-adapter-studio') as { buildCatalog(p: unknown): import('@cosmo-loop/action-gate').HandlerDef[] };
const dev = require('@cosmo-loop/action-gate-adapter-dev') as { buildCatalog(p: unknown): import('@cosmo-loop/action-gate').HandlerDef[] };

console.log('== Studio agent catalogue lint ==\n');
for (const [label, defs] of [['adapter-studio', studio.buildCatalog({})], ['adapter-dev', dev.buildCatalog({})]] as const) {
  chk(`${label}: catalogue is not empty`, defs.length > 0, String(defs.length));
  for (const d of defs) {
    const errs = core.lintHandlerDef(d);
    chk(`${label} ${d.name}: lintHandlerDef passes`, errs.length === 0, errs.join('; '));
  }
  chk(`${label}: names are unique`, new Set(defs.map((d) => d.name)).size === defs.length);
  chk(`${label}: no promotion action (promotion is a person's act)`, !defs.some((d) => /verif|promot/i.test(d.name)));
}
// the lint itself still catches what the core refuses, so a pass above means something
chk('control: a command without input is refused by the lint', core.lintHandlerDef({ name: 'X.y', kind: 'command', permission: 'p', scopeExempt: 'test', run: async () => 1 } as never).length > 0);
chk('control: a scope without a permission is refused by the lint', core.lintHandlerDef({ name: 'X.z', kind: 'query', scope: { type: 'plant', from: 'plant' }, input: { plant: { type: 'string', required: true } }, run: async () => 1 } as never).some((e) => /scope/.test(e)));

// the server builds its catalogue the same way (defineHandler throws on a lint error), and what it lists matches the adapter
const root = mkdtempSync(join(tmpdir(), 'ag-cat-'));
Object.assign(process.env, { ACTIONGATE_KB_ROOT: join(root, 'kb'), ACTIONGATE_SOURCES: join(root, 'none.json'), ACTIONGATE_AGENT_LOG_DIR: root, NODE_ENV: 'development' });
try {
  const { agentCatalog } = await import('../src/agent.js');
  const items = agentCatalog().items;
  chk('the server builds its catalogue without a definition error', items.length === studio.buildCatalog({}).length, String(items.length));
} finally { rmSync(root, { recursive: true, force: true }); }
end();
