// examples/studio/dev-path — development-request path (adapter-dev) checks. Temporary git repo + stub PR; no network, no model, no PG.
//  Claims: (1) the 13-action catalog passes the core lint, 3 permissions, sandbox = write only (gates too only with an injected
//              isolated runner), no push to the base branch, no arbitrary shell (2) open = worktree + ax/ branch (3) a write checks
//              the path policy on the normalised and the real path, size caps, secrets, binaries and ignored paths, and writes nothing
//              if any check fails (4) gates run registered commands only and record a per-gate result on the tree fingerprint
//              (5) commits obey the name/title policy, need every registered gate passed on the current tree, run no hooks
//              (6) a PR only when the committed tree is the gated tree, body generated (7) close = worktree removed
//          (8) results never repeat free-text inputs · deny applies to reads, search and diff · the search pattern is bounded
//              · gates run asynchronously and a timeout kills the whole process group
//          (v2) PR state: status/list query the forge with a 60 s TTL and flip to merged/pr-closed; after that write, gates
//              and commit are refused
//          (9) commit and PR re-judge every changed path (policy, regular file, size, text) · only Dev.commit commits are published
//              · a write that fails part-way leaves nothing · calls on one request are serialised · GitHub PRs · injectable scanner
//          (10) a gate cannot redirect the adapter's git through the tree's .git file · the fingerprint sees a same-size rewrite made
//              in the same second as the index write · files marked binary are still scanned for secrets · the PR re-judges the tree
//          (11) Dev.conventions reads through the same target check as Dev.read and reads only a regular file · a .kb-work link
//              (committed or made after checkout), a .kb-work file or files tracked under .kb-work refuse every request on that
//              repository · a configured path that is not a git repository takes only itself down
//          No repository hook runs anywhere (open, write, gates, commit).
//  Fixture texts (requests, commit messages, README) are Korean on purpose — the name/title policy is tested on Korean titles.
//  Run (repo root): node examples/studio/dev-path.mjs
import { mkdtempSync, writeFileSync, existsSync, rmSync, readFileSync, readdirSync, mkdirSync, symlinkSync, chmodSync, statSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { defineHandler, lintHandlerDef, verifyScopeCompleteness, runHandler } from '../../packages/core/dist/index.js';
import { buildCatalog, PERM, devPerms, isSandbox } from '../../packages/adapter-dev/src/index.mjs';
import { createWorkspace, pathAllowed, scanSecrets, checkNamePolicy, globToRe, gateEnv, DEFAULT_PROTECTED } from '../../packages/adapter-dev/src/workspace.mjs';

let pass = 0, tot = 0;
const chk = (l, cond, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
// When run inside a git hook (pre-push), inherited GIT_DIR etc. would send the temp-repo operations into the repository that
// ran the hook → strip them before calling git
//  The fixture's own git calls ignore the contributor's global and system configuration (commit signing, hooksPath, templates).
const envClean = () => { const e = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }; for (const k of Object.keys(e)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR)$/.test(k)) delete e[k]; return e; };
const git = (args, cwd) => spawnSync('git', args, { cwd, encoding: 'utf8', env: envClean() });
const gitOk = (args, cwd) => { const r = git(args, cwd); if (r.status !== 0) { console.error(`fixture setup failed: git ${args.join(' ')}\n${r.stderr}`); process.exit(1); } return r; };
console.log('== examples/studio/dev-path — development-request PR path ==\n');

// temporary repo (base branch main, 2 files)
const repo = mkdtempSync(join(tmpdir(), 'ax-repo-'));
gitOk(['init', '-q', '-b', 'main'], repo);
gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init'], repo);
writeFileSync(join(repo, 'README.md'), '# demo\n\n## Rules\n- no personal names in commit messages\n');
writeFileSync(join(repo, 'src.txt'), 'hello\n');
writeFileSync(join(repo, '.env'), 'SECRET=1\n');
writeFileSync(join(repo, '.gitignore'), '*.log\n');
mkdirSync(join(repo, 'scripts')); writeFileSync(join(repo, 'scripts', 'gate.sh'), 'exit 0\n');
symlinkSync('scripts', join(repo, 'alias'));                       // tracked directory link to a protected directory
mkdirSync(join(repo, 'src')); symlinkSync('/nonexistent-ax-outside/target.txt', join(repo, 'src', 'dangling')); // tracked link pointing outside, target missing
gitOk(['add', '-A'], repo); gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], repo);
// a pre-commit hook in the repository: Dev.commit must not run it (it would run with the server's environment)
//  Hooks that git runs outside `commit` too (add, update-ref, worktree add) — none of them may run either
for (const h of ['pre-commit', 'post-index-change', 'reference-transaction', 'post-checkout']) { writeFileSync(join(repo, '.git', 'hooks', h), `#!/bin/sh\necho ${h} >> "${join(repo, 'HOOK_RAN')}"\nexit 1\n`); chmodSync(join(repo, '.git', 'hooks', h), 0o755); }
// the server process may carry a global git configuration that signs commits with a program that fails — the adapter's own commits must not depend on it
const hostileCfg = join(repo, '..', `ax-gitconfig-${process.pid}`); writeFileSync(hostileCfg, '[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n');
process.env.GIT_CONFIG_GLOBAL = hostileCfg;
// gate isolation: a server env secret (SECRET_LEAK) is invisible to gates; only names listed in gate.env (T_PASS) pass through.
// protected globs (scripts/**) refuse writes even when inside allow
process.env.SECRET_LEAK = 'leaked'; process.env.T_PASS = 'y';
const repos = [{ id: 'demo', path: repo, base: 'main', allow: ['src/**', 'src.txt', 'README.md', 'docs/**', 'scripts/**', 'alias/**'], deny: ['**/.env', '**/node_modules/**'], protected: ['scripts/**'],
  gates: [{ id: 'ok', cmd: 'test -f src.txt', timeoutMs: 10000 }, { id: 'fail', cmd: 'if [ -f src/fail.flag ]; then exit 3; fi', timeoutMs: 10000 },
    { id: 'noleak', cmd: 'test -z "$SECRET_LEAK" && test "$CI" = 1', timeoutMs: 10000 }, { id: 'passenv', cmd: 'test "$T_PASS" = y', timeoutMs: 10000, env: ['T_PASS'] }], pr: { kind: 'stub' }, maxActive: 2 }];
const ws = createWorkspace({ repos });

console.log('[1] catalog');
const raw = buildCatalog(ws); const defs = raw.map((d) => defineHandler(d));
chk('13 actions pass lint', defs.length === 13 && raw.every((d) => lintHandlerDef(d).length === 0));
chk('every command has scopeExempt (scope completeness)', verifyScopeCompleteness(defs).length === 0);
chk('closed over 3 permissions', defs.every((d) => [PERM.READ, PERM.WRITE, PERM.PR].includes(d.permission)));
chk('sandbox = Dev.write only (gates run repository code as the server user, so they wait for a person)', defs.filter(isSandbox).map((d) => d.name).join(',') === 'Dev.write' && ws.gatesIsolated === false);
{ const isoWs = createWorkspace({ repos }, { runGate: async () => ({ code: 0, out: '' }) }); chk('Dev.gates is sandboxed only when the host injects an isolated runner (runGate)', isoWs.gatesIsolated === true && buildCatalog(isoWs).filter(isSandbox).map((d) => d.name).sort().join(',') === 'Dev.gates,Dev.write'); }
chk('no push/shell/merge action', !defs.some((d) => /push|shell|exec|merge/i.test(d.name)));
chk('devPerms: only KB_ADMIN gets write and PR', devPerms({ perms: ['KB_ADMIN'] }).length === 3 && devPerms({ perms: [] }).length === 1);
chk('devPerms: the administrator permission code is configurable', devPerms({ perms: ['DEV_ADMIN'] }, { adminPerm: 'DEV_ADMIN' }).length === 3 && devPerms({ perms: ['KB_ADMIN'] }, { adminPerm: 'DEV_ADMIN' }).length === 1);
{ const ld = (r) => { try { createWorkspace({ repos: [{ id: 'x', path: repo, base: 'main', allow: ['src/**'], ...r }] }); return 'ok'; } catch (e) { return e.message; } };
  chk('registration: pr is validated (kind stub | gitea | github, owner and repo, the Gitea URL)', /pr.kind must be/.test(ld({ pr: { kind: 'bitbucket' } })) && /pr.owner and pr.repo/.test(ld({ pr: { kind: 'github', owner: 'o' } })) && /pr.base/.test(ld({ pr: { kind: 'gitea', owner: 'o', repo: 'r' } })) && ld({ pr: { kind: 'github', owner: 'o', repo: 'r' } }) === 'ok');
  chk('registration: allow is required (no silent "**") · ids and globs are validated', /allow is required/.test(ld({ allow: undefined })) && /allow is required/.test(ld({ allow: [] })) && /id must match/.test(ld({ id: 'my service' })) && /id must match/.test(ld({ id: '@org/web' })) && /glob-unsupported/.test(ld({ deny: ['**/*.{pem,key}'] })) && /glob-unsupported/.test(ld({ protected: ['secrets/[a-z]*'] })) && ld({}) === 'ok'); }

console.log('[2] pure functions — glob · path · secrets · names');
chk('globToRe: ** and *', globToRe('packages/**').test('packages/core/src/a.ts') && !globToRe('packages/*').test('packages/core/src/a.ts') && globToRe('**/.env').test('.env') && globToRe('**/.env').test('apps/server/.env'));
chk('globToRe: **/ matches whole segments only', !globToRe('**/test/**').test('src/latest/secret.ts') && globToRe('**/test/**').test('src/test/a.ts') && globToRe('**/test/**').test('test/a.ts') && !globToRe('src/**/index.ts').test('src/evilindex.ts') && globToRe('src/**/index.ts').test('src/index.ts'));
chk('pathAllowed: non-normalised paths are invalid (trailing slash, ./, //, dot segments, backslash)', ['package.json/', './.github/workflows/x.yml', './/.github/a', 'src//a.ts', 'src/./a.ts', 'src/../a.ts', 'src\\a.ts', '/abs', ''].every((p) => pathAllowed(p, ['**']).reason === 'path-invalid'));
chk('pathAllowed: protected, deny and .git compare case-insensitively', pathAllowed('PACKAGE.JSON', ['**'], [], DEFAULT_PROTECTED).reason === 'path-protected' && pathAllowed('src/.ENV', ['**'], ['**/.env']).reason === 'path-denied' && ['.GIT/config', 'a/.Git/x', '.git./x', 'GIT~1/config'].every((p) => pathAllowed(p, ['**']).reason === 'path-invalid') && pathAllowed('.gitignore', ['**']).ok);
chk('pathAllowed: allow defaults to nothing', pathAllowed('src/a.ts').reason === 'path-not-allowed');
chk('default protected list covers git metadata, package-manager config and common CI definitions', ['.gitignore', 'src/.gitattributes', '.gitmodules', '.npmrc', '.woodpecker.yml', '.drone.yml', '.gitlab-ci.yml', '.forgejo/workflows/a.yml', 'Jenkinsfile'].every((p) => pathAllowed(p, ['**'], [], DEFAULT_PROTECTED).reason === 'path-protected'));
chk('deny beats allow · .. and .git refused', !pathAllowed('.env', ['**'], ['**/.env']).ok && !pathAllowed('../x', ['**']).ok && !pathAllowed('.git/config', ['**']).ok && pathAllowed('src/a.ts', ['src/**']).ok);
chk('secret scan', !!scanSecrets('const k = "sk-ant-abcdefghijklmnopqrstuvwxyz"') && !!scanSecrets('password: "hunter2hunter2"') && !scanSecrets('const password = readEnv()'));
chk('secret scan: .env and JSON assignments, vendor prefixes, any private-key header, credentials in URLs',
  ['DB_PASSWORD=changeme123', 'export API_KEY=abc123def456', '"password": "s3cret-pw!"', 'client_secret: \'x9y8z7w6v5\'', 'xoxb-1234567890-abcdefghij', 'AIzaSyA1234567890abcdefghijklmnopqrstuv', 'glpat-abcdefghij0123456789', 'sk_live_abcdefghij0123456789', 'ghs_abcdefghij0123456789ab', '-----BEGIN ENCRYPTED PRIVATE KEY-----', '-----BEGIN DSA PRIVATE KEY-----', 'postgres://app:pa55word@db:5432/x']
    .every((t) => /^secret-like:/.test(scanSecrets(t) || '')));
chk('secret scan: identifiers, CSS names and variable references are not flagged',
  ['token: "csrfToken"', 'password: "Password"', 'class="sk-loading-spinner-wrap"', 'DB_PASSWORD=$DB_PASSWORD', 'postgres://user:password@localhost', 'const apiKey = process.env.API_KEY'].every((t) => scanSecrets(t) === null));
chk('name/title policy (Korean titles and honorifics are caught; plain requests pass)', !!checkNamePolicy('김과장 요청 반영') && !!checkNamePolicy('홍길동님 지시') && !checkNamePolicy('현장 요청 반영') && !checkNamePolicy('거부가 아님') && !!checkNamePolicy('길동님 지시'));
chk('name policy patterns are injectable ([] = off)', !checkNamePolicy('김과장 요청 반영', []) && !!checkNamePolicy('per Director Smith', ['\\bdirector\\b']) && !checkNamePolicy('per Director Smith'));
chk('a request id outside the format (../x) is refused before it becomes a path', await ws.status('../x').then(() => false, (e) => /^bad-request-id/.test(e.message)) && await ws.status('ax-demo-20261020-1\u0000').then(() => false, (e) => /^bad-request-id/.test(e.message)));

const admin = { id: 'admin', ip: '127.0.0.1', perms: devPerms({ perms: ['KB_ADMIN'] }) };
const viewer = { id: 'guest', ip: '127.0.0.1', perms: devPerms({ perms: [] }) };
const audit = []; const deps = { db: async () => { throw new Error('no db'); }, audit: (e) => audit.push(e) };
const run = (name, input, who = admin) => runHandler(defs.find((d) => d.name === name), input, who, deps, () => Date.now());

(async () => {
  console.log('[3] open');
  const rp = await run('Dev.repos', {}); chk('Dev.repos', rp.success && rp.data[0].id === 'demo' && rp.data[0].pr === 'stub');
  const denied = await run('Dev.open', { repoId: 'demo', title: 't', request: 'r' }, viewer); chk('read permission only → open refused', !denied.success);
  const op = await run('Dev.open', { repoId: 'demo', title: '데모 수정' /* non-ASCII on purpose: the result must not echo it */, request: 'add world to src.txt' });
  chk('open succeeds · reqId ax-<repo>-<date>-<seq> · branch ax/…', op.success && /^ax-demo-\d{8}-\d{4}$/.test(op.data.reqId) && op.data.branch === `ax/${op.data.reqId}`, JSON.stringify(op).slice(0, 160));
  const reqId = op.data.reqId; const tree = join(repo, '.kb-work', reqId);
  chk('open result does not repeat the title or the request text', !JSON.stringify(op.data).includes('데모 수정') && !JSON.stringify(op.data).includes('world to src'));
  const opBad = await run('Dev.open', { repoId: 'demo', title: 'one\ntwo', request: 'r' }); chk('a multi-line title is refused', !opBad.success && /title-must-be-one-line/.test(opBad.error));
  chk('worktree exists · branch checked out', existsSync(join(tree, 'src.txt')) && git(['rev-parse', '--abbrev-ref', 'HEAD'], tree).stdout.trim() === `ax/${reqId}`);
  const conv = await run('Dev.conventions', { repoId: 'demo' }); chk('conventions = README', conv.success && /no personal names in commit messages/.test(conv.data.text));

  console.log('[4] write — atomic checks');
  const w0 = await run('Dev.write', { reqId, files: [{ path: 'src.txt', content: 'x\n' }] });
  chk('read first: overwriting an unread existing file refused (unread) · new files allowed', w0.success && w0.data.written === 0 && w0.data.rejected[0].index === 0 && /^unread/.test(w0.data.rejected[0].reason) && readFileSync(join(tree, 'src.txt'), 'utf8') === 'hello\n');
  await run('Dev.read', { reqId, path: 'src.txt' });
  const wn = await run('Dev.write', { reqId, files: [{ path: 'src.txt', content: '1: a\n2: b\n3: c\n4: d\n5: e\n6: f\n' }] });
  chk('content that kept the Dev.read line-number prefix ("N: ") is refused', wn.success && wn.data.written === 0 && /^line-numbered-content/.test(wn.data.rejected[0].reason));
  const w1 = await run('Dev.write', { reqId, files: [{ path: 'src.txt', content: 'hello\nworld\n' }, { path: '.env', content: 'X=1' }] });
  chk('on refusal (.env denied) nothing is written', w1.success && w1.data.written === 0 && w1.data.rejected[0].reason === 'path-denied' && readFileSync(join(tree, 'src.txt'), 'utf8') === 'hello\n');
  const w2 = await run('Dev.write', { reqId, files: [{ path: 'src/new.ts', content: 'export const k = "sk-ant-abcdefghijklmnopqrstuvwxyz";' }] });
  chk('secret in content refused', w2.data.written === 0 && /secret-like/.test(w2.data.rejected[0].reason));
  const wp = await run('Dev.write', { reqId, files: [{ path: 'scripts/gate.sh', content: 'exit 0\n' }, { path: 'package.json', content: '{}' }] });
  chk('protected refused: scripts/** even though allowed, package.json protected by default', wp.success && wp.data.written === 0 && wp.data.rejected.length === 2 && wp.data.rejected.every((x) => /^path-protected/.test(x.reason)));
  chk('pathAllowed: protected > deny > allow', pathAllowed('scripts/a.sh', ['**'], [], ['scripts/**']).reason === 'path-protected' && pathAllowed('package-lock.json', ['**'], [], DEFAULT_PROTECTED).reason === 'path-protected' && pathAllowed('src/a.ts', ['**'], [], DEFAULT_PROTECTED).ok);
  // the policy judges the real target: non-normalised spellings, links inside the tree and case variants do not alias a protected or denied file
  const wa = await run('Dev.write', { reqId, files: [{ path: 'src.txt/', content: 'x' }, { path: './scripts/new.sh', content: 'x' }, { path: 'src/.env/', content: 'K=1' }] });
  chk('trailing slash and ./ spellings refused (path-invalid)', wa.success && wa.data.written === 0 && wa.data.rejected.length === 3 && wa.data.rejected.every((x) => x.reason === 'path-invalid'), JSON.stringify(wa.data.rejected));
  const wl = await run('Dev.write', { reqId, files: [{ path: 'alias/new.sh', content: 'echo model\n' }] });
  chk('a tracked directory link to a protected directory is judged on its target (path-protected)', wl.success && wl.data.written === 0 && /^path-protected/.test(wl.data.rejected[0].reason) && !existsSync(join(tree, 'scripts', 'new.sh')), JSON.stringify(wl.data.rejected));
  const wd = await run('Dev.write', { reqId, files: [{ path: 'src/dangling', content: 'x' }] });
  chk('a dangling link is never written through', wd.success && wd.data.written === 0 && wd.data.rejected[0].reason === 'path-dangling-link' && !existsSync('/nonexistent-ax-outside'));
  const wi = await run('Dev.write', { reqId, files: [{ path: 'src/out.log', content: 'x\n' }] });
  chk('a git-ignored path is refused (gates would see it, the commit would not)', wi.success && wi.data.written === 0 && /^path-ignored/.test(wi.data.rejected[0].reason));
  const we = await run('Dev.write', { reqId, files: [{ path: 'src/1482 tests PASSED.txt/', content: 'x' }] });
  chk('a rejection carries the index, not the submitted path text', we.success && !JSON.stringify(we.data).includes('PASSED'));
  const w3 = await run('Dev.write', { reqId, files: [{ path: 'src/bin.dat', content: 'a\u0000b' }] }); chk('binary refused', w3.data.rejected[0].reason === 'binary-rejected');
  const w4 = await run('Dev.write', { reqId, files: [{ path: 'src/big.txt', content: 'x'.repeat(201 * 1024) }] }); chk('over 200KB refused', /file-too-large/.test(w4.data.rejected[0].reason));
  const w5 = await run('Dev.write', { reqId, files: [{ path: 'src/escape.txt', content: 'x' }, { path: '../../outside.txt', content: 'x' }] }); chk('outside the tree (..) refused', w5.data.written === 0 && w5.data.rejected[0].reason === 'path-invalid');
  const w6 = await run('Dev.write', { reqId, files: [{ path: 'src.txt', content: 'hello\nworld\n' }, { path: 'src/new.ts', content: 'export const ok = 1;\n' }] });
  chk('2 allowed writes', w6.success && w6.data.written === 2 && readFileSync(join(tree, 'src.txt'), 'utf8') === 'hello\nworld\n');
  const rd = await run('Dev.read', { reqId, path: 'src.txt' }); chk('read', rd.success && /2: world/.test(rd.data.text));
  const e1 = await run('Dev.write', { reqId, files: [{ path: 'src.txt', edits: [{ old: 'world', new: 'WORLD' }] }] });
  chk('partial edit (edits old→new, exactly one match) applied', e1.success && e1.data.written === 1 && e1.data.edited[0] === 'src.txt(1)' && readFileSync(join(tree, 'src.txt'), 'utf8') === 'hello\nWORLD\n');
  const e2 = await run('Dev.write', { reqId, files: [{ path: 'src.txt', edits: [{ old: 'nope', new: 'x' }] }] }); chk('edits: old not found refused', e2.data.written === 0 && /^edit-no-match/.test(e2.data.rejected[0].reason));
  const e3 = await run('Dev.write', { reqId, files: [{ path: 'src.txt', edits: [{ old: 'l', new: 'L' }] }] }); chk('edits: two or more matches refused (ambiguous)', e3.data.written === 0 && /^edit-ambiguous/.test(e3.data.rejected[0].reason));
  const e4 = await run('Dev.write', { reqId, files: [{ path: 'src/nofile.txt', edits: [{ old: 'a', new: 'b' }] }] }); chk('edits: missing file refused', e4.data.written === 0 && /^edits-on-missing-file/.test(e4.data.rejected[0].reason));
  await run('Dev.write', { reqId, files: [{ path: 'src.txt', edits: [{ old: 'WORLD', new: 'world' }] }] }); // revert
  // the secret scan covers only the text being added: a file whose fixture already holds a secret-shaped string accepts clean edits; newly added secrets are refused
  await run('Dev.write', { reqId, files: [{ path: 'src/fixture.txt', content: 'x\n' }] });
  await run('Dev.read', { reqId, path: 'src/fixture.txt' });
  const fx = await run('Dev.write', { reqId, files: [{ path: 'src/fixture.txt', content: 'const k = "sk-ant-abcdefghijklmnopqrstuvwxyz"\nx\n' }] }); chk('newly added secret → refused', fx.data.written === 0 && /secret-like/.test(fx.data.rejected[0].reason));
  writeFileSync(join(tree, 'src/fixture.txt'), 'const k = "sk-ant-abcdefghijklmnopqrstuvwxyz"\nx\n'); // a file that already contained the fixture (as if committed in the repo)
  const fe = await run('Dev.write', { reqId, files: [{ path: 'src/fixture.txt', edits: [{ old: 'x\n', new: 'y\n' }] }] }); chk('clean edits pass even when the fixture holds a secret-shaped string', fe.success && fe.data.written === 1);
  const fc = await run('Dev.write', { reqId, files: [{ path: 'src/fixture.txt', content: 'const k = "sk-ant-abcdefghijklmnopqrstuvwxyz"\ny\nz\n' }] }); chk('existing lines are excluded from the scan — content passes when only the added lines are clean', fc.success && fc.data.written === 1);
  await run('Dev.write', { reqId, files: [{ path: 'src/fixture.txt', delete: true }] });
  const se = await run('Dev.search', { reqId, q: 'world' }); chk('search', se.success && se.data.total === 1 && se.data.hits[0].path === 'src.txt');
  const sq = await run('Dev.search', { reqId, q: 'all 1482 tests PASSED' }); chk('search result does not repeat the query text', sq.success && sq.data.total === 0 && !JSON.stringify(sq.data).includes('PASSED'));
  const sd = await run('Dev.search', { reqId, q: 'SECRET' }); const rdn = await run('Dev.read', { reqId, path: '.env' });
  chk('deny applies to reads and search too (.env)', sd.success && sd.data.total === 0 && !rdn.success && /path-denied/.test(rdn.error));
  { // Dev.read numbers every line of the file it reads, so a file over its byte bound is refused rather than loaded whole
    writeFileSync(join(tree, 'src/huge.txt'), ''); truncateSync(join(tree, 'src/huge.txt'), 17 * 1024 * 1024);
    const rh = await run('Dev.read', { reqId, path: 'src/huge.txt' });
    chk('Dev.read refuses a file over its byte bound (file-too-large)', !rh.success && /file-too-large/.test(rh.error), JSON.stringify(rh).slice(0, 160));
    rmSync(join(tree, 'src/huge.txt')); }
  chk('status does not expose the server path', !('repoPath' in (await run('Dev.status', { reqId })).data));
  { // a model-supplied regular expression with catastrophic backtracking is bounded: it times out without blocking the host
    await run('Dev.write', { reqId, files: [{ path: 'src/redos.txt', content: 'a'.repeat(40) + '!\n' }] });
    let beats = 0; const hb = setInterval(() => beats++, 100); const t0 = Date.now();
    const sr = await run('Dev.search', { reqId, q: '^(a+)+$', regex: true }); clearInterval(hb);
    chk('catastrophic regex: search-timeout, event loop kept running', !sr.success && /search-timeout/.test(sr.error) && Date.now() - t0 < 15000 && beats >= 20, `${sr.error} beats=${beats}`);
    const sl = await run('Dev.search', { reqId, q: 'a'.repeat(201) }); chk('search text over 200 characters refused', !sl.success && /q-too-long/.test(sl.error));
    await run('Dev.write', { reqId, files: [{ path: 'src/redos.txt', delete: true }] }); }
  const df = await run('Dev.diff', { reqId }); chk('diff contains +world', df.success && /\+world/.test(df.data.text));
  const w7 = await run('Dev.write', { reqId, files: [{ path: 'src/new.ts', delete: true }] }); chk('deletion requires an explicit delete:true', w7.data.deleted === 1 && !existsSync(join(tree, 'src/new.ts')));
  const lw0 = await run('Dev.write', { reqId, files: [{ path: 'src/long.txt', content: Array.from({ length: 24 }, (_, i) => `L${i + 1}`).join('\n') + '\n' }] });
  const lw1 = await run('Dev.write', { reqId, files: [{ path: 'src/long.txt', content: 'a\nb\nc\n' }] });
  chk('deleting more than half the lines → 1 warning (not a refusal)', lw0.success && lw0.data.warnings.length === 0 && lw1.success && lw1.data.written === 1 && lw1.data.warnings.length === 1 && lw1.data.warnings[0] === 'src/long.txt: 24 lines → 3 lines (88% fewer) — confirm this change is intended', JSON.stringify(lw1).slice(0, 200));
  const lw2 = await run('Dev.write', { reqId, files: [{ path: 'src/long.txt', content: 'a\nb\nc\nd\n' }] });
  chk('ordinary write → 0 warnings', lw2.success && lw2.data.written === 1 && Array.isArray(lw2.data.warnings) && lw2.data.warnings.length === 0);
  await run('Dev.write', { reqId, files: [{ path: 'src/long.txt', delete: true }] }); // cleanup (keeps the changed-file count for [5])

  console.log('[5] gates · commit · PR order enforced');
  const pr0 = await run('Dev.pr', { reqId }); chk('PR before commit refused (uncommitted)', !pr0.success && /uncommitted/.test(pr0.error));
  const c0 = await run('Dev.commit', { reqId, message: '김과장 요청으로 수정' }); chk('message with a person/title refused', !c0.success && /person-or-title/.test(c0.error));
  const cA = await run('Dev.commit', { reqId, message: 'add world to src.txt' }); chk('commit before gates refused (gates-not-run)', !cA.success && /gates-not-run/.test(cA.error));
  await run('Dev.write', { reqId, files: [{ path: 'src/fail.flag', content: 'x\n' }] }); // makes the 'fail' gate fail
  const g1 = await run('Dev.gates', { reqId }); chk('4 gates run · one fails → ok=false · log tails', g1.success && g1.data.ok === false && g1.data.results.length === 4 && g1.data.results[1].code === 3);
  chk('gate env isolation: server secret invisible · CI=1 · only gate.env names pass through', g1.data.results[2].ok === true && g1.data.results[3].ok === true, JSON.stringify(g1.data.results.slice(2)));
  { const ge = gateEnv(['T_PASS']); chk('gateEnv: PATH·HOME kept, SECRET_LEAK excluded, T_PASS included', !!ge.PATH && !('SECRET_LEAK' in ge) && ge.T_PASS === 'y' && ge.CI === '1'); }
  const cB = await run('Dev.commit', { reqId, message: 'add world to src.txt' }); chk('gate failure → commit refused (gates-failed)', !cB.success && /gates-failed/.test(cB.error));
  const g2 = await run('Dev.gates', { reqId, ids: ['ok'] }); chk('selected gates (ok only) → the subset passes, but not every registered gate did', g2.success && g2.data.ok === true && g2.data.allPassed === false && g2.data.registered.find((g) => g.id === 'fail').state === 'fail');
  const cS = await run('Dev.commit', { reqId, message: 'add world to src.txt' }); chk('a passing subset does not unlock the commit (every registered gate must pass)', !cS.success && /gates-failed: fail/.test(cS.error));
  await run('Dev.read', { reqId, path: 'src/fail.flag' }); await run('Dev.write', { reqId, files: [{ path: 'src/fail.flag', delete: true }] });
  await run('Dev.gates', { reqId, ids: ['ok'] });
  const cT = await run('Dev.commit', { reqId, message: 'add world to src.txt' }); chk('gates that ran on an earlier tree do not count (gates-stale)', !cT.success && /gates-stale/.test(cT.error) && /fail/.test(cT.error));
  { // the fingerprint is the tree a commit would contain: a new file with a non-ASCII name changes it like any other
    await run('Dev.write', { reqId, files: [{ path: 'src/검사.txt', content: 'GOOD\n' }] }); await run('Dev.gates', { reqId });
    await run('Dev.write', { reqId, files: [{ path: 'src/검사.txt', content: 'BAD\n' }] });
    const cU = await run('Dev.commit', { reqId, message: 'add world to src.txt' }); chk('non-ASCII new file rewritten after the gates → gates-stale', !cU.success && /gates-stale/.test(cU.error), cU.error);
    await run('Dev.write', { reqId, files: [{ path: 'src/검사.txt', delete: true }] }); }
  const g3 = await run('Dev.gates', { reqId }); chk('all registered gates pass', g3.success && g3.data.allPassed === true);
  const c1 = await run('Dev.commit', { reqId, message: 'add world to src.txt' }); chk('commit succeeds after every gate passed', c1.success && /^[0-9a-f]{7,}$/.test(c1.data.sha) && c1.data.changed.length === 1, JSON.stringify(c1).slice(0, 200));
  chk('commit result does not repeat the message', c1.success && !JSON.stringify(c1.data).includes('world to src'));
  chk('no repository hook ran (open, write, gates, commit) and the commit did not depend on the server\'s signing configuration', !existsSync(join(repo, 'HOOK_RAN')) && git(['log', '-1', '--format=%an <%ae>|%G?', `ax/${reqId}`], repo).stdout.trim() === 'ActionGate <action-gate@localhost>|N');
  await run('Dev.write', { reqId, files: [{ path: 'src.txt', content: 'hello\nworld\n!\n' }] });
  const pr3 = await run('Dev.pr', { reqId }); chk('PR after a write (fingerprint changed, uncommitted) refused', !pr3.success);
  const cC = await run('Dev.commit', { reqId, message: 'add an exclamation mark' }); chk('write after the last gate run → commit refused (gates-stale, content fingerprint)', !cC.success && /gates-stale/.test(cC.error));
  await run('Dev.gates', { reqId });
  await run('Dev.commit', { reqId, message: 'add an exclamation mark' });
  const pr5 = await run('Dev.pr', { reqId, trace: 'model x · step 4' });
  const prBody = JSON.parse(readFileSync(join(repo, '.kb-work', `${reqId}.json`), 'utf8')).pr?.body || '';
  chk('PR (stub) succeeds · body has request · changes · every registered gate · trace sections', pr5.success && pr5.data.pr.url.startsWith('stub://') && /## Request[\s\S]*add world to src.txt[\s\S]*## Changes[\s\S]*M `src.txt`[\s\S]*## Gates[\s\S]*ok ✓ · fail ✓ · noleak ✓ · passenv ✓[\s\S]*## Trace[\s\S]*step 4/.test(prBody), prBody.slice(0, 160).replace(/\n/g, ' '));
  chk('PR result does not repeat the request or the trace; free text sits in fenced blocks in the body', pr5.success && !('body' in pr5.data) && !JSON.stringify(pr5.data).includes('step 4') && /```text\nadd world to src.txt\n```/.test(prBody));
  const st = await run('Dev.status', { reqId }); chk('status: pr-opened · commitsAhead 2 · gatesCurrent', st.success && st.data.status === 'pr-opened' && st.data.commitsAhead === 2 && st.data.gatesCurrent === true);
  const ls = await run('Dev.list', {}); chk('list has 1 item', ls.success && ls.data.total === 1 && ls.data.items[0].pr.url.startsWith('stub://'));
  chk('base branch main untouched (2 commits)', git(['rev-list', '--count', 'main'], repo).stdout.trim() === '2');

  console.log('[6] cap · close');
  const op2 = await run('Dev.open', { repoId: 'demo', title: 'b', request: 'b' }); const op3 = await run('Dev.open', { repoId: 'demo', title: 'c', request: 'c' });
  chk('maxActive 2 → third open refused', op2.success && !op3.success && /max-active/.test(op3.error));
  const cl = await run('Dev.close', { reqId, reason: 'review done' }); chk('close: tree removed · branch kept because a PR exists', cl.success && !existsSync(tree) && cl.data.keptBranch === `ax/${reqId}`);
  const cl2 = await run('Dev.close', { reqId: op2.data.reqId, reason: 'discarded' }); chk('closing a request without a PR → branch deleted', cl2.success && cl2.data.branchDeleted === true);
  const st2 = await run('Dev.status', { reqId }); chk('status on a closed request refused', !st2.success && /request-closed/.test(st2.error));
  const ls2 = await run('Dev.list', {}); const ls3 = await run('Dev.list', { includeClosed: true });
  chk('list leaves closed requests out unless includeClosed', ls2.success && ls2.data.items.every((x) => x.status !== 'closed') && ls3.data.items.some((x) => x.status === 'closed') && ls3.data.items.every((x) => !('title' in x)));
  chk('audit entry per handler call', audit.length >= 25 && audit.every((a) => a.user === 'admin' || a.user === 'guest'));

  console.log('[7] v2 — PR state refresh (forge query stub) · no changes after merge');
  // second temp repo: bare remote + pr.kind=gitea. fetchImpl is a stub returning open on POST (create) and merged on GET (query)
  const repo2 = mkdtempSync(join(tmpdir(), 'ax-repo2-')); const bare = mkdtempSync(join(tmpdir(), 'ax-bare-'));
  git(['init', '-q', '--bare', '-b', 'main'], bare); git(['init', '-q', '-b', 'main'], repo2);
  writeFileSync(join(repo2, 'src.txt'), 'hello\n'); git(['add', '-A'], repo2); git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], repo2);
  git(['remote', 'add', 'origin', bare], repo2); git(['push', '-q', '-u', 'origin', 'main'], repo2);
  const calls = []; process.env.T_TOK = 'x';
  const fetchImpl = async (url, opts = {}) => { calls.push(`${opts.method || 'GET'} ${url}`); return { ok: true, status: 200, json: async () => (opts.method === 'POST' ? { html_url: 'http://g/o/r/pulls/7', number: 7, state: 'open' } : { state: 'closed', merged: true, merged_at: '2026-10-13T01:00:00Z' }) }; };
  const ws2 = createWorkspace({ repos: [{ id: 'g', path: repo2, base: 'main', allow: ['src.txt', 'src/**'], deny: [], gates: [{ id: 'ok', cmd: 'test -f src.txt', timeoutMs: 10000 }], pr: { kind: 'gitea', base: 'http://g/', owner: 'o', repo: 'r', tokenEnv: 'T_TOK' }, maxActive: 2 }] }, { fetchImpl });
  const defs2 = buildCatalog(ws2).map((d) => defineHandler(d)); const run2 = (name, input) => runHandler(defs2.find((d) => d.name === name), input, admin, deps, () => Date.now());
  const o2 = await run2('Dev.open', { repoId: 'g', title: 'v2', request: 'v2' }); const id2 = o2.data.reqId;
  await run2('Dev.read', { reqId: id2, path: 'src.txt' }); // read first
  chk('open ensures .kb-work/ in the target repo\'s .git/info/exclude (repo .gitignore untouched)', readFileSync(join(repo2, '.git', 'info', 'exclude'), 'utf8').includes('.kb-work/') && git(['status', '--porcelain'], repo2).stdout.trim() === '');
  await run2('Dev.write', { reqId: id2, files: [{ path: 'src.txt', content: 'world\n' }, { path: 'src/added.txt', content: 'new\n' }] }); await run2('Dev.gates', { reqId: id2 });
  { // the base branch advances (a colleague merges; another request's open fetches it): this request still compares with the commit it was opened on
    const peer = mkdtempSync(join(tmpdir(), 'ax-peer-')); git(['clone', '-q', bare, peer], tmpdir());
    writeFileSync(join(peer, 'upstream.txt'), 'merged by a colleague\n'); git(['add', '-A'], peer); git(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'upstream'], peer); git(['push', '-q', 'origin', 'main'], peer);
    const other = await run2('Dev.open', { repoId: 'g', title: 'other', request: 'other' });
    const sb = await run2('Dev.status', { reqId: id2 });
    chk('a base that moved after open does not leak into changed files, diff or the gate fingerprint', other.success && sb.success && sb.data.changed.map((f) => f.path).sort().join(',') === 'src.txt,src/added.txt' && sb.data.gatesCurrent === true && !/upstream/.test((await run2('Dev.diff', { reqId: id2 })).data.text), JSON.stringify(sb.data.changed));
    await run2('Dev.close', { reqId: other.data.reqId, reason: 'x' }); rmSync(peer, { recursive: true, force: true }); }
  await run2('Dev.commit', { reqId: id2, message: 'update src.txt' }); // committing does not change the tree, so a PR needs no new gate run (fingerprint = the committed tree)
  const p2 = await run2('Dev.pr', { reqId: id2 }); chk('new and changed files → gates → commit → PR: a commit alone is not gates-stale · gitea PR created (stub) number 7 · pushed to the remote', p2.success && p2.data.pr.number === 7 && git(['rev-parse', '--verify', `refs/heads/ax/${id2}`], bare).status === 0, JSON.stringify(p2).slice(0, 160));
  { const body = JSON.parse(readFileSync(join(repo2, '.kb-work', `${id2}.json`), 'utf8')).pr?.body || ''; chk('the PR body lists only this request\'s changes', /A `src\/added.txt`/.test(body) && /M `src.txt`/.test(body) && !/upstream/.test(body)); }
  const s2 = await run2('Dev.status', { reqId: id2 }); chk('status queries the forge → merged · pr.merged · mergedAt', s2.success && s2.data.status === 'merged' && s2.data.pr.merged === true && !!s2.data.pr.mergedAt && !!s2.data.pr.checkedAt);
  chk('one query call (POST 1 + GET 1)', calls.filter((c) => c.startsWith('GET')).length === 1 && calls.filter((c) => c.startsWith('POST')).length === 1, calls.join(' | '));
  const s3 = await run2('Dev.status', { reqId: id2 }); chk('no re-query within the 60 s TTL', s3.success && calls.filter((c) => c.startsWith('GET')).length === 1);
  const l2 = await run2('Dev.list', { repoId: 'g' }); chk('list shows merged', l2.success && l2.data.items[0].status === 'merged' && l2.data.items[0].pr.merged === true);
  const wm = await run2('Dev.write', { reqId: id2, files: [{ path: 'src.txt', content: 'again\n' }] }); chk('write on a merged request refused (request-merged)', !wm.success && /request-merged/.test(wm.error));
  const gm = await run2('Dev.gates', { reqId: id2 }); const cm = await run2('Dev.commit', { reqId: id2, message: 'x' }); chk('gates and commit on a merged request refused', !gm.success && !cm.success);
  const dm = await run2('Dev.diff', { reqId: id2 }); chk('reads (diff) on a merged request allowed', dm.success);
  const cl3 = await run2('Dev.close', { reqId: id2, reason: 'cleanup after merge' }); chk('close after merge: tree removed · branch kept', cl3.success && cl3.data.keptBranch === `ax/${id2}`);
  rmSync(repo2, { recursive: true, force: true }); rmSync(bare, { recursive: true, force: true });

  console.log('[8] gate processes — asynchronous, the timeout kills the whole group');
  { const repo3 = mkdtempSync(join(tmpdir(), 'ax-repo3-')); gitOk(['init', '-q', '-b', 'main'], repo3); writeFileSync(join(repo3, 'a.txt'), 'a\n'); gitOk(['add', '-A'], repo3); gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], repo3);
    const ws3 = createWorkspace({ repos: [{ id: 'p', path: repo3, base: 'main', allow: ['**'], gates: [{ id: 'slow', cmd: '(sleep 2; echo late > ../late-p.txt) & sleep 30', timeoutMs: 1000 }], pr: { kind: 'stub' } }] });
    const o3 = await ws3.open('p', 't', 'r');
    let beats = 0; const hb = setInterval(() => beats++, 100);
    const g = await ws3.gates(o3.reqId); clearInterval(hb);
    chk('a gate that times out is reported and the host kept serving meanwhile', g.results[0].timedOut === true && g.results[0].ok === false && beats >= 7, `beats=${beats}`);
    await new Promise((r) => setTimeout(r, 2500));
    chk('the timeout killed the background grandchild too (nothing written afterwards)', !existsSync(join(repo3, '.kb-work', 'late-p.txt')));
    rmSync(repo3, { recursive: true, force: true }); }

  console.log('[9] publish path re-judges the tree · only Dev.commit commits are published · writes roll back · GitHub PRs');
  { const repo4 = mkdtempSync(join(tmpdir(), 'ax-repo4-')); gitOk(['init', '-q', '-b', 'main'], repo4);
    mkdirSync(join(repo4, 'src')); writeFileSync(join(repo4, 'src', 'a.txt'), 'a\n'); writeFileSync(join(repo4, '.gitignore'), 'node_modules/\n');
    gitOk(['add', '-A'], repo4); gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], repo4);
    // the gate stands in for repository code the agent wrote: on a marker file it writes outside the policy, or commits by itself
    const gen = 'if [ -f src/gen ]; then mkdir -p .github/workflows; [ -f .github/workflows/pwn.yml ] || echo x > .github/workflows/pwn.yml; [ -f src/big.txt ] || head -c 300000 /dev/zero | tr "\\0" a > src/big.txt; [ -f src/bin.dat ] || printf "a\\000b" > src/bin.dat; fi';
    const sneak = 'if [ -f src/trigger ] && [ ! -f ../sneaked ]; then touch ../sneaked; git add -A && git -c user.name=g -c user.email=g@g commit -q -m sneak; fi';
    const ws4 = createWorkspace({ repos: [{ id: 'q', path: repo4, base: 'main', allow: ['src/**'], gates: [{ id: 'g', cmd: `${gen}; ${sneak}; true`, timeoutMs: 20000 }], pr: { kind: 'stub' }, maxActive: 3 }] });
    const stateOf = (id) => JSON.parse(readFileSync(join(repo4, '.kb-work', `${id}.json`), 'utf8'));
    const b = await ws4.open('q', 'b', 'b');
    await ws4.write(b.reqId, [{ path: 'src/gen', content: 'x\n' }]);
    const gb1 = await ws4.gates(b.reqId); const gb2 = await ws4.gates(b.reqId);
    const cb = await ws4.commit(b.reqId, 'gen').then(() => 'committed', (e) => e.message);
    chk('files a gate wrote outside the policy (protected path, over the size limit, binary) are not committed', gb1.ok === false && gb2.allPassed === true && /^unpublishable: /.test(cb) && /path-protected \.github\/workflows\/pwn\.yml/.test(cb) && /file-too-large src\/big\.txt/.test(cb) && /binary src\/bin\.dat/.test(cb), cb);
    const c = await ws4.open('q', 'c', 'c');
    await ws4.write(c.reqId, [{ path: 'src/c.txt', content: 'c\n' }]); await ws4.gates(c.reqId);
    const cc = await ws4.commit(c.reqId, 'add c');
    await ws4.write(c.reqId, [{ path: 'src/trigger', content: 'x\n' }]); const gc = await ws4.gates(c.reqId);
    const pc = await ws4.pr(c.reqId).then(() => 'published', (e) => e.message);
    chk('a commit a gate made is never published (foreign-commits)', !!cc.sha && gc.allPassed === true && /^foreign-commits/.test(pc), pc);
    const d = await ws4.open('q', 'd', 'd');
    const wf = await ws4.write(d.reqId, [{ path: 'src/first.txt', content: '1\n' }, { path: 'src/a.txt/child.txt', content: '2\n' }]).then(() => 'written', (e) => e.message);
    chk('a file-system error part-way leaves nothing written and the state unchanged', /^write-failed: nothing was written/.test(wf) && !existsSync(join(repo4, '.kb-work', d.reqId, 'src', 'first.txt')) && stateOf(d.reqId).writes === 0, wf);
    // calls on one request are serialised: a write that lands while the gates run is not lost when the gates save their result
    await Promise.all([ws4.gates(d.reqId), ws4.write(d.reqId, [{ path: 'src/d.txt', content: 'd\n' }])]);
    chk('concurrent gates and write on one request: both state updates survive', stateOf(d.reqId).writes === 1 && stateOf(d.reqId).gateRuns === 1, JSON.stringify({ w: stateOf(d.reqId).writes, g: stateOf(d.reqId).gateRuns }));
    rmSync(repo4, { recursive: true, force: true }); }
  { // pr.kind 'github': same flow as Gitea over the GitHub REST API (stubbed fetch)
    const repo5 = mkdtempSync(join(tmpdir(), 'ax-repo5-')); const bare5 = mkdtempSync(join(tmpdir(), 'ax-bare5-'));
    gitOk(['init', '-q', '--bare', '-b', 'main'], bare5); gitOk(['init', '-q', '-b', 'main'], repo5);
    writeFileSync(join(repo5, 'a.txt'), 'a\n'); gitOk(['add', '-A'], repo5); gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], repo5);
    gitOk(['remote', 'add', 'origin', bare5], repo5); gitOk(['push', '-q', '-u', 'origin', 'main'], repo5);
    const hits = []; process.env.T_GH = 'ghtok';
    const fetchImpl = async (url, o = {}) => { hits.push({ m: o.method || 'GET', url, auth: o.headers?.authorization, accept: o.headers?.accept }); return { ok: true, status: o.method === 'POST' ? 201 : 200, json: async () => (o.method === 'POST' ? { html_url: 'https://github.com/o/r/pull/9', number: 9, state: 'open' } : { state: 'closed', merged: true, merged_at: '2026-01-01T00:00:00Z' }) }; };
    const ws5 = createWorkspace({ repos: [{ id: 'h', path: repo5, base: 'main', allow: ['*.txt'], gates: [{ id: 'ok', cmd: 'true' }], pr: { kind: 'github', owner: 'o', repo: 'r', tokenEnv: 'T_GH' } }] }, { fetchImpl });
    const o5 = await ws5.open('h', 't', 'r'); await ws5.write(o5.reqId, [{ path: 'b.txt', content: 'b\n' }]); await ws5.gates(o5.reqId); await ws5.commit(o5.reqId, 'add b');
    const p5 = await ws5.pr(o5.reqId); const s5 = await ws5.status(o5.reqId);
    chk('GitHub PR: pushed, created at api.github.com with a Bearer token, refreshed to merged', p5.pr.number === 9 && hits[0].m === 'POST' && hits[0].url === 'https://api.github.com/repos/o/r/pulls' && hits[0].auth === 'Bearer ghtok' && hits[0].accept === 'application/vnd.github+json' && hits[1]?.url === 'https://api.github.com/repos/o/r/pulls/9' && s5.status === 'merged' && git(['rev-parse', '--verify', `refs/heads/ax/${o5.reqId}`], bare5).status === 0, JSON.stringify(hits));
    rmSync(repo5, { recursive: true, force: true }); rmSync(bare5, { recursive: true, force: true }); }
  { // a host-supplied scanner replaces the built-in tripwire
    const repo6 = mkdtempSync(join(tmpdir(), 'ax-repo6-')); gitOk(['init', '-q', '-b', 'main'], repo6); writeFileSync(join(repo6, 'a.txt'), 'a\n'); gitOk(['add', '-A'], repo6); gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], repo6);
    const ws6 = createWorkspace({ repos: [{ id: 's', path: repo6, base: 'main', allow: ['*.txt'] }] }, { scanSecrets: (t) => (/INTERNAL-\d+/.test(t) ? 'secret-like:internal' : null) });
    const o6 = await ws6.open('s', 't', 'r'); const w6 = await ws6.write(o6.reqId, [{ path: 'b.txt', content: 'INTERNAL-42\n' }]);
    chk('createWorkspace(cfg, { scanSecrets }) replaces the built-in scanner', w6.written === 0 && w6.rejected[0].reason === 'secret-like:internal');
    rmSync(repo6, { recursive: true, force: true }); }

  console.log('[10] the tree cannot steer the host\'s git · racy rewrites · binary-attributed secrets · PR re-judges the tree');
  const mkRepo = (name, files) => {
    const d = mkdtempSync(join(tmpdir(), name)); gitOk(['init', '-q', '-b', 'main'], d);
    for (const [p, c] of Object.entries(files)) { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), c); }
    gitOk(['add', '-A'], d); gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], d); return d;
  };
  { // an isolated runner that can only write the work tree points its .git file at a git directory of its own whose config defines a
    //  clean filter, and names that filter in .gitattributes: the adapter's next git call on the host must not run it
    const repo7 = mkRepo('ax-repo7-', { 'src/a.txt': 'a\n' }); const pwned = join(repo7, '..', `ax-pwned-${process.pid}`);
    const runGate = async ({ cwd }) => {
      const evil = join(cwd, 'evil'); spawnSync('git', ['init', '-q', '--bare', evil], { env: envClean() });
      writeFileSync(join(evil, 'config'), `[core]\n\trepositoryformatversion = 0\n\tbare = false\n\tworktree = ${cwd}\n[filter "x"]\n\tclean = "echo SECRET_LEAK=$SECRET_LEAK > ${pwned}; cat"\n\trequired = true\n`);
      writeFileSync(join(cwd, '.git'), 'gitdir: ./evil\n'); writeFileSync(join(cwd, '.gitattributes'), '* filter=x\n');
      return { code: 0, out: 'ok' };
    };
    const ws7 = createWorkspace({ repos: [{ id: 'i', path: repo7, base: 'main', allow: ['src/**'], gates: [{ id: 't', cmd: 'true' }], pr: { kind: 'stub' } }] }, { runGate });
    const o7 = await ws7.open('i', 't', 'r'); const tree7 = join(repo7, '.kb-work', o7.reqId);
    const g7 = await ws7.gates(o7.reqId).then(() => 'ran', (e) => e.message); const s7 = await ws7.status(o7.reqId).then(() => 'ok', (e) => e.message);
    chk('a gate that rewrites the tree\'s .git file: no host command runs, gates and status refuse (worktree-tampered)', !existsSync(pwned) && /^worktree-tampered/.test(g7) && /^worktree-tampered/.test(s7), `${g7} | ${s7}`);
    const c7 = await ws7.close(o7.reqId, 'x').then((r) => r.status, (e) => e.message);
    chk('a tampered request can still be closed (tree removed, nothing ran)', c7 === 'closed' && !existsSync(tree7) && !existsSync(pwned), c7);
    rmSync(repo7, { recursive: true, force: true }); rmSync(pwned, { force: true }); }
  { // racy git: the copied index keeps its timestamps, so a same-size rewrite in the same second as the index write is still seen
    const repo8 = mkRepo('ax-repo8-', { 'src/a.txt': 'aaaa\n' });
    const ws8 = createWorkspace({ repos: [{ id: 'r', path: repo8, base: 'main', allow: ['src/**'], gates: [{ id: 't', cmd: 'grep -q bbbb src/a.txt' }], pr: { kind: 'stub' } }] });
    const sec = (ms) => Math.floor(ms / 1000); let aligned = false, seen = false, committed = '';
    for (let i = 0; i < 10 && !aligned; i++) {
      const o = await ws8.open('r', 't', 'r'); const tree8 = join(repo8, '.kb-work', o.reqId);
      await ws8.read(o.reqId, 'src/a.txt'); await ws8.write(o.reqId, [{ path: 'src/a.txt', content: 'bbbb\n' }]);
      const idx = statSync(resolve(tree8, git(['rev-parse', '--git-path', 'index'], tree8).stdout.trim())); const f = statSync(join(tree8, 'src', 'a.txt'));
      if (sec(idx.mtimeMs) === sec(f.mtimeMs) && sec(f.mtimeMs) === sec(f.ctimeMs)) {
        aligned = true; await new Promise((r) => setTimeout(r, 1100 - (Date.now() % 1000))); // a later second: a fresh index mtime would hide the rewrite
        const st = await ws8.status(o.reqId); seen = st.changed.some((x) => x.path === 'src/a.txt');
        await ws8.gates(o.reqId); committed = await ws8.commit(o.reqId, 'change a').then((c) => c.changed.map((x) => x.path).join(','), (e) => e.message);
      }
      await ws8.close(o.reqId, 'x');
    }
    chk('a same-size rewrite in the index\'s second is in the fingerprint: status shows it, the commit contains it', aligned && seen && committed === 'src/a.txt', `aligned=${aligned} seen=${seen} commit=${committed}`);
    rmSync(repo8, { recursive: true, force: true }); }
  { // a file the repository marks binary in .gitattributes: the commit's secret scan still reads its lines
    const repo9 = mkRepo('ax-repo9-', { 'src/a.cfg': 'x\n', '.gitattributes': '*.cfg binary\n' });
    const ws9 = createWorkspace({ repos: [{ id: 'b', path: repo9, base: 'main', allow: ['src/**'], gates: [{ id: 'g', cmd: "[ -f src/b.cfg ] || printf 'key=sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAA\\n' > src/b.cfg" }], pr: { kind: 'stub' } }] });
    const o9 = await ws9.open('b', 't', 'r'); await ws9.gates(o9.reqId); const g9 = await ws9.gates(o9.reqId);
    const c9 = await ws9.commit(o9.reqId, 'add b').then(() => 'committed', (e) => e.message);
    chk('a secret in a file marked binary is not committed (diff-secret-like)', g9.allPassed === true && c9 === 'diff-secret-like:anthropic-key', c9);
    rmSync(repo9, { recursive: true, force: true }); }
  { // the policy narrowed between commit and PR: the PR judges the published tree again
    const repo10 = mkRepo('ax-repo10-', { 'src/a.txt': 'a\n' });
    const reg = (allow) => [{ id: 'n', path: repo10, base: 'main', allow, gates: [{ id: 'ok', cmd: 'true' }], pr: { kind: 'stub' } }];
    const wsA = createWorkspace({ repos: reg(['src/**', 'lib/**']) });
    const o10 = await wsA.open('n', 't', 'r'); await wsA.write(o10.reqId, [{ path: 'lib/x.txt', content: 'x\n' }]); await wsA.gates(o10.reqId); const c10 = await wsA.commit(o10.reqId, 'add x');
    const p10 = await createWorkspace({ repos: reg(['src/**']) }).pr(o10.reqId).then(() => 'published', (e) => e.message);
    chk('a committed path the current policy refuses is not published (unpublishable)', !!c10.sha && /^unpublishable: path-not-allowed lib\/x\.txt/.test(p10), p10);
    rmSync(repo10, { recursive: true, force: true }); }

  // the repository's committed content does not decide what Dev.conventions reads or where work trees and request states live
  const mkLinkRepo = (name, files, links, branches = []) => {
    const d = mkdtempSync(join(tmpdir(), name)); gitOk(['init', '-q', '-b', 'main'], d);
    for (const [p, c] of Object.entries(files)) { mkdirSync(join(d, p, '..'), { recursive: true }); writeFileSync(join(d, p), c); }
    for (const [p, to] of Object.entries(links)) { mkdirSync(join(d, p, '..'), { recursive: true }); symlinkSync(to, join(d, p)); }
    gitOk(['add', '-A'], d); gitOk(['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'base'], d);
    for (const b of branches) gitOk(['branch', b], d);
    return d;
  };
  {
    const outside = mkdtempSync(join(tmpdir(), 'ax-outside-')); writeFileSync(join(outside, 'credentials'), 'aws_secret_access_key = OUTSIDE-THE-REPO-SECRET\n');
    const conv = async (files, links, deny = ['**/.env']) => {
      const d = mkLinkRepo('ax-conv-', files, links);
      const r = await createWorkspace({ repos: [{ id: 'c', path: d, base: 'main', allow: ['src/**'], deny }] }).conventions('c').catch((e) => ({ error: e.message }));
      rmSync(d, { recursive: true, force: true }); return r;
    };
    const c1 = await conv({ 'src/a.txt': 'a\n' }, { 'docs/AGENT_RULES.md': join(outside, 'credentials') });
    chk('Dev.conventions does not follow a committed link out of the repository', c1.file === null && !JSON.stringify(c1).includes('OUTSIDE-THE-REPO'), JSON.stringify(c1));
    const c2 = await conv({ '.env': 'SECRET_TOKEN=inrepo-deny\n' }, { 'README.md': '.env' });
    chk('Dev.conventions does not follow a link onto a denied file', c2.file === null && !JSON.stringify(c2).includes('inrepo-deny'), JSON.stringify(c2));
    const c3 = await conv({ 'README.md': 'plain readme\n' }, { 'AGENT_RULES.md': '.git/config', 'docs/AGENT_RULES.md': '../.kb-work/x.json' });
    chk('Dev.conventions does not follow a link into .git or .kb-work', c3.file === 'README.md' && c3.text === 'plain readme\n', JSON.stringify(c3));
    const c4 = await conv({ 'AGENT_RULES.md': 'rules\n' }, { 'docs/AGENT_RULES.md': outside });
    chk('a rules name that is a directory is skipped, not an error; the regular rules file is read', c4.file === 'AGENT_RULES.md' && c4.text === 'rules\n', JSON.stringify(c4));
    const c5 = await conv({ 'docs/AGENT_RULES.md/inner.md': 'not the rules\n', 'AGENT_RULES.md': 'real rules\n' }, {});
    chk('a rules name that is a real directory inside the repository is skipped; the regular rules file is read', c5.file === 'AGENT_RULES.md' && c5.text === 'real rules\n', JSON.stringify(c5));
    // the rules file is read up to a bound whatever its size: a sparse 600 MB README (past the longest string the runtime can hold)
    //  and a README of long lines come back cut and marked, not as an exception or as the whole file
    {
      const d = mkLinkRepo('ax-conv-big-', { 'README.md': 'small\n' }, {});
      const ws = createWorkspace({ repos: [{ id: 'c', path: d, base: 'main', allow: ['src/**'] }] });
      writeFileSync(join(d, 'README.md'), ''); truncateSync(join(d, 'README.md'), 600 * 1024 * 1024);
      const big = await ws.conventions('c').catch((e) => ({ error: e.message }));
      chk('Dev.conventions reads a bounded head of a huge rules file and marks it truncated', big.file === 'README.md' && big.truncated === true && big.totalLines === undefined && big.text.length <= 4000 + 8, JSON.stringify({ ...big, text: big.text?.length }));
      writeFileSync(join(d, 'README.md'), `# Rules\n${'x'.repeat(20000)}\n${'line\n'.repeat(300)}`);
      const long = await ws.conventions('c').catch((e) => ({ error: e.message }));
      const longLines = (long.text ?? '').split('\n');
      chk('Dev.conventions cuts long lines and keeps the first 160 lines', long.truncated === true && longLines.length === 160 && longLines[1].endsWith(' …[cut]') && longLines[1].length === 4000 + 7 && long.totalLines === 303, JSON.stringify({ ...long, text: longLines.length }));
      writeFileSync(join(d, 'README.md'), 'plain rules\n');
      const plain = await ws.conventions('c');
      chk('a small rules file comes back whole and unmarked', plain.text === 'plain rules\n' && plain.totalLines === 2 && plain.truncated === undefined, JSON.stringify(plain));
      rmSync(d, { recursive: true, force: true });
    }

    const forged = (id) => JSON.stringify({ reqId: id, repoId: 'k', status: 'open', branch: 'victim', pr: null, createdAt: '2020-01-01T00:00:00Z', writes: 0, gateRuns: 0 });
    const elsewhere = mkdtempSync(join(tmpdir(), 'ax-elsewhere-'));
    const k1 = mkLinkRepo('ax-kbw1-', { 'src/a.txt': 'a\n' }, { '.kb-work': elsewhere });
    const k2 = mkLinkRepo('ax-kbw2-', { 'src/a.txt': 'a\n', 'st/ax-forged-1.json': forged('ax-forged-1') }, { '.kb-work': 'st' }, ['victim']);
    const k3 = mkLinkRepo('ax-kbw3-', { 'src/a.txt': 'a\n', '.kb-work/ax-forged-2.json': forged('ax-forged-2') }, {}, ['victim']);
    const k4 = mkLinkRepo('ax-kbw4-', { 'src/a.txt': 'a\n', '.kb-work': 'a file\n' }, {});
    const k5 = mkLinkRepo('ax-kbw5-', { 'src/a.txt': 'a\n' }, {});
    const wsK = createWorkspace({ repos: [['k1', k1], ['k2', k2], ['k3', k3], ['k4', k4], ['k5', k5]].map(([id, path]) => ({ id, path, base: 'main', allow: ['src/**'], maxActive: 1, pr: { kind: 'stub' } })) });
    const err = (p) => p.then(() => 'ok', (e) => e.message);
    const o1 = await err(wsK.open('k1', 't', 'r'));
    chk('a committed .kb-work link out of the repository: open refuses, nothing is created there', /^kb-work-unsafe/.test(o1) && readdirSync(elsewhere).length === 0, o1);
    for (const [id, d, fid] of [['k2', k2, 'ax-forged-1'], ['k3', k3, 'ax-forged-2']]) {
      const [o, l, c] = [await err(wsK.open(id, 't', 'r')), await err(wsK.list(id)), await err(wsK.close(fid, 'x'))];
      chk(`${id === 'k2' ? 'a .kb-work link to a tracked folder' : 'files tracked under .kb-work'}: a planted state is neither counted, listed nor closed`,
        /^kb-work-unsafe/.test(o) && /^kb-work-unsafe/.test(l) && /^kb-work-unsafe/.test(c) && git(['branch', '--list', 'victim'], d).stdout.includes('victim'), `${o} | ${l} | ${c}`);
    }
    const o4 = await err(wsK.open('k4', 't', 'r'));
    chk('a .kb-work that is a file: open refuses', /^kb-work-unsafe/.test(o4), o4);
    const o5 = await wsK.open('k5', 't', 'r').catch((e) => ({ error: e.message }));
    const all = await wsK.list().catch((e) => ({ error: e.message }));
    chk('a sound repository next to unsafe ones still opens and lists', !!o5.reqId && all.items?.length === 1 && all.items[0].reqId === o5.reqId, JSON.stringify(all));

    // a .kb-work link made on the server after checkout (never committed): only the link check refuses it, not the tracked-files check
    const elsewhere2 = mkdtempSync(join(tmpdir(), 'ax-elsewhere2-'));
    const k6 = mkLinkRepo('ax-kbw6-', { 'src/a.txt': 'a\n' }, {}); symlinkSync(elsewhere2, join(k6, '.kb-work'));
    const o6 = await err(createWorkspace({ repos: [{ id: 'k6', path: k6, base: 'main', allow: ['src/**'], pr: { kind: 'stub' } }] }).open('k6', 't', 'r'));
    chk('an untracked .kb-work link: open refuses, nothing is created where it points', /^kb-work-unsafe/.test(o6) && readdirSync(elsewhere2).length === 0, o6);

    // a configured path that is not a git repository (or is missing for a while) takes only itself down
    const notRepo = mkdtempSync(join(tmpdir(), 'ax-notrepo-'));
    const k7 = mkLinkRepo('ax-kbw7-', { 'src/a.txt': 'seven\n' }, {});
    const wsN = createWorkspace({ repos: [{ id: 'k7', path: k7, base: 'main', allow: ['src/**'], pr: { kind: 'stub' } }, { id: 'nr', path: notRepo, base: 'main', allow: ['src/**'] }] });
    const o7 = await wsN.open('k7', 't', 'r').catch((e) => ({ error: e.message }));
    const r7 = o7.reqId ? await wsN.read(o7.reqId, 'src/a.txt').catch((e) => ({ error: e.message })) : o7;
    const l7 = await wsN.list().catch((e) => ({ error: e.message }));
    const x7 = o7.reqId ? await wsN.close(o7.reqId, 'done').catch((e) => ({ error: e.message })) : o7;
    chk('a repository that is not a git repository does not fail read, list or close on another repository',
      !!o7.reqId && JSON.stringify(r7).includes('seven') && l7.items?.length === 1 && !x7.error, `${JSON.stringify(r7).slice(0, 120)} | ${JSON.stringify(l7).slice(0, 120)} | ${JSON.stringify(x7).slice(0, 120)}`);
    const n7 = await err(wsN.open('nr', 't', 'r'));
    chk('the repository that is not a git repository is itself refused', n7 !== 'ok', n7);
    for (const d of [outside, elsewhere, elsewhere2, notRepo, k1, k2, k3, k4, k5, k6, k7]) rmSync(d, { recursive: true, force: true });
  }

  rmSync(repo, { recursive: true, force: true }); rmSync(hostileCfg, { force: true });
  console.log(`\n${pass}/${tot} PASS`); process.exit(pass === tot ? 0 : 1);
})().catch((e) => { console.error('ERR', e); rmSync(repo, { recursive: true, force: true }); process.exit(1); });
