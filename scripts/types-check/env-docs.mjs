/**
 * env-docs — every environment variable the core reads is documented, and nothing else is.
 *
 *  A switch that is read but not documented cannot be found by the person who has to set it; a name that is documented
 *  but not read is worse — a host sets it and believes something is on. Both directions are checked, against both
 *  documents that carry the table:
 *    docs/API.md              section "Environment variables"
 *    packages/core/README.md  section "Environment variables"
 *
 *  How the names are found in packages/core/src:
 *    envOf('NAME')                       → ACTIONGATE_NAME
 *    process.env.NAME                    → NAME
 *    process.env[`PREFIX_${role…}`]      → PREFIX_<ROLE> for every member of the ModelRole union
 *  Any other computed read fails the check: a variable this script cannot name is one the documents cannot list.
 *
 *  Run (repo root): node scripts/types-check/env-docs.mjs      Output 'N/N PASS' + exit 0/1.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, relative } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = join(root, 'packages', 'core', 'src');

let pass = 0, tot = 0;
const chk = (label, ok, detail = '') => { tot++; if (ok) pass++; console.log(`  ${ok ? '✅' : '❌'} ${label}${detail ? '   → ' + detail : ''}`); };

const walk = (dir) => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') ? [p] : []; });
/** Source text without comments, so a name that is only mentioned is not counted as read. String contents are kept. */
function code(src) {
  let out = '', i = 0, quote = null;
  while (i < src.length) {
    const c = src[i], d = src[i + 1];
    if (quote) { out += c; if (c === '\\') { out += d ?? ''; i += 2; continue; } if (c === quote) quote = null; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; out += c; i++; continue; }
    if (c === '/' && d === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { i = src.indexOf('*/', i + 2); i = i < 0 ? src.length : i + 2; continue; }
    out += c; i++;
  }
  return out;
}

const read = new Map(); // name → files that read it
const unnamed = [];
const note = (name, file) => { const l = read.get(name); if (l) { if (!l.includes(file)) l.push(file); } else read.set(name, [file]); };
let roles = [];
for (const file of walk(SRC)) {
  const rel = relative(root, file);
  const text = code(readFileSync(file, 'utf8'));
  const union = text.match(/export type ModelRole\s*=\s*([^;]+);/);
  if (union) roles = [...union[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1].toUpperCase());
  for (const m of text.matchAll(/\benvOf\(\s*'([A-Z0-9_]+)'\s*\)/g)) note(`ACTIONGATE_${m[1]}`, rel);
  for (const m of text.matchAll(/process\.env\.([A-Za-z_][A-Za-z0-9_]*)/g)) note(m[1], rel);
  for (const m of text.matchAll(/process\.env\[([^\]]*)\]/g)) {
    const arg = m[1].trim();
    const byRole = arg.match(/^`([A-Z0-9_]+)\$\{role\.toUpperCase\(\)\}`$/);
    if (byRole) note(`${byRole[1]}<ROLE>`, rel);
    else if (!/^`ACTIONGATE_\$\{name\}`$/.test(arg)) unnamed.push(`${rel}: process.env[${arg}]`); // envOf's own lookup is the one generic read
  }
  for (const m of text.matchAll(/\benvOf\(\s*(?!')([^)]*)\)/g)) if (m[1].trim() !== 'name: string') unnamed.push(`${rel}: envOf(${m[1].trim()})`);
}
for (const [name, files] of [...read]) {
  if (!name.endsWith('<ROLE>')) continue;
  read.delete(name);
  for (const r of roles) read.set(name.replace('<ROLE>', r), files);
}

console.log('[1] the core reads only variables this check can name');
chk('no computed environment read besides envOf and the per-role model name', unnamed.length === 0, unnamed.join(' · '));
chk('the ModelRole union was found (per-role names are expanded from it)', roles.length > 0, roles.join(', '));
chk('only one prefix of its own: every non-provider name starts with ACTIONGATE_', [...read.keys()].every((n) => n.startsWith('ACTIONGATE_') || /^(ANTHROPIC|OPENAI)_/.test(n)), [...read.keys()].filter((n) => !n.startsWith('ACTIONGATE_') && !/^(ANTHROPIC|OPENAI)_/.test(n)).join(', '));

/** Names in the first column of the table under the heading "Environment variables" */
function documented(path) {
  const md = readFileSync(join(root, path), 'utf8');
  const at = md.search(/^## Environment variables\s*$/m);
  if (at < 0) return null;
  const rest = md.slice(at).split('\n').slice(1);
  const end = rest.findIndex((l) => /^## /.test(l));
  const names = new Set();
  for (const line of (end < 0 ? rest : rest.slice(0, end))) {
    if (!line.startsWith('|')) continue;
    const first = line.split('|')[1] ?? '';
    for (const m of first.matchAll(/`([A-Z][A-Z0-9_]+)(?:=[^`]*)?`/g)) names.add(m[1]);
  }
  return names;
}

let n = 2;
for (const doc of ['docs/API.md', 'packages/core/README.md']) {
  console.log(`[${n++}] ${doc}`);
  const names = documented(doc);
  chk('has an "Environment variables" table', !!names && names.size > 0);
  if (!names) continue;
  const missing = [...read.keys()].filter((v) => !names.has(v)).sort();
  const ghosts = [...names].filter((v) => !read.has(v)).sort();
  chk(`every variable the core reads is listed (${read.size})`, missing.length === 0, missing.map((v) => `${v} (${read.get(v).join(', ')})`).join(' · '));
  chk('no listed variable is one the core does not read', ghosts.length === 0, ghosts.join(' · '));
}

console.log(`\n${pass}/${tot} PASS`);
process.exit(pass === tot ? 0 : 1);
