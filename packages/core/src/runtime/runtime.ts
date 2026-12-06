// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Handler runtime — backend-native standard authoring.
 *  The author writes only the run() business logic; runHandler injects the cross-cutting
 *  concerns (sealed identity, PDP permission check, audit, standard response, input validation).
 *  ctx.db is the host's injected query function (deps.db) — the core owns no database.
 ******************************************************************************/

// ── Identity (fixed at authentication; a handler can never construct one) ──
/** Read an ActionGate env var (`ACTIONGATE_<name>`). There are no alias prefixes: one name per switch, so a safety switch can never be set under a name the documentation does not show. */
export function envOf(name: string): string | undefined {
  return process.env[`ACTIONGATE_${name}`];
}

/** Who acts. The host builds it from its own authentication; the core never reads identity from the model or from an input.
 *  runHandler and runCopilot check its shape first: `id` must be a non-empty string and `perms` an array of strings (a
 *  delimited string is not a list). Any other principal is refused with `DENIED`, for every kind of action. */
export interface Principal {
  /** The host's user id, a non-empty string. It is the subject of every permission and scope check and the `user` of the audit. */
  id: string;
  /** Where the request came from, for the audit. */
  ip: string;
  /** The effective permission codes of the user (denies already applied). Checked for an unscoped action only: a scoped
   *  action is decided by `Deps.scopeEnforce` alone, so a host that narrows a session must narrow that function's answer too. */
  perms: string[];
}

/** What a handler's `run` receives — the only surface an author uses. */
export interface Ctx {
  /** A deep, frozen copy of the principal: a handler cannot change the identity the rest of the turn is checked against. */
  readonly user: Readonly<Principal>;
  /** The host's query function (`Deps.db`). `T` is the caller's own statement about the row shape; the core checks nothing here. */
  db<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Writes to `Deps.logger` at level `info`, prefixed with the handler name. */
  log(event: string, data?: Record<string, unknown>): void;
}

/** Only exactly 'query' is a read. Anything else (a typo, a missing kind) is handled as a command: it stops for a person, runs the input guard and is audited. */
export type HandlerKind = 'query' | 'command';
/** Is this kind a read? True for exactly `'query'`; every other value is handled as a command. */
export const isQueryKind = (kind: unknown): boolean => kind === 'query';

/** One declared input field. Validation is shallow: the core checks presence and the top-level type only. The contents of an
 *  'object' or 'array' field (nested keys, element types, ranges, formats) are the executor's responsibility — a value the scope
 *  decision function or the confirmation card must see has to be its own top-level field. */
export interface InputField {
  /** The top-level type of the value. `'object'` means a plain object (an array is refused); `'array'` an array. */
  type: 'string' | 'number' | 'boolean' | 'array' | 'object';
  /** The field must be present: `undefined`, `null` and a blank string count as missing. @default false */
  required?: boolean;
}
const INPUT_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'boolean', 'array', 'object']);
/** A handler's declared input: field name → `InputField`. A key that is not declared here is refused (`validateInput`). */
export type InputSpec = Record<string, InputField>;

/** One action of the catalogue. `lintHandlerDef` states the rules a definition must satisfy; `defineHandler` enforces them when
 *  the definition is written, and runCopilot / runHandler check again whatever a catalogue hands them (`HANDLER_INVALID`). */
export interface HandlerDef<I = any, O = unknown> {
  /** `Domain.action`, for example `Order.cancel`. */
  name: string;
  /** `'query'` = a read: it may run without a person and its success is not audited, so it must not change state.
   *  Anything else is a command: it waits for a person, runs the input guard and is audited. */
  kind: HandlerKind;
  /** The permission the caller must hold. Required for a command and for any scoped handler. A query without one runs for
   *  every principal. */
  permission?: string;
  /** Scope of the permission: `field` names the input field that carries the scope value, `type` the dimension it belongs to.
   *  The value goes to `Deps.scopeEnforce`; it is what the caller (or the model) wrote, so the handler must still check that
   *  the object it acts on lies in that scope. Requires `permission`; when `input` is declared the field must be declared in it. */
  scope?: { type: string; field: string };
  /** The reason this command has no scope. A command declares exactly one of `scope` and `scopeExempt`: leaving both out is a
   *  lint error, so a scope cannot be forgotten silently. */
  scopeExempt?: string;
  /** This command changes roles, permissions or scopes: `Deps.invalidatePdp` is called after it succeeded. @default false */
  invalidatesPdp?: boolean;
  /** The command's effect is confined to a disposable work area (undo = delete it). The core attaches no meaning to the flag
   *  except that `runAgent`'s `autoCommands` is asked only about commands that carry it. @default false — every command stops */
  sandbox?: boolean;
  /** The declared input. Required for a command (`{}` when it takes none); a key that is not declared is refused. A query
   *  without a spec accepts any input. */
  input?: InputSpec;
  /** What the action does, for the model's catalogue and for the confirmation card. */
  desc?: string;
  /** The business logic. It runs only after identity, permission, input and guard checks passed; what it throws becomes a
   *  failed result with code `ERROR`. */
  run(ctx: Ctx, input: I): Promise<O>;
}

/** Codes of a failed runHandler. The proposal path (runCopilot) has its own vocabulary, ProposalRejectCode in copilot.ts. */
export type ExecCode = 'DENIED' | 'INVALID' | 'GUARD' | 'ERROR' | 'HANDLER_INVALID' | 'ABORTED';
/** What runHandler returns. Branch on `success`: on success `data` is what the handler returned; on failure `code` is an
 *  `ExecCode` and `error` a message for people (branch on the code, never on the text). `O` is the handler's own return type —
 *  `unknown` when the definition does not say (a definition taken from a catalogue). */
export type StdResult<O = unknown> =
  | { success: true; data: O; code?: undefined; error?: undefined }
  | { success: false; code: ExecCode; error: string; data?: undefined };

/** One entry of the host's audit, written by runHandler: every call that did not succeed (queries included) and every
 *  successful command. A successful query is not audited by the core. */
export interface AuditEntry {
  /** Handler name. */
  name: string;
  /** How the core handled the call: anything whose kind is not exactly 'query' is a command. */
  kind?: HandlerKind;
  /** `principal.id` as a string ('?' when the principal had none). */
  user: string;
  /** `principal.ip` as a string ('?' when the principal had none). */
  ip: string;
  /** Whether the call succeeded. */
  ok: boolean;
  /** Time from the start of the call, in milliseconds. */
  ms: number;
  /** The failure code; absent on success. */
  code?: ExecCode;
  /** The failure message; absent on success. */
  error?: string;
  /** The input as submitted: a copy of its own data properties taken before the handler ran. A part that is not plain data
   *  appears as a bracketed marker such as `[accessor]`; the text `[unserializable input]` stands for an input that could not be read. */
  input?: unknown;
  /** The input guard's level, when the guard ran. */
  guardLevel?: string;
}

/** What the input guard hook returns. `block` must be a boolean and `level` a string: anything else is not a verdict, and the call fails closed. */
export interface InputGuardVerdict {
  /** true = refuse the command (code `GUARD`). */
  block: boolean;
  /** `NONE` when nothing was found; any other level is suspicion the core passes on (audit, confirmation card). */
  level: string;
  /** Reasons for the caller, the audit and the model: they must describe the submitted value only. */
  reasons: string[];
}

/** One verdict the gate reached on one check of one action, handed to `Deps.onDecision`.
 *  `check` says which check it was: `permission` (an unscoped action — is the permission among `principal.perms`), `scope`
 *  (a scoped action — the decision function, or the refusal to ask it), `guard` (the input guard). An action that declares no
 *  permission has no permission verdict, except a deny when the principal itself is malformed (see `Principal`); the guard has a verdict only when it ran (a command, the hook present, permission held). */
export interface GateDecision {
  /** `proposal`: runCopilot judged what the model proposed — nothing runs. `execution`: runHandler, before the handler would run. */
  stage: 'proposal' | 'execution';
  /** Which check the verdict belongs to. */
  check: 'permission' | 'scope' | 'guard';
  /** Handler name. */
  action: string;
  /** How the core handles the action: anything whose kind is not exactly 'query' is a command. */
  kind: HandlerKind;
  /** `principal.id` as a string — the same value as `AuditEntry.user`. */
  user: string;
  /** The permission the action declares. */
  permission?: string;
  /** The scope dimension the action declares (`scope.type`). */
  scopeType?: string;
  /** The scope value the verdict was made on, when the input carried a valid one. It is the value the caller or the model wrote. */
  scope?: string;
  /** What the gate decided on this check. */
  verdict: 'allow' | 'deny';
  /** On a deny: the code the caller gets — an `ExecCode` at execution, a `ProposalRejectCode` at proposal time, or `ERROR` when
   *  the hook that should have decided threw. */
  code?: string;
  /** Human-readable detail: why it was denied, or on an allowed guard verdict the suspicion the guard raised. Not a contract. */
  reason?: string;
}

/** What the host injects: its database handle, its record, and the functions that decide. The core holds no state of its own. */
export interface Deps {
  /** The host's query function, handed to handlers as `ctx.db`. The core never calls it itself, and it is not tied to a
   *  database product: whatever `sql` and `params` mean is between the host and its handlers. */
  db<T = any>(sql: string, params?: unknown[]): Promise<T[]>;
  /** The host's durable record of executions (see `AuditEntry`). It is called before runHandler returns and is not awaited: it
   *  may return a promise. A throw or a rejection is logged and never changes the result. */
  audit(entry: AuditEntry): void | Promise<void>;
  /** Diagnostics only. A logger that throws or rejects is ignored. */
  logger?: (level: string, msg: string, data?: unknown) => void | Promise<void>;
  /** The scope decision function, asked for every handler that declares a scope: may `userId` do `act` on scope value `dom` of
   *  dimension `scopeType` (the handler's `scope.type`)? Only a return value of exactly `true` allows. When absent, a scoped
   *  handler is refused (never widened to "all"); when it throws, the call fails closed with `ERROR`. */
  scopeEnforce?: (userId: string, dom: string, act: string, scopeType: string) => Promise<boolean>;
  /** Called after a command that declares `invalidatesPdp` succeeded, so the host can drop its cached policy. It is not awaited;
   *  a throw or a rejection is logged. */
  invalidatePdp?: () => void | Promise<void>;
  /** The input guard, asked before a command runs (and when one is proposed). When absent, nothing is guarded. `block: true`
   *  refuses with `GUARD`; a return value that is not a verdict (see `InputGuardVerdict`), or a throw, fails closed with `ERROR`. */
  inputGuard?: (key: string, input: Record<string, unknown>) => Promise<InputGuardVerdict>;
  /** Called once for every permission, scope and guard verdict, at proposal time (runCopilot) and at execution time (runHandler),
   *  including the plain permission check of an unscoped action — so a host can keep a complete decision trail without
   *  reconstructing verdicts from results. It only observes: it cannot change a verdict, it is not awaited, and a hook that
   *  throws or rejects is logged through `logger` and otherwise ignored. */
  onDecision?: (decision: GateDecision) => void | Promise<void>;
}

/** Attach `failed` to whatever a host hook returned, when it is a promise: a hook typed `void` may still be an async function,
 *  and a rejection nobody receives ends a Node process. Reading `then` is guarded too (a getter can throw). */
export function settleHook(r: unknown, failed: (err: unknown) => void): void {
  if (r === null || (typeof r !== 'object' && typeof r !== 'function')) return;
  try {
    const then = (r as PromiseLike<unknown>).then;
    if (typeof then === 'function') then.call(r, undefined, failed);
  } catch (err) { failed(err); }
}

/** Call the host's logger. A logger that throws or rejects is ignored: diagnostics must never change a verdict or end the process. */
export function safeLog(deps: Deps | undefined, level: string, msg: string, data?: unknown): void {
  try { settleHook(deps?.logger?.(level, msg, data), () => { /* nowhere left to report it */ }); } catch { /* ignored */ }
}

/** Hand one verdict to `deps.onDecision`. The hook observes; whatever it does — throw, reject, never settle — the verdict stands. */
export function notifyDecision(deps: Deps | undefined, decision: GateDecision): void {
  const hook = deps?.onDecision;
  if (typeof hook !== 'function') return;
  const failed = (err: unknown) => safeLog(deps, 'error', `[${decision.action}] onDecision hook failed`, errText(err));
  try { settleHook(hook(decision), failed); } catch (err) { failed(err); }
}

/** The principal as the gate reads it: its `id` and a copy of its `perms`, each read once, or why it cannot act. Usable means
 *  `id` a non-empty string and `perms` an array of strings. A delimited string of permissions is refused rather than searched
 *  (`String.prototype.includes` would match a substring), and a missing principal is refused rather than treated as "no
 *  permissions": the host must say who acts. Every later check uses the values read here, so a getter cannot answer differently. */
export function readPrincipal(p: unknown): { id: string; perms: string[]; error?: undefined } | { error: string } {
  try {
    if (p === null || typeof p !== 'object') return { error: 'no principal' };
    const id: unknown = (p as { id?: unknown }).id;
    const perms: unknown = (p as { perms?: unknown }).perms;
    if (typeof id !== 'string' || id.trim() === '') return { error: 'principal.id must be a non-empty string' };
    if (!Array.isArray(perms)) return { error: 'principal.perms must be an array of permission codes' };
    const copy: string[] = [];
    const n = perms.length;
    for (let i = 0; i < n; i++) {
      const x: unknown = perms[i];
      if (typeof x !== 'string') return { error: 'principal.perms must hold strings only' };
      copy.push(x);
    }
    return { id, perms: copy };
  } catch (err) { return { error: `principal could not be read: ${errText(err)}` }; }
}

/** Is this what an input guard may return? Anything else (undefined, `true`, an object without a boolean `block` and a string `level`) is no verdict. */
export function isGuardVerdict(g: unknown): g is InputGuardVerdict {
  return !!g && typeof g === 'object' && typeof (g as { block?: unknown }).block === 'boolean' && typeof (g as { level?: unknown }).level === 'string';
}

const NAME_RE = /^[A-Z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;

// ───────────────────────── Registry ─────────────────────────
/** A named set of handlers, usable as the `catalog` of runCopilot / runAgent. `register` throws on a definition that fails
 *  `lintHandlerDef` and on a name that is already registered; `get` returns undefined for an unknown name; `list` is sorted by name. */
export class HandlerRegistry {
  private map = new Map<string, HandlerDef>();
  /** Adds a definition and returns it. Throws on a lint error and on a duplicate name. */
  register(def: HandlerDef): HandlerDef {
    const errs = lintHandlerDef(def);
    if (errs.length) throw new Error(`[action-gate] invalid handler '${def?.name}': ${errs.join('; ')}`);
    if (this.map.has(def.name)) throw new Error(`[action-gate] duplicate handler: ${def.name}`);
    this.map.set(def.name, def);
    return def;
  }
  /** The definition registered under `name`, or undefined. */
  get(name: string): HandlerDef | undefined { return this.map.get(name); }
  /** Every registered definition, sorted by name. */
  list(): HandlerDef[] { return [...this.map.values()].sort((a, b) => a.name.localeCompare(b.name)); }
}

/** Every rule a handler definition must satisfy, as a list of messages (empty = valid). A value that is not a definition
 *  (null, a string) yields messages, not an exception.
 *  Rules: the name has the form `Domain.action`; the kind is `'query'` or `'command'`; a command declares `permission`,
 *  `input` (`{}` for none) and exactly one of `scope` / `scopeExempt`; a scoped handler of any kind declares `permission` and
 *  both `scope.type` and `scope.field`, and when it declares `input` the scope field is in it; `input` is an object of
 *  `{ type, required? }` with a known type; `run` is a function. */
export function lintHandlerDef(def: HandlerDef): string[] {
  const e: string[] = [];
  if (!def || typeof def.name !== 'string' || !NAME_RE.test(def.name)) e.push('name must have the form Domain.action');
  if (def?.kind !== 'query' && def?.kind !== 'command') e.push("kind must be 'query' or 'command'");
  if (def?.kind === 'command' && !def.permission) e.push('a command must declare permission');
  // A scope is enforced as part of the permission check — a scope without a permission would be silently skipped, so it is refused here
  if (def?.scope && !def.permission) e.push('a scoped handler must declare permission (scope is checked together with it)');
  // A command without an input spec would accept any key; omission and `{}` must mean the same thing, so the declaration is required
  if (def && !isQueryKind(def.kind) && (def.input === undefined || def.input === null)) e.push("a command must declare input (use input: {} when it takes none)");
  if (def?.input !== undefined && def?.input !== null && (typeof def.input !== 'object' || Array.isArray(def.input))) e.push('input must be an object of field specs');
  else if (def?.input) {
    // A type the validator does not know would refuse every value at run time — say so when the handler is defined instead
    for (const [k, f] of Object.entries(def.input as Record<string, { type?: unknown; required?: unknown } | null | undefined>)) {
      if (!f || typeof f !== 'object' || typeof f.type !== 'string' || !INPUT_TYPES.has(f.type)) e.push(`input '${k}': type must be one of ${[...INPUT_TYPES].join(', ')}`);
      else if (f.required !== undefined && typeof f.required !== 'boolean') e.push(`input '${k}': required must be a boolean`);
    }
  }
  if (typeof def?.run !== 'function') e.push('run must be a function');
  e.push(...lintScopeDecl(def));
  return e;
}

// Definitions defineHandler returned: frozen copies (input spec and scope included) that passed the lint, so their verdict cannot
//  change afterwards. Any other definition is linted on every use — a verdict cached per object would outlive a later change
//  (a permission removed after registration would then skip the permission step instead of being refused).
const sealedDefs = new WeakSet<object>();

/** `lintHandlerDef` as the gate applies it on every proposal and execution: a definition `defineHandler` returned is frozen and
 *  was linted when it was made, so it is not linted again; any other definition is linted each time it is used. */
export function lintHandlerDefCached(def: HandlerDef): string[] {
  if (def && typeof def === 'object' && sealedDefs.has(def)) return [];
  return lintHandlerDef(def);
}

// The members of a definition the gate reads. A class-style definition may carry them on its prototype, so they are read by name.
const DEF_MEMBERS = ['name', 'kind', 'permission', 'scope', 'scopeExempt', 'invalidatesPdp', 'sandbox', 'input', 'desc', 'run'] as const;

/** A frozen copy of a definition: every member read once, the scope and the input spec (each field included) copied and frozen.
 *  Lint and every later check read the copy, so a definition cannot answer the lint one way and the gate another. */
function frozenDef<D extends HandlerDef<any, any>>(def: D): D {
  const out: Record<string, unknown> = { ...(def as object) };
  for (const k of DEF_MEMBERS) if (!Object.prototype.hasOwnProperty.call(out, k)) { const v = (def as unknown as Record<string, unknown>)[k]; if (v !== undefined) out[k] = v; }
  if (out.scope && typeof out.scope === 'object') out.scope = Object.freeze({ ...(out.scope as object) });
  if (out.input && typeof out.input === 'object' && !Array.isArray(out.input)) {
    const spec: Record<string, unknown> = {};
    for (const [k, f] of Object.entries(out.input as Record<string, unknown>)) {
      Object.defineProperty(spec, k, { value: f && typeof f === 'object' ? Object.freeze({ ...(f as object) }) : f, enumerable: true });
    }
    out.input = Object.freeze(spec);
  }
  return Object.freeze(out) as D;
}

/** The definition the gate works on for one call: a definition `defineHandler` returned as it is (already frozen), any other
 *  object — a function carrying the members included — as a frozen copy taken now. Any other value is returned unchanged (the
 *  lint refuses it). */
export function gateDef<D extends HandlerDef<any, any>>(def: D): D {
  // A function can carry the members (and getters for them) as well as an object can: it is copied too, or its getters would be
  //  read once by the lint and again by the permission step
  if (!def || (typeof def !== 'object' && typeof def !== 'function') || sealedDefs.has(def)) return def;
  return frozenDef(def);
}

/** The scope part of `lintHandlerDef`: a declared scope has `type` and `field` and the field is declared in `input`; a command
 *  declares exactly one of `scope` and `scopeExempt` (silence is an error — an authorisation gap by omission is the failure this
 *  rule exists for). A query needs neither. Returns messages; empty = valid. */
export function lintScopeDecl(def: HandlerDef): string[] {
  const e: string[] = [];
  if (def?.scope && (!def.scope.type || !def.scope.field)) e.push(`${def.name}: scope requires {type,field}`);
  else if (def?.scope && def.input && typeof def.input === 'object' && !Object.prototype.hasOwnProperty.call(def.input, def.scope.field)) {
    e.push(`${def.name}: scope field '${def.scope.field}' must be declared in input`);
  }
  if (!def || isQueryKind(def.kind)) return e;
  const hasScope = !!def.scope;
  const hasExempt = typeof def.scopeExempt === 'string' && def.scopeExempt.length > 0;
  if (hasScope && hasExempt) e.push(`${def.name}: scope and scopeExempt cannot both be declared`);
  if (!hasScope && !hasExempt) e.push(`${def.name}: a command must declare scope:{type,field} or scopeExempt:'reason' (silence is not allowed)`);
  return e;
}
/** `lintScopeDecl` over a whole catalogue — a static gate a host can run in its build. Empty = every command declares its scope. */
export function verifyScopeCompleteness(defs: HandlerDef[]): string[] {
  return defs.flatMap((d) => lintScopeDecl(d));
}

// ───────────────────────── Executor (cross-cutting concerns built in) ─────────────────────────
/** Validates a scope value: a non-empty string or a finite number. Anything else (object, array, NaN, boolean) is refused —
 *  String() of an object or array would otherwise be asked of the decision function as some unrelated value. */
export function scopeValueError(v: unknown, field: string): { code: 'missing' | 'type'; msg: string } | null {
  if (v === undefined || v === null || v === '') return { code: 'missing', msg: `scope field missing: ${field}` };
  if (typeof v === 'string') return null;
  if (typeof v === 'number' && Number.isFinite(v)) return null;
  return { code: 'type', msg: `scope field must be a string or a finite number: ${field}` };
}

/** Deep copy + deep freeze of plain objects and arrays. ctx.user must not share arrays (perms …) with the caller's principal:
 *  a handler that pushed into them changed the identity the rest of the turn was checked against. Other values are kept as they are. */
function sealed<T>(v: T, seen = new WeakMap<object, unknown>()): T {
  if (v === null || typeof v !== 'object') return v;
  if (seen.has(v)) return seen.get(v) as T;
  const proto = Object.getPrototypeOf(v);
  if (!Array.isArray(v) && proto !== Object.prototype && proto !== null) return v; // Date, Map, class instances: not ours to clone
  const src = v as Record<string, unknown>;
  const out: Record<string, unknown> | unknown[] = Array.isArray(v) ? [] : {};
  seen.set(v, out);
  for (const k of Object.keys(src)) (out as Record<string, unknown>)[k] = sealed(src[k], seen);
  return Object.freeze(out) as T;
}

/** How deep an input may nest. Deeper input is refused: a fixed bound keeps the copy below from exhausting the stack. */
const MAX_INPUT_DEPTH = 64;
// The text form of an array index: no sign, no leading zero, digits only. Whether it is an index also depends on the length
const INDEX_TEXT = /^(?:0|[1-9]\d*)$/;

/** A copy of an input made of plain data only, and the first reason it is not plain data (null when it is).
 *  Plain data: strings, numbers, booleans, null and undefined; arrays (prototype `Array.prototype`) whose keys are element
 *  indices only — a key that reads as a number at or beyond the length ("4294967295") is a named property, not an element;
 *  objects whose prototype is `Object.prototype` or null. Every property must be an own, enumerable data property with a string key —
 *  no accessor (a getter could answer the check one way and the handler another), no symbol, no inherited value (a value on
 *  the prototype is invisible to a check of own keys but visible to the handler), no cycle, at most `MAX_INPUT_DEPTH` levels.
 *  The copy is built from property descriptors, so no getter or proxy trap is invoked twice and no accessor runs; a part that is
 *  not plain data is replaced by a bracketed marker (the copy stays useful for the audit). Linear in the size of the input: every
 *  object is read once (its keys once, each property's descriptor once), an object reached by several paths is copied once and
 *  the copy keeps the sharing, and the text of a path is built only for the error it names. */
export function copyPlainData(v: unknown): { value: unknown; error: string | null } {
  const { value, error } = plainCopy(v);
  return { value, error };
}

/** `copyPlainData`, and whether the input reached an object by more than one path (`shared`). */
function plainCopy(v: unknown): { value: unknown; error: string | null; shared: boolean } {
  let error: string | null = null;
  // The keys from the input down to the value being walked, and whether each was taken in an array: the path text is made
  //  only when an error names it, never per property
  const keys: string[] = [];
  const inArray: boolean[] = [];
  const pathText = (k?: string, arr?: boolean) => {
    let t = 'input';
    for (let i = 0; i < keys.length; i++) t += inArray[i] ? `[${keys[i]}]` : `.${keys[i]}`;
    return k === undefined ? t : t + (arr ? `[${k}]` : `.${k}`);
  };
  const note = (msg: () => string) => { if (error === null) error = msg(); };
  // Objects already reached, with their copy and how many levels they nest below themselves (-1 while the object is still being
  //  walked, so reaching it again then is a cycle). An object reached again by another path (shared, not a cycle) reuses its
  //  copy: without this, a chain of objects each referring twice to the next would be walked once per path — exponentially
  //  often in the number of objects.
  const done = new Map<object, { copy: unknown; height: number }>();
  let shared = false;
  let height = 0; // levels below the object being walked, reported back to its parent
  const walk = (x: unknown, depth: number): unknown => {
    height = 0;
    if (x === null || x === undefined || typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') return x;
    if (typeof x !== 'object') { note(() => `input is not plain data: ${pathText()} is a ${typeof x}`); return `[${typeof x}]`; }
    if (depth > MAX_INPUT_DEPTH) { note(() => `input is nested more than ${MAX_INPUT_DEPTH} levels deep: ${pathText()}`); return '[too deep]'; }
    const seen = done.get(x);
    if (seen && seen.height < 0) { note(() => `input is not plain data: ${pathText()} contains itself`); return '[cycle]'; }
    if (seen) {
      shared = true;
      // The depth bound holds for every path, the deepest one through this object included
      if (depth + seen.height > MAX_INPUT_DEPTH) note(() => `input is nested more than ${MAX_INPUT_DEPTH} levels deep: ${pathText()}`);
      height = seen.height;
      return seen.copy;
    }
    const isArray = Array.isArray(x);
    const proto = Object.getPrototypeOf(x);
    if (isArray ? proto !== Array.prototype : proto !== Object.prototype && proto !== null) {
      note(() => `input is not plain data: ${pathText()} is not a plain object or array`); return '[not plain data]';
    }
    const out: Record<string, unknown> | unknown[] = isArray ? [] : {};
    const entry = { copy: out as unknown, height: -1 };
    done.set(x, entry);
    // The length is read once; every element must lie below it
    const len = isArray ? Number((x as unknown[]).length) : 0;
    let below = 0;
    for (const k of Reflect.ownKeys(x)) {
      if (typeof k === 'symbol') { note(() => `input is not plain data: ${pathText()} has a symbol key`); continue; }
      if (isArray) {
        if (k === 'length') continue;
        if (!INDEX_TEXT.test(k) || !(Number(k) < len)) { note(() => `input is not plain data: ${pathText(k, true)} is not an element of the array`); continue; }
      }
      const d = Reflect.getOwnPropertyDescriptor(x, k);
      if (!d) continue;
      let val: unknown;
      if (!('value' in d)) { note(() => `input is not plain data: ${pathText(k, isArray)} is an accessor`); val = '[accessor]'; }
      else if (!d.enumerable) { note(() => `input is not plain data: ${pathText(k, isArray)} is not enumerable`); val = '[not enumerable]'; }
      else {
        const w = d.value;
        // A plain scalar is taken as it is; anything else is walked with its key on the path, for the error that may name it
        if (w === null || w === undefined || typeof w === 'string' || typeof w === 'number' || typeof w === 'boolean') val = w;
        else {
          keys.push(k); inArray.push(isArray);
          val = walk(w, depth + 1);
          keys.pop(); inArray.pop();
          if (typeof w === 'object') below = Math.max(below, height + 1);
        }
      }
      // An own key named __proto__ is defined, not assigned, so it stays a key and never becomes the copy's prototype. Every
      //  other key is assigned: the copy is a fresh array or plain object, and Object.prototype has no other setter
      if (k === '__proto__') Object.defineProperty(out, k, { value: val, enumerable: true, writable: true, configurable: true });
      else (out as Record<string, unknown>)[k] = val;
    }
    // A trailing hole keeps the array's length, as it was read
    if (isArray && (out as unknown[]).length < len) (out as unknown[]).length = len;
    entry.height = below;
    height = below;
    return out;
  };
  try { const value = walk(v, 0); return { value, error, shared }; }
  catch (err) { return { value: '[unserializable input]', error: `input could not be read: ${errText(err)}`, shared: false }; }
}

/** @internal — a writable copy of a value `copyPlainData` made: plain objects and arrays only, so it needs no descriptor and no
 *  check. Sharing and holes are kept, and every object is copied once — linear in the size of the value. An own `__proto__`
 *  key stays a key. `shared: false` states that no object is reached twice (the copy then keeps no record of what it copied). */
export function clonePlain(v: unknown, shared = true): unknown {
  // A value known to share no object (plainCopy says so) needs no record of what was copied
  const done = shared ? new Map<object, unknown>() : null;
  const walk = (x: unknown): unknown => {
    if (x === null || typeof x !== 'object') return x;
    if (done) { const seen = done.get(x); if (seen !== undefined) return seen; }
    const isArray = Array.isArray(x);
    const out: Record<string, unknown> | unknown[] = isArray ? [] : {};
    done?.set(x, out);
    for (const k of Object.keys(x)) {
      const val = walk((x as Record<string, unknown>)[k]);
      if (k === '__proto__') Object.defineProperty(out, k, { value: val, enumerable: true, writable: true, configurable: true });
      else (out as Record<string, unknown>)[k] = val;
    }
    if (isArray) (out as unknown[]).length = (x as unknown[]).length;
    return out;
  };
  return walk(v);
}

function errText(err: unknown): string { return String((err as { message?: unknown } | null | undefined)?.message ?? err); }

/** Milliseconds on a clock that never goes back: the time the process started plus the monotonic time since. It reads like
 *  `Date.now()` (whole milliseconds since the epoch), so a duration measured on it is never negative. Not part of the public API. */
export const monotonicNow = (): number => Math.round(performance.timeOrigin + performance.now());

/** Runs one handler with identity, permission, input validation, guard and audit around it — the only way an action executes.
 *  Order of checks, first failure wins: the definition (`HANDLER_INVALID`) · the principal's shape (`DENIED`, every kind) · the
 *  input is plain data (`INVALID`) · permission (`DENIED`; for a scoped handler the decision function, with `INVALID` for a
 *  missing or malformed scope value) · declared input (`INVALID`) · input guard (`GUARD`, commands only) · the abort signal
 *  (`ABORTED`) · `run` (`ERROR` when it throws).
 *  The input is read once, into a copy built from its own data properties (`copyPlainData`): the input spec, the scope value
 *  and the audit read that copy, and the guard and `run` each get a duplicate of it — so what was checked is what runs, and
 *  what the guard or the handler does to its input never reaches the audit. Linear in the size of the input. A definition that did not come from `defineHandler` is copied and linted on every call.
 *  Never rejects: whatever a host hook throws becomes a failed StdResult with code `ERROR` (nothing runs) and is audited.
 *  Audit contract: every call that does not succeed is audited with its input and guard level (queries included);
 *  a successful command is audited with the input as submitted; a successful query is not audited by the core. The audit hook
 *  is called before the result is returned and is not awaited; a throw or a rejection of it, of `invalidatePdp` or of the
 *  logger is logged (the logger's own failure is ignored) and never changes the result.
 *  Every permission, scope and guard verdict is also handed to `Deps.onDecision` (stage `execution`).
 *  The result's `data` has the handler's own return type when the definition carries one (`defineHandler` infers it).
 *  @param rawInput what was submitted — untrusted, checked against `def.input` before `run` sees it.
 *  @param now clock for the audit's duration, for tests. @default a monotonic clock in whole milliseconds — a wall clock set
 *    back during the call would record a negative duration
 *  @param opts.signal the caller's abort signal. It is read when the call starts and again after every check, immediately
 *    before `run`: once it has fired, `run` is not started and the result is `ABORTED` (audited). It is read by its `aborted`
 *    property whatever object it is: anything but exactly `false` there (a missing property, `'true'`, a getter that throws)
 *    counts as fired. A handler that has started is not cancelled. @default none */
export async function runHandler<O = unknown>(
  defIn: HandlerDef<any, O>, rawInput: unknown, principal: Principal, deps: Deps, now: () => number = monotonicNow,
  opts: { signal?: AbortSignal } = {},
): Promise<StdResult<O>> {
  const clock = () => { try { const t = now(); return Number.isFinite(t) ? t : monotonicNow(); } catch { return monotonicNow(); } };
  const t0 = clock();
  const log = (level: string, msg: string, data?: unknown) => safeLog(deps, level, msg, data);
  // One frozen view of the definition for the whole call (see gateDef): the lint and every check below read the same values
  let def: HandlerDef<any, O>;
  try { def = gateDef(defIn); } catch { def = undefined as unknown as HandlerDef<any, O>; }
  let name = '?';
  try { name = typeof def?.name === 'string' ? def.name : '?'; } catch { /* stays '?' */ }
  // The audit's user: the id read once by readPrincipal when it was usable, otherwise whatever the principal shows ('?' for nothing)
  let userId: string | undefined;
  const who = () => { try { return { user: userId ?? String(principal?.id ?? '?'), ip: String(principal?.ip ?? '?') }; } catch { return { user: userId ?? '?', ip: '?' }; } };
  const auditSafe = (entry: AuditEntry): void => {
    const failed = (err: unknown) => log('error', `[${name}] audit failed`, errText(err));
    try { settleHook(deps.audit(entry), failed); } catch (err) { failed(err); }
  };
  // The input as the gate reads it: own data properties only, read once. This copy is what the input spec, the scope value and
  //  the audit read; the guard and run() — host and author code that may change what it is given — each get a duplicate of it,
  //  made without reading descriptors again (the copy is plain data by construction)
  const checked = plainCopy(rawInput);
  const submitted = checked.value;
  const duplicate = () => clonePlain(submitted, checked.shared);
  let guardLevel: string | undefined;
  let kind: HandlerKind = 'command';
  try { kind = isQueryKind(def?.kind) ? 'query' : 'command'; } catch { /* a definition that cannot be read is handled as a command */ }
  const fail = (code: ExecCode, error: string): StdResult<O> => {
    auditSafe({ name, kind, ...who(), ok: false, ms: clock() - t0, code, error, input: submitted, guardLevel });
    return { success: false, code, error };
  };
  // The signal is read by its `aborted` property, whatever object the caller passed: only exactly `false` means "not fired". A
  //  signal of another shape ({ aborted: 'true' }, a token without the property) or one that cannot be read counts as fired —
  //  the caller asked to be able to stop this call, and a stop it cannot express must not be lost
  const aborted = () => {
    try { const sig: unknown = opts?.signal; return sig !== undefined && sig !== null && (sig as { aborted?: unknown }).aborted !== false; }
    catch { return true; }
  };
  // Every permission, scope and guard verdict goes to the host's decision trail (Deps.onDecision), allow and deny alike
  let subject: Pick<GateDecision, 'permission' | 'scopeType' | 'scope'> = {};
  const decided = (check: GateDecision['check'], verdict: GateDecision['verdict'], why: { code?: ExecCode; reason?: string } = {}) =>
    notifyDecision(deps, { stage: 'execution', check, action: name, kind, user: who().user, ...subject, verdict, ...(why.code ? { code: why.code } : {}), ...(why.reason ? { reason: why.reason } : {}) });

  let ctx: Ctx;
  let runInput: unknown;
  try {
    if (aborted()) return fail('ABORTED', 'not started: the caller stopped waiting before the checks began');
    // (0) The definition itself — a catalogue may hand out objects that never went through defineHandler
    const lint = lintHandlerDefCached(def);
    if (lint.length) return fail('HANDLER_INVALID', `invalid handler definition: ${lint.join('; ')}`);
    const isCommand = !isQueryKind(def.kind);
    if (def.permission) subject = { permission: def.permission };

    // (0-b) Who acts: a principal of another shape never reaches a check that could read it the wrong way (a string perms
    //  searched by substring, an id that becomes the user "undefined"). Refused for every kind, queries without a permission included
    const pr = readPrincipal(principal);
    if (pr.error !== undefined) {
      decided('permission', 'deny', { code: 'DENIED', reason: pr.error });
      return fail('DENIED', `invalid principal: ${pr.error}`);
    }
    userId = pr.id;

    // (0-c) The input is plain data — before anything reads it, so the scope value, the guard and run see the same values
    if (checked.error !== null) return fail('INVALID', checked.error);

    // (1) Permission gate (PDP) — when permission is declared (lint guarantees it for commands and scoped handlers).
    if (def.permission) {
      if (!def.scope) {
        // Unscoped: check against the deny-wins effective permission list
        if (!pr.perms.includes(def.permission)) {
          decided('permission', 'deny', { code: 'DENIED', reason: 'permission not held' });
          return fail('DENIED', `permission denied: ${def.permission}`);
        }
        decided('permission', 'allow');
      } else {
        subject = { permission: def.permission, scopeType: def.scope.type };
        // Scoped handler (opt-in): the scope decision function decides RBAC + scope + deny authoritatively (principal.perms is not
        //  consulted — a host that narrows a session must make the decision function see that narrowing)
        if (!deps.scopeEnforce) {
          decided('scope', 'deny', { code: 'DENIED', reason: 'scope decision function not configured' });
          return fail('DENIED', `scope decision function not configured: ${def.permission}`);
        }
        // A missing scope field is refused rather than asked as '*' (all) — same rule as the proposal path (SCOPE_INPUT_MISSING)
        const domRaw = submitted && typeof submitted === 'object' && Object.prototype.hasOwnProperty.call(submitted, def.scope.field)
          ? (submitted as Record<string, unknown>)[def.scope.field] : undefined;
        const se = scopeValueError(domRaw, def.scope.field);
        if (se) { decided('scope', 'deny', { code: 'INVALID', reason: se.msg }); return fail('INVALID', se.msg); }
        const dom = String(domRaw);
        subject = { ...subject, scope: dom };
        let allowed: unknown;
        try { allowed = await deps.scopeEnforce(pr.id, dom, def.permission, def.scope.type); }
        catch (err) {
          // The decision function gave no verdict, so the gate's verdict is deny — and the trail must show that it was not a "no"
          decided('scope', 'deny', { code: 'ERROR', reason: `decision function threw: ${errText(err)}` });
          throw err;
        }
        // exactly true — a truthy object such as { allowed: false } from a JavaScript host is not an allow
        if (allowed !== true) {
          decided('scope', 'deny', { code: 'DENIED' });
          return fail('DENIED', `permission denied: ${def.permission}@${def.scope.type}=${dom}`);
        }
        decided('scope', 'allow');
      }
    }
    // (2) Input validation — a command with no spec accepts nothing (lint requires the spec; this is the fallback)
    const ve = specError(def.input ?? (isCommand ? {} : undefined), submitted);
    if (ve) return fail('INVALID', ve);
    // A query without a spec accepts any input, but still only as plain data (checked above): an object or nothing
    if (submitted !== undefined && submitted !== null && (typeof submitted !== 'object' || Array.isArray(submitted))) return fail('INVALID', 'input must be an object');

    // (2-b) Input anomaly guard (fat-finger) — commands only, when the hook is injected. A verdict with block=true refuses the
    //  command before it runs; whether a suspicion blocks is the guard's decision (declarations, enforce mode), not the runtime's.
    //  Hook absent = skipped, no effect.
    //  The guard's level is persisted in the audit, and the guard learns from that audit: an execution it flagged (level above
    //   NONE) is admitted to the next baseline field by field (learnFromHistory), so an isolated outlier that was not blocked
    //   cannot raise the ceiling cycle by cycle.
    if (isCommand && deps.inputGuard) {
      let g: InputGuardVerdict;
      // validateInput has just passed against a spec (lint requires one for a command), so the input is a plain object here
      try { g = await deps.inputGuard(def.name, duplicate() as Record<string, unknown>); }
      catch (err) { decided('guard', 'deny', { code: 'ERROR', reason: `input guard threw: ${errText(err)}` }); throw err; }
      // A hook that returns something else ({ blocked: true }, undefined) has not said "do not block" — fail closed
      if (!isGuardVerdict(g)) {
        decided('guard', 'deny', { code: 'ERROR', reason: 'input guard returned no verdict' });
        return fail('ERROR', 'check failed before execution: the input guard returned no verdict ({ block: boolean, level, reasons } expected)');
      }
      guardLevel = g.level;
      const reasons = Array.isArray(g.reasons) ? g.reasons.map(String) : [];
      if (g.block) {
        decided('guard', 'deny', { code: 'GUARD', reason: reasons.join('; ') });
        return fail('GUARD', `anomalous input blocked (fat-finger): ${reasons.join('; ')}`);
      }
      const suspicious = g.level !== 'NONE';
      decided('guard', 'allow', suspicious ? { reason: `input guard ${g.level}: ${reasons.join('; ')}` } : {});
      if (suspicious) log('warn', `[${def.name}] input anomaly (${g.level})`, reasons);
    }

    // (3) Assemble ctx — the author gets only db/log (no raw pool/request access = no bypass)
    ctx = {
      user: sealed({ ...principal, id: pr.id, perms: pr.perms }),
      db: (sql, params = []) => deps.db(sql, params),
      log: (event, data) => log('info', `[${def.name}] ${event}`, data),
    };
    runInput = duplicate();
  } catch (err) {
    // A host hook (decision function, input guard) threw — nothing ran; fail closed and keep the attempt in the audit
    return fail('ERROR', `check failed before execution: ${errText(err)}`);
  }

  // (3-b) The checks above may have waited on host hooks (a database round trip): a stop that arrived meanwhile prevents the start
  if (aborted()) return fail('ABORTED', 'not started: the caller stopped waiting while the checks ran');

  // (4) Run + standard response/error + audit
  let data: O;
  try {
    data = await def.run(ctx, runInput);
  } catch (err) {
    return fail('ERROR', errText(err));
  }
  // The run succeeded: a failing audit or cache invalidation is logged, never turned into a failure (the effect already happened).
  // A successful command records its input as submitted → the input guard learns patterns from this history (self-accumulating).
  if (kind === 'command') auditSafe({ name: def.name, kind, ...who(), ok: true, ms: clock() - t0, input: submitted, guardLevel });
  // A permission/role/scope-changing command succeeded → invalidate the casbin policy cache (removes the 60 s staleness window)
  if (def.invalidatesPdp) {
    const failed = (err: unknown) => log('error', `[${def.name}] policy cache invalidation failed`, errText(err));
    try { settleHook(deps.invalidatePdp?.(), failed); } catch (err) { failed(err); }
  }
  return { success: true, data };
}

/** Input check against the declared spec: the input is a plain object (not an array) made of plain data only (`copyPlainData`:
 *  no prototype other than `Object.prototype` or null, no accessor, no symbol key, no inherited value — at any depth), required
 *  fields are present (a blank string counts as missing), each present field has its declared top-level type, numbers are finite
 *  and within the exactly representable integer range, and no undeclared key is present. Beyond the plain-data rule, the
 *  contents of object/array fields are not inspected.
 *  It is the check runHandler and runCopilot apply; a host can apply it to an input a person edited before it is submitted.
 *  @param spec the declared input. @default undefined — without a spec every input is valid
 *  @returns null when the input is valid, otherwise the first violation as text (a message for people, not a code). */
export function validateInput(spec: InputSpec | undefined, input: unknown): string | null {
  if (!spec) return null;
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object';
  const plain = copyPlainData(input);
  if (plain.error !== null) return plain.error;
  return specError(spec, plain.value);
}

/** @internal — `validateInput` on a value `copyPlainData` already made without error: the spec part only, so the gate does not
 *  copy an input it has just copied. */
export function specError(spec: InputSpec | undefined, input: unknown): string | null {
  if (!spec) return null;
  if (input == null || typeof input !== 'object' || Array.isArray(input)) return 'input must be an object';
  const given = input as Record<string, unknown>;
  for (const [k, f] of Object.entries(spec)) {
    const v = Object.prototype.hasOwnProperty.call(given, k) ? given[k] : undefined;
    if (f.required && (v === undefined || v === null || (typeof v === 'string' && v.trim() === ''))) return `required input missing: ${k}`;
    if (v !== undefined && v !== null) {
      const ok = f.type === 'array' ? Array.isArray(v) : f.type === 'object' ? (typeof v === 'object' && !Array.isArray(v)) : typeof v === f.type;
      if (!ok) return `type mismatch: ${k} (${f.type})`;
      // NaN and ±Infinity are typeof 'number'; beyond 2^53 a parsed number is already rounded, so the value the person sees is not the one that runs
      if (f.type === 'number' && !Number.isFinite(v)) return `number must be finite: ${k}`;
      if (f.type === 'number' && Math.abs(v as number) > Number.MAX_SAFE_INTEGER) return `number outside the exactly representable range: ${k}`;
    }
  }
  // Reject undeclared extra input fields (keeps generators and models from relying on fields nobody declared)
  // Own properties only — `in` treated inherited keys such as constructor/toString as declared
  for (const k of Object.keys(given)) if (!Object.prototype.hasOwnProperty.call(spec, k)) return `undeclared input field: ${k}`;
  return null;
}

/** The author's entry point: returns a frozen copy of the definition (its scope and input spec frozen too) when it satisfies
 *  `lintHandlerDef`, and throws an Error that lists every violated rule otherwise — so an invalid action fails when the module
 *  loads, not when it is first proposed. Being frozen, the returned definition cannot be changed after the lint: to vary a
 *  definition, define another one (metadata the host keeps about a handler belongs in its own map, keyed by the definition).
 *  The definition must be a plain object (an object literal, or one whose prototype is null): a class instance or a function
 *  is refused here, because the gate runs `run` on the frozen copy — a `run` that reaches a prototype method or a `#private`
 *  field through `this` would otherwise pass the lint and fail on every execution. */
export function defineHandler<I = any, O = unknown>(def: HandlerDef<I, O>): HandlerDef<I, O> {
  if (typeof def === 'function' || (def !== null && typeof def === 'object' && Object.getPrototypeOf(def) !== Object.prototype && Object.getPrototypeOf(def) !== null)) {
    let label = '?';
    try { label = String((def as { name?: unknown }).name); } catch { /* stays '?' */ }
    throw new Error(`[action-gate] defineHandler '${label}': a definition must be a plain object — a class instance or a function is copied without its prototype, so a run() that uses \`this\` would fail when it runs`);
  }
  const copy = def && typeof def === 'object' ? frozenDef(def) : def;
  const errs = lintHandlerDef(copy as HandlerDef);
  if (errs.length) throw new Error(`[action-gate] defineHandler '${(copy as HandlerDef | undefined)?.name}': ${errs.join('; ')}`);
  sealedDefs.add(copy);
  return copy;
}
