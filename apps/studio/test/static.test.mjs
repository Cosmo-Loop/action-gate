/**
 * Static checks on what the Studio ships: one product name, an English document, no third-party requests
 * at runtime, and onboarding steps that work from a fresh clone. No browser, server or build needed.
 *   node apps/studio/test/static.test.mjs
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const studio = fileURLToPath(new URL('..', import.meta.url));
const mcp = fileURLToPath(new URL('../../mcp-kb', import.meta.url));
const read = (p) => readFileSync(p, 'utf8');
// Built from escapes so this file does not match its own checks.
const NON_ENGLISH = new RegExp('[\\u3131-\\u318E\\uAC00-\\uD7A3\\u3400-\\u4DBF\\u4E00-\\u9FFF]', 'u');
const OTHER_NAME = new RegExp(['Cosmo', 'Studio'].join('\\s+'), 'i');

/** Every text file the two apps ship from source (no dependencies, no build output, no binary assets). */
function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(tsx?|mjs|js|json|css|html|md|svg)$/.test(name)) out.push(p);
  }
  return out;
}

test('index.html declares English and the product name used everywhere else', () => {
  const html = read(join(studio, 'index.html'));
  assert.match(html, /<html lang="en">/);
  assert.match(html, /<title>ActionGate Studio<\/title>/);
});

test('the Studio requests nothing from third-party hosts at runtime', () => {
  const files = [join(studio, 'index.html'), ...sourceFiles(join(studio, 'src'))];
  for (const f of files) {
    const s = read(f);
    assert.doesNotMatch(s, /fonts\.googleapis\.com|fonts\.gstatic\.com/, f);
    assert.doesNotMatch(s, /<link[^>]+href="https?:\/\//, f);
    assert.doesNotMatch(s, /@import\s+(url\()?['"]?https?:/, f);
  }
});

test('no second product name for the operator UI', () => {
  for (const f of [...sourceFiles(studio), ...sourceFiles(mcp)]) assert.doesNotMatch(read(f), OTHER_NAME, f);
});

test('shipped sources are English (no Hangul or Han characters)', () => {
  for (const f of [...sourceFiles(studio), ...sourceFiles(mcp)]) {
    const m = read(f).match(NON_ENGLISH);
    assert.equal(m, null, `${f}: '${m?.[0]}'`);
  }
});

test('the run instructions build the core and create the server config before starting the server', () => {
  for (const readme of [join(studio, 'README.md'), join(mcp, 'README.md')]) {
    const s = read(readme);
    const section = s.slice(s.indexOf('## Running from the repository root'));
    const delegates = section.includes('../server/README.md#running-from-the-repository-root');
    const inline = /npm run build\b[\s\S]*actiongate\.sources\.example\.json[\s\S]*npm run studio:server/.test(section);
    assert.ok(delegates || inline, `${readme}: starts the server without building the core or creating its config`);
  }
});

const src = (rel) => read(join(studio, 'src', rel));
const studioSources = () => [join(studio, 'index.html'), join(studio, 'vite.config.ts'), ...sourceFiles(join(studio, 'src'))].map(read).join('\n');

test('every shipped public asset is referenced (no dead brand files)', () => {
  const all = studioSources();
  const walk = (d, base = '') => readdirSync(d).flatMap((n) => statSync(join(d, n)).isDirectory() ? walk(join(d, n), `${base}${n}/`) : [`${base}${n}`]);
  for (const f of walk(join(studio, 'public'))) assert.ok(all.includes(`/${f}`), `public/${f} is never referenced`);
});

test('no partition names of a particular deployment are built into the UI', () => {
  const all = sourceFiles(join(studio, 'src')).map(read).join('\n');
  assert.doesNotMatch(all, /['"](cosmo|df|wms)['"]/, 'a hard-coded partition name');
  assert.doesNotMatch(all, /--color-p-/, 'per-partition colour tokens');
  assert.doesNotMatch(all, /PARTITION_COLOR\b/);
});

test('every colour utility used in the UI has a theme token (no class that silently generates nothing)', () => {
  const css = src('index.css');
  const tokens = new Set([...css.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const builtin = new Set(['transparent', 'current', 'inherit', 'white', 'black']);
  const all = sourceFiles(join(studio, 'src')).filter((f) => f.endsWith('.tsx')).map(read).join('\n');
  for (const m of all.matchAll(/(?<![\w-])(?:text|bg|border|border-l)-([a-z]+)(?:\/\d+)?(?![\w-])/g)) {
    const c = m[1];
    if (['xs', 'sm', 'md', 'lg', 'xl', 'left', 'right', 'center', 'b', 't', 'l', 'r', 'x', 'y', 'collapse', 'none', 'solid', 'dashed'].includes(c)) continue;
    assert.ok(tokens.has(c) || builtin.has(c), `${m[0]} has no --color-${c} token`);
  }
});

test('input hints match the key handling (Enter sends, Shift+Enter is a new line)', () => {
  for (const f of ['screens/Dev.tsx', 'screens/Agent.tsx']) {
    const s = src(f);
    if (!/ctrlKey|metaKey/.test(s)) assert.doesNotMatch(s, /Ctrl\+Enter/, f);
  }
});

test('promotion to VERIFIED, every destructive action and a forced re-extraction ask first', () => {
  const gated = [['screens/Nodes.tsx', 'verify.mutate('], ['screens/Nodes.tsx', 'unverify.mutate('], ['screens/Pipeline.tsx', 'run.mutate(items)'], ['screens/Nodes.tsx', 'purge.mutate('], ['screens/Pipeline.tsx', 'cancelAll.mutate('], ['screens/Pipeline.tsx', 'run.mutate('], ['screens/Pipeline.tsx', 'force: true })'], ['screens/Pipeline.tsx', 'runAll.mutate(d)'], ['screens/Pipeline.tsx', 'runAll.mutate(undefined)']];
  for (const [f, call] of gated) {
    const lines = src(f).split('\n').filter((l) => l.includes(call));
    assert.ok(lines.length > 0, `${f}: ${call} not found`);
    for (const l of lines) assert.match(l, /confirm/i, `${f}: ${call} without a confirmation`);
  }
  // the inherit card sends only the opened and ticked candidates, asks with the shared text naming them, and holds the list still while it is open
  const pipe = src('screens/Pipeline.tsx');
  assert.ok(pipe.split('\n').some((l) => l.includes('run.mutate(items)') && l.includes('inheritMessage(source, items.map(')), 'inherit verification asks with inheritMessage over the candidates it sends');
  // a tick keeps the candidate as listed at that moment, and the request is built from the ticks whose body was opened and is still the one listed
  assert.ok(pipe.includes('useState<Map<string, InheritCandidate>>') && pipe.includes('const items = inheritItems(ticked.values(), opened);'), 'only opened and ticked candidates are sent, with the fingerprint of the body shown');
  assert.match(pipe, /refetchInterval: open \? false : 15000/, 'the candidate list does not refresh under the person while it is open');
  assert.doesNotMatch(pipe, /digest/, 'no candidate-set digest: each node is named with its own fingerprint');
});

test('every mutation is labelled so its failure notice says what failed', () => {
  for (const f of ['screens/Nodes.tsx', 'screens/Pipeline.tsx']) {
    const s = src(f);
    const n = (s.match(/useMutation\(\{/g) || []).length;
    const labelled = (s.match(/useMutation\(\{\s*meta: \{ label: '[^']+' \}/g) || []).length;
    assert.equal(labelled, n, `${f}: ${n - labelled} unlabelled mutation(s)`);
  }
});

test('third-party icon paths carry their licence notice', () => {
  const ui = src('components/ui.tsx');
  assert.match(ui, /Lucide/);
  assert.match(ui, /ISC License/);
  assert.match(ui, /Cole Bemis/);
});
