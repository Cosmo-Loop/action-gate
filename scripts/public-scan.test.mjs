// scripts/public-scan.mjs: the built-in patterns, file names, binary files, trees without git, independence from the current
//  directory, and the --history mode that finds what was removed from the tree but is still in a commit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync, execFileSync } from 'node:child_process';

const SCRIPT = process.env.PUBLIC_SCAN_SCRIPT || join(dirname(fileURLToPath(import.meta.url)), 'public-scan.mjs');
// a clean environment: no inherited git variables (a hook may set GIT_DIR) and only the patterns a case gives
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_') && k !== 'FORBIDDEN_PATTERNS' && k !== 'PUBLIC_SCAN_REQUIRE_PATTERNS'));
const scan = (args, { cwd = tmpdir(), env = {} } = {}) => spawnSync(process.execPath, [SCRIPT, ...args], { cwd, encoding: 'utf8', env: { ...baseEnv, FORBIDDEN_PATTERNS: 'acme-secret-corp', ...env } });
const tree = (files) => {
  const dir = mkdtempSync(join(tmpdir(), 'public-scan-'));
  for (const [p, body] of Object.entries(files)) { mkdirSync(join(dir, dirname(p)), { recursive: true }); writeFileSync(join(dir, p), body); }
  return dir;
};
const gitIn = (dir, ...argv) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', '-C', dir, ...argv], { env: baseEnv, stdio: 'pipe' });
// the patterns are assembled at run time so this file itself never matches them
const H = ['/ho', 'me/alice/'].join(''), MAC = ['/Us', 'ers/alice/'].join(''), WIN = ['C:', '/Us', 'ers/bob/x'].join('');
const MAIL = ['jane.doe', 'corp-mail.com'].join('@'), IP = ['192', '168', '0', '7'].join('.');

test('a tree without git is walked; .gitignore is honoured; every built-in pattern and file names are checked', () => {
  const dir = tree({
    '.gitignore': 'node_modules/\ndist/\n.env.*\n!.env.example\n',
    'a.md': `${MAC}proj\n`, 'b.md': `${WIN}\n`, 'c.md': `write to ${MAIL}\n`, 'd.md': `host ${IP}\n`,
    'fine.md': 'mail action-gate@example.com, pw123@git.example.com, user@db.internal, 10.0.0.1\n',
    'node_modules/x/leak.md': `${H}\n`, 'dist/leak.js': `${H}\n`, '.env.local': `${H}\n`, '.env.example': 'acme-secret-corp\n',
    'notes/acme-secret-corp.txt': 'clean\n',
  });
  try {
    const r = scan(['--root', dir]);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /not a git checkout/);
    for (const f of ['a.md:1', 'b.md:1', 'c.md:1', 'd.md:1', '.env.example:1', 'notes/acme-secret-corp.txt: (file name)']) assert.ok(r.stderr.includes(f), `${f} reported`);
    for (const f of ['fine.md', 'node_modules', 'dist/leak.js', '.env.local']) assert.ok(!r.stderr.includes(f), `${f} not reported`);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a binary file is scanned, not skipped', () => {
  const dir = tree({ 'img.png': Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0]), Buffer.from(`tEXt ${H}`)]) });
  try {
    const r = scan(['--root', dir]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /img\.png: \(binary content/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the conduct contact is allowed on its line of the root CODE_OF_CONDUCT.md and in the root README files, and nowhere else', () => {
  const contact = `- **Privately, to the maintainers:** write to ${MAIL}.\n`;
  const ok = tree({ 'CODE_OF_CONDUCT.md': `# Code of Conduct\n\n${contact}` });
  const elsewhere = tree({ 'CODE_OF_CONDUCT.md': `# Code of Conduct\n\n${contact}`, 'docs/GUIDE.md': `ask ${MAIL}\n`, 'docs/CODE_OF_CONDUCT.md': contact, 'docs/README.md': `ask ${MAIL}\n` });
  // the two root README files give the declared contact as the project's contact; any other address there is still a hit,
  // and so is the address when no CODE_OF_CONDUCT.md declares it
  const OTHER = ['john.roe', 'corp-mail.com'].join('@');
  const readme = tree({ 'CODE_OF_CONDUCT.md': `# Code of Conduct\n\n${contact}`, 'README.md': `Contact: ${MAIL}\n`, 'README.ko.md': `contact ${MAIL}\n` });
  const readmeOther = tree({ 'CODE_OF_CONDUCT.md': `# Code of Conduct\n\n${contact}`, 'README.md': `Contact: ${MAIL} or ${OTHER}\n` });
  const undeclared = tree({ 'README.md': `Contact: ${MAIL}\n` });
  const otherLine = tree({ 'CODE_OF_CONDUCT.md': `# Code of Conduct\n\n- **Privately, to the maintainers:** see the repository.\nmail ${MAIL}\n` });
  try {
    assert.equal(scan(['--root', ok]).status, 0);
    const r = scan(['--root', elsewhere]);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('docs/GUIDE.md:1') && r.stderr.includes('docs/CODE_OF_CONDUCT.md:1') && r.stderr.includes('docs/README.md:1'), r.stderr);
    assert.equal(scan(['--root', readme]).status, 0, 'the declared contact in the root README files');
    const o = scan(['--root', readmeOther]); assert.equal(o.status, 1); assert.ok(o.stderr.includes('README.md:1'), o.stderr);
    assert.equal(scan(['--root', undeclared]).status, 1, 'an address in a README that no CODE_OF_CONDUCT.md declares');
    assert.ok(!/^CODE_OF_CONDUCT\.md:/m.test(r.stderr), r.stderr);
    assert.equal(scan(['--root', otherLine]).status, 1, 'an address that is not the declared contact is still a hit');
  } finally { for (const d of [ok, elsewhere, otherLine, readme, readmeOther, undeclared]) rmSync(d, { recursive: true, force: true }); }
});

test('Hangul, Han and kana are refused in files that must be English, allowed in README.ko.md, docs/ko/, fixtures and Markdown code spans', () => {
  const ko = String.fromCharCode(0xd55c, 0xad6d, 0xc5b4); // three Hangul syllables, written as code points so this file stays English
  const han = String.fromCharCode(0x4e2d, 0x6587); // two Han ideographs
  const kana = String.fromCharCode(0x30ab, 0x30ca); // two katakana
  const dir = tree({ 'package.json': `{"description":"${ko}"}`, '.github/workflows/ci.yml': `- name: ${ko}\n`, 'docs/A.md': `${han}\n`, 'docs/B.md': 'the marker `' + ko + '` is quoted as a literal\n', 'scripts/c.mjs': '// `' + ko + '`\n', 'scripts/b.mjs': `// ${kana}\n`, 'docs/ko/OVERVIEW.md': `# ${ko}\n`, 'docs/C.md': `[${ko}](ko/OVERVIEW.md) is the translation in docs/ko/\n`, 'README.ko.md': ko, 'examples/x/fixture.md': ko, 'README.md': `[${ko} README](README.ko.md)\n` });
  try {
    const r = scan(['--root', dir]);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /package\.json:1: Hangul\/Han\/kana/);
    assert.match(r.stderr, /ci\.yml:1: Hangul\/Han\/kana/);
    assert.match(r.stderr, /docs\/A\.md:1: Hangul\/Han\/kana/);
    assert.match(r.stderr, /scripts\/b\.mjs:1: Hangul\/Han\/kana/);
    // a code span in a Markdown document may quote a literal in another script; a script file has no such allowance
    assert.doesNotMatch(r.stderr, /docs\/B\.md/);
    assert.match(r.stderr, /scripts\/c\.mjs:1: Hangul\/Han\/kana/);
    assert.doesNotMatch(r.stderr, /README|fixture/);
    // the Korean mirror of the overview lives under docs/ko/, and an English document may name it in Korean on the line that links to it
    assert.doesNotMatch(r.stderr, /docs\/ko\/|docs\/C\.md/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the result does not depend on the current directory', () => {
  const dir = tree({ 'pkg/sub/a.md': 'clean\n', 'top.md': `${H}\n` });
  try {
    gitIn(dir, 'init', '-q'); gitIn(dir, 'add', '-A'); gitIn(dir, 'commit', '-qm', 'init');
    const r = scan(['--root', dir], { cwd: join(dir, 'pkg', 'sub') });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /top\.md:1/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--history finds a pattern removed from the tree, in a blob, a path or a commit message, and lists identities', () => {
  const dir = tree({ 'a.md': 'acme-secret-corp lives here\n' });
  try {
    gitIn(dir, 'init', '-q'); gitIn(dir, 'add', '-A'); gitIn(dir, 'commit', '-qm', 'first');
    writeFileSync(join(dir, 'a.md'), 'clean now\n');
    gitIn(dir, 'add', '-A'); gitIn(dir, 'commit', '-qm', 'remove the name of acme-secret-corp');
    assert.equal(scan(['--root', dir]).status, 0, 'the tree is clean');
    const r = scan(['--root', dir, '--history']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /\(a\.md\):1: acme-secret-corp/);
    assert.match(r.stderr, /message:1: remove the name/);
    assert.match(r.stdout, /t <t@example\.com>/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--history: an identity is a hit when it matches a private pattern, unless it is the declared conduct contact', () => {
  const addr = 'acme-secret-corp@example.com'; // the private pattern, inside an address of a reserved domain
  const as = (dir, ...argv) => execFileSync('git', ['-c', 'user.name=Maintainer', '-c', `user.email=${addr}`, '-c', 'commit.gpgsign=false', '-C', dir, ...argv], { env: baseEnv, stdio: 'pipe' });
  const plain = tree({ 'a.md': 'clean\n' });
  const declared = tree({ 'a.md': 'clean\n', 'CODE_OF_CONDUCT.md': `- **Privately, to the maintainers:** write to ${addr}.\n` });
  try {
    for (const d of [plain, declared]) { as(d, 'init', '-q'); as(d, 'add', '-A'); as(d, 'commit', '-qm', 'first'); }
    const r = scan(['--root', plain, '--history']);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /identity: Maintainer <acme-secret-corp@example\.com>/);
    const ok = scan(['--root', declared, '--history']);
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    assert.match(ok.stdout, /Maintainer <acme-secret-corp@example\.com>/, 'the identity is still listed for review');
  } finally { for (const d of [plain, declared]) rmSync(d, { recursive: true, force: true }); }
});

test('usage errors exit 2: --history outside git, required patterns missing, a bad argument', () => {
  const dir = tree({ 'a.md': 'clean\n' });
  try {
    assert.equal(scan(['--root', dir, '--history']).status, 2);
    assert.equal(scan(['--root', dir], { env: { FORBIDDEN_PATTERNS: '', PUBLIC_SCAN_REQUIRE_PATTERNS: '1' } }).status, 2);
    assert.equal(scan(['--root', dir]).status, 0);
    assert.equal(scan(['--bogus']).status, 2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
