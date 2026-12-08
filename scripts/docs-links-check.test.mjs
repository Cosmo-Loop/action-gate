// scripts/docs-links-check.mjs: broken relative links and anchors are found with file and line; URLs, code blocks and
//  code spans are left alone; repeated headings get GitHub's numbered anchors; a git checkout is read through git (ignored
//  files do not count), anything else is walked without git.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'docs-links-check.mjs');
const tree = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'docs-links-'));
  for (const [p, body] of Object.entries(files)) { mkdirSync(join(dir, dirname(p)), { recursive: true }); writeFileSync(join(dir, p), body); }
  return dir;
};
const run = (dir) => spawnSync(process.execPath, [SCRIPT, '--root', dir], { encoding: 'utf8' });

test('links that resolve pass, including numbered anchors of repeated headings and directory targets', () => {
  const dir = tree({
    'README.md': '[design](docs/DESIGN.md#the-gate--its-rules) [again](docs/DESIGN.md#notes-1) [self](#top) [dir](docs/) [web](https://example.org/x.md#nope)\n# Top\n',
    'docs/DESIGN.md': '# Design\n## The gate — its rules\n## Notes\n## Notes\n',
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /4\/4 PASS/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a missing file, a missing heading and a link out of the repository are reported with file and line', () => {
  const dir = tree({
    'README.md': 'intro\n[gone](docs/GONE.md)\n[anchor](docs/A.md#no-such-heading)\n[out](../outside.md)\n',
    'docs/A.md': '# A\n',
  });
  try {
    const r = run(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /README\.md:2 → docs\/GONE\.md \(no such file\)/);
    assert.match(r.stdout, /README\.md:3 → docs\/A\.md#no-such-heading \(no such heading\)/);
    assert.match(r.stdout, /README\.md:4 → \.\.\/outside\.md \(leaves the repository\)/);
    assert.match(r.stdout, /0\/3 FAIL/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('fenced code, code spans and node_modules are not read as links; no link at all is a failure, not a pass', () => {
  const withCode = tree({
    'README.md': '```\n[x](missing.md)\n```\n`[y](missing.md)` and [ok](README.md)\n',
    'node_modules/pkg/README.md': '[broken](nowhere.md)\n',
  });
  const empty = tree({ 'README.md': 'no links here\n' });
  try {
    const r = run(withCode);
    assert.equal(r.status, 0, r.stdout);
    assert.match(r.stdout, /1\/1 PASS/);
    assert.equal(run(empty).status, 1);
  } finally { rmSync(withCode, { recursive: true, force: true }); rmSync(empty, { recursive: true, force: true }); }
});

test('in a git checkout only the Markdown the repository holds is read: ignored files do not count, new files do', () => {
  const dir = tree({
    'README.md': '[ok](README.md)\n',
    '.gitignore': 'notes/\n',
    'notes/local.md': '[broken](nowhere.md)\n',
    'docs/new.md': '[broken](gone.md)\n',
  });
  const git = (...args) => spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  try {
    assert.equal(git('init', '-q').status, 0);
    assert.equal(git('add', 'README.md', '.gitignore').status, 0);
    const r = run(dir);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, /docs\/new\.md:1/);            // not committed yet, not ignored: part of what would be published
    assert.doesNotMatch(r.stdout, /notes\/local\.md/);   // git-ignored: a developer's own file
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('usage errors exit 2', () => {
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--root'], { encoding: 'utf8' }).status, 2);
  assert.equal(spawnSync(process.execPath, [SCRIPT, '--root', join(tmpdir(), 'docs-links-no-such-dir')], { encoding: 'utf8' }).status, 2);
});
