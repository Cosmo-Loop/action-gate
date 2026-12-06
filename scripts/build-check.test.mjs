// Import detection of scripts/build-check.mjs, run against small fixture packages: every way a module can be loaded is seen,
//  and prose in comments or strings is not mistaken for an import.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'build-check.mjs');

function check(files, pkgExtra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'build-check-'));
  try {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({
      main: 'dist/index.js', types: 'dist/index.d.ts', files: ['dist'], scripts: { build: 'tsc' },
      dependencies: { axios: '1' }, devDependencies: { '@types/node': '22' }, ...pkgExtra,
    }));
    writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({ compilerOptions: { rootDir: 'src', outDir: 'dist', declaration: true, types: ['node'] } }));
    for (const [f, text] of Object.entries(files)) writeFileSync(join(dir, 'src', f), text);
    const r = spawnSync(process.execPath, [SCRIPT, '--package', dir], { encoding: 'utf8' });
    return { status: r.status, out: r.stdout + r.stderr };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('a clean package passes', () => {
  const r = check({ 'index.ts': "import axios from 'axios';\nimport { readFileSync } from 'node:fs';\nexport * from './b';\n", 'b.ts': 'export const b = 1;\n' });
  assert.equal(r.status, 0, r.out);
});

test('prose that mentions import and from is not an import', () => {
  const r = check({ 'index.ts': [
    '/** the importer reads rows from "a file" */',
    '// see export of foo from "bar"',
    '// To use it: import the gate from "@cosmo-loop/action-gate"',
    "const s = 'import x from \"left-pad\"';",
    'export const v = s;',
  ].join('\n') });
  assert.equal(r.status, 0, r.out);
});

for (const [label, code, spec] of [
  ['a dynamic import', "export async function a() { return import('lodash'); }", 'lodash'],
  ['require with a space', "export const p = require ('left-pad');", 'left-pad'],
  ['require with a template literal', 'export const p = require(`pg`);', 'pg'],
  ['import = require', "import pg = require('pg');\nexport const p = pg;", 'pg'],
  ['an import type', "export type T = typeof import('zod');", 'zod'],
]) {
  test(`${label} of an undeclared package is a violation`, () => {
    const r = check({ 'index.ts': code });
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, new RegExp(`undeclared/external package import → ${spec}`));
  });
}

test('a computed specifier cannot be checked and is a violation', () => {
  const r = check({ 'index.ts': 'export async function a(name: string) { return import(name); }' });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /computed import\/require specifier/);
});

test('a peer dependency counts as declared; an import escaping src does not', () => {
  assert.equal(check({ 'index.ts': "import { newEnforcer } from 'casbin';\nexport const e = newEnforcer;" }, { peerDependencies: { casbin: '5' } }).status, 0);
  const r = check({ 'index.ts': "export * from '../../other/src/x';" });
  assert.equal(r.status, 1);
  assert.match(r.out, /relative import escapes src/);
});
