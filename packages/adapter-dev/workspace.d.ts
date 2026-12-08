// Type declarations for @cosmo-loop/action-gate-adapter-dev/workspace (plain ESM in src/workspace.mjs).
export const LIMITS: Readonly<{
  filesPerWrite: number; fileBytes: number; totalBytes: number; readLines: number; searchHits: number; searchQueryChars: number;
  searchMs: number; searchConcurrent: number; searchLineChars: number; diffLines: number; gateTailLines: number; maxActive: number;
}>;
/** Globs never written by the agent, even inside `allow`. Per-repository `protected` globs are appended. */
export const DEFAULT_PROTECTED: readonly string[];
/** Default commit-message name policy (regular-expression sources): Korean honorifics and job titles only. */
export const DEFAULT_NAME_PATTERNS: readonly string[];
/** `*`, `?` (one segment) and `**` glob → RegExp. Throws on `{}`, `[]` and leading `!`. */
export function globToRe(glob: string, flags?: string): RegExp;
/** Environment handed to gate commands: a minimal allow-list plus `extra` names copied from process.env. */
export function gateEnv(extra?: string[]): Record<string, string>;
export type PathReason = 'path-invalid' | 'path-protected' | 'path-denied' | 'path-not-allowed';
/** Verdict protected > deny > allow on a normalised tree-relative path. `allow` defaults to none. */
export function pathAllowed(rel: string, allow?: readonly string[], deny?: readonly string[], protect?: readonly string[]): { ok: true } | { ok: false; reason: PathReason };
/** Short reason when the text matches one of a few well-known credential shapes, else null (a tripwire, not a scanner). */
export function scanSecrets(text: string): string | null;
/** `person-or-title:<match>` when a pattern matches, else null. Default patterns: DEFAULT_NAME_PATTERNS. */
export function checkNamePolicy(text: string, patterns?: ReadonlyArray<string | RegExp>): string | null;

export interface GateDef { id: string; cmd: string; timeoutMs?: number; env?: string[] }
export interface RepoConfig {
  id: string;
  path: string;
  base: string;
  /** Required and non-empty: the globs the agent may write. */
  allow: string[];
  deny?: string[];
  protected?: string[];
  gates?: GateDef[];
  /** stub: recorded locally. gitea: `base` is the Gitea URL, token from `tokenEnv` (default GITEA_TOKEN). github: `base` is the API URL
   *  (default https://api.github.com), token from `tokenEnv` (default GITHUB_TOKEN). */
  pr?: { kind: 'stub' } | { kind: 'gitea'; base: string; owner: string; repo: string; tokenEnv?: string } | { kind: 'github'; owner: string; repo: string; base?: string; tokenEnv?: string };
  maxActive?: number;
  /** Replaces DEFAULT_NAME_PATTERNS; [] turns the name policy off. */
  namePolicy?: string[];
  /** Commit identity (default ActionGate <action-gate@localhost>). */
  commit?: { name: string; email: string };
}
export type WorkspaceConfig = { reposFile: string } | { repos: RepoConfig[] };
export interface GateRunResult { code: number; out?: string; err?: string; timedOut?: boolean }
export interface WorkspaceDeps {
  now?: () => Date;
  fetchImpl?: typeof fetch;
  /** Replaces the built-in scanSecrets tripwire on writes, commits and PR text. Return a short reason (e.g. 'secret-like:x') or null. */
  scanSecrets?: (text: string) => string | null;
  /** Host-provided isolated runner (container, separate OS user, VM) that can write nothing but the work tree `cwd`. Only with it is
   *  Dev.gates declared sandboxed. Whatever it does to the tree's `.git` file is refused (worktree-tampered), not followed. */
  runGate?: (gate: { id: string; cmd: string; cwd: string; env: Record<string, string>; timeoutMs: number }) => Promise<GateRunResult>;
}
/** The ports buildCatalog() consumes. Results are plain JSON; failures reject with an Error whose message starts with a reason code. */
export interface DevPorts {
  readonly gatesIsolated: boolean;
  repos(): Promise<unknown>;
  list(repoId?: string, options?: { includeClosed?: boolean }): Promise<unknown>;
  status(reqId: string): Promise<unknown>;
  conventions(repoId: string): Promise<unknown>;
  read(reqId: string, path: string, offset?: number, limit?: number): Promise<unknown>;
  search(reqId: string, q: string, options?: { regex?: boolean; pattern?: string; limit?: number }): Promise<unknown>;
  diff(reqId: string, path?: string): Promise<unknown>;
  open(repoId: string, title: string, request: string): Promise<unknown>;
  write(reqId: string, files: unknown[]): Promise<unknown>;
  gates(reqId: string, ids?: string[]): Promise<unknown>;
  commit(reqId: string, message: string): Promise<unknown>;
  pr(reqId: string, trace?: string): Promise<unknown>;
  close(reqId: string, reason: string): Promise<unknown>;
}
export function createWorkspace(cfg: WorkspaceConfig, deps?: WorkspaceDeps): DevPorts;
