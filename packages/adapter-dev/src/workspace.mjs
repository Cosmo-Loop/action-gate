// @cosmo-loop/action-gate-adapter-dev/workspace — runtime ports. git worktree isolation · path policy · limits · secret tripwire · registered gates only · Gitea/GitHub PRs.
//  Node built-ins only (fs, path, os, child_process, worker_threads, fetch). Network: `git fetch origin <base>` on open when the repository has an
//  `origin` remote (whatever pr.kind is), and with pr.kind 'gitea' or 'github' a `git push` plus the forge API calls that create and look up the PR.
import { constants as fsConstants, closeSync, fstatSync, openSync, readSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, statSync, writeFileSync, realpathSync, lstatSync, readlinkSync, symlinkSync, copyFileSync, mkdtempSync, utimesSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync, spawn } from 'node:child_process';
import { Worker } from 'node:worker_threads';

export const LIMITS = Object.freeze({ filesPerWrite: 30, fileBytes: 200 * 1024, totalBytes: 1024 * 1024, readLines: 400, searchHits: 200, searchQueryChars: 200, searchMs: 5000, searchConcurrent: 2, searchLineChars: 4000, diffLines: 4000, gateTailLines: 200, maxActive: 3 });
// Dev.conventions runs without a click, so what it reads is bounded whatever the repository commits: the first CONVENTIONS_BYTES of
//  the rules file, its first CONVENTIONS_LINES lines, each cut at LIMITS.searchLineChars. Dev.read refuses a file over READ_BYTES
//  instead of loading it whole (it numbers every line of the file).
const CONVENTIONS_BYTES = 64 * 1024, CONVENTIONS_LINES = 160, READ_BYTES = 16 * 1024 * 1024;
/** The first `max` bytes of a regular file, read through one descriptor (opened without blocking, so a FIFO swapped in after the
 *  check cannot hang the call); null when it is not a regular file. */
function readHead(abs, max) {
  const fd = openSync(abs, fsConstants.O_RDONLY | (fsConstants.O_NONBLOCK ?? 0));
  try {
    const st = fstatSync(fd); if (!st.isFile()) return null;
    const buf = Buffer.alloc(Math.min(max, st.size));
    const n = buf.length ? readSync(fd, buf, 0, buf.length, 0) : 0;
    return { text: buf.subarray(0, n).toString('utf8'), size: st.size, whole: n >= st.size };
  } finally { closeSync(fd); }
}
// A list of well-known credential shapes. This is a tripwire for the obvious mistake, not a secret scanner: unknown vendor formats,
//  values made only of letters, secrets split across lines or encoded, and anything assembled at run time pass. Run a real scanner in CI.
//  Assignment shapes require a value with at least one non-letter character, so identifiers ("csrfToken", "Password") are not flagged.
const NON_LETTER = `(?=[^\\s'"]*[^A-Za-z\\s'"])`;
const SECRET_RES = [
  ['anthropic-key', /\bsk-ant-[A-Za-z0-9_-]{16,}/],
  ['openai-key', /\bsk-(?:proj-)?(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{20,}/], // a digit is required: CSS names like sk-loading-spinner-wrap pass
  ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/],
  ['gitlab-token', /\bglpat-[A-Za-z0-9_-]{20,}/],
  ['slack-token', /\bxox[abposr]-[A-Za-z0-9-]{10,}/],
  ['google-api-key', /\bAIza[0-9A-Za-z_-]{35}/],
  ['stripe-key', /\b[rs]k_live_[0-9A-Za-z]{16,}/],
  ['npm-token', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['aws-key-id', /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/],
  ['private-key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY( BLOCK)?-----/],
  // password = "…", "apiKey": "…", client_secret: '…' (JSON and YAML keys included)
  ['quoted-assignment', new RegExp(`(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)["']?\\s*[:=]\\s*['"]${NON_LETTER}[^'"\\s]{8,}['"]`, 'i')],
  // DB_PASSWORD=s3cr3t-value in an .env file or a shell script (upper-case names; a $VARIABLE reference is not a value)
  ['env-assignment', /^\s*(?:export\s+)?[A-Z0-9_]*(?:PASSWORD|PASSWD|SECRET|TOKEN|API_?KEY|ACCESS_?KEY)[A-Z0-9_]*\s*=\s*(?=[^\s'"#]*[^A-Za-z\s'"#])[^\s'"#$][^\s'"#]{7,}/m],
  // scheme://user:p4ss@host — a credential written into a connection string
  ['url-credential', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@'"]+:(?!\$)(?=[^\s/@'"]*[^A-Za-z\s/@'"])[^\s/@'"]{6,}@/],
];
// Default commit-message name policy: a Korean honorific (님) after a 2–4 syllable Hangul word, and the Korean job titles
//  차장·부장·과장·대리·사원·팀장·이사·사장 after 1–3 Hangul syllables. It knows no other language. A repository replaces the list with
//  `namePolicy: ["<regex source>", ...]` (case-insensitive, Unicode) or turns it off with `namePolicy: []`.
//  The honorific must follow 2–4 Hangul characters so ordinary words ending in '님' (e.g. '아님') do not match.
export const DEFAULT_NAME_PATTERNS = Object.freeze(['(?<![가-힣])[가-힣]{2,4}님(?![가-힣])', '[가-힣]{1,3}(차장|부장|과장|대리|사원|팀장|이사|사장)(?![가-힣])']);

// Strip GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE from the environment of git calls — inside a git hook git exports them, and a git
//  command run in another directory under that environment would act on the repository that ran the hook.
const cleanEnv = () => { const e = { ...process.env, GIT_TERMINAL_PROMPT: '0' }; for (const k of Object.keys(e)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES)$/.test(k)) delete e[k]; return e; };
/** Asynchronous process runner. Never blocks the host's event loop. `group` puts the child in its own process group so a timeout (and the
 *  end of the run) kills every descendant, not only the direct child. Output beyond maxBytes is dropped (head kept, or tail with keepTail) and flagged. */
const sh = (args, cwd, opts = {}) => new Promise((done) => {
  const cap = opts.maxBytes ?? 16 * 1024 * 1024;
  let child;
  try { child = spawn(args[0], args.slice(1), { cwd, env: opts.env ?? cleanEnv(), detached: !!opts.group, stdio: [opts.input !== undefined ? 'pipe' : 'ignore', 'pipe', 'pipe'] }); }
  catch (e) { done({ code: -1, out: '', err: String(e?.message || e), timedOut: false, overflow: false }); return; }
  let timedOut = false, overflow = false, finished = false;
  const kill = () => { try { if (opts.group) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { /* already gone */ } };
  const collect = (stream) => {
    const chunks = []; let bytes = 0;
    stream.on('data', (d) => {
      chunks.push(d); bytes += d.length;
      while (bytes > cap && chunks.length) {
        overflow = true;
        if (!opts.keepTail) { chunks.pop(); bytes -= d.length; kill(); break; }
        bytes -= chunks.shift().length;
      }
    });
    return () => (opts.buffer ? Buffer.concat(chunks) : Buffer.concat(chunks).toString('utf8'));
  };
  const out = collect(child.stdout); const err = collect(child.stderr);
  const timer = setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs ?? 60000);
  let spawnErr = '';
  child.on('error', (e) => { spawnErr = String(e?.message || e); });
  child.on('close', (code) => {
    if (finished) return; finished = true; clearTimeout(timer);
    if (opts.group) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* group already empty */ } } // leftovers that detached from stdout
    done({ code: timedOut ? -1 : (code ?? -1), out: out(), err: (String(err()) + (spawnErr ? `\n${spawnErr}` : '')).trim(), timedOut, overflow });
  });
  if (opts.input !== undefined) child.stdin.end(opts.input);
});
// Repository hooks never run: a hook is a file in a directory the repository chooses (core.hooksPath may point into the work tree the
//  agent writes), and git would run it with the server's environment from add, update-ref, worktree add and others. fsmonitor likewise.
const GIT_SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const git = async (args, cwd, opts = {}) => { const r = await sh(['git', ...GIT_SAFE, ...args], cwd, opts); return opts.raw || opts.buffer ? r : { ...r, out: r.out.trim() }; };
// every git call whose output feeds a decision goes through must(): a non-zero exit, a timeout or a truncated output is an error, never an empty answer
const must = (r, what) => { if (r.code !== 0 || r.timedOut || r.overflow) throw new Error(`${what} failed: ${(r.timedOut ? 'timeout ' : '') + (r.overflow ? 'output too large ' : '') + (r.err || r.out).slice(0, 300)}`); return r.out; };

/** Glob → RegExp. `*` and `?` stay inside one path segment, `**` crosses segments, `**​/` also matches zero directories. The separator is /.
 *  Brace sets, character classes and negation are not supported: they throw instead of silently never matching. */
export function globToRe(g, flags = '') {
  if (typeof g !== 'string' || !g) throw new Error('glob-invalid: empty');
  if (/[[\]{}]/.test(g) || g.startsWith('!')) throw new Error(`glob-unsupported: ${g} — only *, ** and ? are supported`);
  let re = '';
  for (let i = 0; i < g.length; i++) {
    const ch = g[i];
    if (ch === '*') {
      if (g[i + 1] === '*') { i++; if (g[i + 1] === '/') { i++; re += '(?:.*/)?'; } else re += '.*'; }
      else re += '[^/]*';
    } else if (ch === '?') re += '[^/]';
    else re += ch.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`, flags);
}
// Gate environment — gate commands do not inherit the server process env (API keys, forge tokens, database URLs held in it are not passed).
//  Passed through: the minimum needed to run (PATH, HOME, locale, TMPDIR) plus the variables a gate names explicitly via `env: ['NAME']`.
//  This is not isolation: a gate runs as the server's OS user and can read whatever that user can (files under HOME, /proc of its parent).
const GATE_ENV_KEEP = ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR', 'TERM', 'SHELL', 'npm_config_cache', 'NODE_EXTRA_CA_CERTS', 'NODE_TLS_REJECT_UNAUTHORIZED'];
export function gateEnv(extra = []) {
  const e = { CI: '1', ACTIONGATE_GATE: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' };
  for (const k of [...GATE_ENV_KEEP, ...extra]) if (process.env[k] !== undefined) e[k] = process.env[k];
  return e;
}
// Files the gates, the package manager, git or CI execute or interpret are not written by the agent even inside `allow`.
//  Per-repository `protected` globs are appended — add the build and test configuration your gates evaluate (tsconfig, test runner config, Makefile, …).
export const DEFAULT_PROTECTED = Object.freeze([
  '**/package.json', '**/package-lock.json', '**/npm-shrinkwrap.json', '**/pnpm-lock.yaml', '**/pnpm-workspace.yaml', '**/yarn.lock', '**/.npmrc', '**/.yarnrc', '**/.yarnrc.yml',
  '**/.gitignore', '**/.gitattributes', '.gitmodules', '.husky/**', '**/.githooks/**',
  '.gitea/**', '.github/**', '.forgejo/**', '.gitlab-ci.yml', '.gitlab/**', '.woodpecker.yml', '.woodpecker.yaml', '.woodpecker/**', '.drone.yml', '.circleci/**', 'Jenkinsfile',
]);
// `.git` in any case, with trailing dots or spaces (ignored by some file systems), or its 8.3 short name
const isGitName = (s) => { const t = s.toLowerCase().replace(/[. ]+$/, ''); return t === '.git' || /^git~\d+$/.test(t); };
/** Path verdict — protected > deny > allow. `rel` must already be normal: relative, '/'-separated, no empty, '.' or '..' segments, no backslash.
 *  protected and deny compare case-insensitively (a case-insensitive file system would otherwise alias PACKAGE.JSON to package.json); allow is exact.
 *  allow defaults to nothing: a path is allowed only when a glob says so. */
export function pathAllowed(rel, allow = [], deny = [], protect = []) {
  if (typeof rel !== 'string' || !rel || /[\\\u0000-\u001f]/.test(rel)) return { ok: false, reason: 'path-invalid' };
  const segs = rel.split('/');
  if (segs.some((s) => s === '' || s === '.' || s === '..' || isGitName(s))) return { ok: false, reason: 'path-invalid' };
  if (protect.some((g) => globToRe(g, 'i').test(rel))) return { ok: false, reason: 'path-protected' };
  if (deny.some((g) => globToRe(g, 'i').test(rel))) return { ok: false, reason: 'path-denied' };
  if (!allow.some((g) => globToRe(g).test(rel))) return { ok: false, reason: 'path-not-allowed' };
  return { ok: true };
}
/** `secret-like:<shape>` when the text matches one of the shapes above, else null. */
export function scanSecrets(text) { const hit = SECRET_RES.find(([, re]) => re.test(String(text))); return hit ? `secret-like:${hit[0]}` : null; }
const compileNames = (patterns) => patterns.map((p) => (p instanceof RegExp ? p : new RegExp(p, 'iu')));
const DEFAULT_NAME_RES = compileNames(DEFAULT_NAME_PATTERNS);
/** Name policy: returns `person-or-title:<match>` when one of the patterns matches, else null. Default patterns: DEFAULT_NAME_PATTERNS. */
export function checkNamePolicy(text, patterns) {
  const res = patterns === undefined ? DEFAULT_NAME_RES : compileNames(patterns);
  const hit = res.find((re) => re.test(text)); return hit ? `person-or-title:${(text.match(hit) || [''])[0]}` : null;
}

const REPO_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,40}$/;
const strArr = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
/** Load and validate the registration. A malformed entry fails the whole load: a repository the agent may change is never half-configured. */
function loadRepos(cfg) {
  const raw = cfg.repos ? { repos: cfg.repos } : JSON.parse(readFileSync(cfg.reposFile, 'utf8'));
  const seen = new Set();
  return (raw.repos || []).map((r, i) => {
    const where = `repos[${i}]${typeof r?.id === 'string' ? ` (${r.id})` : ''}`;
    const bad = (m) => { throw new Error(`repo-config ${where}: ${m}`); };
    if (typeof r?.id !== 'string' || !REPO_ID.test(r.id) || r.id.includes('..')) bad('id must match [A-Za-z0-9][A-Za-z0-9._-]{0,40}');
    if (seen.has(r.id)) bad('duplicate id'); seen.add(r.id);
    if (typeof r.path !== 'string' || !r.path) bad('path is required');
    if (typeof r.base !== 'string' || !r.base) bad('base (branch name) is required');
    // no implicit '**': the writable area is stated in the registration or nothing is writable
    if (!strArr(r.allow) || !r.allow.length) bad('allow is required — list the globs the agent may write (e.g. ["src/**", "test/**"])');
    for (const k of ['deny', 'protected']) if (r[k] !== undefined && !strArr(r[k])) bad(`${k} must be an array of globs`);
    for (const g of [...r.allow, ...(r.deny || []), ...(r.protected || [])]) { try { globToRe(g); } catch (e) { bad(e.message); } }
    if (r.gates !== undefined && (!Array.isArray(r.gates) || r.gates.some((g) => typeof g?.id !== 'string' || !g.id || typeof g.cmd !== 'string' || !g.cmd))) bad('gates must be [{ id, cmd }]');
    if (r.gates && new Set(r.gates.map((g) => g.id)).size !== r.gates.length) bad('duplicate gate id');
    if (r.namePolicy !== undefined && !Array.isArray(r.namePolicy)) bad('namePolicy must be an array of regular-expression sources');
    let names; try { names = compileNames(r.namePolicy ?? DEFAULT_NAME_PATTERNS); } catch (e) { bad(`namePolicy: ${e.message}`); }
    if (r.commit !== undefined && (typeof r.commit?.name !== 'string' || typeof r.commit?.email !== 'string')) bad('commit must be { name, email }');
    if (r.pr !== undefined) {
      const seg = (v) => typeof v === 'string' && /^[A-Za-z0-9._-]+$/.test(v);
      if (!['stub', 'gitea', 'github'].includes(r.pr?.kind)) bad("pr.kind must be 'stub', 'gitea' or 'github'");
      if (r.pr.kind !== 'stub' && (!seg(r.pr.owner) || !seg(r.pr.repo))) bad('pr.owner and pr.repo are required ([A-Za-z0-9._-])');
      if (r.pr.kind === 'gitea' && (typeof r.pr.base !== 'string' || !/^https?:\/\//.test(r.pr.base))) bad('pr.base (the Gitea URL) is required');
      if (r.pr.kind === 'github' && r.pr.base !== undefined && (typeof r.pr.base !== 'string' || !/^https?:\/\//.test(r.pr.base))) bad('pr.base must be the API URL (default https://api.github.com)');
    }
    return { deny: [], gates: [], maxActive: LIMITS.maxActive, ...r, protected: [...DEFAULT_PROTECTED, ...(r.protected || [])], path: resolve(r.path), names };
  });
}

// Literal or regular-expression search over a fixed list of files, in a worker thread the caller terminates on a deadline:
//  a model-supplied pattern with catastrophic backtracking costs at most LIMITS.searchMs and never blocks the host.
const SEARCH_WORKER = `
const { parentPort, workerData: w } = require('node:worker_threads');
const { lstatSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const re = w.regex ? new RegExp(w.q, 'i') : null; const needle = w.q.toLowerCase();
const hits = []; let truncated = false;
for (const rel of w.files) {
  if (hits.length >= w.limit) { truncated = true; break; }
  let st; try { st = lstatSync(join(w.root, rel)); } catch { continue; }
  if (!st.isFile() || st.size > 2 * 1024 * 1024) continue; // symlinks are not followed
  const txt = readFileSync(join(w.root, rel), 'utf8'); if (txt.includes('\\u0000')) continue;
  const lines = txt.split('\\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].length > w.lineChars ? lines[i].slice(0, w.lineChars) : lines[i];
    if (re ? re.test(l) : l.toLowerCase().includes(needle)) { if (hits.length >= w.limit) { truncated = true; break; } hits.push({ path: rel, line: i + 1, text: l.slice(0, 200) }); }
  }
}
parentPort.postMessage({ hits, truncated });
`;
// At most LIMITS.searchConcurrent searches run at once in the process; further calls wait for a slot (handed over directly on release)
let searching = 0; const searchQueue = [];
const searchSlot = () => (searching < LIMITS.searchConcurrent ? (searching++, Promise.resolve()) : new Promise((r) => searchQueue.push(r)));
const searchDone = () => { const next = searchQueue.shift(); if (next) next(); else searching--; };
const runSearch = (data) => searchSlot().then(() => runSearchNow(data)).finally(searchDone);
const runSearchNow = (data) => new Promise((done, fail) => {
  const w = new Worker(SEARCH_WORKER, { eval: true, workerData: data, resourceLimits: { maxOldGenerationSizeMb: 256 } });
  const timer = setTimeout(() => { w.terminate(); fail(new Error(`search-timeout: over ${LIMITS.searchMs} ms — narrow the pattern or the path`)); }, LIMITS.searchMs);
  w.once('message', (m) => { clearTimeout(timer); w.terminate(); done(m); });
  w.once('error', (e) => { clearTimeout(timer); fail(new Error(`search-failed: ${String(e?.message || e).slice(0, 120)}`)); });
});

const lexists = (p) => { try { lstatSync(p); return true; } catch { return false; } };
const fence = (text) => { const runs = String(text).match(/`+/g) || []; const n = Math.max(3, ...runs.map((r) => r.length + 1)); return '`'.repeat(n); };

/** createWorkspace({ reposFile } | { repos }, { now?, fetchImpl?, runGate?, scanSecrets? }) → ports object (passed to adapter-dev buildCatalog).
 *  runGate: a host-provided isolated runner (container, separate OS user, VM). Only with it are gates declared sandboxed. */
export function createWorkspace(cfg, deps = {}) {
  const repos = loadRepos(cfg);
  const now = deps.now || (() => new Date());
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const runGate = typeof deps.runGate === 'function' ? deps.runGate : null;
  // the host may bring its own scanner; it replaces the built-in tripwire everywhere (write, commit, PR text)
  const scan = typeof deps.scanSecrets === 'function' ? (t) => deps.scanSecrets(t) : scanSecrets;
  const repoOf = (id) => { const r = repos.find((x) => x.id === id); if (!r) throw new Error('unknown-repo — pick an id from Dev.repos'); return r; };
  /** The folder that holds a repository's work trees and request states: `<repo>/.kb-work`, created by this adapter as a plain,
   *  untracked directory. The repository's own content must not decide where it is or what it holds — a committed `.kb-work` link
   *  would move the work trees (where Dev.write runs without a click) and the states out of the repository, and committed files under
   *  `.kb-work` would be read as request states. Either refuses every request on that repository (`kb-work-unsafe`). The tracked check
   *  asks git once per change of the index. */
  const kbWorkOk = new Map(); // repo id → index stamp of the last passing tracked check
  const indexPath = new Map();
  // a repository whose index cannot be located (not a git repository, path missing) is unsafe like the others: the error names
  //  that repository only, so readState and list skip it instead of failing requests on every other repository
  const indexStamp = (r) => {
    if (!indexPath.has(r.id)) {
      let p; try { p = gitSync(r, ['rev-parse', '--git-path', 'index']).trim(); } catch (e) { throw new Error(`kb-work-unsafe: cannot locate the index (${String(e?.message || e).slice(0, 120)})`); }
      indexPath.set(r.id, resolve(r.path, p));
    }
    try { const st = statSync(indexPath.get(r.id)); return `${st.mtimeMs}:${st.size}:${st.ino}`; } catch { return 'none'; }
  };
  // synchronous (workRoot is used in synchronous paths), so each call is short and bounded: both commands read only the index
  const gitSync = (r, args) => execFileSync('git', [...GIT_SAFE, ...args], { cwd: r.path, env: cleanEnv(), encoding: 'utf8', maxBuffer: 4 * 1024 * 1024, timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
  const workRoot = (r) => {
    const p = join(r.path, '.kb-work');
    let st = null; try { st = lstatSync(p); } catch { /* absent: created as a plain directory on first use */ }
    if (st && (st.isSymbolicLink() || !st.isDirectory())) throw new Error('kb-work-unsafe: .kb-work is not a plain directory (a link or a file committed to the repository?)');
    const stamp = indexStamp(r);
    if (kbWorkOk.get(r.id) !== stamp) {
      let tracked;
      try { tracked = gitSync(r, ['ls-files', '-z', '--', '.kb-work']); } catch (e) { throw new Error(`kb-work-unsafe: cannot list tracked files (${String(e?.message || e).slice(0, 120)})`); }
      if (tracked.length) throw new Error('kb-work-unsafe: the repository tracks files under .kb-work');
      kbWorkOk.set(r.id, stamp);
    }
    return p;
  };
  // the request id becomes part of a path — anything outside the format (separators, '..', empty) would be path traversal, so reject it first
  const REQ_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
  const assertReqId = (id) => { if (typeof id !== 'string' || !REQ_ID.test(id) || id.includes('..')) throw new Error('bad-request-id'); return id; };
  const stateFile = (r, reqId) => join(workRoot(r), `${assertReqId(reqId)}.json`);
  const treeDir = (r, reqId) => join(workRoot(r), assertReqId(reqId));
  // Serialise everything that reads and rewrites one request's state (and opening per repository): with asynchronous ports two calls
  //  would otherwise interleave and the later save would drop the earlier one's writes, gate results or PR state. In-process only.
  const locks = new Map();
  const withLock = (key, fn) => {
    const prev = locks.get(key) || Promise.resolve();
    const run = prev.then(() => fn());
    const tail = run.then(() => {}, () => {});
    locks.set(key, tail);
    tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
    return run;
  };
  const reqLock = (reqId, fn) => withLock(`req:${reqId}`, fn);
  // the request id includes the repo (ax-<repoId>-<date>-<seq>); state files in an older id format may exist in several repos —
  //  prefer the one that is not closed; if still more than one, ambiguous
  const readState = (reqId) => {
    const found = []; const unsafe = [];
    assertReqId(reqId);
    for (const r of repos) {
      // one repository with an unsafe work root must not take the others down; its own requests are refused
      let f; try { f = stateFile(r, reqId); } catch (e) { if (!/^kb-work-unsafe/.test(String(e?.message))) throw e; unsafe.push(r.id); continue; }
      if (existsSync(f)) found.push({ repo: r, state: JSON.parse(readFileSync(f, 'utf8')) });
    }
    if (!found.length) throw new Error(unsafe.length ? `kb-work-unsafe: request not found; repositories skipped for an unsafe .kb-work: ${unsafe.join(', ')}` : 'unknown-request');
    if (found.length === 1) return found[0];
    const live = found.filter((x) => x.state.status !== 'closed');
    if (live.length === 1) return live[0];
    throw new Error(`ambiguous-request (${found.map((x) => x.repo.id).join(',')})`);
  };
  const saveState = (r, st) => { mkdirSync(workRoot(r), { recursive: true }); writeFileSync(stateFile(r, st.reqId), JSON.stringify(st, null, 2)); return st; };
  const live = (reqId) => { const { repo, state } = readState(reqId); if (state.status === 'closed') throw new Error('request-closed'); const dir = treeDir(repo, reqId); if (!existsSync(dir)) throw new Error('worktree-missing'); return { repo, state, dir }; };
  // mutable requests only (write, gates, commit, PR): a merged request, or one whose PR was closed, is not touched again even if its tree still exists
  const mutable = (reqId) => { const x = live(reqId); if (x.state.status === 'merged' || x.state.status === 'pr-closed') throw new Error(`request-${x.state.status}`); return x; };
  /** The work tree's administrative directory inside the main repository (<common dir>/worktrees/<name>), found from the main repository's
   *  side: the entry whose `gitdir` file points back at this tree. Nothing in the tree decides it. */
  const admins = new Map();
  const adminDir = async (dir) => {
    if (admins.has(dir)) return admins.get(dir);
    const repo = repos.find((r) => dirname(dir) === join(r.path, '.kb-work')); if (!repo) throw new Error('worktree-unknown');
    const common = resolve(repo.path, must(await git(['rev-parse', '--git-common-dir'], repo.path), 'rev-parse --git-common-dir'));
    const want = realpathSync(dir); const wt = join(common, 'worktrees');
    for (const n of existsSync(wt) ? readdirSync(wt) : []) {
      let p; try { p = readFileSync(join(wt, n, 'gitdir'), 'utf8').trim(); } catch { continue; }
      let back; try { back = realpathSync(dirname(resolve(join(wt, n), p))); } catch { continue; } // relative entries are relative to the admin directory
      if (back === want) { const gd = realpathSync(join(wt, n)); admins.set(dir, gd); return gd; }
    }
    throw new Error('worktree-unregistered: git does not know this work tree — close the request');
  };
  /** Every git call in a work tree names its repository explicitly: GIT_DIR = the administrative directory above, GIT_WORK_TREE = the tree.
   *  The tree's `.git` file is a file in the tree, and gates run repository code there: if git followed it, a gate (even one in an isolated
   *  runner that can only write the tree) could point it at a directory of its own whose config defines a filter, name that filter in
   *  .gitattributes, and the next `git add` on the host would run it with the server's environment. With GIT_DIR pinned only the main
   *  repository's configuration is read, so in-tree attributes can only name drivers its owner configured; the global and system
   *  attribute files are not read. A `.git` file that no longer points at the administrative directory refuses the call (worktree-tampered). */
  const ATTR_SAFE = ['-c', 'core.attributesFile=/dev/null'];
  const pinnedTo = (dir, gd) => {
    const f = join(dir, '.git');
    try {
      if (!lstatSync(f).isFile()) return false;
      const m = /^gitdir: (.+)$/m.exec(readFileSync(f, 'utf8')); return !!m && realpathSync(resolve(dir, m[1].trim())) === gd;
    } catch { return false; }
  };
  const tgit = async (args, dir, opts = {}) => {
    const gd = await adminDir(dir);
    if (!pinnedTo(dir, gd)) throw new Error('worktree-tampered: the work tree\'s .git file was replaced — close the request and open a new one');
    return git([...ATTR_SAFE, ...args], dir, { ...opts, env: { ...(opts.env || cleanEnv()), GIT_DIR: gd, GIT_WORK_TREE: dir, GIT_ATTR_NOSYSTEM: '1' } });
  };
  const baseOf = (state) => state.baseSha || state.base; // the commit the request was opened on — a moving ref (origin/main) would show other people's changes
  // Forge pull-request API: Gitea (/api/v1/repos/{owner}/{repo}/pulls) or GitHub (/repos/{owner}/{repo}/pulls, GitHub Enterprise via pr.base).
  //  Both answer html_url, number, state, merged and merged_at, so creation and refresh share one code path.
  const forge = (prc) => prc.kind === 'github'
    ? { pulls: `${(prc.base || 'https://api.github.com').replace(/\/$/, '')}/repos/${prc.owner}/${prc.repo}/pulls`, tokenEnv: prc.tokenEnv || 'GITHUB_TOKEN',
      headers: (t) => ({ authorization: `Bearer ${t}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' }) }
    : { pulls: `${prc.base.replace(/\/$/, '')}/api/v1/repos/${prc.owner}/${prc.repo}/pulls`, tokenEnv: prc.tokenEnv || 'GITEA_TOKEN', headers: (t) => ({ authorization: `token ${t}` }) };
  // PR status refresh: GET pulls/{n} — 60 s TTL; failures are only recorded (status kept). stub PRs are not refreshed. Merged → 'merged', closed without merge → 'pr-closed'
  const PR_TTL_MS = 60 * 1000;
  const refreshPr = async (repo, state, force = false) => {
    const pr = state.pr; if (!pr || (pr.kind !== 'gitea' && pr.kind !== 'github') || !pr.number || repo.pr?.kind !== pr.kind || state.status === 'closed') return false;
    const last = pr.checkedAt ? Date.parse(pr.checkedAt) : 0;
    if (!force && now().getTime() - last < PR_TTL_MS) return false;
    const fg = forge(repo.pr); const token = process.env[fg.tokenEnv]; if (!token) return false;
    const stamp = () => { pr.checkedAt = now().toISOString(); };
    try {
      const res = await fetchImpl(`${fg.pulls}/${Number(pr.number)}`, { headers: fg.headers(token), signal: AbortSignal.timeout(15000) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) { pr.checkError = `http-${res.status}`; stamp(); saveState(repo, state); return false; }
      pr.state = j.state || pr.state; pr.merged = !!j.merged; pr.mergedAt = j.merged_at || null; delete pr.checkError; stamp();
      if (pr.merged && state.status === 'pr-opened') state.status = 'merged';
      else if (!pr.merged && j.state === 'closed' && state.status === 'pr-opened') state.status = 'pr-closed';
      saveState(repo, state); return true;
    } catch (e) { pr.checkError = String(e?.message || e).slice(0, 120); stamp(); saveState(repo, state); return false; }
  };
  /** Resolve the real target of a tree-relative path and judge it. The lexical path must pass the policy, and so must the path that is
   *  actually touched: the realpath of the nearest existing ancestor plus the rest. A link inside the tree (a tracked directory link, or a
   *  node_modules link to a workspace package) can therefore not alias a denied or protected file, and nothing resolves outside the tree. */
  const target = (dir, rel, allow, deny, protect) => {
    const lex = pathAllowed(rel, allow, deny, protect); if (!lex.ok) return lex;
    const root = realpathSync(dir);
    const abs = join(root, ...rel.split('/'));
    let anc = abs; const rest = [];
    while (!lexists(anc)) { rest.unshift(basename(anc)); anc = dirname(anc); }
    let real; try { real = realpathSync(anc); } catch { return { ok: false, reason: 'path-dangling-link' }; } // a link whose target does not exist
    const full = rest.length ? join(real, ...rest) : real;
    if (full === root || !full.startsWith(root + sep)) return { ok: false, reason: 'path-escape' };
    const realRel = relative(root, full).split(sep).join('/');
    if (realRel !== rel) { const again = pathAllowed(realRel, allow, deny, protect); if (!again.ok) return again; }
    return { ok: true, abs, realRel };
  };
  const writeTarget = (repo, dir, rel) => target(dir, rel, repo.allow, repo.deny, repo.protected);
  // reads obey deny too (deny wins): a denied file is neither written nor shown to the model
  const READ_DENY = ['**/node_modules/**'];
  const readTarget = (repo, dir, rel) => target(dir, rel, ['**'], [...repo.deny, ...READ_DENY], []);
  const readable = (repo, rel) => pathAllowed(rel, ['**'], [...repo.deny, ...READ_DENY], []).ok;
  /** Tree fingerprint = the git tree object of exactly what a commit would contain: a temporary index (a copy of the real one with its timestamps, for
   *  its stat cache) receives `git add -A` and `git write-tree` names the result. File names, ignored paths, the base ref and output sizes play no part,
   *  and committing does not change it. Any git failure throws — callers refuse rather than compare an empty fingerprint. */
  const fingerprint = async (dir) => {
    const idx = resolve(dir, must(await tgit(['rev-parse', '--git-path', 'index'], dir), 'fingerprint (index path)'));
    const tmp = mkdtempSync(join(tmpdir(), 'ag-fp-'));
    try {
      const tmpIdx = join(tmp, 'index');
      // keep the index's timestamps: git trusts the stat data of entries older than the index file, and a fresh mtime would hide a
      //  same-size rewrite made in the same second as the last index write (the racy-git case)
      if (existsSync(idx)) { copyFileSync(idx, tmpIdx); const st = statSync(idx); utimesSync(tmpIdx, st.atime, st.mtime); }
      const env = { ...cleanEnv(), GIT_INDEX_FILE: tmpIdx };
      must(await tgit(['add', '-A', '--', '.'], dir, { env, timeoutMs: 120000 }), 'fingerprint (add)');
      return must(await tgit(['write-tree'], dir, { env }), 'fingerprint (write-tree)');
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  };
  const headTree = async (dir) => must(await tgit(['rev-parse', 'HEAD^{tree}'], dir), 'rev-parse HEAD');
  const changedFiles = async (dir, base, tree) => {
    const out = must(await tgit(['diff', '--no-renames', '--name-status', '-z', base, tree], dir, { raw: true }), 'diff --name-status').split('\0');
    const res = []; for (let i = 0; i + 1 < out.length; i += 2) if (out[i]) res.push({ status: out[i], path: out[i + 1] }); return res;
  };
  // per-gate results on the current fingerprint: pass | fail | stale (ran on another tree) | not-run
  const gateRows = (repo, state, fp) => repo.gates.map((g) => { const x = state.gateResults?.[g.id]; return { id: g.id, state: !x ? 'not-run' : x.fingerprint !== fp ? 'stale' : x.ok ? 'pass' : 'fail' }; });
  // commit and PR require every registered gate to have passed on this exact tree; running a subset is for iterating only
  const assertGates = (repo, state, fp) => {
    if (!repo.gates.length) throw new Error('no-gates: this repository registers no gates, so nothing can be committed');
    const rows = gateRows(repo, state, fp); const ids = (s) => rows.filter((r) => r.state === s).map((r) => r.id).join(',');
    if (rows.some((r) => r.state === 'fail')) throw new Error(`gates-failed: ${ids('fail')} — changes whose gates failed cannot be committed`);
    if (rows.some((r) => r.state === 'stale')) throw new Error(`gates-stale: ${ids('stale')} ran on an earlier tree — rerun the gates`);
    if (rows.some((r) => r.state === 'not-run')) throw new Error(`gates-not-run: ${ids('not-run')} — every registered gate must pass before committing`);
  };
  /** The publish path re-judges the tree it publishes. Dev.write is not the only thing that changes the tree — gate commands run repository
   *  code — so every path that differs from the base must pass the same policy as a write (protected > deny > allow), be a regular file
   *  (no symbolic link or submodule), stay within the per-file size limit and be text. Throws with up to five offending paths. */
  const assertPublishable = async (repo, dir, from, tree) => {
    const raw = must(await tgit(['diff', '--no-renames', '--no-abbrev', '--raw', '-z', from, tree], dir, { raw: true }), 'diff --raw').split('\0');
    const bad = []; const blobs = [];
    for (let i = 0; i + 1 < raw.length; i += 2) {
      if (!raw[i].startsWith(':')) continue;
      const [, dstMode, , dstSha, status] = raw[i].slice(1).split(' '); const path = raw[i + 1];
      const v = pathAllowed(path, repo.allow, repo.deny, repo.protected);
      if (!v.ok) { bad.push(`${v.reason} ${path}`); continue; }
      if (status === 'D') continue;
      if (dstMode !== '100644' && dstMode !== '100755') { bad.push(`not-a-regular-file ${path}`); continue; }
      blobs.push({ path, sha: dstSha });
    }
    if (blobs.length) {
      const sizes = must(await tgit(['cat-file', '--batch-check'], dir, { input: blobs.map((b) => b.sha).join('\n') + '\n' }), 'cat-file --batch-check').split('\n');
      const small = [];
      blobs.forEach((b, i) => { const size = Number((sizes[i] || '').split(' ')[2]); if (!(size <= LIMITS.fileBytes)) bad.push(`file-too-large ${b.path}`); else small.push({ ...b, size }); });
      if (small.length) {
        const total = small.reduce((n, b) => n + b.size + 128, 0);
        const r = await tgit(['cat-file', '--batch'], dir, { input: small.map((b) => b.sha).join('\n') + '\n', buffer: true, maxBytes: total + 1024 });
        if (r.code !== 0 || r.timedOut || r.overflow) throw new Error('cat-file --batch failed: the change could not be inspected, so it is not published');
        let at = 0;
        for (const b of small) { // "<sha> blob <size>\n<content>\n" per object
          const nl = r.out.indexOf(10, at); const body = r.out.subarray(nl + 1, nl + 1 + b.size); at = nl + 1 + b.size + 1;
          if (body.includes(0)) bad.push(`binary ${b.path}`);
        }
      }
    }
    if (bad.length) throw new Error(`unpublishable: ${bad.slice(0, 5).join(' · ')}${bad.length > 5 ? ` · +${bad.length - 5} more` : ''} — only changes a Dev.write could make are committed or published; remove them (git-ignore gate output)`);
  };
  // the branch may only carry commits Dev.commit made: a gate command could commit (with any author, message or content) on its own
  const expectedHead = (state) => (state.commits?.length ? state.commits[state.commits.length - 1] : state.baseSha);
  /** Dependency mirror (without it every gate fails in the work tree with MODULE_NOT_FOUND / missing dist) —
   *  a git worktree has no node_modules or dist. For each entry of the main repo's node_modules, create a link inside the work tree's node_modules.
   *  Symlinks that point into the main repo (workspace packages) are re-targeted to the same relative path in the work tree → the gates see the work tree's code.
   *  Writes through these links are judged on their real target (see target()). Idempotent (skipped if it already exists). */
  const mirrorDeps = (r, dir) => {
    const src = join(r.path, 'node_modules'); const dst = join(dir, 'node_modules');
    if (!existsSync(src) || existsSync(dst)) return { mirrored: existsSync(dst) ? 'exists' : 'no-source' };
    const rootReal = realpathSync(r.path);
    let linked = 0, workspace = 0;
    const linkDir = (from, to) => {
      mkdirSync(to, { recursive: true });
      for (const e of readdirSync(from)) {
        const sp = join(from, e); const tp = join(to, e);
        if (e.startsWith('@')) { linkDir(sp, tp); continue; } // scoped directories go one level deeper
        const st = lstatSync(sp);
        if (st.isSymbolicLink()) {
          const t = resolve(dirname(sp), readlinkSync(sp));
          const real = existsSync(t) ? realpathSync(t) : t;
          if (real.startsWith(rootReal + sep)) { symlinkSync(join(dir, relative(rootReal, real)), tp); workspace++; continue; } // workspace package → work-tree side
        }
        symlinkSync(sp, tp); linked++;
      }
    };
    linkDir(src, dst);
    return { mirrored: 'created', linked, workspace };
  };
  // ensure .kb-work/ is in the target repo's .git/info/exclude (without touching the repo's .gitignore). Skipped when .git is a file (the repo is itself a worktree)
  const ensureExclude = (r) => {
    try {
      const gitDir = join(r.path, '.git'); if (!existsSync(gitDir) || !statSync(gitDir).isDirectory()) return false;
      const f = join(gitDir, 'info', 'exclude'); mkdirSync(dirname(f), { recursive: true });
      const cur = existsSync(f) ? readFileSync(f, 'utf8') : '';
      if (cur.split('\n').some((l) => l.trim() === '.kb-work/')) return false;
      writeFileSync(f, `${cur}${cur.endsWith('\n') || !cur ? '' : '\n'}.kb-work/\n`); return true;
    } catch { return false; }
  };
  const nextId = (r) => {
    const d = now(); const day = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
    const prefix = `ax-${r.id}-${day}-`;
    const used = existsSync(workRoot(r)) ? readdirSync(workRoot(r)).filter((f) => f.startsWith(prefix) && f.endsWith('.json')).length : 0;
    return `${prefix}${String(used + 1).padStart(4, '0')}`;
  };
  // Results never repeat free-text inputs (title, request, commit message, search text, close reason): a model could otherwise plant a claim
  //  in an input and cite the observation as evidence. Those texts stay in the state file and the PR, for people.
  const view = (state) => ({
    reqId: state.reqId, repoId: state.repoId, status: state.status, branch: state.branch, base: state.base, baseSha: state.baseSha ?? null, createdAt: state.createdAt,
    writes: state.writes, gateRuns: state.gateRuns, lastCommit: state.lastCommit ? { sha: state.lastCommit.sha, at: state.lastCommit.at } : null,
    pr: state.pr ? { kind: state.pr.kind, url: state.pr.url, number: state.pr.number ?? null, state: state.pr.state, merged: !!state.pr.merged, mergedAt: state.pr.mergedAt ?? null, checkedAt: state.pr.checkedAt ?? null, ...(state.pr.checkError ? { checkError: state.pr.checkError } : {}) } : null,
    ...(state.deps ? { deps: state.deps } : {}), ...(state.note ? { note: state.note } : {}),
  });
  const commitEnv = (repo) => {
    const name = repo.commit?.name || 'ActionGate'; const email = repo.commit?.email || 'action-gate@localhost';
    return { ...cleanEnv(), GIT_AUTHOR_NAME: name, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: name, GIT_COMMITTER_EMAIL: email };
  };

  return {
    // true only when the host injected an isolated gate runner — the catalogue then declares Dev.gates sandboxed
    gatesIsolated: !!runGate,
    repos: async () => repos.map((r) => ({ id: r.id, base: r.base, allow: r.allow, deny: r.deny, protected: r.protected, gates: r.gates.map((g) => g.id), pr: r.pr?.kind || 'none', maxActive: r.maxActive })),
    list: async (repoId, o = {}) => {
      const out = [];
      for (const r of repos) {
        if (repoId && r.id !== repoId) continue;
        let root; try { root = workRoot(r); } catch (e) { if (repoId) throw e; continue; } // an unsafe work root lists nothing
        if (!existsSync(root)) continue;
        let checks = 0;
        for (const f of readdirSync(workRoot(r)).filter((x) => x.endsWith('.json'))) {
          const id = f.slice(0, -5); if (!REQ_ID.test(id)) continue;
          const st = await reqLock(id, async () => {
            const s = JSON.parse(readFileSync(join(workRoot(r), f), 'utf8'));
            if (s.status === 'pr-opened' && checks < 10 && (await refreshPr(r, s))) checks++; // open PRs only, at most 10 calls
            return s;
          });
          if (st.status === 'closed' && !o.includeClosed) continue;
          const v = view(st);
          out.push({ reqId: v.reqId, repoId: r.id, status: v.status, branch: v.branch, createdAt: v.createdAt, pr: v.pr ? { url: v.pr.url, state: v.pr.state, merged: v.pr.merged, checkedAt: v.pr.checkedAt } : null, treeExists: existsSync(treeDir(r, st.reqId)) });
        }
      }
      return { total: out.length, items: out.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) };
    },
    status: async (reqId) => reqLock(reqId, async () => {
      const { repo, state, dir } = live(reqId);
      await refreshPr(repo, state);
      const base = baseOf(state);
      const ahead = Number(must(await tgit(['rev-list', '--count', `${base}..HEAD`], dir), 'rev-list'));
      const fp = await fingerprint(dir);
      const rows = gateRows(repo, state, fp);
      return { ...view(state), changed: await changedFiles(dir, base, fp), commitsAhead: ahead, fingerprint: fp, gates: rows, gatesCurrent: rows.length > 0 && rows.every((g) => g.state === 'pass') };
    }),
    conventions: async (repoId) => {
      const r = repoOf(repoId);
      // the same target check as Dev.read, on the main checkout: a committed link that resolves outside the repository, onto a
      //  denied file, into .git or into the work-tree folder is refused like the file itself, and only a regular file is read
      for (const f of ['docs/AGENT_RULES.md', 'AGENT_RULES.md', 'README.md']) {
        const t = target(r.path, f, ['**'], [...r.deny, ...READ_DENY, '.kb-work/**'], []);
        if (!t.ok) continue;
        let head; try { head = readHead(t.abs, CONVENTIONS_BYTES); } catch { continue; }
        if (!head) continue;
        const lines = head.text.split('\n'); let cut = !head.whole || lines.length > CONVENTIONS_LINES;
        const shown = lines.slice(0, CONVENTIONS_LINES).map((l) => (l.length > LIMITS.searchLineChars ? ((cut = true), `${l.slice(0, LIMITS.searchLineChars)} …[cut]`) : l));
        // totalLines is known only when the whole file was read; `truncated` says the text is not all of it
        return { repoId, file: f, ...(head.whole ? { totalLines: lines.length } : {}), text: shown.join('\n'), ...(cut ? { truncated: true } : {}) };
      }
      return { repoId, file: null, text: '' };
    },
    read: async (reqId, rel, offset = 1, limit = 200) => reqLock(reqId, async () => {
      const { repo, state, dir } = live(reqId);
      const t = readTarget(repo, dir, rel); if (!t.ok) throw new Error(t.reason);
      if (!existsSync(t.abs) || !statSync(t.abs).isFile()) throw new Error('file-not-found');
      if (statSync(t.abs).size > READ_BYTES) throw new Error(`file-too-large: over ${READ_BYTES} bytes`);
      // read-before-write policy: only files read in this request may be overwritten — record the read under the real path
      if (!(state.reads || []).includes(t.realRel)) { state.reads = [...(state.reads || []), t.realRel]; saveState(repo, state); }
      const lines = readFileSync(t.abs, 'utf8').split('\n'); const from = Math.max(1, Math.floor(offset)); const n = Math.min(Math.max(1, Math.floor(limit)), LIMITS.readLines);
      const slice = lines.slice(from - 1, from - 1 + n);
      return { reqId, path: rel, totalLines: lines.length, offset: from, count: slice.length, text: slice.map((l, i) => `${from + i}: ${l}`).join('\n'), hasMore: from - 1 + n < lines.length, note: 'the "N: " line-number prefix is for display only — write the raw text without it to Dev.write' };
    }),
    search: async (reqId, qtext, o = {}) => {
      const { repo, dir } = live(reqId);
      if (typeof qtext !== 'string' || !qtext) throw new Error('q-required');
      if (qtext.length > LIMITS.searchQueryChars) throw new Error(`q-too-long: at most ${LIMITS.searchQueryChars} characters`);
      if (o.regex) { try { new RegExp(qtext, 'i'); } catch { throw new Error('q-bad-regex'); } }
      const limit = Math.max(1, Math.min(Math.floor(o.limit ?? 50), LIMITS.searchHits));
      // the files a commit would contain (tracked and untracked, ignored ones excluded), minus denied paths
      const ls = must(await tgit(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], dir, { raw: true }), 'ls-files').split('\0').filter(Boolean);
      const files = [...new Set(ls)].sort().filter((f) => readable(repo, f) && (typeof o.pattern !== 'string' || !o.pattern || f.includes(o.pattern)));
      const { hits, truncated } = await runSearch({ root: realpathSync(dir), files, q: qtext, regex: !!o.regex, limit, lineChars: LIMITS.searchLineChars });
      return { reqId, total: hits.length, truncated, hits };
    },
    diff: async (reqId, rel) => {
      const { repo, state, dir } = live(reqId);
      const base = baseOf(state); const fp = await fingerprint(dir); // against the tree a commit would contain: new files included
      if (rel !== undefined && rel !== null && rel !== '') { const t = readTarget(repo, dir, rel); if (!t.ok) throw new Error(t.reason); }
      const changed = (await changedFiles(dir, base, fp)).map((f) => f.path);
      const shown = (rel ? changed.filter((p) => p === rel || p.startsWith(`${rel}/`)) : changed).filter((p) => readable(repo, p));
      const hidden = (rel ? [] : changed.filter((p) => !readable(repo, p))).length;
      if (!shown.length) return { reqId, base: state.base, lines: 0, truncated: false, text: '', ...(hidden ? { hiddenDenied: hidden } : {}) };
      const r = await tgit(['diff', '--no-color', '--no-ext-diff', '--no-textconv', base, fp, '--', ...shown], dir, { timeoutMs: 120000, maxBytes: 8 * 1024 * 1024, env: { ...cleanEnv(), GIT_LITERAL_PATHSPECS: '1' } });
      if (r.code !== 0 || r.timedOut) throw new Error(`diff-failed: ${(r.err || '').slice(0, 200)}`);
      const lines = r.out.split('\n');
      return { reqId, base: state.base, lines: lines.length, truncated: r.overflow || lines.length > LIMITS.diffLines, text: lines.slice(0, LIMITS.diffLines).join('\n'), ...(hidden ? { hiddenDenied: hidden } : {}) };
    },
    open: async (repoId, title, request) => {
      const r = repoOf(repoId);
      const t = typeof title === 'string' ? title.trim() : '';
      if (!t) throw new Error('title-required'); if (/[\r\n]/.test(t)) throw new Error('title-must-be-one-line'); if (t.length > 120) throw new Error('title-too-long: at most 120 characters');
      const req = typeof request === 'string' ? request : ''; if (!req.trim()) throw new Error('request-required');
      return withLock(`repo:${r.id}`, async () => {
        const active = existsSync(workRoot(r)) ? readdirSync(workRoot(r)).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(join(workRoot(r), f), 'utf8'))).filter((s) => s.status !== 'closed').length : 0;
        if (active >= r.maxActive) throw new Error(`max-active:${r.maxActive}`);
        const reqId = nextId(r); const branch = `ax/${reqId}`; const dir = treeDir(r, reqId);
        mkdirSync(workRoot(r), { recursive: true });
        const hasOrigin = must(await git(['remote'], r.path), 'git remote').split('\n').includes('origin');
        if (hasOrigin) await git(['fetch', 'origin', r.base], r.path, { timeoutMs: 60000 }); // on failure proceed with the local base
        const baseRef = hasOrigin && (await git(['rev-parse', '--verify', '-q', `origin/${r.base}`], r.path)).code === 0 ? `origin/${r.base}` : r.base;
        const baseSha = must(await git(['rev-parse', '--verify', `${baseRef}^{commit}`], r.path), 'rev-parse base');
        must(await git(['worktree', 'add', '-b', branch, dir, baseSha], r.path, { timeoutMs: 120000 }), 'worktree add');
        // if the local base branch is ahead of origin (unpushed commits), the work tree lacks those changes — the PR is against origin, so tell the caller to push first
        const localAhead = baseRef.startsWith('origin/') ? Number((await git(['rev-list', '--count', `${baseRef}..${r.base}`], r.path)).out || 0) : 0;
        ensureExclude(r); // keep the work-tree folder (.kb-work/) from showing as untracked in the target repo's git status — via .git/info/exclude, no commit needed
        const deps = mirrorDeps(r, dir);
        const st = { reqId, repoId: r.id, title: t, request: req.slice(0, 4000), branch, base: baseRef, baseSha, createdAt: now().toISOString(), status: 'open', writes: 0, gateRuns: 0, gateResults: {}, pr: null, deps,
          ...(localAhead ? { note: `local ${r.base} is ${localAhead} commit(s) ahead of ${baseRef} — the work tree is based on ${baseRef} and lacks those changes. If you need those files, push first and reopen` } : {}) };
        saveState(r, st);
        return view(st);
      });
    },
    write: async (reqId, files) => reqLock(reqId, async () => {
      const { repo, state, dir } = mutable(reqId);
      if (!Array.isArray(files) || files.length === 0) throw new Error('files-required');
      if (files.length > LIMITS.filesPerWrite) throw new Error(`too-many-files:${files.length}>${LIMITS.filesPerWrite}`);
      // rejections carry the index of the file in the call, never the submitted path text (results do not repeat free-text inputs)
      const plan = []; const rejected = []; let total = 0; const seen = new Set();
      for (const [index, f] of files.entries()) {
        const rel = typeof f?.path === 'string' ? f.path : '';
        const tg = writeTarget(repo, dir, rel);
        if (!tg.ok) { rejected.push({ index, reason: tg.reason === 'path-protected' ? 'path-protected — gate, package, git and CI definition files are not written by the agent (a human edits them directly)' : tg.reason }); continue; }
        const { abs, realRel } = tg;
        if (seen.has(realRel)) { rejected.push({ index, reason: 'duplicate-path — one entry per file per call' }); continue; } seen.add(realRel);
        // read-before-write policy (a model once overwrote a file wholesale without reading it and the existing tests vanished): a file already in the tree may be written or deleted only if Dev.read (or an earlier Dev.write) touched it in the same request. New files are unrestricted
        const exists = lexists(abs);
        if (exists && !statSync(abs).isFile()) { rejected.push({ index, reason: 'not-a-file' }); continue; }
        if (exists && !(state.reads || []).includes(realRel)) { rejected.push({ index, reason: 'unread — an existing file must be read with Dev.read first' }); continue; }
        if (f.delete === true) { plan.push({ index, rel: realRel, abs, del: true }); continue; }
        // partial edits: { path, edits: [{ old, new }] } — existing files only; each old must match the content at that point exactly once (the usual replace-tool rule). Less token, truncation and data-loss risk than rewriting the whole file
        let content = f.content;
        if (Array.isArray(f.edits)) {
          if (!exists) { rejected.push({ index, reason: 'edits-on-missing-file — write a new file with content' }); continue; }
          if (!f.edits.length) { rejected.push({ index, reason: 'edits-empty' }); continue; }
          let cur = readFileSync(abs, 'utf8'); let bad = null;
          f.edits.forEach((e, i) => {
            if (bad) return;
            const o = typeof e?.old === 'string' ? e.old : null; const n = typeof e?.new === 'string' ? e.new : null;
            if (o === null || n === null || !o.length) { bad = `edit-invalid:#${i} old/new must be strings and old must not be empty`; return; }
            const first = cur.indexOf(o); if (first < 0) { bad = `edit-no-match:#${i} old not found in the current file (must match exactly, whitespace and indentation included)`; return; }
            if (cur.indexOf(o, first + 1) >= 0) { bad = `edit-ambiguous:#${i} old matches more than once — include more surrounding context`; return; }
            cur = cur.slice(0, first) + n + cur.slice(first + o.length);
          });
          if (bad) { rejected.push({ index, reason: bad }); continue; }
          content = cur;
        }
        if (typeof content !== 'string') { rejected.push({ index, reason: 'content-must-be-string' }); continue; }
        if (content.includes('\u0000')) { rejected.push({ index, reason: 'binary-rejected' }); continue; }
        // catch the mistake of writing Dev.read's display-only 'N: ' line-number prefixes back into the file — reject when 60% or more of the non-empty lines start with a line number
        { const ls = content.split('\n').filter((l) => l.trim()); const numbered = ls.filter((l) => /^\d+: /.test(l)).length; if (ls.length >= 5 && numbered >= Math.ceil(ls.length * 0.6)) { rejected.push({ index, reason: 'line-numbered-content — the "N: " prefix from Dev.read is for display only. Write the raw text' }); continue; } }
        const bytes = Buffer.byteLength(content, 'utf8'); total += bytes;
        if (bytes > LIMITS.fileBytes) { rejected.push({ index, reason: `file-too-large:${bytes}` }); continue; }
        // secret scan scope: only 'the text added by this write', not the whole file — for edits the new strings, for content the lines not present before.
        //  Scanning the whole file would make a file that holds a test fixture ('sk-ant-…') impossible to ever edit. The commit scans the whole added diff again
        const addedText = Array.isArray(f.edits) ? f.edits.map((e) => e.new).join('\n')
          : exists ? (() => { const oldLines = new Set(readFileSync(abs, 'utf8').split('\n')); return content.split('\n').filter((l) => !oldLines.has(l)).join('\n'); })() : content;
        const sec = scan(addedText); if (sec) { rejected.push({ index, reason: sec }); continue; }
        // shrink warning (existing tests once vanished wholesale): if the existing file has 20+ lines and the new line count drops to 50% or less, do not reject but report it in warnings
        let warn = null;
        if (exists) { const lc = (t) => (t ? t.split('\n').length - (t.endsWith('\n') ? 1 : 0) : 0); const before = lc(readFileSync(abs, 'utf8')); const after = lc(content); if (before >= 20 && after <= before * 0.5) warn = `${realRel}: ${before} lines → ${after} lines (${Math.round((1 - after / before) * 100)}% fewer) — confirm this change is intended`; }
        plan.push({ index, rel: realRel, abs, content, edits: Array.isArray(f.edits) ? f.edits.length : 0, warn });
      }
      // a git-ignored path would be seen by the gates but never committed: the gates would pass on a tree the PR does not contain
      const writes = plan.filter((p) => !p.del);
      if (writes.length) {
        const ci = await tgit(['check-ignore', '-z', '--stdin'], dir, { input: writes.map((p) => p.rel).join('\0') + '\0', raw: true });
        if (ci.code !== 0 && ci.code !== 1) for (const p of writes) rejected.push({ index: p.index, reason: 'ignore-check-failed' });
        else { const ignored = new Set(ci.out.split('\0').filter(Boolean)); for (const p of writes) if (ignored.has(p.rel)) rejected.push({ index: p.index, reason: 'path-ignored — git ignores this path, so it would never be committed' }); }
      }
      if (total > LIMITS.totalBytes) rejected.push({ index: -1, reason: `total-too-large:${total}` });
      if (rejected.length) return { reqId, written: 0, deleted: 0, rejected: rejected.sort((a, b) => a.index - b.index), warnings: [], note: 'if any file is rejected nothing is written (atomic)' };
      // apply with rollback: an fs error part-way restores the files already touched, so the call stays all-or-nothing
      const undo = []; let written = 0, deleted = 0;
      try {
        for (const p of plan) {
          const prev = lexists(p.abs) ? readFileSync(p.abs) : null;
          if (p.del) { if (prev !== null) { rmSync(p.abs); undo.push({ abs: p.abs, prev }); deleted++; } continue; }
          const made = []; let d = dirname(p.abs); while (!lexists(d)) { made.unshift(d); d = dirname(d); }
          for (const m of made) mkdirSync(m);
          undo.push({ abs: p.abs, prev, made });
          writeFileSync(p.abs, p.content); written++;
        }
      } catch (e) {
        for (const u of undo.reverse()) { try { if (u.prev === null) rmSync(u.abs, { force: true }); else writeFileSync(u.abs, u.prev); for (const m of [...(u.made || [])].reverse()) rmdirSync(m); } catch { /* best effort */ } }
        throw new Error(`write-failed: nothing was written (${String(e?.code || e?.message || e).slice(0, 80)})`);
      }
      state.writes += 1;
      state.reads = [...new Set([...(state.reads || []), ...plan.filter((p) => !p.del).map((p) => p.rel)])]; saveState(repo, state); // a written file counts as known content
      return { reqId, written, deleted, rejected: [], fingerprint: await fingerprint(dir), files: plan.map((p) => p.rel), edited: plan.filter((p) => p.edits).map((p) => `${p.rel}(${p.edits})`), warnings: plan.filter((p) => p.warn).map((p) => p.warn) };
    }),
    gates: async (reqId, ids) => reqLock(reqId, async () => {
      const { repo, state, dir } = mutable(reqId);
      if (!repo.gates.length) throw new Error('no-gates: this repository registers no gates');
      if (ids !== undefined && ids !== null && (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string'))) throw new Error('ids-must-be-strings');
      const unknown = (ids || []).filter((x) => !repo.gates.some((g) => g.id === x)); if (unknown.length) throw new Error('unknown-gate — pick ids from Dev.repos');
      const sel = repo.gates.filter((g) => !ids || !ids.length || ids.includes(g.id));
      mirrorDeps(repo, dir); // created here if it could not be made at open time (older request) or was removed since
      const fp = await fingerprint(dir);
      const results = [];
      for (const g of sel) {
        const t0 = Date.now(); const timeoutMs = g.timeoutMs ?? 300000; const env = gateEnv(g.env);
        let r;
        try { r = runGate ? await runGate({ id: g.id, cmd: g.cmd, cwd: dir, env, timeoutMs }) : await sh(['sh', '-c', g.cmd], dir, { timeoutMs, env, group: true, keepTail: true, maxBytes: 1024 * 1024 }); }
        catch (e) { r = { code: -1, out: '', err: `gate runner failed: ${String(e?.message || e).slice(0, 200)}` }; }
        const tail = (String(r?.out ?? '') + (r?.err ? '\n' + r.err : '')).split('\n').slice(-LIMITS.gateTailLines).join('\n');
        results.push({ id: g.id, ok: r?.code === 0 && !r?.timedOut, code: r?.code ?? -1, timedOut: !!r?.timedOut, ms: Date.now() - t0, tail });
      }
      // a gate that changed the tree did not test the tree it started on: its results count for neither fingerprint
      const after = await fingerprint(dir);
      const at = now().toISOString();
      state.gateResults = { ...(state.gateResults || {}) };
      for (const x of results) state.gateResults[x.id] = { fingerprint: after === fp ? fp : null, ok: x.ok && after === fp, code: x.code, timedOut: x.timedOut, ms: x.ms, at };
      state.gateRuns += 1; saveState(repo, state);
      const rows = gateRows(repo, state, after);
      return { reqId, fingerprint: after, ok: results.every((x) => x.ok) && after === fp, allPassed: rows.every((x) => x.state === 'pass'), registered: rows, results, ...(after !== fp ? { note: 'the gates changed the tree while running — results are not counted; make the gates side-effect free or commit their output' } : {}) };
    }),
    commit: async (reqId, message) => reqLock(reqId, async () => {
      const { repo, state, dir } = mutable(reqId);
      const msg = String(message || '').trim(); if (!msg) throw new Error('message-required');
      if (msg.split('\n')[0].length > 72) throw new Error('message-first-line-too-long');
      const np = checkNamePolicy(msg, repo.names); if (np) throw new Error(np);
      const fp = await fingerprint(dir);
      if (fp === await headTree(dir)) throw new Error('nothing-to-commit');
      // committing also requires every registered gate to have passed on this tree: a failing tree is never solidified into a commit
      assertGates(repo, state, fp);
      const parent = must(await tgit(['rev-parse', 'HEAD'], dir), 'rev-parse HEAD');
      if (!expectedHead(state) || parent !== expectedHead(state)) throw new Error('head-moved: the branch has a commit Dev.commit did not make — close the request and open a new one');
      await assertPublishable(repo, dir, baseOf(state), fp);
      // secret check on everything the commit adds relative to HEAD (new untracked files included). --text and --no-textconv: a file the
      //  repository marks binary or -diff in .gitattributes is still scanned line by line (assertPublishable already refused real binaries)
      const d = await tgit(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--text', '-U0', 'HEAD', fp], dir, { timeoutMs: 120000 });
      if (d.code !== 0 || d.timedOut || d.overflow) throw new Error('diff-scan-failed: the change could not be scanned for secrets, so it is not committed');
      for (const l of d.out.split('\n')) if (l.startsWith('+') && !l.startsWith('+++')) { const s = scan(l); if (s) throw new Error(`diff-${s}`); }
      // commit exactly the fingerprinted tree with plumbing: no repository hooks run with the server's environment, no signing prompt,
      //  and the branch moves only if HEAD is still the parent it was checked against
      must(await tgit(['add', '-A', '--', '.'], dir), 'git add');
      const staged = must(await tgit(['write-tree'], dir), 'git write-tree');
      if (staged !== fp) throw new Error('tree-changed-during-commit — rerun the gates');
      const sha = must(await tgit(['commit-tree', '--no-gpg-sign', fp, '-p', parent, '-F', '-'], dir, { env: commitEnv(repo), input: msg + '\n' }), 'git commit-tree');
      must(await tgit(['update-ref', '-m', 'action-gate: commit', 'HEAD', sha, parent], dir), 'git update-ref');
      state.status = 'committed'; state.commits = [...(state.commits || []), sha]; state.lastCommit = { sha: sha.slice(0, 12), message: msg, at: now().toISOString() }; saveState(repo, state);
      return { reqId, sha: sha.slice(0, 12), changed: await changedFiles(dir, baseOf(state), fp) };
    }),
    pr: async (reqId, trace) => reqLock(reqId, async () => {
      const { repo, state, dir } = mutable(reqId);
      if (!repo.pr) throw new Error('pr-not-configured');
      const fp = await fingerprint(dir);
      if (fp !== await headTree(dir)) throw new Error('uncommitted-changes');
      const base = baseOf(state);
      const ahead = Number(must(await tgit(['rev-list', '--count', `${base}..HEAD`], dir), 'rev-list')); if (!ahead) throw new Error('no-commits');
      assertGates(repo, state, fp);
      // publish only what Dev.commit made, and re-judge the published tree
      const head = must(await tgit(['rev-parse', 'HEAD'], dir), 'rev-parse HEAD');
      const made = new Set(state.commits || []);
      const onBranch = must(await tgit(['rev-list', `${base}..${head}`], dir), 'rev-list').split('\n').filter(Boolean);
      if (head !== expectedHead(state) || onBranch.some((c) => !made.has(c))) throw new Error('foreign-commits: the branch has a commit Dev.commit did not make — it is not published');
      await assertPublishable(repo, dir, base, fp);
      const tr = trace === undefined || trace === null ? '' : String(trace).slice(0, 2000);
      // the PR is published under the operator's name: the same tripwires as commits apply to its title and body
      for (const [k, v] of [['title', state.title], ['request', state.request], ['trace', tr]]) { const s = scan(v || ''); if (s) throw new Error(`pr-${k}-${s}`); }
      const np = checkNamePolicy(state.title || '', repo.names); if (np) throw new Error(`pr-title-${np}`);
      const files = await changedFiles(dir, base, fp);
      const mark = { pass: '✓', fail: '✗', stale: 'stale', 'not-run': 'not run' };
      const gateLine = gateRows(repo, state, fp).map((g) => `${g.id} ${mark[g.state]}`).join(' · ');
      // free text (request, trace) goes in fenced blocks so its markdown (mentions, closing keywords, remote images) is shown, not acted on
      const block = (t) => { const f = fence(t); return [f + 'text', t, f]; };
      const body = [`## Request`, ...block(state.request || ''), '', `## Changes`, ...files.map((f) => `- ${f.status} \`${f.path.replace(/`/g, "'")}\``), '', `## Gates`, `${gateLine}  (tree ${fp.slice(0, 12)})`, '', `## Trace`,
        `request id ${state.reqId} · branch ${state.branch} · ${state.writes} write(s) · ${state.gateRuns} gate run(s)`, ...(tr ? block(tr) : []), '', '_Proposed by the agent — a human merges._'].join('\n');
      let pr;
      if (repo.pr.kind === 'stub') {
        pr = { kind: 'stub', url: `stub://${repo.id}/pulls/${state.reqId}`, title: state.title, body, head: state.branch, base: repo.base, state: 'open' };
      } else if (repo.pr.kind === 'gitea' || repo.pr.kind === 'github') {
        const fg = forge(repo.pr); const token = process.env[fg.tokenEnv]; if (!token) throw new Error(`token-missing:${fg.tokenEnv}`);
        // push exactly the verified commit to the request branch; hooks are off (see GIT_SAFE): the gates are the authority
        must(await tgit(['push', '--no-verify', 'origin', `${head}:refs/heads/${state.branch}`], dir, { timeoutMs: 120000 }), 'git push');
        const res = await fetchImpl(fg.pulls, { method: 'POST', headers: { 'content-type': 'application/json', ...fg.headers(token) }, body: JSON.stringify({ head: state.branch, base: repo.base, title: state.title, body }), signal: AbortSignal.timeout(30000) });
        const j = await res.json().catch(() => ({})); if (!res.ok) throw new Error(`${repo.pr.kind}-pr-failed:${res.status}`);
        pr = { kind: repo.pr.kind, url: j.html_url, number: j.number, title: state.title, body, head: state.branch, base: repo.base, state: j.state || 'open' };
      } else throw new Error(`pr-kind-unsupported:${repo.pr.kind}`);
      state.status = 'pr-opened'; state.pr = { ...pr, at: now().toISOString() }; saveState(repo, state);
      return { reqId, pr: { url: pr.url, number: pr.number ?? null, head: pr.head, base: pr.base } };
    }),
    close: async (reqId, reason) => reqLock(reqId, async () => {
      const { repo, state } = readState(reqId);
      if (state.status === 'closed') return { reqId, status: 'closed', note: 'already closed' };
      const dir = treeDir(repo, reqId);
      if (existsSync(dir)) {
        // a replaced .git file would make `worktree remove` refuse: point it back at the administrative directory first
        let gd = null; try { gd = await adminDir(dir); } catch { /* unregistered: plain removal below */ }
        if (gd && !pinnedTo(dir, gd)) { rmSync(join(dir, '.git'), { recursive: true, force: true }); writeFileSync(join(dir, '.git'), `gitdir: ${gd}\n`); }
        if (gd) must(await git(['worktree', 'remove', '--force', dir], repo.path, { timeoutMs: 60000 }), 'worktree remove');
        else { rmSync(dir, { recursive: true, force: true }); await git(['worktree', 'prune'], repo.path); }
        admins.delete(dir);
      }
      let branchDeleted = false;
      if (!state.pr) { const r = await git(['branch', '-D', state.branch], repo.path); branchDeleted = r.code === 0; }
      state.status = 'closed'; state.closedAt = now().toISOString(); state.closeReason = String(reason || '').slice(0, 300); saveState(repo, state);
      return { reqId, status: 'closed', branchDeleted, keptBranch: !branchDeleted ? state.branch : null };
    }),
  };
}
