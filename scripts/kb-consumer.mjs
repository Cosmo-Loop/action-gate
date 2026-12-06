#!/usr/bin/env node
/**
 * kb-consumer — a Studio tool (apps/server): materialise the consumer directories declared under `consumers` in the Studio
 *  sources file, as `<out>/<consumer id>/<partition>` symbolic links into the knowledge-base root.
 *  A consumer (a host that reads the knowledge base, e.g. through loadKB) subscribes to its own bundle directory only; it never
 *  sees the other partitions. The bundle lives outside the knowledge-base root because every directory inside that root is
 *  treated as a partition. The core does not need this tool.
 *
 *  Usage: node scripts/kb-consumer.mjs [--sources <file>] [--kb-root <dir>] [--out <dir>]
 *    --sources  the Studio sources file (default apps/server/actiongate.sources.json; start from actiongate.sources.example.json)
 *    --kb-root  the knowledge-base root (default ACTIONGATE_KB_ROOT, else .kb-local)
 *    --out      where the consumer directories are written (default .kb-consumer)
 *
 *  Consumer ids and partition names must be single directory names ([A-Za-z0-9._-], not '.' or '..'); anything else is refused,
 *  so a sources file can never make the tool write or delete outside <out>. Only symbolic links are ever replaced or removed:
 *  a real file or directory where a link belongs is left alone and reported.
 *  Exit: 0 done, 1 something was refused or skipped, 2 bad usage or an unreadable sources file.
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = 'usage: node scripts/kb-consumer.mjs [--sources <file>] [--kb-root <dir>] [--out <dir>]';
const args = process.argv.slice(2);
const fail = (msg) => { console.error(`kb-consumer: ${msg}\n${USAGE}`); process.exit(2); };
if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); process.exit(0); }
const KNOWN = ['--sources', '--kb-root', '--out'];
for (let i = 0; i < args.length; i += 2) {
  if (!KNOWN.includes(args[i])) fail(`unknown argument ${args[i]}`);
  if (args[i + 1] === undefined || args[i + 1].startsWith('--')) fail(`${args[i]} needs a value`);
}
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const sourcesFile = resolve(opt('--sources', resolve(ROOT, 'apps/server/actiongate.sources.json')));
const kbRoot = resolve(opt('--kb-root', process.env.ACTIONGATE_KB_ROOT || resolve(ROOT, '.kb-local')));
const out = resolve(opt('--out', resolve(ROOT, '.kb-consumer')));

if (!existsSync(sourcesFile)) fail(`sources file not found: ${sourcesFile} (copy apps/server/actiongate.sources.example.json, or pass --sources)`);
let raw;
try { raw = JSON.parse(readFileSync(sourcesFile, 'utf8')); } catch (e) { fail(`cannot read ${sourcesFile}: ${e.message}`); }
const consumers = Object.entries(raw?.consumers ?? {});
if (consumers.length === 0) { console.log(`no consumers defined in ${sourcesFile}`); process.exit(0); }

// one directory name, never a path: '.', '..', separators and anything outside the portable set are refused
const NAME = /^[A-Za-z0-9._-]+$/;
const isName = (s) => typeof s === 'string' && NAME.test(s) && s !== '.' && s !== '..';
const lexists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
let problems = 0;
const refuse = (msg) => { problems += 1; console.warn(`  ! ${msg}`); };

for (const [id, c] of consumers) {
  if (!isName(id)) { refuse(`consumer id ${JSON.stringify(id)} is not a plain directory name — skipped`); continue; }
  const parts = Array.isArray(c?.partitions) ? c.partitions : [];
  const want = new Set();
  for (const p of parts) {
    if (isName(p)) want.add(p);
    else refuse(`${id}: partition ${JSON.stringify(p)} is not a plain directory name — skipped`);
  }
  const dir = join(out, id);
  mkdirSync(dir, { recursive: true });
  // remove links that are no longer declared (links only; anything else in the bundle is not ours)
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (lstatSync(p).isSymbolicLink() && !want.has(e)) { rmSync(p); console.log(`  - ${id}/${e} (removed)`); }
  }
  for (const part of want) {
    const target = join(kbRoot, part);
    if (!existsSync(target)) { refuse(`${id}/${part}: partition directory missing (${target}) — skipped`); continue; }
    const link = join(dir, part);
    const rel = relative(dir, target);
    if (lexists(link)) {
      if (!lstatSync(link).isSymbolicLink()) { refuse(`${id}/${part}: ${link} exists and is not a link — left alone`); continue; }
      if (readlinkSync(link) === rel) { console.log(`  = ${id}/${part} → ${rel}`); continue; }
      rmSync(link);
    }
    symlinkSync(rel, link, 'dir');
    console.log(`  + ${id}/${part} → ${rel}`);
  }
  console.log(`consumer ${id}: ${[...want].join(', ') || '(no partitions)'}  (${dir})`);
}
process.exit(problems ? 1 : 0);
