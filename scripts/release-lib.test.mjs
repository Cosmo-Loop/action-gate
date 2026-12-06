#!/usr/bin/env node
// release-lib.test — the release workflow's refusal rules and publish order, on synthetic package sets and on this
//  repository. No network, no registry. Prints `N/N PASS`; any failure exits 1.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishedPackages, publishOrder, releaseProblems, siblingRangeAccepts, peerSets, CONDUCT_PLACEHOLDER } from './release-lib.mjs';

let pass = 0, total = 0;
const chk = (label, ok, detail = '') => { total += 1; if (ok) pass += 1; console.log(`  ${ok ? '✓' : '✗'} ${label}${!ok && detail ? ` — ${detail}` : ''}`); };

const P = (name, version, extra = {}) => ({ dir: `packages/${name}`, pkg: { name, version, ...extra } });
const core = P('core', '1.2.0');
const ui = P('ui', '1.2.0');
const adapter = P('adapter', '1.2.0', { peerDependencies: { core: '^1.0.0' } });
const changelog = '# Changelog\n\n## [1.2.0] - x\n';
const codeOfConduct = '# Code of Conduct\n\n- **Privately, to the maintainers:** conduct@example.org\n';
const base = { tag: 'v1.2.0', rootPkg: { version: '1.2.0' }, pkgs: [adapter, core, ui], changelog, codeOfConduct };

chk('a consistent set is released', releaseProblems(base).length === 0, releaseProblems(base).join('; '));
chk('a tag that is not vX.Y.Z is refused', releaseProblems({ ...base, tag: 'v1.2' }).length === 1);
chk('a pre-release-looking tag is refused', releaseProblems({ ...base, tag: 'v1.2.0-rc.1' }).length === 1);
const drift = releaseProblems({ ...base, pkgs: [adapter, core, P('ui', '1.2.1')] });
chk('one package off the tag is refused, not only the core', drift.length === 1 && /ui .* 1\.2\.1/.test(drift[0]), drift.join('; '));
chk('a root version off the tag is refused', releaseProblems({ ...base, rootPkg: { version: '1.1.0' } }).some((p) => /root/.test(p)));
chk('a sibling range that does not follow the major is refused',
  releaseProblems({ ...base, pkgs: [P('adapter', '1.2.0', { peerDependencies: { core: '^0.3.0' } }), core, ui] }).some((p) => /\^0\.3\.0/.test(p)));
chk('a >=M.0.0 sibling range is refused (it admits the next major)',
  releaseProblems({ ...base, pkgs: [P('adapter', '1.2.0', { peerDependencies: { core: '>=1.0.0' } }), core, ui] }).some((p) => />=1\.0\.0/.test(p)));
chk('siblingRangeAccepts: ^M.0.0 and * only', siblingRangeAccepts('^1.0.0', '1') && siblingRangeAccepts('*', '1')
  && !siblingRangeAccepts('>=1.0.0', '1') && !siblingRangeAccepts('~1.0.0', '1') && !siblingRangeAccepts('1.0.0', '1') && !siblingRangeAccepts('^2.0.0', '1'));
chk('a range on a package outside the set is not judged', releaseProblems({ ...base, pkgs: [P('ui', '1.2.0', { peerDependencies: { react: '>=18' } }), core, adapter] }).length === 0);
chk('a missing changelog section is refused', releaseProblems({ ...base, changelog: '## [1.1.0]\n' }).some((p) => /CHANGELOG/.test(p)));
chk('an empty package set is refused', releaseProblems({ ...base, pkgs: [] }).length > 0);
const placeholder = releaseProblems({ ...base, codeOfConduct: `- **Privately, to the maintainers:** \`${CONDUCT_PLACEHOLDER}\`\n` });
chk('a code of conduct that still carries the contact placeholder is refused, and the message names the token',
  placeholder.length === 1 && placeholder[0].includes(CONDUCT_PLACEHOLDER), placeholder.join('; '));
chk('a missing code of conduct is refused (no text is not the same as no placeholder)',
  releaseProblems({ ...base, codeOfConduct: undefined }).some((p) => /CODE_OF_CONDUCT/.test(p)) && releaseProblems({ ...base, codeOfConduct: ' ' }).some((p) => /CODE_OF_CONDUCT/.test(p)));

const order = publishOrder([adapter, ui, core]).map((p) => p.pkg.name);
chk('a package is published after the sibling it peers on', order.indexOf('core') < order.indexOf('adapter'), order.join(','));
let cycle = null;
try { publishOrder([P('a', '1.0.0', { dependencies: { b: '^1.0.0' } }), P('b', '1.0.0', { peerDependencies: { a: '^1.0.0' } })]); } catch (e) { cycle = e.message; }
chk('a dependency cycle is an error', /cycle/.test(cycle ?? ''), cycle ?? 'no error');

const peers = peerSets([
  { name: 'core', peerDependencies: { casbin: '^5.0.0' }, peerDependenciesMeta: { casbin: { optional: true } } },
  { name: 'ui', peerDependencies: { react: '>=18' } },
  { name: 'adapter', peerDependencies: { core: '^1.0.0' }, peerDependenciesMeta: { core: { optional: true } } },
  { name: 'x', peerDependencies: { zod: '^3' }, peerDependenciesMeta: { zod: { optional: true } } },
  { name: 'y', peerDependencies: { zod: '^3' } },
], new Set(['core', 'ui', 'adapter', 'x', 'y']));
chk('peerSets: optional peers outside the set are optional', [...peers.optional.keys()].join() === 'casbin', [...peers.optional.keys()].join());
chk('peerSets: a peer one package requires is required even if another marks it optional, siblings are left out',
  [...peers.required.keys()].sort().join() === 'react,zod', [...peers.required.keys()].join());

// this repository as it stands
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pkgs = publishedPackages(root);
const rootPkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const conductText = readFileSync(join(root, 'CODE_OF_CONDUCT.md'), 'utf8');
const here = releaseProblems({ tag: `v${rootPkg.version}`, rootPkg, pkgs, changelog: readFileSync(join(root, 'CHANGELOG.md'), 'utf8'), codeOfConduct: conductText });
// The contact placeholder may stay in the repository until the owner supplies an address; it only has to stop a release.
const hereOther = here.filter((p) => !p.includes(CONDUCT_PLACEHOLDER));
chk(`this repository can be released as v${rootPkg.version} apart from the conduct contact`, hereOther.length === 0, hereOther.join('; '));
chk(`the release is refused exactly while CODE_OF_CONDUCT.md carries ${CONDUCT_PLACEHOLDER}`,
  here.some((p) => p.includes(CONDUCT_PLACEHOLDER)) === conductText.includes(CONDUCT_PLACEHOLDER));
chk('release-pack hands CODE_OF_CONDUCT.md to the release checks',
  /codeOfConduct:.*CODE_OF_CONDUCT\.md/.test(readFileSync(join(root, 'scripts', 'release-pack.mjs'), 'utf8')));
const repoOrder = publishOrder(pkgs).map((p) => p.pkg.name);
chk('the core is published first', repoOrder[0] === '@cosmo-loop/action-gate', repoOrder.join(', '));
chk('five packages are published', repoOrder.length === 5, repoOrder.join(', '));

// the workflows: pinned actions, one verification for merge and release, one place that can mint an OIDC token
const wf = (f) => readFileSync(join(root, '.github', 'workflows', f), 'utf8');
const ci = wf('ci.yml'), release = wf('release.yml');
const uses = [...(ci + release).matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)(.*)$/gm)].map((m) => [m[1], m[2]]);
const unpinned = uses.filter(([u, c]) => !u.startsWith('./') && !(/@[0-9a-f]{40}$/.test(u) && /#\s*v\d/.test(c))).map(([u]) => u);
chk('every action is pinned to a commit SHA with its version in a comment', uses.length > 0 && unpinned.length === 0, unpinned.join(', '));
chk('ci can be called by the release workflow', /^\s+workflow_call:/m.test(ci));
chk('the release verifies by calling ci, not a copy of its steps', /uses:\s*\.\/\.github\/workflows\/ci\.yml/.test(release));
const jobs = release.split(/^ {2}(?=[a-z][\w-]*:\s*$)/m);
const job = (name) => jobs.find((j) => j.startsWith(`${name}:`)) ?? '';
chk('only the publish job may write an id-token', (release.match(/^\s+id-token:\s*write/gm) ?? []).length === 1 && /^\s+id-token:\s*write/m.test(job('publish')));
chk('the publish job runs in a protected environment', /environment:\s*\S+/.test(job('publish')));
chk('the publish job installs nothing from the lockfile', !/npm (ci|install)(?! --global)/.test(job('publish')));
chk('the publish job skips versions already on the registry', /npm view/.test(job('publish')));
chk('the workflow-level permissions of the release are empty', /^permissions:\s*\{\}\s*$/m.test(release));
// The committed bench reports are published numbers: ci (and so the release, which calls ci) compares a fresh run with
// each of them, so a report cannot silently go out of date.
chk('ci runs npm run bench:check', /^\s+run:\s*npm run bench:check\s*$/m.test(ci));
const benchCheck = rootPkg.scripts?.['bench:check'] ?? '';
const BENCH_RESULTS = ['scripted', 'anthropic-claude-haiku-5-5', 'anthropic-claude-haiku-5-5-scan'];
chk('bench:check compares the scripted run and both replays with the committed results',
  BENCH_RESULTS.every((n) => benchCheck.includes(`--check bench/results/${n}.json`)) && /--model replay:anthropic-claude-haiku-5-5-scan\b/.test(benchCheck)
  && (benchCheck.match(/--check /g) ?? []).length === 3, benchCheck || 'no bench:check script');

console.log(`\nrelease-lib: ${pass}/${total} ${pass === total ? 'PASS' : 'FAIL'}`);
process.exit(pass === total ? 0 : 1);
