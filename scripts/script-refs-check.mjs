#!/usr/bin/env node
// script-refs-check — every run instruction in the repository names something that exists.
//  A newcomer copies the commands that documents, file headers and error messages print. This check finds two kinds
//  of instruction that no longer work:
//    - `npm run <name>` where <name> is neither a script of the root package.json nor a script of the nearest
//      package.json above the file (a workspace README may name its own scripts). A line that selects a workspace
//      (`--workspace`, `-w`) is left alone;
//    - `ts-node` (the repository runs TypeScript with `npx tsx <file>`; ts-node is not a dependency).
//  Files: `git ls-files` (Markdown, TypeScript, JavaScript, YAML, package.json, shell). CHANGELOG.md is history, and other
//  JSON files are data (a sample configuration may name the commands of a repository it manages), so both are skipped;
//  so are this check and its test, which have to spell out the very instructions they look for.
//  Usage: node scripts/script-refs-check.mjs [--root <dir>]
//  Prints every stale reference as `file:line: …` and a count line; exit 1 when any is found, 2 on a usage error.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const at = argv.indexOf('--root');
if (at >= 0 && !argv[at + 1]) { console.error('script-refs-check: --root needs a directory'); process.exit(2); }
const ROOT = resolve(at >= 0 ? argv[at + 1] : join(dirname(fileURLToPath(import.meta.url)), '..'));
if (!existsSync(join(ROOT, 'package.json'))) { console.error(`script-refs-check: no package.json in ${ROOT}`); process.exit(2); }

const TEXT = /\.(md|ts|tsx|mts|cts|js|mjs|cjs|ya?ml|sh)$|(^|\/)(package\.json|pre-push)$/;
const SKIP = /^(CHANGELOG\.md|package-lock\.json|scripts\/script-refs-check(\.test)?\.mjs)$|(^|\/)(node_modules|dist)\//;
let files;
try {
  files = execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0');
} catch { console.error(`script-refs-check: ${ROOT} is not a git checkout`); process.exit(2); }
files = files.filter((f) => f && TEXT.test(f) && !SKIP.test(f) && existsSync(join(ROOT, f)));

const scriptsCache = new Map();
const scriptsOf = (dir) => {
  if (!scriptsCache.has(dir)) {
    const p = join(ROOT, dir, 'package.json');
    let names = null;
    if (existsSync(p)) { try { names = new Set(Object.keys(JSON.parse(readFileSync(p, 'utf8')).scripts ?? {})); } catch { names = new Set(); } }
    scriptsCache.set(dir, names);
  }
  return scriptsCache.get(dir);
};
const rootScripts = scriptsOf('');
// The scripts of the nearest package.json above `file`, below the root (null when there is none).
const nearest = (file) => {
  for (let d = dirname(file); d && d !== '.'; d = dirname(d)) { const s = scriptsOf(d); if (s) return s; }
  return null;
};

const RUN = /\bnpm\s+run(?:\s+-s|\s+--silent)?\s+([A-Za-z0-9][\w:.-]*)/g;
const hits = [];
for (const f of files) {
  const lines = readFileSync(join(ROOT, f), 'utf8').split('\n');
  const own = f.endsWith('package.json') ? scriptsOf(dirname(f) === '.' ? '' : dirname(f)) : nearest(f);
  lines.forEach((line, i) => {
    if (/\bts-node\b/.test(line)) hits.push(`${f}:${i + 1}: ts-node is not a dependency; run TypeScript with \`npx tsx <file>\`: ${line.trim().slice(0, 100)}`);
    if (/(^|\s)(--workspace|-w)(\s|=)/.test(line)) return;
    for (const m of line.matchAll(RUN)) {
      const name = m[1].replace(/[.:]+$/, '');
      if (rootScripts.has(name) || own?.has(name)) continue;
      hits.push(`${f}:${i + 1}: \`npm run ${name}\` is not a script of the root package.json${own ? ' or of the nearest package.json' : ''}`);
    }
  });
}
for (const h of hits) console.error(h);
console.log(`script refs: ${files.length} files, ${hits.length} stale reference${hits.length === 1 ? '' : 's'}`);
process.exit(hits.length ? 1 : 0);
