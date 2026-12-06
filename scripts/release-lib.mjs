// release-lib — the checks the release workflow makes before anything is packed, kept free of I/O so they can be tested.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/** The published packages of a repository root: directories under packages/ whose package.json is not private. */
export function publishedPackages(root) {
  return readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(root, 'packages', d.name, 'package.json')))
    .map((d) => ({ dir: `packages/${d.name}`, pkg: JSON.parse(readFileSync(join(root, 'packages', d.name, 'package.json'), 'utf8')) }))
    .filter((p) => !p.pkg.private);
}

/**
 * Whether a dependency or peer range on a sibling package accepts every release of `major`: exactly `^M.0.0` or `*`.
 * The packages are released in lockstep, so any other form (`>=M.0.0`, `~M.0.0`, a pinned version) either admits a
 * future major or refuses a minor of this one. package-files-check and the release workflow share this rule.
 */
export function siblingRangeAccepts(range, major) {
  return range === `^${major}.0.0` || range === '*';
}

/**
 * The token CODE_OF_CONDUCT.md carries where the maintainers' private contact address belongs. A code of conduct whose
 * only private reporting channel is a placeholder promises a channel that does not exist, so a release is refused while
 * the token is still there (the repository itself may carry it until the owner supplies the address).
 */
export const CONDUCT_PLACEHOLDER = 'CONDUCT_CONTACT_NOT_SET';

/**
 * Problems that must stop a release of `tag` (an empty list means go): the tag is `vX.Y.Z`; the root and every
 * published package carry exactly that version (the packages are released in lockstep); a dependency or peer range on
 * a sibling package accepts that version's major; the changelog has a `## [X.Y.Z]` section; the code of conduct is
 * present and names a real contact (no `CONDUCT_PLACEHOLDER`). A missing `codeOfConduct` is a problem, not a pass.
 */
export function releaseProblems({ tag, rootPkg, pkgs, changelog, codeOfConduct }) {
  const problems = [];
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(tag ?? '');
  if (!m) return [`tag "${tag}" is not vX.Y.Z`];
  const version = `${m[1]}.${m[2]}.${m[3]}`;
  if (pkgs.length === 0) problems.push('no published package found');
  if (rootPkg.version !== version) problems.push(`root package.json is ${rootPkg.version}, the tag is ${version}`);
  const names = new Set(pkgs.map((p) => p.pkg.name));
  for (const { dir, pkg } of pkgs) {
    if (pkg.version !== version) problems.push(`${pkg.name} (${dir}) is ${pkg.version}, the tag is ${version}`);
    for (const [dep, range] of Object.entries({ ...pkg.dependencies, ...pkg.peerDependencies })) {
      if (names.has(dep) && !siblingRangeAccepts(range, m[1])) problems.push(`${pkg.name} asks for ${dep}@${range}, which does not follow ^${m[1]}.0.0`);
    }
  }
  if (!new RegExp(`^## \\[${version.replace(/\./g, '\\.')}\\]`, 'm').test(changelog ?? '')) problems.push(`CHANGELOG.md has no "## [${version}]" section`);
  if (typeof codeOfConduct !== 'string' || codeOfConduct.trim() === '') problems.push('CODE_OF_CONDUCT.md is missing or empty');
  else if (codeOfConduct.includes(CONDUCT_PLACEHOLDER)) problems.push(`CODE_OF_CONDUCT.md still carries the placeholder ${CONDUCT_PLACEHOLDER}: put the maintainers' contact address in its place`);
  return problems;
}

/**
 * Publish order: a package comes after every sibling it depends on or peers on, so a registry never holds a package
 * whose sibling range cannot be satisfied yet. Ties keep directory order. A cycle is an error.
 */
export function publishOrder(pkgs) {
  const byName = new Map(pkgs.map((p) => [p.pkg.name, p]));
  const out = [], state = new Map();
  const visit = (p, path) => {
    if (state.get(p.pkg.name) === 'done') return;
    if (state.get(p.pkg.name) === 'active') throw new Error(`dependency cycle: ${[...path, p.pkg.name].join(' -> ')}`);
    state.set(p.pkg.name, 'active');
    for (const dep of Object.keys({ ...p.pkg.dependencies, ...p.pkg.peerDependencies })) if (byName.has(dep)) visit(byName.get(dep), [...path, p.pkg.name]);
    state.set(p.pkg.name, 'done');
    out.push(p);
  };
  for (const p of pkgs) visit(p, []);
  return out;
}

/**
 * Peers declared on packages outside `names`, as two Maps name -> range: `required` and `optional`
 * (peerDependenciesMeta[name].optional). A peer that one package needs and another marks optional is required.
 */
export function peerSets(manifests, names) {
  const required = new Map(), optional = new Map();
  for (const pkg of manifests) {
    for (const [name, range] of Object.entries(pkg.peerDependencies ?? {})) {
      if (names.has(name)) continue;
      if (pkg.peerDependenciesMeta?.[name]?.optional) { if (!required.has(name)) optional.set(name, range); }
      else { required.set(name, range); optional.delete(name); }
    }
  }
  return { required, optional };
}
