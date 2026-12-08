// scripts/kb-consumer.mjs: a sources file can only create links inside the output directory, never deletes a real directory,
//  and a missing or malformed input ends with a message instead of a stack trace.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, lstatSync, readlinkSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT = process.env.KB_CONSUMER_SCRIPT || join(dirname(fileURLToPath(import.meta.url)), 'kb-consumer.mjs');
const run = (argv) => spawnSync(process.execPath, [SCRIPT, ...argv], { encoding: 'utf8' });

function sandbox(consumers) {
  const dir = mkdtempSync(join(tmpdir(), 'kb-consumer-'));
  mkdirSync(join(dir, 'kb', 'actiongate'), { recursive: true });
  mkdirSync(join(dir, 'kb', 'sop'), { recursive: true });
  writeFileSync(join(dir, 'sources.json'), JSON.stringify({ consumers }));
  return { dir, argv: ['--sources', join(dir, 'sources.json'), '--kb-root', join(dir, 'kb'), '--out', join(dir, 'out')] };
}

test('declared partitions become relative links inside the consumer directory; undeclared links are removed', () => {
  const s = sandbox({ c1: { partitions: ['actiongate', 'sop'] } });
  try {
    assert.equal(run(s.argv).status, 0);
    assert.ok(lstatSync(join(s.dir, 'out/c1/sop')).isSymbolicLink());
    assert.equal(readlinkSync(join(s.dir, 'out/c1/sop')), join('..', '..', 'kb', 'sop'));
    writeFileSync(join(s.dir, 'sources.json'), JSON.stringify({ consumers: { c1: { partitions: ['actiongate'] } } }));
    assert.equal(run(s.argv).status, 0);
    assert.equal(existsSync(join(s.dir, 'out/c1/sop')), false);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('a partition name that is a path is refused and nothing outside the output directory is touched', () => {
  const s = sandbox({ c1: { partitions: ['actiongate', '../../victim', '..', 'a/b'] } });
  try {
    mkdirSync(join(s.dir, 'victim', 'keep'), { recursive: true });
    writeFileSync(join(s.dir, 'victim', 'keep', 'file.txt'), 'data');
    const r = run(s.argv);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /not a plain directory name/);
    assert.ok(existsSync(join(s.dir, 'victim', 'keep', 'file.txt')), 'the real directory and its file are still there');
    assert.equal(lstatSync(join(s.dir, 'victim')).isSymbolicLink(), false);
    assert.ok(lstatSync(join(s.dir, 'out/c1/actiongate')).isSymbolicLink(), 'valid partitions are still linked');
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('a consumer id that is a path is refused', () => {
  const s = sandbox({ '../escape': { partitions: ['sop'] } });
  try {
    const r = run(s.argv);
    assert.equal(r.status, 1);
    assert.equal(existsSync(join(s.dir, 'escape')), false);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('a real directory where a link belongs is left alone', () => {
  const s = sandbox({ c1: { partitions: ['sop'] } });
  try {
    mkdirSync(join(s.dir, 'out/c1/sop'), { recursive: true });
    writeFileSync(join(s.dir, 'out/c1/sop/mine.md'), 'x');
    const r = run(s.argv);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /is not a link — left alone/);
    assert.ok(existsSync(join(s.dir, 'out/c1/sop/mine.md')));
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});

test('missing or malformed input ends with a message and exit 2, not a stack trace', () => {
  const s = sandbox({});
  try {
    for (const argv of [['--sources', join(s.dir, 'absent.json')], ['--sources'], ['--bogus', 'x']]) {
      const r = run(argv);
      assert.equal(r.status, 2, argv.join(' '));
      assert.match(r.stderr, /^kb-consumer: /);
      assert.doesNotMatch(r.stderr, /\n\s+at /, 'no stack trace');
    }
    writeFileSync(join(s.dir, 'bad.json'), '{');
    assert.equal(run(['--sources', join(s.dir, 'bad.json')]).status, 2);
  } finally { rmSync(s.dir, { recursive: true, force: true }); }
});
