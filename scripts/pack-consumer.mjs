#!/usr/bin/env node
// pack-consumer — install the packed tarballs into an empty project, the way a user gets them from the registry, and
//  check what the repository's own workspace links can hide:
//    1. every published package packs (`npm pack --ignore-scripts`, after `npm run build`);
//    2. two scratch projects install the tarballs, the way a user gets them from the registry:
//         bare  the tarballs alone; npm adds the required peers (react for the ui) and leaves every OPTIONAL peer out,
//               which is what a user who installs only the core gets. Each package's root entry (`.`) must type-check
//               and load here, and each optional peer outside the package set must really be absent, so an entry that
//               reaches for an optional peer at load time fails;
//         full  the tarballs plus every peer, optional ones included (casbin for the core's `/pdp` subpath, for
//               example), at the ranges the packages declare. Every entry point (`.` and each `exports` subpath) must
//               type-check and load here;
//    3. type-checking uses module/moduleResolution nodenext, strict, skipLibCheck false and no `paths`: a declaration
//       file that imports an undeclared package, or a subpath without a `types` condition, fails;
//    4. every value the declarations export exists at run time under the same name (require for CommonJS packages,
//       import() for ES modules): a hand-written .d.ts that promises an export the code no longer has fails;
//    5. `npm audit --omit=dev` of the full project: advisories are listed; high or critical fails the check.
//       The repository's own `overrides` do not reach a consumer, so this is the audit a user actually sees.
//  Needs the network (the registry) unless the npm cache already holds every dependency.
//  Usage: node scripts/pack-consumer.mjs [--keep]      (--keep leaves the scratch project for inspection)
//  Prints `N/N PASS`; any failure exits 1.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { peerSets } from './release-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const keep = process.argv.includes('--keep');
const json = (p) => JSON.parse(readFileSync(p, 'utf8'));
const ts = createRequire(join(root, 'package.json'))('typescript');

let pass = 0, total = 0;
const chk = (label, ok, detail = '') => {
  total += 1;
  if (ok) pass += 1;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && detail ? ` — ${detail}` : ''}`);
  return ok;
};
const npm = (args, cwd) => execFileSync('npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

const pkgs = readdirSync(join(root, 'packages'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(root, 'packages', d.name, 'package.json')))
  .map((d) => ({ dir: join(root, 'packages', d.name), pkg: json(join(root, 'packages', d.name, 'package.json')) }))
  .filter((p) => !p.pkg.private);

function install(label, specs) {
  const dir = join(work, label);
  mkdirSync(dir);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `consumer-${label}`, private: true, version: '0.0.0' }, null, 2));
  try {
    npm(['install', '--no-fund', '--no-audit', '--ignore-scripts', '--prefer-offline', ...specs], dir);
    chk(`the tarballs install into the empty ${label} project`, true);
  } catch (e) {
    chk(`the tarballs install into the empty ${label} project`, false, String(e.stderr || e.message).split('\n').filter(Boolean).slice(-3).join(' | '));
    throw new Error('install failed');
  }
  return dir;
}

// Type-check one file that imports every spec, then compare the declared value exports with what loads at run time.
function checkEntries(dir, specs) {
  const consumer = join(dir, 'consumer.mts');
  writeFileSync(consumer, specs.map((s, i) => `import * as m${i} from '${s.spec}';\nexport { m${i} };`).join('\n') + '\n');
  const options = {
    module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, target: ts.ScriptTarget.ES2022,
    strict: true, skipLibCheck: false, noEmit: true, types: ['node'], jsx: ts.JsxEmit.ReactJSX,
  };
  const program = ts.createProgram([consumer], options);
  const diags = ts.getPreEmitDiagnostics(program);
  const fmt = (d) => ts.flattenDiagnosticMessageText(d.messageText, ' ') + (d.file ? ` (${d.file.fileName.slice(dir.length + 1)})` : '');
  chk(`consumer.mts imports ${specs.length} entry points with no type error (nodenext, strict, skipLibCheck false, no paths)`,
    diags.length === 0, diags.slice(0, 4).map(fmt).join(' | '));

  const checker = program.getTypeChecker();
  const sf = program.getSourceFile(consumer);
  const declared = new Map();
  for (const st of sf.statements) {
    if (!ts.isImportDeclaration(st)) continue;
    const spec = st.moduleSpecifier.text;
    const sym = checker.getSymbolAtLocation(st.moduleSpecifier);
    if (!sym) { declared.set(spec, null); continue; }
    const values = checker.getExportsOfModule(sym)
      .filter((e) => {
        const t = e.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(e) : e;
        return (t.flags & ts.SymbolFlags.Value) !== 0;
      })
      .map((e) => e.getName()).filter((n) => n !== 'default');
    declared.set(spec, values);
  }
  const probe = join(dir, 'probe.cjs');
  writeFileSync(probe, `
    const specs = JSON.parse(process.argv[2]);
    (async () => {
      const out = {};
      for (const { spec, cjs } of specs) {
        try { const m = cjs ? require(spec) : await import(spec); out[spec] = Object.keys(m); }
        catch (e) { out[spec] = { error: String(e && e.message || e).split('\\n')[0] }; }
      }
      process.stdout.write(JSON.stringify(out));
    })();`);
  const runtime = JSON.parse(execFileSync(process.execPath, [probe, JSON.stringify(specs.map((s) => ({ spec: s.spec, cjs: s.pkg.type !== 'module' })))], { cwd: dir, encoding: 'utf8' }));
  for (const { spec } of specs) {
    const want = declared.get(spec), got = runtime[spec];
    if (!chk(`${spec} loads`, Array.isArray(got), got?.error)) continue;
    if (!chk(`${spec} declarations resolve`, Array.isArray(want))) continue;
    const missing = want.filter((n) => !got.includes(n));
    chk(`${spec}: ${want.length} declared values exist at run time`, missing.length === 0, `missing: ${missing.join(', ')}`);
  }
}

const work = mkdtempSync(join(tmpdir(), 'actiongate-pack-'));
const tarDir = join(work, 'tarballs');
mkdirSync(tarDir);
let app = null; // the full project, audited at the end
let failed = false;
try {
  // 1. pack
  console.log('pack');
  const tarballs = [];
  for (const { dir, pkg } of pkgs) {
    try {
      const out = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', tarDir], dir));
      tarballs.push(join(tarDir, out[0].filename));
      chk(`${pkg.name}@${pkg.version} packs`, true);
    } catch (e) { chk(`${pkg.name} packs`, false, String(e.stderr || e.message).split('\n')[0]); }
  }

  // The peers the packages declare on packages outside the set, split by peerDependenciesMeta.optional.
  const names = new Set(pkgs.map((p) => p.pkg.name));
  const peers = peerSets(pkgs.map((p) => p.pkg), names);
  // Platform and React types a TypeScript consumer has next to the packages (the ui's declarations name React types).
  const types = ['@types/node@^22', ...(peers.required.has('react') || peers.optional.has('react') ? ['@types/react@^19'] : [])];

  // 2. the bare project: tarballs alone (npm installs required peers, never optional ones)
  console.log('\nbare project (no optional peers): root entries');
  const bare = install('bare', [...tarballs, ...types]);
  for (const name of peers.optional.keys()) {
    chk(`optional peer ${name} is not installed in the bare project`, !existsSync(join(bare, 'node_modules', ...name.split('/'), 'package.json')),
      'something in the dependency tree installs it, so this project cannot show that the root entries load without it');
  }
  checkEntries(bare, pkgs.map(({ pkg }) => ({ pkg, spec: pkg.name })));

  // 3. the full project: tarballs plus every peer at its declared range
  console.log('\nfull project (every peer, optional ones included): every entry point');
  const allPeers = [...peers.required, ...peers.optional].map(([name, range]) => `${name}@${range}`);
  app = install('full', [...tarballs, ...allPeers, ...types]);
  const specs = [];
  for (const { pkg } of pkgs) {
    const subs = pkg.exports ? Object.keys(pkg.exports).filter((k) => k !== './package.json') : ['.'];
    for (const s of subs) specs.push({ pkg, spec: s === '.' ? pkg.name : `${pkg.name}/${s.replace(/^\.\//, '')}` });
  }
  checkEntries(app, specs);

  // 5. what a consumer's npm audit reports
  console.log('\nnpm audit --omit=dev in the full project');
  let audit;
  try { audit = JSON.parse(npm(['audit', '--omit=dev', '--json'], app)); } catch (e) { try { audit = JSON.parse(e.stdout); } catch { audit = null; } }
  if (chk('npm audit ran', audit && audit.metadata, 'no audit result (offline?)')) {
    const v = audit.metadata.vulnerabilities;
    for (const [name, x] of Object.entries(audit.vulnerabilities ?? {})) {
      const via = x.via.map((y) => (typeof y === 'string' ? y : `${y.title} ${y.url ?? ''}`.trim())).join('; ');
      console.log(`    ${x.severity.padEnd(8)} ${name} ${x.range} — ${via}`);
    }
    chk(`no high or critical advisory (moderate ${v.moderate}, low ${v.low})`, v.high === 0 && v.critical === 0, `high ${v.high}, critical ${v.critical}`);
  }
} catch (e) {
  if (e.message !== 'install failed') { chk('pack-consumer ran to the end', false, e.message); }
  failed = true;
} finally {
  if (keep) console.log(`\nscratch project kept: ${work}`);
  else rmSync(work, { recursive: true, force: true });
}

console.log(`\npack consumer: ${pass}/${total} ${pass === total && !failed ? 'PASS' : 'FAIL'}`);
process.exit(pass === total && !failed ? 0 : 1);
