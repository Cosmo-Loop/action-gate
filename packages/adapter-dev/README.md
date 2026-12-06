# @cosmo-loop/action-gate-adapter-dev

An ActionGate adapter that gives an agent exactly one way to change code: an isolated git work tree, a set of registered gate commands, and a pull request that a person merges. Pull requests are opened through the Gitea or GitHub API (or recorded locally with `pr.kind: 'stub'`); other forges are not supported.

The package has two layers. `index.mjs` is the declaration layer: it turns a set of workspace *ports* into a closed `Dev.*` action catalogue for `runAgent`. `workspace.mjs` is the runtime: it implements those ports over `git worktree`, the file system and the forge API, and carries every safeguard — the path policy, size limits, a secret tripwire, the read-before-write rule, tree fingerprints, and the rule that nothing is committed or published unless **every registered gate passed on the exact tree that is committed**.

The adapter is a host of the core in the sense of [docs/HOST_CONTRACT.md](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md) §5. Only `Dev.write` is declared `sandbox: true` by default, so the agent loop may run it without a confirmation click: its effect is a file change inside the request's work tree. `Dev.gates` runs repository code — including tests and sources the agent just wrote — as the server's operating-system user, so it waits for a person unless the host injects an isolated gate runner (see [Gate isolation](#gate-isolation)). Opening a request, committing, opening a pull request and closing a request always wait for a person.

## Install

```bash
npm i @cosmo-loop/action-gate-adapter-dev @cosmo-loop/action-gate
```

`@cosmo-loop/action-gate` is a peer dependency (`^1.0.0`). Requires Node.js 22.13 or newer and a `git` executable on `PATH`. The package is plain ESM with hand-written declarations (`index.d.ts`, `workspace.d.ts`).

## Exports

### `@cosmo-loop/action-gate-adapter-dev`

| Export | Description |
|---|---|
| `buildCatalog(ports)` | Returns the `Dev.*` `HandlerDef[]` (seven queries, six commands) bound to the given ports. Pass each definition through `defineHandler` from the core. |
| `devPerms(operator, { adminPerm? })` | Effective permissions for an operator object: `dev:read`, `dev:write`, `dev:pr` when its `perms` include `adminPerm` (default `KB_ADMIN`, the reference Studio host's administrator code), otherwise `dev:read` only. |
| `isSandbox(def)` | `true` when `def.sandbox === true`; suitable as `RunAgentOptions.autoCommands`. Matches `Dev.write`, and `Dev.gates` only with an injected gate runner. |
| `PERM` | `{ READ: 'dev:read', WRITE: 'dev:write', PR: 'dev:pr' }`. |
| `EXEMPT` | The `scopeExempt` reason attached to every command (requests are keyed by `reqId`, not by a tenant scope). |

### `@cosmo-loop/action-gate-adapter-dev/workspace`

| Export | Description |
|---|---|
| `createWorkspace({ reposFile } \| { repos }, { now?, fetchImpl?, runGate?, scanSecrets? })` | Validates the registration (a malformed entry fails the load) and builds the port object `buildCatalog` consumes: `repos`, `list`, `status`, `conventions`, `read`, `search`, `diff`, `open`, `write`, `gates`, `commit`, `pr`, `close`, plus the flag `gatesIsolated`. `runGate` is an isolated gate runner (see [Gate isolation](#gate-isolation)); `scanSecrets(text) → reason \| null` replaces the built-in tripwire on writes, commits and PR text. |
| `LIMITS` | Frozen limits: `filesPerWrite` 30, `fileBytes` 200 KiB, `totalBytes` 1 MiB, `readLines` 400, `searchHits` 200, `searchQueryChars` 200, `searchMs` 5000, `searchConcurrent` 2, `searchLineChars` 4000, `diffLines` 4000, `gateTailLines` 200, `maxActive` 3. |
| `DEFAULT_PROTECTED` | Globs the agent may never write even inside `allow`: package manifests, lockfiles and package-manager configuration (`.npmrc`, `.yarnrc*`, `pnpm-workspace.yaml`), git metadata (`.gitignore`, `.gitattributes`, `.gitmodules`), hook directories (`.husky/**`, `**/.githooks/**`) and CI definitions (`.github/**`, `.gitea/**`, `.forgejo/**`, `.gitlab-ci.yml`, `.gitlab/**`, `.woodpecker*`, `.drone.yml`, `.circleci/**`, `Jenkinsfile`). Per-repository `protected` globs are appended. |
| `pathAllowed(rel, allow?, deny?, protect?)` | `{ ok: true }` or `{ ok: false, reason }`, in the order protected → deny → allow. Non-normalised paths (leading or trailing `/`, `//`, `.` or `..` segments, backslashes) and any `.git` segment are `path-invalid`. protected and deny compare case-insensitively. `allow` defaults to nothing. |
| `gateEnv(extra?)` | The environment handed to gate commands: a minimal allow-list (`PATH`, `HOME`, locale, `TMPDIR`, …) plus `CI=1`, `ACTIONGATE_GATE=1`, and only the variable names a gate declares in `env: [...]`. |
| `scanSecrets(text)` | `secret-like:<shape>` when the text matches a well-known credential shape, otherwise `null`. Shapes: Anthropic and OpenAI-style `sk-` keys (OpenAI-style only with a digit), GitHub `gh?_`/`github_pat_`, GitLab `glpat-`, Slack `xox?-`, Google `AIza`, Stripe `sk_live_`/`rk_live_`, npm access tokens (`npm_` + 36 characters), AWS `AKIA`/`ASIA` key ids, any PEM `PRIVATE KEY` header, a quoted value assigned to a `password`/`passwd`/`pwd`/`secret`/`token`/`api_key`/`access_key` name (JSON and YAML keys included), an upper-case `.env` assignment to such a name, and `scheme://user:password@` credentials. Assigned values count only when they contain a non-letter character, so identifiers such as `"csrfToken"` pass; so do all-letter passwords, unknown vendor formats and secrets split or encoded. A tripwire for the obvious mistake, not a secret scanner. |
| `checkNamePolicy(text, patterns?)` | `person-or-title:<match>` when a pattern matches; otherwise `null`. Applied to commit messages and PR titles. |
| `DEFAULT_NAME_PATTERNS` | The default name policy, and the only one built in: a Korean honorific (`님`) after a 2–4 syllable Hangul word, and the Korean job titles 차장, 부장, 과장, 대리, 사원, 팀장, 이사, 사장 after 1–3 Hangul syllables. It recognises nothing in other languages. Replace it per repository with `namePolicy` or turn it off with `namePolicy: []`. |
| `globToRe(glob, flags?)` | `*` and `?` within one segment, `**` across segments, `**/` also matching zero directories. Brace sets, character classes and `!` negation throw. |
| Types | `WorkspaceConfig`, `RepoConfig`, `WorkspaceDeps`, `DevPorts`, `GateDef` |

## The catalogue

| Action | Kind | Permission | Effect |
|---|---|---|---|
| `Dev.repos` | query | `dev:read` | Registered repositories: id, base branch, allow/deny/protected globs, gate ids, PR kind. |
| `Dev.list` | query | `dev:read` | Requests that are not closed (`includeClosed: true` lists closed ones too), optionally for one repository. |
| `Dev.status` | query | `dev:read` | One request: changed files, each registered gate's state on the current tree (`pass`, `fail`, `stale`, `not-run`), tree fingerprint, PR state. |
| `Dev.conventions` | query | `dev:read` | The repository's writing rules, read from the first of `docs/AGENT_RULES.md`, `AGENT_RULES.md`, `README.md` that is a regular file passing the same target check as `Dev.read` (a link out of the repository, onto a denied path, into `.git` or `.kb-work` is skipped). It reads at most the first 64 KiB and returns the first 160 lines, each cut at 4000 characters with ` …[cut]`; `truncated: true` marks a cut text, and `totalLines` is given only when the whole file was read. |
| `Dev.read` | query | `dev:read` | File content in the work tree, by line range. Lines are prefixed `N: ` for display; the prefix must be stripped before writing. `deny` applies. A file over 16 MiB is refused (`file-too-large`). |
| `Dev.search` | query | `dev:read` | Literal or regular-expression search over the files a commit would contain, `deny` applied. The pattern is capped at 200 characters and the search runs in a worker thread that is stopped after 5 seconds; at most two searches run at once in the process, further ones wait. |
| `Dev.diff` | query | `dev:read` | Unified diff from the commit the request was opened on to the tree a commit would contain (new files included). Denied paths are left out and counted in `hiddenDenied`. |
| `Dev.open` | command | `dev:write` | Create the work tree and an `ax/` branch for a request. Confirmed by a person. |
| `Dev.write` | command, `sandbox` | `dev:write` | Write, partially edit (`edits: [{ old, new }]`) or delete files inside the tree. Atomic: one rejected file rejects the whole call, and a file-system error part-way rolls back what was written. |
| `Dev.gates` | command (`sandbox` only with `runGate`) | `dev:write` | Run the registered gate commands (all, or the subset `ids`) in the tree and record each result with the tree fingerprint. No arbitrary commands. |
| `Dev.commit` | command | `dev:write` | Commit, only if every registered gate passed on the current fingerprint and every file that differs from the base passes the `Dev.write` rules (path policy, regular file, size, text). Confirmed by a person. |
| `Dev.pr` | command | `dev:pr` | Push the branch and open a pull request, under the same conditions, and only when every commit on the branch was made by `Dev.commit`; the body lists every registered gate. Confirmed by a person. |
| `Dev.close` | command | `dev:write` | Remove the work tree (and the branch when no PR exists). Confirmed by a person. |

Rejection reasons a caller will see include `path-protected`, `path-denied`, `path-not-allowed`, `path-invalid`, `path-escape`, `path-dangling-link`, `path-ignored` (git ignores the path, so it would never be committed), `unread` (an existing file must be read in the same request before it is written or deleted), `edit-no-match`, `edit-ambiguous`, `edits-on-missing-file`, `line-numbered-content`, a `secret-like:` or `person-or-title:` prefix, `gates-not-run`, `gates-stale`, `gates-failed` (each followed by the gate ids), `no-gates`, `unpublishable:` (followed by up to five reasons and paths), `head-moved`, `foreign-commits`, `search-timeout`, `q-too-long`, `worktree-tampered` (the tree's `.git` file no longer points at its git directory; close the request), `token-missing:<ENV>`, `pr-kind-unsupported:<kind>`, `unknown-repo` and `bad-request-id`. A `Dev.write` rejection names the file by its position in the call (`index`), not by the submitted path. `Dev.write` also returns non-blocking `warnings` when a file of twenty or more lines shrinks to half its size or less.

Results never repeat free-text inputs — the title, the request text, a commit message, the search text, a rejected path or a close reason — so a model cannot plant a claim in an input and cite the observation as evidence ([HOST_CONTRACT §5](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md)). Those texts stay in the request state and in the pull request, for people. File contents, the names of files the agent created (they appear in `Dev.write`, `Dev.status` and `Dev.diff` results) and gate output tails are still text the agent may have written; a host should not treat an answer grounded only in `Dev.*` observations as verified.

## Repository registration

`createWorkspace` reads a JSON file (or an inline `repos` array) with one entry per repository:

```json
{
  "repos": [
    {
      "id": "my-service",
      "path": "/srv/checkouts/my-service",
      "base": "main",
      "allow": ["src/**", "test/**", "docs/**", "README.md"],
      "deny": ["**/.env", "**/.env.*", "**/node_modules/**", "**/dist/**"],
      "protected": ["scripts/**"],
      "gates": [
        { "id": "typecheck", "cmd": "npm run typecheck", "timeoutMs": 300000 },
        { "id": "test", "cmd": "npm test", "timeoutMs": 600000, "env": ["CI_CACHE_DIR"] }
      ],
      "pr": { "kind": "gitea", "base": "https://git.example.com", "owner": "org", "repo": "my-service", "tokenEnv": "GITEA_TOKEN" },
      "maxActive": 3,
      "commit": { "name": "ActionGate", "email": "action-gate@example.com" }
    }
  ]
}
```

Registration is validated when `createWorkspace` runs and a malformed entry fails the whole load. `id` matches `[A-Za-z0-9][A-Za-z0-9._-]{0,40}`. **`allow` is required and has no default**: list the globs the agent may write; nothing else is writable. Globs support `*`, `?` and `**` only. Add the build and test configuration your gates evaluate (`tsconfig*.json`, test-runner config, `Makefile`, …) to `protected` — `DEFAULT_PROTECTED` covers manifests, git metadata, hooks and CI definitions, not tool configuration. A repository with no `gates` can be read but nothing can be committed in it. `namePolicy` (an array of regular-expression sources, matched case-insensitively) replaces `DEFAULT_NAME_PATTERNS`; `[]` turns the name policy off. `commit` sets the commit identity (default `ActionGate <action-gate@localhost>`).

`pr.kind` is `stub`, `gitea` or `github`, validated at load. With `stub` no network call is made and the PR is recorded locally. With `gitea`, `pr.base` is the Gitea URL and the token is read from the environment variable named in `pr.tokenEnv` (default `GITEA_TOKEN`). With `github`, `pr.base` is the API URL (default `https://api.github.com`; set it for GitHub Enterprise Server) and the token variable defaults to `GITHUB_TOKEN`. In both, `Dev.pr` pushes the request branch to the `origin` remote with the credentials git already has, and `Dev.status` / `Dev.list` refresh the PR state (open, merged, closed) from the forge API, at most once per minute per request; a failed lookup is recorded in `pr.checkError` and the state is kept. A merged request becomes `merged` and a request whose PR was closed without merge becomes `pr-closed`; both refuse further writes, gates, commits and PRs. Pull-request labels are not supported.

Work trees live at `<repo>/.kb-work/<reqId>/`, request state at `<repo>/.kb-work/<reqId>.json`. On open the adapter adds `.kb-work/` to the repository's `.git/info/exclude` so the trees never appear in `git status`; the repository's own `.gitignore` is not modified. `.kb-work` must be the adapter's own plain, untracked directory: when the repository commits a `.kb-work` link or file, or tracks files under `.kb-work`, every request on that repository is refused with `kb-work-unsafe` (other repositories are unaffected).

## Gate isolation

By default gates run on the server: `sh -c <cmd>` in the work tree, as the hosting process's operating-system user, with its network access and the environment from `gateEnv`. That code includes whatever the agent wrote under `allow` — tests, sources, anything a build or test step evaluates. It can read what that user can read (files under `HOME`, other processes' environments through `/proc` on Linux, git credentials), reach the network, and write outside the work tree, including the request's state file under `.kb-work/`. This is why `Dev.gates` is not declared `sandbox` by default: each run waits for a person, who should look at what was written first.

A host that runs gates somewhere isolated (a container, a separate unprivileged user, a VM) passes the runner to `createWorkspace(cfg, { runGate })`. `runGate({ id, cmd, cwd, env, timeoutMs })` returns `{ code, out?, err?, timedOut? }`. With it, `ports.gatesIsolated` is `true` and `Dev.gates` is declared `sandbox`, so `autoCommands: isSandbox` runs it without a click. The adapter does not check the isolation; injecting a runner is the host's statement that the runner can write nothing but the work tree `cwd`, so its effects stay inside the disposable work area ([HOST_CONTRACT §5](https://github.com/Cosmo-Loop/action-gate/blob/main/docs/HOST_CONTRACT.md)). What it writes in the tree is not trusted afterwards: the adapter's own git calls name the work tree's git directory explicitly instead of following the tree's `.git` file, so a gate cannot redirect them to a configuration of its own (a filter defined there would otherwise run on the host at the next `git add`), and a `.git` file that was replaced refuses every further call with `worktree-tampered`.

The default runner never blocks the host's event loop: gates, git and search run asynchronously, a gate runs in its own process group, and its timeout kills the whole group. A gate that changes the committed tree while it runs has its result discarded.

## Usage

```js
import { defineHandler, runAgent, anthropicModel } from '@cosmo-loop/action-gate';
import { buildCatalog, devPerms, isSandbox } from '@cosmo-loop/action-gate-adapter-dev';
import { createWorkspace } from '@cosmo-loop/action-gate-adapter-dev/workspace';

const ports = createWorkspace({ reposFile: '/etc/actiongate/repos.json' });
const defs = buildCatalog(ports).map((d) => defineHandler(d));
const catalog = { list: () => defs, get: (name) => defs.find((d) => d.name === name) };

const operator = { id: 'operator', perms: ['KB_ADMIN'] };
const principal = { id: operator.id, ip: '127.0.0.1', perms: devPerms(operator) };

const deps = {
  db: async () => [],               // the Dev.* handlers do not use ctx.db
  audit: (entry) => auditLog.push(entry),
};

const turn = await runAgent(
  { request: 'In my-service, add a null check to src/parse.ts and run the gates' },
  principal,
  { model: anthropicModel({ role: 'agent' }), deps, catalog, autoCommands: isSandbox },
);
// Dev.read / Dev.search / Dev.diff run as queries; Dev.write runs as a sandboxed command.
// Dev.gates (unless a runGate was injected), Dev.open, Dev.commit, Dev.pr and Dev.close stop the turn at status 'needs-confirm'.
```

The regression example `examples/studio/dev-path.mjs` drives the same path against a temporary repository with `pr.kind: 'stub'`.

## Boundaries

- **No push to the base branch, no arbitrary shell in the catalogue.** Gates are only the commands registered for the repository; merging is a human act outside this package. The code a gate runs is another matter — see [Gate isolation](#gate-isolation).
- **The path policy judges the real target.** A path must be normalised; protected, deny and allow are then applied both to it and to its real target (links inside the tree are resolved, a dangling link is refused, nothing resolves outside the tree). protected, deny and `.git` compare case-insensitively.
- **Writes are atomic and read-first.** A call that fails any check writes nothing. An existing file can be written or deleted only after `Dev.read` (or an earlier `Dev.write`) in the same request. Git-ignored paths are refused, because gates would see them and the commit would not.
- **The gated tree is the committed tree.** The fingerprint is the git tree a commit would contain (a temporary index, `git add -A`, `git write-tree`); any git failure refuses the commit. `Dev.commit` writes that exact tree with `git commit-tree` and moves the branch only if HEAD is still the last commit it made, so no signing configuration of the server applies.
- **The published tree is judged again.** Gate commands can change the tree too, so `Dev.commit` and `Dev.pr` apply the `Dev.write` rules — protected, deny, allow, regular files only (no symbolic links or submodules), the per-file size limit, text only — to every path that differs from the base, and scan every line the commit adds for secrets (with `--text`, so a file the repository marks `binary` or `-diff` is scanned too). Gate output belongs in `.gitignore`. `Dev.pr` publishes only commits `Dev.commit` made; a commit created by a gate refuses the PR.
- **Repository hooks never run.** Every git call sets `core.hooksPath=/dev/null` and turns fsmonitor off: hooks also run from `add`, `update-ref` and `worktree add`, and would run with the server's environment.
- **The work tree cannot choose its own git configuration.** git calls in a work tree set `GIT_DIR` to the tree's directory under the main repository's `.git/worktrees/` and `GIT_WORK_TREE` to the tree, ignore the global and system attribute files, and diff with `--no-textconv`. In-tree `.gitattributes` still apply, but they can only name filter and diff drivers that the main repository's (or the server user's) git configuration defines.
- **deny is read-deny too.** `Dev.read`, `Dev.search`, `Dev.diff` and `Dev.conventions` do not show denied paths. `allow` and `protected` restrict writes only: every other file in the tree can be read and is sent to the model.
- **Gate commands do not inherit the server's environment.** `gateEnv` passes a minimal allow-list plus explicitly named variables. This removes secrets from the gate's environment, not from its reach: the gate runs as the same operating-system user.
- **Protected files are off limits.** Files a gate, the package manager, git or CI execute or interpret (`DEFAULT_PROTECTED` plus per-repository `protected` globs) are refused even when `allow` matches; a person edits them.
- **No per-repository permissions.** Every command is `scopeExempt`: whoever holds `dev:write` may open requests on, and change, every registered repository, and any holder may act on any open request. Register only repositories every such operator may change, or run one workspace per audience.
- **The secret check and the name policy are tripwires.** `scanSecrets` knows the shapes listed above (inject a real scanner with `createWorkspace(cfg, { scanSecrets })`); the default name policy knows only Korean honorifics and job titles. Neither replaces a real scanner or review.
- **One process per repository.** Updates to one request are serialised inside one process, and the forge lookups have a timeout; two processes sharing a `.kb-work/` directory are not coordinated (request ids and `maxActive` are checked, then claimed).
- **No database; network only through git and the forge API.** `workspace.mjs` uses only Node built-ins (`fs`, `path`, `os`, `child_process`, `worker_threads`, `fetch`). `Dev.open` runs `git fetch origin <base>` whenever the repository has an `origin` remote, whatever `pr.kind` is; with `pr.kind: 'gitea'` or `'github'`, `Dev.pr` runs `git push` and calls the forge API, and `Dev.status` / `Dev.list` look the PR up. With `pr.kind: 'stub'` and no `origin` remote there is no network traffic.
