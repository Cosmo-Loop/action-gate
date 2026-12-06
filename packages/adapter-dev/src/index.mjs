// @cosmo-loop/action-gate-adapter-dev — development request path. The agent changes code only through pull requests.
//  Principle: one request = one isolated work tree = one ax/ branch. Writes are confined to the tree, so Dev.write is a 'sandbox' (sandbox:true, the loop may run it automatically).
//  Dev.gates runs repository code — code the agent may just have written — as the server's OS user, so it is a sandbox only when the host injected an
//  isolated gate runner (createWorkspace(cfg, { runGate })); otherwise it waits for a person like open, commit, PR and close.
//  Pushing to the base branch and arbitrary shell commands are not in the catalog. The safeguards (path policy, limits, secret scan, gate fingerprint) live in workspace.mjs.
//  This file is declarations only — no DB, network or fs access; it only calls the ports.

export const PERM = Object.freeze({ READ: 'dev:read', WRITE: 'dev:write', PR: 'dev:pr' });
// No per-repository permission axis: whoever holds dev:write may open requests on, and change, every registered repository.
export const EXEMPT = 'development requests are per work tree (reqId) — no tenant scope axis';

const q = (name, desc, input, run) => ({ name, kind: 'query', permission: PERM.READ, input, desc, run });
const c = (name, desc, input, run, permission, extra = {}) => ({ name, kind: 'command', permission, scopeExempt: EXEMPT, input, desc, run, ...extra });
const S = (required = false) => ({ type: 'string', ...(required ? { required: true } : {}) });
const N = () => ({ type: 'number' });

/** Ports (the object returned by createWorkspace in workspace.mjs) → HandlerDef[] */
export function buildCatalog(ports) {
  const p = ports;
  return [
    q('Dev.repos', 'Registered repositories that accept development requests (id, base branch, allowed/denied paths, gates). A request that changes code picks the repository id here first', {}, async () => p.repos()),
    q('Dev.list', 'Development requests that are not closed (status, branch, PR). input: repoId (omit = all) · includeClosed (true to list closed ones too)', { repoId: S(), includeClosed: { type: 'boolean' } }, async (_c, i) => p.list(i.repoId, { includeClosed: i.includeClosed === true })),
    q('Dev.status', 'State of one request — changed files, per-gate result on the current tree, fingerprint, PR. input: reqId (required)', { reqId: S(true) }, async (_c, i) => p.status(i.reqId)),
    q('Dev.conventions', 'Writing rules of the repository (docs/AGENT_RULES.md or the rules section of the README). Read once before changing code. input: repoId (required)', { repoId: S(true) }, async (_c, i) => p.conventions(i.repoId)),
    q('Dev.read', 'Raw text of a file inside the work tree (line range). The "N: " line-number prefix in the result is for display only — strip it and write the raw text when using Dev.write. input: reqId (required) · path (required, relative to the tree) · offset (first line, 1-based) · limit (default 200, max 400)',
      { reqId: S(true), path: S(true), offset: N(), limit: N() }, async (_c, i) => p.read(i.reqId, i.path, i.offset ?? 1, i.limit ?? 200)),
    q('Dev.search', 'Full-text search inside the work tree (files a commit would contain; denied paths excluded). input: reqId (required) · q (required, ≤200 characters) · regex (true if q is a JavaScript regular expression; the search stops after 5 s) · pattern (path substring) · limit (default 50, max 200)',
      { reqId: S(true), q: S(true), regex: { type: 'boolean' }, pattern: S(), limit: N() }, async (_c, i) => p.search(i.reqId, i.q, { regex: !!i.regex, pattern: i.pattern, limit: i.limit ?? 50 })),
    q('Dev.diff', 'Changes against the commit the request was opened on (unified diff; uncommitted and new files included, denied paths left out). input: reqId (required) · path (to see a single file only)', { reqId: S(true), path: S() }, async (_c, i) => p.diff(i.reqId, i.path)),
    c('Dev.open', 'Open a development request — creates the work tree and the ax/ branch (human confirmation). input: repoId (required, an id from Dev.repos) · title (required, one line) · request (required, the original request text)',
      { repoId: S(true), title: S(true), request: S(true) }, async (_c, i) => p.open(i.repoId, i.title, i.request), PERM.WRITE),
    c('Dev.write', 'Write or delete files inside the work tree (sandbox — may run without confirmation). To change an existing file prefer the partial-edit form {path, edits:[{old,new}]} (each old must match the current file exactly once, whitespace included; edits apply in order) — smaller and safer than rewriting the whole content. New files: {path, content}. An existing file can be written or deleted only if it was read with Dev.read earlier in the same request (unread is rejected) — change it while preserving what was read. Every file must pass every check before any is written (atomic). input: reqId (required) · files (required, [{path, content} | {path, delete:true}], ≤30 files · ≤200KB per file · ≤1MB total · text only · inside allowed paths · no well-known credential shapes)',
      { reqId: S(true), files: { type: 'array', required: true } }, async (_c, i) => p.write(i.reqId, i.files), PERM.WRITE, { sandbox: true }),
    c('Dev.gates', 'Run the registered gates (tsc, boundary, test, ...) in the work tree and record each result with the tree fingerprint. There are no arbitrary commands. Commit and PR need every registered gate passed on the current tree; ids runs a subset while iterating. input: reqId (required) · ids (list of gate ids, omit = all)',
      { reqId: S(true), ids: { type: 'array' } }, async (_c, i) => p.gates(i.reqId, i.ids), PERM.WRITE, p.gatesIsolated === true ? { sandbox: true } : {}),
    c('Dev.commit', 'Commit the work tree changes (human confirmation). Condition: every registered gate passed on the current tree fingerprint (not run, stale or failed → rejected — fix first and rerun the gates), and every changed file passes the same path, size and text rules as Dev.write (gate output must be git-ignored). Message rules: first line ≤72 characters, the repository name policy. input: reqId (required) · message (required)',
      { reqId: S(true), message: S(true) }, async (_c, i) => p.commit(i.reqId, i.message), PERM.WRITE),
    c('Dev.pr', 'Push the branch and open a PR (human confirmation). Condition: there are commits, nothing uncommitted, and every registered gate passed on the current tree. The body is generated (request, changes, every gate, trace). input: reqId (required) · trace (optional, summary string of the agent trace)',
      { reqId: S(true), trace: S() }, async (_c, i) => p.pr(i.reqId, i.trace), PERM.PR),
    c('Dev.close', 'Close a request — removes the work tree (and the branch too if there is no PR). Cleanup after merge, or abandonment (human confirmation). input: reqId (required) · reason (required)',
      { reqId: S(true), reason: S(true) }, async (_c, i) => p.close(i.reqId, i.reason), PERM.WRITE),
  ];
}

/** Operator → development permissions: holders of `adminPerm` (default 'KB_ADMIN', the Studio host's administrator code) get write and PR; everyone else read only */
export function devPerms(operator, { adminPerm = 'KB_ADMIN' } = {}) {
  const admin = (operator?.perms || []).includes(adminPerm);
  return admin ? [PERM.READ, PERM.WRITE, PERM.PR] : [PERM.READ];
}

/** Sandbox auto-run predicate (passed to runAgent autoCommands) */
export const isSandbox = (def) => def?.sandbox === true;
