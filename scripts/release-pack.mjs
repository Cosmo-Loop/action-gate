#!/usr/bin/env node
// release-pack — run by the release workflow after `npm run build`: refuse the tag unless every version matches it and
//  the code of conduct names a real contact (scripts/release-lib.mjs), then pack each published package in dependency order into <out>/ and write
//  <out>/publish-order.txt (one `name version file` line per package) for the publish job, which has no checkout.
//  --ignore-scripts: the tarball holds what was just built and verified; nothing is rebuilt while packing.
//  Usage: node scripts/release-pack.mjs <tag> <out>        e.g. node scripts/release-pack.mjs v1.0.0 tarballs
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publishedPackages, publishOrder, releaseProblems } from './release-lib.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const [tag, outArg] = process.argv.slice(2);
if (!tag || !outArg) { console.error('usage: node scripts/release-pack.mjs <tag> <out>'); process.exit(2); }

const pkgs = publishedPackages(root);
const problems = releaseProblems({
  tag, pkgs,
  rootPkg: JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')),
  changelog: readFileSync(join(root, 'CHANGELOG.md'), 'utf8'),
  codeOfConduct: existsSync(join(root, 'CODE_OF_CONDUCT.md')) ? readFileSync(join(root, 'CODE_OF_CONDUCT.md'), 'utf8') : undefined,
});
if (problems.length) {
  console.error(`release-pack: ${tag} cannot be released:\n` + problems.map((p) => `  - ${p}`).join('\n'));
  process.exit(1);
}

const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const lines = [];
for (const { dir, pkg } of publishOrder(pkgs)) {
  const [{ filename }] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', out], { cwd: join(root, dir), encoding: 'utf8' }));
  lines.push(`${pkg.name} ${pkg.version} ${filename}`);
  console.log(`packed ${pkg.name}@${pkg.version} -> ${filename}`);
}
writeFileSync(join(out, 'publish-order.txt'), lines.join('\n') + '\n');
console.log(`release-pack: ${lines.length} packages for ${tag}, publish order in ${join(outArg, 'publish-order.txt')}`);
