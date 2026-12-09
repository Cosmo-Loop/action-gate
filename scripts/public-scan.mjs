#!/usr/bin/env node
// public-scan — refuse to publish text that matches forbidden patterns (customer names, internal hosts, personal paths).
//
//  What is scanned
//    default    every file of the working tree that would be published: `git ls-files` in a git checkout, otherwise (a source
//               archive, a ZIP download) a walk of the directory that skips what the root .gitignore ignores. File names are
//               scanned as well as contents; a binary file is scanned byte for byte (ASCII patterns still match inside it).
//    --history  every blob, path, commit message and author/committer identity reachable from any ref of the git repository,
//               so a name removed from the tree but still in an old commit is found before the history is pushed.
//               The English-only rule applies to the tree only. Identities are listed for review (an e-mail address in a commit is published with it) but do not fail the scan.
//  Patterns
//    built in   private IPv4 ranges; home-directory paths (Linux, macOS and Windows user profiles); e-mail
//               addresses outside reserved example domains (the contact the root CODE_OF_CONDUCT.md gives the maintainers is allowed there, and in the root README.md and README.ko.md, which give it as the project's contact); Hangul, Han or kana in files that must be English (workflows, scripts,
//               package manifests, licence files, contributor documents, docs/ and README.md; README.ko.md and docs/ko/ are the Korean
//               mirror, and a line that links to either may name it in Korean; in Markdown a code span may quote a literal in another script)
//    private    one regex per line (`#` comments) from a git-ignored `.forbidden-patterns` file at the repository root, or, in CI,
//               from the FORBIDDEN_PATTERNS secret (newline- or `;;`-separated). Without either the scan runs the built-ins and
//               says so; set PUBLIC_SCAN_REQUIRE_PATTERNS=1 to make that an error (the release workflow does).
//  Usage: node scripts/public-scan.mjs [--history] [--root <dir>]      (the default root is the repository this script is in)
//  Exit:  0 no hit · 1 hits · 2 usage error (e.g. --history outside a git repository, required patterns missing)
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, lstatSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const usage = 'usage: node scripts/public-scan.mjs [--history] [--root <dir>]';
const die = (msg) => { console.error(`public-scan: ${msg}\n${usage}`); process.exit(2); };
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--history') continue;
  if (args[i] === '--root' && args[i + 1] && !args[i + 1].startsWith('--')) { i++; continue; }
  die(`unknown or incomplete argument ${args[i]}`);
}
const history = args.includes('--history');
const rootArg = args.indexOf('--root');
const ROOT = resolve(rootArg >= 0 ? args[rootArg + 1] : join(dirname(fileURLToPath(import.meta.url)), '..'));

// the lockfile is registry metadata (package names and integrity hashes), everything else is scanned
const EXCLUDE = /(^|\/)package-lock\.json$/;
const BUILTIN = [
  String.raw`\b(10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})\b`,
  String.raw`(^|[^A-Za-z0-9_])/home/[a-z][a-z0-9_-]*/`,
  String.raw`(^|[^A-Za-z0-9_])/Users/[A-Za-z][A-Za-z0-9._-]*/`,
  String.raw`[A-Za-z]:[\\/]{1,2}Users[\\/]`,
  // an address with a user part, outside the reserved example, test and local domains
  String.raw`[A-Za-z0-9._%+-]+@(?!(?:[A-Za-z0-9-]+\.)*(?:example\.(?:com|org|net)|example|test|invalid|localhost|internal|local)\b)(?!users\.noreply\.github\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b`,
];
// Placeholder addresses used in fixtures of the reference host and the bench (documentation-style).
const ALLOW = [/\b10\.0\.0\.[12]\b/g];
// Files whose text is read by every newcomer or every user of a package: English only.
const ENGLISH_ONLY = /^(\.github\/|scripts\/|docs\/(?!ko\/)|README\.md$|CONTRIBUTING\.md$|SECURITY\.md$|CODE_OF_CONDUCT\.md$|CHANGELOG\.md$|(.*\/)?(LICENSE|NOTICE)$|(.*\/)?package\.json$)/;
// Hangul (jamo, compatibility jamo, syllables), Han (CJK ideographs, extension A, compatibility) and kana.
const CJK = /[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;

const fromEnv = process.env.FORBIDDEN_PATTERNS;
const patternFile = join(ROOT, '.forbidden-patterns');
const src = fromEnv ? fromEnv.split(/;;|\n/) : existsSync(patternFile) ? readFileSync(patternFile, 'utf8').split('\n') : null;
const extra = (src ?? []).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
if (!src || extra.length === 0) {
  if (process.env.PUBLIC_SCAN_REQUIRE_PATTERNS === '1') die('no FORBIDDEN_PATTERNS and no .forbidden-patterns, but PUBLIC_SCAN_REQUIRE_PATTERNS=1');
  console.log('public-scan: no FORBIDDEN_PATTERNS / .forbidden-patterns — built-in patterns only');
}
let patterns, identityPatterns;
try {
  patterns = [...BUILTIN, ...extra].map((p) => new RegExp(p, 'i'));
  // an identity is an e-mail address by nature: it is listed for review, and fails only on the other patterns
  identityPatterns = [...BUILTIN.slice(0, 4), ...extra].map((p) => new RegExp(p, 'i'));
} catch (e) { die(`a forbidden pattern is not a valid regular expression: ${e.message}`); }
const clean = (line) => ALLOW.reduce((l, a) => l.replace(a, ' '), line); // an allowed token never hides another hit on the same line

const hits = [];
function scanText(where, text, { english = false, published = [] } = {}) {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = published.reduce((x, addr) => x.split(addr).join(' '), clean(lines[i]));
    if (patterns.some((re) => re.test(l))) hits.push(`${where}:${i + 1}: ${lines[i].trim().slice(0, 100)}`);
    // In a Markdown document a quoted literal (a code span) may be in another script: the gate reads Korean, and a limit of that
    // reading is documented with the exact strings it concerns. Prose outside code spans stays English.
    else if (english && CJK.test(where.endsWith('.md') ? l.replace(/`[^`\n]*`/g, ' ') : l) && !l.includes('README.ko.md') && !l.includes('docs/ko/')) hits.push(`${where}:${i + 1}: Hangul/Han/kana in a file that must be English: ${lines[i].trim().slice(0, 100)}`);
  }
}
function scanName(where, name) {
  if (patterns.some((re) => re.test(clean(name)))) hits.push(`${where}: (file name)`);
}
function scanBuffer(where, path, buf, { english = true } = {}) {
  if (buf.includes(0)) {
    // binary: scan the bytes as Latin-1 text, so ASCII patterns (paths, addresses, names) still match inside metadata
    const text = buf.toString('latin1');
    if (patterns.some((re) => re.test(clean(text)))) hits.push(`${where}: (binary content matches a forbidden pattern)`);
    return;
  }
  const text = buf.toString('utf8');
  scanText(where, text, { english: english && ENGLISH_ONLY.test(path), published: path === 'CODE_OF_CONDUCT.md' ? conductContact(text) : CONTACT_ALSO_IN.test(path) ? declaredContact() : [] });
}
// The conduct contact is an address published on purpose. The one the root CODE_OF_CONDUCT.md writes on its "to the maintainers"
// line is allowed in that file and in the two root README files, which give the same address as the project's contact, and
// nowhere else: the same address in any other file is still a hit, and so is any other address in a README.
const CONTACT_ALSO_IN = /^README(\.ko)?\.md$/;
function conductContact(text) {
  const line = text.split('\n').find((l) => /^- \*\*Privately, to the maintainers:\*\*/.test(l)) ?? '';
  return line.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g) ?? [];
}

const git = (argv, opts = {}) => execFileSync('git', ['-C', ROOT, ...argv], { encoding: 'utf8', maxBuffer: 1 << 30, stdio: ['pipe', 'pipe', 'ignore'], ...opts });
// What the tree declares as its contact: read from the root CODE_OF_CONDUCT.md (the one at HEAD when the history is scanned).
let declared;
function declaredContact() {
  if (declared === undefined) {
    try { declared = conductContact(history ? git(['show', 'HEAD:CODE_OF_CONDUCT.md']) : readFileSync(join(ROOT, 'CODE_OF_CONDUCT.md'), 'utf8')); } catch { declared = []; }
  }
  return declared;
}
function gitTopLevel() {
  try { return resolve(git(['rev-parse', '--show-toplevel']).trim()); } catch { return null; }
}
const top = gitTopLevel();
const inGit = top !== null && top === ROOT;

// ── a minimal .gitignore matcher for trees without git (no per-directory .gitignore files; negation supported) ──
function ignoreMatcher() {
  const file = join(ROOT, '.gitignore');
  const rules = (existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [])
    .map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const negate = l.startsWith('!'); if (negate) l = l.slice(1);
      const dirOnly = l.endsWith('/'); if (dirOnly) l = l.slice(0, -1);
      const anchored = l.includes('/'); if (l.startsWith('/')) l = l.slice(1);
      const body = l.split('**').map((part) => part.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*');
      return { negate, dirOnly, re: new RegExp(anchored ? `^${body}$` : `(^|/)${body}$`) };
    });
  return (rel, isDir) => {
    let ignored = false;
    for (const r of rules) if ((!r.dirOnly || isDir) && r.re.test(rel)) ignored = !r.negate;
    return ignored;
  };
}
function walkTree() {
  const ignored = ignoreMatcher();
  const out = [];
  const walk = (dir) => {
    for (const e of readdirSync(dir)) {
      if (e === '.git') continue;
      const p = join(dir, e);
      const rel = relative(ROOT, p).split(sep).join('/');
      const st = lstatSync(p);
      if (st.isSymbolicLink()) { if (!ignored(rel, false)) out.push(rel); continue; }
      if (ignored(rel, st.isDirectory())) continue;
      if (st.isDirectory()) walk(p); else out.push(rel);
    }
  };
  walk(ROOT);
  return out;
}

if (history) {
  if (!inGit) die(`--history needs the root of a git repository (${ROOT} is not one)`);
  // every reachable object with the path it was reached by; blobs are read in one batch
  const objects = git(['rev-list', '--all', '--objects']).split('\n').filter(Boolean).map((l) => { const i = l.indexOf(' '); return i < 0 ? [l, ''] : [l.slice(0, i), l.slice(i + 1)]; });
  const types = git(['cat-file', '--batch-check=%(objectname) %(objecttype)'], { input: objects.map(([s]) => s).join('\n') + '\n' })
    .split('\n').filter(Boolean).map((l) => l.split(' '));
  const typeOf = new Map(types);
  const pathsOf = new Map();
  for (const [sha, path] of objects) if (path) { if (!pathsOf.has(sha)) pathsOf.set(sha, new Set()); pathsOf.get(sha).add(path); }
  for (const p of new Set(objects.map(([, p]) => p).filter(Boolean))) scanName(`history path ${p}`, p);
  const blobs = [...typeOf].filter(([, t]) => t === 'blob').map(([s]) => s);
  const res = spawnSync('git', ['-C', ROOT, 'cat-file', '--batch'], { input: blobs.join('\n') + '\n', maxBuffer: 2 ** 32 });
  if (res.status !== 0) die('git cat-file --batch failed');
  const buf = res.stdout;
  let pos = 0, scanned = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(10, pos);
    const [sha, , size] = buf.subarray(pos, nl).toString('utf8').split(' ');
    const body = buf.subarray(nl + 1, nl + 1 + Number(size));
    pos = nl + 1 + Number(size) + 1;
    const paths = [...(pathsOf.get(sha) ?? [])];
    if (paths.length && paths.every((p) => EXCLUDE.test(p))) continue;
    const path = paths[0] ?? '';
    // the English-only rule is about what the tree shows today; history is scanned for what must never be published
    scanBuffer(`${sha.slice(0, 10)} (${paths.slice(0, 2).join(', ')}${paths.length > 2 ? ', …' : ''})`, path, body, { english: false });
    scanned++;
  }
  // commit messages and identities
  // The address the tree's own CODE_OF_CONDUCT.md gives the maintainers is published on purpose: an identity that carries it is
  // listed like every other, and is not a hit for carrying it.
  const contact = declaredContact();
  const withoutContact = (id) => contact.reduce((x, addr) => x.split(addr).join(' '), id);
  const log = git(['log', '--all', '--format=%H%x00%an <%ae>%x00%cn <%ce>%x00%B%x1e']);
  const ids = new Map();
  let commits = 0;
  for (const rec of log.split('\x1e')) {
    const [h, author, committer, msg] = rec.replace(/^\n/, '').split('\0');
    if (!h) continue;
    commits++;
    for (const id of [author, committer]) ids.set(id, (ids.get(id) ?? 0) + 1);
    scanText(`commit ${h.slice(0, 10)} message`, msg ?? '');
    for (const id of new Set([author, committer])) if (identityPatterns.some((re) => re.test(withoutContact(id)))) hits.push(`commit ${h.slice(0, 10)} identity: ${id}`);
  }
  console.log(`public-scan --history: identities in ${commits} commit(s) — every one is published with the history:`);
  for (const [id, n] of [...ids].sort((a, b) => b[1] - a[1])) console.log(`  ${String(n).padStart(5)}  ${id}`);
  if (hits.length) { console.error(`public-scan --history: ${hits.length} hit(s)\n` + hits.slice(0, 100).join('\n')); process.exit(1); }
  console.log(`public-scan --history: ${commits} commits, ${scanned} blobs, ${patterns.length} patterns, 0 hits`);
  process.exit(0);
}

const files = (inGit ? git(['ls-files', '-z']).split('\0') : walkTree()).filter((f) => f && !EXCLUDE.test(f));
if (!inGit) console.log(`public-scan: ${ROOT} is not a git checkout — scanning the directory (skipping what .gitignore ignores)`);
for (const f of files) {
  scanName(f, f);
  let buf; try { buf = readFileSync(join(ROOT, f)); } catch { continue; }
  scanBuffer(f, f, buf);
}
if (hits.length) { console.error(`public-scan: ${hits.length} hit(s)\n` + hits.slice(0, 100).join('\n')); process.exit(1); }
console.log(`public-scan: ${files.length} files, ${patterns.length} patterns, 0 hits`);
