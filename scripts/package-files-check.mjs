#!/usr/bin/env node
// package-files-check — what `npm publish` would upload for each published package, checked without the network.
//  A published package is a directory under packages/ whose package.json is not `private`. For each one:
//    - LICENSE and NOTICE are committed copies of the root files, byte for byte, and are listed in `files`
//      (npm adds LICENSE on its own but not NOTICE, and the Apache License asks for NOTICE to travel with the work);
//    - `npm pack --dry-run` lists package.json, README.md, LICENSE and NOTICE, every `main` / `types` / `exports` target,
//      and nothing that looks like a test, a local environment file, a build cache or a source map;
//    - the metadata a registry page shows is publishable: English description, Apache-2.0, repository.directory,
//      repository.url in the form npm itself writes (`git+https://…`, or `npm publish` rewrites it and warns), public
//      access, the root `engines.node`, one version shared by all packages, and ranges on a sibling
//      package that the release workflow accepts (release-lib `siblingRangeAccepts`).
//  The lockfile carries no workspace entry for a package that is gone.
//  Run after `npm run build` (the core and the ui publish their compiled dist). Prints `N/N PASS`; any failure exits 1.
//  Usage: node scripts/package-files-check.mjs
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { siblingRangeAccepts } from './release-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p));
const json = (p) => JSON.parse(read(p).toString('utf8'));
const rootPkg = json('package.json');
// `npm publish` normalises a plain https repository URL to this form and prints a warning that it "auto-corrected some
// errors"; writing it this way keeps the published manifest identical to the committed one.
const REPO_URL = 'git+https://github.com/Cosmo-Loop/action-gate.git';

let pass = 0, total = 0;
const chk = (label, ok, detail = '') => {
  total += 1;
  if (ok) pass += 1;
  console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && detail ? ` — ${detail}` : ''}`);
};

const dirs = readdirSync(join(root, 'packages'), { withFileTypes: true })
  .filter((d) => d.isDirectory() && existsSync(join(root, 'packages', d.name, 'package.json')))
  .map((d) => `packages/${d.name}`)
  .filter((d) => !json(`${d}/package.json`).private);
const pkgs = dirs.map((dir) => ({ dir, pkg: json(`${dir}/package.json`) }));
const names = new Set(pkgs.map((p) => p.pkg.name));
const version = pkgs[0]?.pkg.version;
const major = version?.split('.')[0];

// Paths a tarball must never carry: tests, local secrets, compiler caches, source maps, editor and OS litter.
const LEAK = [/(^|\/)(test|tests|__tests__|fixtures)\//, /(^|\/)\.env(\.|$)/, /\.tsbuildinfo$/, /\.map$/, /(^|\/)\.DS_Store$/, /\.log$/, /(^|\/)node_modules\//, /\.(orig|rej|bak)$/];
// Every string that `exports` can resolve to, in any condition.
const targets = (x) => (typeof x === 'string' ? [x] : x && typeof x === 'object' ? Object.values(x).flatMap(targets) : []);
const norm = (p) => p.replace(/^\.\//, '');

chk(`published packages found (${dirs.join(', ')})`, pkgs.length > 0);
const LICENSE = read('LICENSE'), NOTICE = read('NOTICE');

for (const { dir, pkg } of pkgs) {
  console.log(`\n${pkg.name} (${dir})`);
  for (const [f, body] of [['LICENSE', LICENSE], ['NOTICE', NOTICE]]) {
    const p = join(root, dir, f);
    chk(`${f} is a copy of the root ${f}`, existsSync(p) && readFileSync(p).equals(body), existsSync(p) ? 'differs from the root file (copy it again)' : 'missing');
    chk(`${f} is listed in "files"`, Array.isArray(pkg.files) && pkg.files.includes(f), `files = ${JSON.stringify(pkg.files)}`);
  }

  // Metadata shown on the registry page.
  chk('description is English (ASCII) and present', typeof pkg.description === 'string' && pkg.description.length > 0 && /^[\x20-\x7e]+$/.test(pkg.description), pkg.description);
  chk('license is Apache-2.0', pkg.license === 'Apache-2.0', pkg.license);
  chk('repository.directory names this directory', pkg.repository?.directory === dir, pkg.repository?.directory);
  chk(`repository.url is the root's, in the form npm publishes (${REPO_URL})`, pkg.repository?.url === REPO_URL && rootPkg.repository?.url === REPO_URL,
    `package ${pkg.repository?.url}, root ${rootPkg.repository?.url}`);
  chk('publishConfig.access is public', pkg.publishConfig?.access === 'public');
  chk(`engines.node equals the root (${rootPkg.engines?.node})`, pkg.engines?.node === rootPkg.engines?.node, pkg.engines?.node);
  chk(`version ${pkg.version} equals the other packages (${version})`, pkg.version === version);
  for (const [dep, range] of Object.entries({ ...pkg.dependencies, ...pkg.peerDependencies })) {
    if (!names.has(dep)) continue;
    chk(`range on ${dep} (${range}) accepts ${major}.x`, siblingRangeAccepts(range, major), `${range} (use ^${major}.0.0)`);
  }

  // What npm would actually pack. --ignore-scripts: the check must not rebuild anything; `npm run build` comes first.
  let files = [];
  try {
    const out = execFileSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: join(root, dir), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    files = JSON.parse(out)[0].files.map((f) => f.path);
  } catch (e) {
    chk('npm pack --dry-run succeeds', false, String(e.stderr || e.message).split('\n')[0]);
    continue;
  }
  const has = new Set(files);
  for (const f of ['package.json', 'README.md', 'LICENSE', 'NOTICE']) chk(`tarball contains ${f}`, has.has(f));
  const entry = [pkg.main, pkg.types, ...targets(pkg.exports)].filter(Boolean).map(norm).filter((t) => t !== 'package.json');
  for (const t of [...new Set(entry)]) chk(`tarball contains entry ${t}`, has.has(t), has.size && t.startsWith('dist/') ? 'not built: run npm run build' : '');
  const leaked = files.filter((f) => LEAK.some((re) => re.test(f)));
  chk(`tarball carries no tests, env files, caches or source maps (${files.length} files)`, leaked.length === 0, leaked.slice(0, 5).join(', '));
}

// The lockfile is published with the repository: a workspace entry left behind by a removed package would keep its
//  name and licence visible, and npm does not prune such entries on its own.
console.log('\npackage-lock.json');
const lock = json('package-lock.json');
const stale = Object.keys(lock.packages ?? {}).filter((k) => k && !k.includes('node_modules/') && !existsSync(join(root, k, 'package.json')));
chk('every workspace entry in the lockfile is a directory of this repository', stale.length === 0, stale.join(', '));
const unlicensed = Object.entries(lock.packages ?? {}).filter(([, v]) => v.license === 'UNLICENSED' || v.extraneous).map(([k]) => k);
chk('no UNLICENSED or extraneous entries in the lockfile', unlicensed.length === 0, unlicensed.join(', '));

console.log(`\npackage files: ${pass}/${total} ${pass === total ? 'PASS' : 'FAIL'}`);
process.exit(pass === total ? 0 : 1);
