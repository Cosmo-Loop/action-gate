// scripts/script-refs-check.mjs: run instructions that name a missing root or workspace script, or ts-node, are found;
//  workspace-selecting lines, data JSON files and the changelog are left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'script-refs-check.mjs');
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
const repo = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'script-refs-'));
  for (const [p, body] of Object.entries(files)) { mkdirSync(join(dir, dirname(p)), { recursive: true }); writeFileSync(join(dir, p), body); }
  execFileSync('git', ['-C', dir, 'init', '-q'], { env: baseEnv });
  execFileSync('git', ['-C', dir, 'add', '-A'], { env: baseEnv });
  return dir;
};
const run = (dir) => spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8', env: baseEnv });
const pkg = (scripts) => JSON.stringify({ name: 'x', private: true, scripts });

test('a missing root script and ts-node are reported with file and line', () => {
  const dir = repo({
    'package.json': pkg({ build: 'tsc', 'studio:server': 'x' }),
    'README.md': 'npm run build\nnpm run -s studio:server\nnpm run dev:server\n',
    'examples/a.ts': '/*\n * Run: node -r ts-node/register/transpile-only examples/a.ts\n */\n',
    'src/err.ts': 'throw new Error("start it with `npm run dev:server`");\n',
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /README\.md:3: `npm run dev:server`/);
    assert.match(r.stderr, /examples\/a\.ts:2: ts-node/);
    assert.match(r.stderr, /src\/err\.ts:1: `npm run dev:server`/);
    assert.doesNotMatch(r.stderr, /README\.md:[12]:/);
    assert.match(r.stdout, /3 stale references/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a workspace file may name its own scripts; workspace-selecting lines, data JSON and the changelog are skipped', () => {
  const dir = repo({
    'package.json': pkg({ build: 'tsc' }),
    'apps/server/package.json': pkg({ dev: 'tsx watch' }),
    'apps/server/README.md': 'npm run dev\nnpm run dev --workspace other\nnpm run -w other start\n',
    'apps/server/sample.json': '{ "cmd": "npm run verify:boundary" }\n',
    'CHANGELOG.md': 'renamed `npm run dev:server` to `npm run studio:server`\n',
    'scripts/hook.sh': 'npm run build\n',
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /0 stale references/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the check itself and its test, which must spell the patterns they look for, are not reported', () => {
  const dir = repo({
    'package.json': pkg({ build: 'tsc' }),
    'scripts/script-refs-check.mjs': '// flags `ts-node` and `npm run dev:server`\n',
    'scripts/script-refs-check.test.mjs': "'Run: node -r ts-node/register examples/a.ts'; 'npm run dev:server';\n",
    'scripts/other.mjs': '// npm run dev:server\n',
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.doesNotMatch(r.stderr, /script-refs-check/);
    assert.match(r.stderr, /scripts\/other\.mjs:1: `npm run dev:server`/);
    assert.match(r.stdout, /1 stale reference\b/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a workspace script is not valid outside its workspace', () => {
  const dir = repo({
    'package.json': pkg({ build: 'tsc' }),
    'apps/server/package.json': pkg({ dev: 'tsx watch' }),
    'docs/A.md': 'npm run dev\n',
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /docs\/A\.md:1: `npm run dev` is not a script of the root package\.json$/m);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('usage errors exit 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'script-refs-'));
  try {
    assert.equal(run(dir).status, 2); // no package.json
    writeFileSync(join(dir, 'package.json'), pkg({}));
    assert.equal(run(dir).status, 2); // not a git checkout
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
