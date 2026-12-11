/**
 * test-all — ActionGate regression suite runner (npm test)
 *
 *  Runs every suite registered below one after another and prints one line per suite plus a summary.
 *  Where the tests live and how to add one: examples/README.md.
 *
 *  Suite kinds:
 *    node   a plain script:        node --no-warnings=ExperimentalWarning <file>      (prints `N/N PASS`)
 *    ts     a TypeScript script:   node --import tsx <file>  (the same as `npx tsx <file>`; prints `N/N PASS`)
 *    test   a node:test file:      node [--import tsx] --test-reporter=tap <file>      (the TAP summary is the count)
 *    db     a TypeScript script against PostgreSQL; runs only with ACTIONGATE_TEST_DB=1 (it creates and drops its own schema)
 *  The verdict rules (exit 0, a positive count with every check passed, no time-out, no process left behind) are in
 *  scripts/test-runner.mjs.
 *
 *  SKIP, never a silent pass:
 *    - a db suite without ACTIONGATE_TEST_DB=1, without the pg module, or without PostgreSQL on localhost:5432;
 *    - a suite that imports the built core or ui (`needs`) when `npm run build` has not run. With --strict this is a FAIL
 *      (CI uses --strict: a runner that forgot to build must not pass).
 *  A full run (no filter) also fails when a test file in the tree is neither registered below nor listed in NOT_SUITES
 *  with the reason it does not run here.
 *
 *  Usage: npm test                     every suite
 *         npm test -- authoring        suites whose name, domain or kind contains 'authoring' (several tokens = OR);
 *                                      a token that matches no suite is an error (exit 2)
 *         npm test -- --strict         a missing build is a failure, not a SKIP
 *         npm test -- --list           print the suites and exit
 *  Env:   ACTIONGATE_TEST_DB=1 (opt in to the db suites) · PGPASSWORD (read by the db suites themselves)
 *         TEST_MODULES (a node_modules directory that provides pg to the db suites, default the repository's own)
 *         ACTIONGATE_SUITE_TIMEOUT_MS (per-suite time limit, default 120000)
 */
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, join, delimiter } from 'node:path';
import net from 'node:net';
import { runCommand, verdict, selectSuites, unregisteredFiles } from './test-runner.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const C = Object.fromEntries(Object.entries({
  reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', green: '\x1b[32m', red: '\x1b[31m', yellow: '\x1b[33m',
}).map(([k, v]) => [k, color ? v : '']));

// ── suite table ───────────────────────────────────────────────────────────
//  Adding a test: put it next to the code it checks (examples/<dir>/, apps/<app>/test/, scripts/), make it print `N/N PASS`
//  or use node:test, and add one line here. A full `npm test` fails while a test file is neither here nor in NOT_SUITES.
//   needs: build outputs the suite imports — 'core' = packages/core/dist, 'ui' = packages/ui/dist
export const SUITES = [
  // repository tooling
  { name: 'build-check',         domain: 'repo',     kind: 'node', file: 'scripts/build-check.mjs' },                // the core builds from its own src and declared dependencies only
  { name: 'build-check-rules',   domain: 'repo',     kind: 'test', file: 'scripts/build-check.test.mjs' },           // import detection of build-check (dynamic import, require, comments)
  { name: 'release-rules',       domain: 'repo',     kind: 'node', file: 'scripts/release-lib.test.mjs' },           // release refusal rules, publish order, workflow pinning
  { name: 'test-runner',         domain: 'repo',     kind: 'test', file: 'scripts/test-runner.test.mjs' },           // the verdict rules of this runner
  { name: 'api-surface',         domain: 'repo',     kind: 'node', file: 'scripts/types-check/api-surface.mjs', needs: ['core'] },   // docs/API.md, the built declarations and the tarball name the same exports
  { name: 'env-docs',            domain: 'repo',     kind: 'node', file: 'scripts/types-check/env-docs.mjs' },       // every environment variable the core reads is documented, and no other
  { name: 'package-files',       domain: 'repo',     kind: 'node', file: 'scripts/package-files-check.mjs', needs: ['core'] },       // each published package: licence files, engines, entry points
  { name: 'public-scan',         domain: 'repo',     kind: 'test', file: 'scripts/public-scan.test.mjs' },           // the forbidden-pattern scan (tree, no git, history)
  { name: 'kb-consumer',         domain: 'repo',     kind: 'test', file: 'scripts/kb-consumer.test.mjs' },           // consumer bundle links stay inside their directory
  { name: 'script-refs-rules',   domain: 'repo',     kind: 'test', file: 'scripts/script-refs-check.test.mjs' },     // run instructions that name a missing script or a runner that is not installed are found
  { name: 'docs-links',          domain: 'repo',     kind: 'node', file: 'scripts/docs-links-check.mjs' },           // every relative link and anchor in the Markdown resolves
  { name: 'docs-links-rules',    domain: 'repo',     kind: 'test', file: 'scripts/docs-links-check.test.mjs' },      // link, anchor and code-block rules of that check
  // core: copilot, agent loop, model adapters
  { name: 'proposal-path',       domain: 'core',     kind: 'ts',   file: 'examples/copilot/proposal-path.ts' },      // runCopilot proposal + runHandler execution contract
  { name: 'agent-loop',          domain: 'core',     kind: 'ts',   file: 'examples/copilot/agent-loop.ts' },         // runAgent: auto query, grounding, a command stops at the card, budget
  { name: 'grounding',           domain: 'core',     kind: 'ts',   file: 'examples/copilot/grounding.ts' },          // what counts as evidence in an observation
  { name: 'openai-model',        domain: 'core',     kind: 'ts',   file: 'examples/copilot/openai-model.ts' },       // OpenAI-compatible adapter against a local stub
  { name: 'anthropic-model',     domain: 'core',     kind: 'ts',   file: 'examples/copilot/anthropic-model.ts' },    // Anthropic adapter against a local stub
  // core: input guard and permissions
  { name: 'input-guard',         domain: 'core',     kind: 'ts',   file: 'examples/guard/input-guard.ts' },          // input guard profiles and scoring edges
  { name: 'openset-guard',       domain: 'core',     kind: 'ts',   file: 'examples/guard/openset-guard.ts' },        // open-set values never block
  { name: 'pdp-policy',          domain: 'core',     kind: 'ts',   file: 'examples/guard/pdp-policy.ts' },           // scope decisions fail closed
  { name: 'a3-advise',           domain: 'core',     kind: 'ts',   file: 'examples/guard/a3-advise.ts' },            // advice engine (non-blocking, labels, promotion gate)
  { name: 'a3-feedback',         domain: 'core',     kind: 'ts',   file: 'examples/guard/a3-feedback.ts' },          // labels feed the learner; declarations untouchable
  { name: 'guard-learning-loop', domain: 'core',     kind: 'ts',   file: 'examples/guard/learning-loop.ts' },        // profiles learned from the audit history: labels, recency, stale-while-revalidate
  // core: knowledge gate and ingest
  { name: 'kb-loader',           domain: 'core',     kind: 'ts',   file: 'examples/knowledge/kb-loader.ts' },        // knowledge-base loader
  { name: 'cite-source',         domain: 'core',     kind: 'ts',   file: 'examples/knowledge/cite-source.ts' },      // citation helpers
  { name: 'negation-guard',      domain: 'core',     kind: 'ts',   file: 'examples/knowledge/negation-guard.ts' },   // negation asymmetry
  { name: 'hangul-overlap',      domain: 'core',     kind: 'ts',   file: 'examples/knowledge/hangul-overlap.ts' },   // Hangul-aware overlap threshold
  { name: 'retrieval-quality',   domain: 'core',     kind: 'ts',   file: 'examples/knowledge/retrieval-quality.ts' },// idf-weighted retrieval
  { name: 'retriever-injection', domain: 'core',     kind: 'ts',   file: 'examples/knowledge/retriever-injection.ts' }, // retriever seam
  { name: 'ingest',              domain: 'core',     kind: 'ts',   file: 'examples/ingest/verify.ts' },              // capture/absorb gate, STALE, VERIFIED protection
  // ui package
  { name: 'ui-turns',            domain: 'UI',       kind: 'ts',   file: 'examples/ui/turns.ts' },                   // headless pure layer
  { name: 'ui-controller',       domain: 'UI',       kind: 'ts',   file: 'examples/ui/controller.ts' },              // turn controller: confirm, execute, resume, auto actions
  // bench
  { name: 'bench-gate',          domain: 'bench',    kind: 'node', file: 'bench/run.mjs', needs: ['core'], args: ['--model', 'scripted', '--out', '$TMP'] }, // adversarial bench, worst-case scripted model
  { name: 'bench-methodology',   domain: 'bench',    kind: 'node', file: 'bench/lib/bench.test.mjs', needs: ['core'] }, // judge and report rules of the bench
  // domains generated from declarations
  { name: 'hospital-authoring',  domain: 'hospital', kind: 'node', file: 'examples/hospital/authoring.mjs' },
  { name: 'hospital-live',       domain: 'hospital', kind: 'node', file: 'examples/hospital/authoring-live.mjs', needs: ['core'] }, // generated handlers run on the built core
  { name: 'library-authoring',   domain: 'library',  kind: 'node', file: 'examples/library/authoring.mjs' },
  { name: 'library-nodegraph',   domain: 'library',  kind: 'node', file: 'examples/library/nodegraph.mjs' },        // node graph to declaration
  { name: 'school-authoring',    domain: 'school',   kind: 'node', file: 'examples/school/authoring.mjs' },
  { name: 'hospital-smoke',      domain: 'hospital', kind: 'db',   file: 'examples/hospital/smoke.ts' },
  { name: 'library-smoke',       domain: 'library',  kind: 'db',   file: 'examples/library/smoke.ts' },
  { name: 'school-smoke',        domain: 'school',   kind: 'db',   file: 'examples/school/smoke.ts' },
  // reference MES host
  { name: 'mes-domain',          domain: 'MES',      kind: 'test', file: 'examples/mes/test/domain.test.mjs', needs: ['core'] },
  { name: 'mes-host',            domain: 'MES',      kind: 'test', file: 'examples/mes/test/host.test.mjs', needs: ['core'] },
  { name: 'mes-server',          domain: 'MES',      kind: 'test', file: 'examples/mes/test/server.test.mjs', needs: ['core'] },
  { name: 'mes-web',             domain: 'MES',      kind: 'test', file: 'examples/mes/test/web.test.mjs', needs: ['core', 'ui'] },
  { name: 'mes-demo',            domain: 'MES',      kind: 'node', file: 'examples/mes/demo.mjs', needs: ['core'] },  // the five-minute demo (demo model)
  { name: 'quickstart',          domain: 'core',     kind: 'node', file: 'examples/quickstart/quickstart.mjs', needs: ['core'] }, // the README's usage code as one runnable file
  // Studio: adapters, server, ui, MCP
  { name: 'studio-agent',        domain: 'studio',   kind: 'node', file: 'examples/studio/agent.mjs', needs: ['core'] }, // Studio operations adapter declarations
  { name: 'dev-path',            domain: 'studio',   kind: 'node', file: 'examples/studio/dev-path.mjs', needs: ['core'] }, // adapter-dev: temp git repo + stub PR
  { name: 'server-routes',       domain: 'studio',   kind: 'ts',   file: 'apps/server/test/routes.test.ts', needs: ['core'] },
  { name: 'server-agent-routes', domain: 'studio',   kind: 'ts',   file: 'apps/server/test/agent-routes.test.ts', needs: ['core'] },
  { name: 'server-ops-routes',   domain: 'studio',   kind: 'ts',   file: 'apps/server/test/ops-routes.test.ts', needs: ['core'] },
  { name: 'server-history',      domain: 'studio',   kind: 'ts',   file: 'apps/server/test/history.test.ts', needs: ['core'] },
  { name: 'server-jobs',         domain: 'studio',   kind: 'ts',   file: 'apps/server/test/jobs.test.ts', needs: ['core'] },
  { name: 'server-search',       domain: 'studio',   kind: 'ts',   file: 'apps/server/test/search.test.ts', needs: ['core'] },
  { name: 'server-secrets',      domain: 'studio',   kind: 'ts',   file: 'apps/server/test/secrets.test.ts', needs: ['core'] },
  { name: 'server-fs-connector', domain: 'studio',   kind: 'ts',   file: 'apps/server/test/fs-connector.test.ts' },
  { name: 'server-dbread',       domain: 'studio',   kind: 'ts',   file: 'apps/server/test/dbread.test.ts' },
  { name: 'server-examples',     domain: 'studio',   kind: 'ts',   file: 'apps/server/test/examples.test.ts' },
  { name: 'server-catalog',      domain: 'studio',   kind: 'ts',   file: 'apps/server/test/catalog.test.ts', needs: ['core'] },   // the Studio catalogue passes the core's declaration rules
  { name: 'server-kb-promotion', domain: 'studio',   kind: 'ts',   file: 'apps/server/test/kb-promotion.test.ts', needs: ['core'] },   // promotion is bound to the fingerprint the reviewer saw
  { name: 'server-legacy-env',   domain: 'studio',   kind: 'ts',   file: 'apps/server/test/legacy-env.test.ts', needs: ['core'] },   // names that are no longer read configure nothing
  { name: 'studio-static',       domain: 'studio',   kind: 'test', file: 'apps/studio/test/static.test.mjs' },
  { name: 'studio-ui-logic',     domain: 'studio',   kind: 'test', file: 'apps/studio/test/ui-logic.test.mjs', tsx: true, tsconfig: 'apps/studio/tsconfig.json' },
  { name: 'studio-proxy-guard',  domain: 'studio',   kind: 'test', file: 'apps/studio/test/proxy-guard.test.mjs', tsx: true },
  { name: 'mcp-kb',              domain: 'studio',   kind: 'test', file: 'apps/mcp-kb/test/mcp-kb.test.mjs' },
];

// Test files that are deliberately not run here, with the reason (printed on every full run).
export const NOT_SUITES = {};

// The table is exported for scripts/test-runner.test.mjs; the runner starts only when this file is the program.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();

async function main() {
  const args = process.argv.slice(2);
  const strict = args.includes('--strict');
  const list = args.includes('--list');
  const tokens = args.filter((a) => !a.startsWith('--'));
  const unknownFlags = args.filter((a) => a.startsWith('--') && !['--strict', '--list'].includes(a));
  if (unknownFlags.length) { console.error(`test-all: unknown option ${unknownFlags.join(' ')} (known: --strict, --list)`); process.exit(2); }

  const { selected, unknown } = selectSuites(SUITES, tokens);
  if (unknown.length) {
    console.error(`test-all: unknown suite filter: ${unknown.join(', ')} — no suite name, domain or kind contains it.`);
    console.error(`  suites: ${SUITES.map((s) => s.name).join(', ')}`);
    process.exit(2);
  }
  if (list) {
    for (const s of selected) console.log(`${s.name.padEnd(21)} ${s.domain.padEnd(9)} ${s.kind.padEnd(5)} ${s.file}${s.needs ? `  (needs ${s.needs.join(', ')} build)` : ''}`);
    process.exit(0);
  }

  // ── prerequisites ─────────────────────────────────────────────────────────
  const BUILT = {
    core: existsSync(join(root, 'packages', 'core', 'dist', 'index.js')),
    ui: existsSync(join(root, 'packages', 'ui', 'dist', 'index.js')),
  };
  const TEST_MODULES = process.env.TEST_MODULES || '';
  const hasPg = [TEST_MODULES, join(root, 'node_modules')].some((d) => d && existsSync(join(d, 'pg')));
  const hasTsx = existsSync(join(root, 'node_modules', 'tsx'));
  const dbOptIn = process.env.ACTIONGATE_TEST_DB === '1';

  function probeTcp(host, port, timeoutMs = 1500) {
    return new Promise((resolve) => {
      const sock = new net.Socket();
      const done = (ok) => { sock.destroy(); resolve(ok); };
      sock.setTimeout(timeoutMs);
      sock.once('connect', () => done(true));
      sock.once('timeout', () => done(false));
      sock.once('error', () => done(false));
      sock.connect(port, host);
    });
  }
  // A runner that happens to expose 5432 must not run suites against an unknown database: probe only after the opt-in.
  const pg = dbOptIn && selected.some((s) => s.kind === 'db') ? await probeTcp('localhost', 5432) : false;

  function skipReason(suite) {
    if (suite.kind === 'db') {
      if (!dbOptIn) return { note: 'runs only with ACTIONGATE_TEST_DB=1 (creates and drops its own schema on localhost:5432)', soft: true };
      if (!hasPg) return { note: `the pg module was not found (install it, or point TEST_MODULES at a node_modules that has it)` };
      if (!pg) return { note: 'PostgreSQL is not listening on localhost:5432' };
    }
    if ((suite.kind === 'ts' || suite.kind === 'db' || suite.tsx) && !hasTsx) return { note: 'tsx is not installed (npm install)' };
    const missing = (suite.needs ?? []).filter((n) => !BUILT[n]);
    if (missing.length) return { note: `imports the built ${missing.join(' and ')} — run npm run build first` };
    return null;
  }

  async function runSuite(suite) {
    if (!existsSync(join(root, suite.file))) return { status: 'FAIL', reason: `registered file is missing: ${suite.file}` };
    const skip = skipReason(suite);
    if (skip) return strict && !skip.soft ? { status: 'FAIL', reason: `${skip.note} (--strict)` } : { status: 'SKIP', note: skip.note };

    const useTsx = suite.kind === 'ts' || suite.kind === 'db' || suite.tsx;
    let tmp = null;
    const extra = (suite.args ?? []).map((a) => (a === '$TMP' ? (tmp ??= mkdtempSync(join(tmpdir(), 'action-gate-test-'))) : a));
    const argv = [
      '--no-warnings=ExperimentalWarning',
      ...(useTsx ? ['--import', 'tsx'] : []),
      ...(suite.kind === 'test' ? ['--test-reporter=tap'] : []),
      suite.file, ...extra,
    ];
    const env = { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' };
    if (suite.tsconfig) env.TSX_TSCONFIG_PATH = suite.tsconfig;
    if (suite.kind === 'db' && TEST_MODULES) env.NODE_PATH = [TEST_MODULES, process.env.NODE_PATH].filter(Boolean).join(delimiter);
    const timeoutMs = Number(process.env.ACTIONGATE_SUITE_TIMEOUT_MS) || suite.timeoutMs || 120000;

    const t0 = Date.now();
    const run = await runCommand(process.execPath, argv, { cwd: root, env, timeoutMs });
    const ms = Date.now() - t0;
    if (tmp) rmSync(tmp, { recursive: true, force: true });
    const v = verdict({ test: suite.kind === 'test', allowSkip: suite.allowSkip }, run);
    if (v.status === 'PASS') return { ...v, ms };
    const failLines = run.out.split('\n').filter((l) => /✗|❌|not ok|FAIL|Error|SMOKE_ERR|Cannot|undefined is not/.test(l)).slice(0, 6);
    return { ...v, ms, failLines, tail: run.out.trimEnd().split('\n').slice(-6) };
  }

  // ── run ───────────────────────────────────────────────────────────────────
  console.log(`\n${C.bold}== ActionGate regression suites ==${C.reset}`);
  console.log(`${C.dim}   built core=${BUILT.core ? 'yes' : 'no'}  built ui=${BUILT.ui ? 'yes' : 'no'}  tsx=${hasTsx ? 'yes' : 'no'}  db suites=${dbOptIn ? (pg ? 'on' : 'opted in, no PostgreSQL') : 'off'}${strict ? '  strict' : ''}  selected ${selected.length}/${SUITES.length}${C.reset}\n`);

  let totPass = 0, totCheck = 0, nPass = 0, nFail = 0, nSkip = 0;
  for (const suite of selected) {
    process.stdout.write(`  ${suite.name.padEnd(21)} ${C.dim}(${suite.domain})${C.reset} … `);
    const r = await runSuite(suite);
    const count = r.checks ? `${r.checks.pass}/${r.checks.total}` : '';
    if (r.checks) { totPass += r.checks.pass; totCheck += r.checks.total; }
    if (r.status === 'PASS') {
      nPass += 1;
      console.log(`${C.green}PASS${C.reset} ${count} ${C.dim}(${r.ms}ms)${C.reset}`);
    } else if (r.status === 'SKIP') {
      nSkip += 1;
      console.log(`${C.yellow}SKIP${C.reset} ${C.dim}${r.note}${C.reset}`);
    } else {
      nFail += 1;
      console.log(`${C.red}FAIL${C.reset} ${count ? `${count} ` : ''}— ${r.reason}`);
      for (const l of (r.failLines?.length ? r.failLines : r.tail ?? [])) console.log(`       ${C.dim}${l.trim().slice(0, 200)}${C.reset}`);
    }
  }

  // ── registry completeness (full runs only) ────────────────────────────────
  let registryProblem = false;
  if (tokens.length === 0) {
    const missing = unregisteredFiles(root, SUITES, NOT_SUITES);
    console.log('');
    for (const [f, why] of Object.entries(NOT_SUITES)) console.log(`  ${C.yellow}not run${C.reset} ${f} ${C.dim}— ${why}${C.reset}`);
    if (missing.length) {
      registryProblem = true;
      console.log(`  ${C.red}unregistered test file(s)${C.reset} — add each to SUITES in scripts/test-all.mjs (or to NOT_SUITES with the reason):`);
      for (const f of missing) console.log(`    ${f}`);
    }
  }

  // ── summary ───────────────────────────────────────────────────────────────
  console.log(`\n${C.bold}── summary ──${C.reset}`);
  console.log(`  suites: ${C.green}${nPass} PASS${C.reset}` + (nFail ? ` · ${C.red}${nFail} FAIL${C.reset}` : '') + (nSkip ? ` · ${C.yellow}${nSkip} SKIP${C.reset}` : '') + ` / ${selected.length}`);
  console.log(`  checks: ${C.bold}${totPass}/${totCheck}${C.reset}`);
  if (nFail > 0 || registryProblem) {
    console.log(`\n${C.red}${C.bold}✗ ${nFail > 0 ? 'regression — see the FAIL suites above' : 'unregistered test files — see above'}${C.reset}\n`);
    process.exit(1);
  }
  console.log(`\n${C.green}${C.bold}✓ all selected suites passed${nSkip ? ` (${nSkip} SKIP)` : ''}${C.reset}\n`);
  process.exit(0);
}
