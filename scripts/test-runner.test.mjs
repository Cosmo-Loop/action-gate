// The verdict rules of scripts/test-all.mjs: what a suite's output and exit mean, filters, time-outs, leftover processes,
//  and the check that every test file in the tree is registered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { SUITES, NOT_SUITES } from './test-all.mjs';
import { verdict, parsePassLine, runCommand, selectSuites, findTestFiles, unregisteredFiles } from './test-runner.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const ok = (out, extra = {}) => ({ code: 0, out, ...extra });

test('a plain suite passes only with a positive, complete N/N PASS and exit 0', () => {
  assert.equal(verdict({}, ok('a\n12/12 PASS\n')).status, 'PASS');
  assert.equal(verdict({}, ok('0/0 PASS')).status, 'FAIL', '0/0 checks nothing');
  assert.equal(verdict({}, ok('all good')).status, 'FAIL', 'no count');
  assert.equal(verdict({}, ok('ran on 12/12 fixtures? no: 3 of 9 failed')).status, 'FAIL', 'a bare a/b is not a count');
  assert.equal(verdict({}, ok('/tmp/8/432bce3e\n')).status, 'FAIL', 'digits in a path are not a count');
  assert.equal(verdict({}, ok('11/12 PASS')).status, 'FAIL');
  assert.equal(verdict({}, { code: 1, out: '12/12 PASS' }).status, 'FAIL', 'a non-zero exit fails whatever the count');
  assert.deepEqual(parsePassLine('3/3 PASS\nlater 5/6 PASS'), { pass: 5, total: 6 }, 'the last count wins');
});

test('a node:test suite needs at least one test, no failure and no skipped, todo or cancelled test', () => {
  const tap = (o) => `# tests ${o.tests}\n# pass ${o.pass}\n# fail ${o.fail ?? 0}\n# cancelled ${o.cancelled ?? 0}\n# skipped ${o.skipped ?? 0}\n# todo ${o.todo ?? 0}\n`;
  assert.equal(verdict({ test: true }, ok(tap({ tests: 4, pass: 4 }))).status, 'PASS');
  assert.equal(verdict({ test: true }, ok('')).status, 'FAIL', 'an empty file prints no summary when run directly');
  assert.equal(verdict({ test: true }, ok(tap({ tests: 0, pass: 0 }))).status, 'FAIL');
  assert.equal(verdict({ test: true }, ok(tap({ tests: 2, pass: 0, skipped: 2 }))).status, 'FAIL', 'all skipped');
  assert.equal(verdict({ test: true }, ok(tap({ tests: 3, pass: 2, todo: 1 }))).status, 'FAIL');
  assert.equal(verdict({ test: true, allowSkip: true }, ok(tap({ tests: 3, pass: 2, skipped: 1 }))).status, 'PASS');
  assert.equal(verdict({ test: true }, ok(tap({ tests: 3, pass: 2, fail: 1 }))).status, 'FAIL');
});

test('an empty node:test file run the way test-all runs it fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tr-'));
  try {
    writeFileSync(join(dir, 'empty.test.mjs'), '');
    const run = await runCommand(process.execPath, ['--test-reporter=tap', join(dir, 'empty.test.mjs')], { cwd: dir });
    assert.equal(verdict({ test: true }, run).status, 'FAIL');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a hung suite is killed at its time limit, with its children, and says so', async () => {
  const t0 = Date.now();
  const run = await runCommand(process.execPath, ['-e', "require('child_process').spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'inherit' }); setInterval(() => {}, 1000)"], { timeoutMs: 800 });
  assert.ok(Date.now() - t0 < 6000, 'returned soon after the limit');
  const v = verdict({}, run);
  assert.equal(v.status, 'FAIL');
  assert.match(v.reason, /timed out after/);
});

test('a suite that exits while a child still holds its output open does not hang the runner', async () => {
  const t0 = Date.now();
  const run = await runCommand(process.execPath, ['-e', "require('child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { stdio: 'inherit' }).unref(); console.log('1/1 PASS')"], { timeoutMs: 30000, graceMs: 500 });
  assert.ok(Date.now() - t0 < 10000, 'did not wait for the grandchild');
  const v = verdict({}, run);
  assert.equal(v.status, 'FAIL');
  assert.match(v.reason, /still held its output open/);
});

test('a filter that selects nothing is reported, never an empty pass', () => {
  const suites = [{ name: 'ingest', domain: 'core', kind: 'ts' }, { name: 'mes-demo', domain: 'MES', kind: 'node' }];
  assert.deepEqual(selectSuites(suites, ['no-such-suite']).unknown, ['no-such-suite']);
  assert.deepEqual(selectSuites(suites, ['ingest', 'nope']).unknown, ['nope']);
  assert.equal(selectSuites(suites, ['mes']).selected.length, 1);
  assert.equal(selectSuites(suites, []).selected.length, 2);
  const r = spawnSync(process.execPath, [join(ROOT, 'scripts/test-all.mjs'), 'no-such-suite'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /unknown suite filter: no-such-suite/);
});

test('every test file in a tree must be registered or listed with a reason', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tr-tree-'));
  try {
    const put = (p) => { mkdirSync(join(dir, dirname(p)), { recursive: true }); writeFileSync(join(dir, p), ''); };
    ['apps/a/test/x.test.ts', 'examples/guard/g.ts', 'examples/mes/host/server.mjs', 'examples/mes/test/m.test.mjs',
      'node_modules/z/q.test.mjs', 'scripts/s.test.mjs', 'examples/README.md'].forEach(put);
    assert.deepEqual(findTestFiles(dir), ['apps/a/test/x.test.ts', 'examples/guard/g.ts', 'examples/mes/test/m.test.mjs', 'scripts/s.test.mjs']);
    assert.deepEqual(unregisteredFiles(dir, [{ file: 'examples/guard/g.ts' }], { 'scripts/s.test.mjs': 'why' }), ['apps/a/test/x.test.ts', 'examples/mes/test/m.test.mjs']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the repository itself has no unregistered test file, and every registered file exists', () => {
  assert.deepEqual(unregisteredFiles(ROOT, SUITES, NOT_SUITES), []);
  assert.deepEqual(SUITES.filter((s) => !existsSync(join(ROOT, s.file))).map((s) => s.file), []);
  assert.equal(new Set(SUITES.map((s) => s.name)).size, SUITES.length, 'suite names are unique');
});
