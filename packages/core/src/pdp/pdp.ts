// @cosmo-loop/action-gate core (pdp) — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * PDP (node-casbin) — scoped authorization decision engine.
 *  Switch: `isPdpEnabled()` reads `ACTIONGATE_PDP_ENABLED` for the host, which decides whether to wire enforceScope in as
 *         `Deps.scopeEnforce`; enforceScope itself is not gated by it. Variables are read under the ACTIONGATE_ prefix only.
 *         runHandler consults the decision function **only for handlers that declare a scope** → unscoped handlers are unaffected.
 *  Model = RBAC (g) + domain scope (dom) + deny-override (deny wins). Policies are loaded from the injected schema (PdpSource).
 *  casbin is an optional peer dependency of the package: it is required lazily, on the first decision, so only a host that uses
 *         this entry has to install it — and a host that does not gets a decision function that says so instead of a missing-module
 *         stack trace. The model is an inline string, not a file (no dist file-copy dependency).
 *  Policy is read in one statement (one snapshot); each decision runs on an enforcer holding only the asking user's rules.
 *
 *  Tables read from the policy schema (names fixed, schema injected):
 *    user_role(user_id, role_id) · permission(perm_id, code) · role_permission(role_id, perm_id, effect 'allow'|'deny')
 *    role_scope(role_id, scope_type, scope_value) · user_permission_deny(user_id, perm_id)
 ******************************************************************************/

const MODEL_TEXT = `
[request_definition]
r = sub, dom, act
[policy_definition]
p = sub, dom, act, eft
[role_definition]
g = _, _
[policy_effect]
e = some(where (p.eft == allow)) && !some(where (p.eft == deny))
[matchers]
m = g(r.sub, p.sub) && (p.dom == r.dom || p.dom == "*") && (p.act == r.act || p.act == "*")
`;

import { envOf } from '../runtime/runtime';
import type { PgQuery } from '../pg';

/** Where the policy lives and which dimension a decision is about. The decision engine is the core's; the schema name and the
 *  scope dimension are the host's — one host scopes by plant, another by branch or department. */
export interface PdpSource {
  /** The PostgreSQL schema that holds the five policy tables. It is interpolated as an identifier, so it must match
   *  `[a-z_][a-z0-9_]*` (anything else throws). @default env `ACTIONGATE_PDP_SCHEMA`, else `actiongate` */
  schema?: string;
  /** The scope dimension: the `role_scope.scope_type` whose rows restrict a role. Case-sensitive; an empty value throws.
   *  @default env `ACTIONGATE_SCOPE_TYPE`, else `SCOPE` */
  scopeType?: string;
}
const IDENT_RE = /^[a-z_][a-z0-9_]*$/; // the schema name is interpolated as a SQL identifier → whitelist validation is mandatory
function resolveSource(src?: PdpSource): Required<PdpSource> {
  // defaults are neutral: the host names its policy schema and scope dimension by argument or env — ACTIONGATE_PDP_SCHEMA · ACTIONGATE_SCOPE_TYPE
  const schema = src?.schema ?? envOf('PDP_SCHEMA') ?? 'actiongate';
  const scopeType = src?.scopeType ?? envOf('SCOPE_TYPE') ?? 'SCOPE';
  if (!IDENT_RE.test(schema)) throw new Error(`PDP schema identifier invalid: ${schema}`);
  // an empty dimension matches no role_scope row, which would make every scoped role unrestricted
  if (typeof scopeType !== 'string' || scopeType.trim() === '') throw new Error('PDP scope type must be a non-empty string');
  return { schema, scopeType };
}

/** Helper for a host-side switch: true when `ACTIONGATE_PDP_ENABLED` is exactly `true`. The core never consults it —
 *  `enforceScope` decides whenever it is called; the host reads this to choose whether to wire it in as `Deps.scopeEnforce`. */
export function isPdpEnabled(): boolean {
  return envOf('PDP_ENABLED') === 'true';
}

// Policy loading (RBAC schema → casbin).
//  casbin subjects are namespaced with the prefixes `u:<user_id>` / `r:<role_id>`: user_id and role_id are independent
//   identity sequences, so numeric collisions are inevitable, and without the prefix a user and a role get confused =
//   privilege escalation (a prototype showed a guest user with id 3 inheriting the admin role with id 3).
//  A role allow without a scope row of this dimension is dom='*' (unrestricted). Denies — a role's (role_permission.effect
//   'deny') or a user's (user_permission_deny) — are scope-independent (dom='*'): deny wins everywhere.
//  Everything is read in ONE statement, so the decision works on one snapshot of the policy (separate queries could
//   mix a role table from before a change with a grant table from after it). The scope dimension is a bind parameter ($1).
/** The part of a casbin enforcer this module uses (casbin is loaded lazily and brings its own types only when installed) */
interface Enforcer {
  addGroupingPolicies(rules: string[][]): Promise<boolean>;
  addPolicies(rules: string[][]): Promise<boolean>;
  enforce(sub: string, dom: string, act: string): Promise<boolean>;
}
interface Casbin {
  newModelFromString(text: string): unknown;
  newEnforcer(model: unknown): Promise<Enforcer>;
}
interface Policy {
  rolesOf: Map<string, string[]>;      // user id → role ids
  rulesOf: Map<string, string[][]>;    // casbin subject (u:… / r:…) → its p rules
  enforcers: Map<string, Promise<Enforcer>>; // user id → an enforcer holding only that user's grouping and rules
}
// A driver may hand a json column back as text
const asList = (v: unknown): unknown[][] => (typeof v === 'string' ? JSON.parse(v) : Array.isArray(v) ? v : []);

/** Load casbin, the optional peer dependency this entry needs. A host that wires the PDP in without installing it gets an
 *  error that names the missing package and the way out; because it is thrown from the decision function, runHandler turns it
 *  into a refused call (code ERROR) — a missing engine never reads as "allowed". */
function loadCasbin(): Casbin {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return require('casbin') as Casbin; // lazy — loaded only when a decision is asked for
  } catch (e) {
    // only when casbin itself is absent — a broken installation of it (one of its own modules missing) keeps its own error
    const err = e as { code?: unknown; message?: unknown } | null;
    if (err?.code !== 'MODULE_NOT_FOUND' || !String(err?.message ?? '').includes("'casbin'")) throw e;
    throw new Error("PDP: the 'casbin' package is not installed. It is an optional peer dependency of @cosmo-loop/action-gate, needed only by @cosmo-loop/action-gate/pdp — run `npm install casbin`, or supply your own Deps.scopeEnforce.");
  }
}

async function loadScopedPolicy(pg: PgQuery, s: Required<PdpSource>): Promise<Policy> {
  const [row] = await pg<{ scope_total: string | number; scope_matching: string | number; scope_case_other: string | number; ur: unknown; grants: unknown; deny: unknown }>(`
    SELECT
      (SELECT count(*) FROM ${s.schema}.role_scope) scope_total,
      (SELECT count(*) FROM ${s.schema}.role_scope WHERE scope_type=$1) scope_matching,
      (SELECT count(*) FROM ${s.schema}.role_scope WHERE scope_type<>$1 AND lower(scope_type)=lower($1)) scope_case_other,
      (SELECT coalesce(json_agg(json_build_array(ur.user_id::text, ur.role_id::text)), '[]'::json)
         FROM ${s.schema}.user_role ur) ur,
      (SELECT coalesce(json_agg(json_build_array(g.rid, g.perm, g.effect, g.scopes)), '[]'::json) FROM (
         SELECT rp.role_id::text rid, p.code::text perm, rp.effect::text effect,
                coalesce(array_agg(rs.scope_value::text) FILTER (WHERE rs.scope_type=$1), '{}') scopes
         FROM ${s.schema}.role_permission rp
         JOIN ${s.schema}.permission p ON p.perm_id = rp.perm_id
         LEFT JOIN ${s.schema}.role_scope rs ON rs.role_id = rp.role_id AND rs.scope_type=$1
         GROUP BY rp.role_id, p.code, rp.effect) g) grants,
      (SELECT coalesce(json_agg(json_build_array(d.user_id::text, p.code::text)), '[]'::json)
         FROM ${s.schema}.user_permission_deny d JOIN ${s.schema}.permission p ON p.perm_id = d.perm_id) deny`, [s.scopeType]);
  if (!row) throw new Error('PDP: the policy query returned no row');

  // Fail closed on a dimension the policy does not know. "No scope row of this type" reads as "unrestricted", so a
  //  misspelt or defaulted scope type (or a case mismatch) would silently lift every scoped role's restriction.
  if (Number(row.scope_total) > 0 && Number(row.scope_matching) === 0) {
    throw new Error(`PDP: role_scope has rows but none of scope type '${s.scopeType}' — refusing to treat every role as unrestricted (check PdpSource.scopeType / ACTIONGATE_SCOPE_TYPE)`);
  }
  // A role whose only scope rows are of another type is unrestricted in this dimension (scopes are per dimension). A row
  //  whose type differs from this one only in letter case is not another dimension but a misspelling that would silently
  //  lift that role's restriction — refuse the policy instead.
  if (Number(row.scope_case_other) > 0) {
    throw new Error(`PDP: role_scope has ${row.scope_case_other} row(s) whose scope type equals '${s.scopeType}' only when letter case is ignored (differs only in letter case) — fix the rows (scope types are case-sensitive)`);
  }

  const rolesOf = new Map<string, string[]>();
  for (const [uid, rid] of asList(row.ur) as string[][]) { const l = rolesOf.get(uid); if (l) l.push(rid); else rolesOf.set(uid, [rid]); }
  const rulesOf = new Map<string, string[][]>();
  const add = (rule: string[]) => { const l = rulesOf.get(rule[0]); if (l) l.push(rule); else rulesOf.set(rule[0], [rule]); };
  for (const [rid, perm, effect, scopes] of asList(row.grants) as [string, string, string, unknown][]) {
    if (effect === 'deny') { add([`r:${rid}`, '*', perm, 'deny']); continue; }
    // an effect the model does not know is a policy error, not a silent no-op
    if (effect !== 'allow') throw new Error(`PDP: role_permission.effect '${effect}' (role ${rid}, ${perm}) is neither 'allow' nor 'deny'`);
    const sv: (string | null)[] = Array.isArray(scopes) ? scopes : [];
    // a role restricted to this dimension stays restricted even when a scope value is NULL (that row grants nothing)
    if (sv.length) { for (const v of sv) if (v !== null && v !== undefined) add([`r:${rid}`, String(v), perm, 'allow']); }
    else add([`r:${rid}`, '*', perm, 'allow']);
  }
  for (const [uid, perm] of asList(row.deny) as string[][]) add([`u:${uid}`, '*', perm, 'deny']);
  return { rolesOf, rulesOf, enforcers: new Map() };
}

// A decision for user u can only match rules whose subject is u or one of u's roles (the matcher's g(r.sub, p.sub)), so
//  each user gets an enforcer holding exactly those: the decision costs O(that user's rules), not O(all policies).
//  The per-user enforcers live inside the cached policy and go with it on TTL or invalidatePdp(); their number is capped.
const MAX_USER_ENFORCERS = 10000;
function userEnforcer(pol: Policy, uid: string): Promise<Enforcer> {
  let e = pol.enforcers.get(uid);
  if (!e) {
    if (pol.enforcers.size >= MAX_USER_ENFORCERS) pol.enforcers.delete(pol.enforcers.keys().next().value as string);
    e = (async () => {
      const casbin = loadCasbin();
      const enf = await casbin.newEnforcer(casbin.newModelFromString(MODEL_TEXT)); // no adapter = in-memory
      const roles = pol.rolesOf.get(uid) || [];
      const rules = [...(pol.rulesOf.get(`u:${uid}`) || []), ...roles.flatMap((r) => pol.rulesOf.get(`r:${r}`) || [])];
      if (roles.length) await enf.addGroupingPolicies(roles.map((r) => [`u:${uid}`, `r:${r}`]));
      if (rules.length) await enf.addPolicies(rules);
      return enf;
    })();
    pol.enforcers.set(uid, e);
    e.catch(() => { if (pol.enforcers.get(uid) === e) pol.enforcers.delete(uid); });
  }
  return e;
}

// Cached policies: one per database handle (the PgQuery function object — pass the same one on every call), schema and
//  scope type, with a TTL read at call time. Concurrent first calls share one load; a failed load is not cached.
//  invalidatePdp() drops every cache and bumps a generation: a decision whose load started before the invalidation loads
//  again instead of answering from the policy that was just changed.
//  The cache is per process: in a cluster, invalidatePdp() clears only the worker that calls it, and other workers
//  follow within the TTL.
type Entry = { pol: Promise<Policy>; at: number; gen: number };
let _cache = new WeakMap<object, Map<string, Entry>>();
let _generation = 0;
function ttlMs(): number { const v = Number(envOf('PDP_TTL_MS')); return Number.isFinite(v) && v > 0 ? v : 60000; } // invalid → default

/** Drop every cached policy (all database handles, including a load in flight). Call it after any change to roles,
 *  permissions, scopes or denies; `Deps.invalidatePdp` is the hook `runHandler` calls after a command that declares
 *  `invalidatesPdp`. The cache is per process: in a cluster this clears only the calling worker, and the others follow within
 *  `ACTIONGATE_PDP_TTL_MS`. */
export function invalidatePdp(): void { _generation += 1; _cache = new WeakMap(); }

async function getPolicy(pg: PgQuery, s: Required<PdpSource>): Promise<Policy> {
  const key = `${s.schema}\u0000${s.scopeType}`;
  for (let attempt = 0; attempt <= 3; attempt++) {
    let m = _cache.get(pg);
    if (!m) { m = new Map(); _cache.set(pg, m); }
    let entry = m.get(key);
    if (!entry || entry.gen !== _generation || Date.now() - entry.at >= ttlMs()) {
      const fresh: Entry = { pol: loadScopedPolicy(pg, s), at: Date.now(), gen: _generation };
      const map = m;
      fresh.pol.catch(() => { if (map.get(key) === fresh) map.delete(key); });
      m.set(key, fresh);
      entry = fresh;
    }
    const p = await entry.pol;
    if (entry.gen === _generation) return p;
    // invalidated while this load was running — its policy may predate the change
  }
  throw new Error('PDP: policy kept being invalidated while loading');
}

/** May `userId` do `act` on scope value `dom`? Role-based, with deny winning: a role's deny (`role_permission.effect = 'deny'`)
 *  and a user's deny (`user_permission_deny`) apply in every scope and override every allow. A role's allow is restricted to
 *  the role's `role_scope` values of this dimension; a role with no row of this dimension is unrestricted in it.
 *
 *  Reads five tables in `src.schema`: `user_role(user_id, role_id)` · `permission(perm_id, code)` ·
 *  `role_permission(role_id, perm_id, effect)` · `role_scope(role_id, scope_type, scope_value)` ·
 *  `user_permission_deny(user_id, perm_id)`. The policy is read in one statement (one snapshot) and cached per `pg` function
 *  object, schema and scope type for `ACTIONGATE_PDP_TTL_MS` (read at call time; default 60000, also for an invalid value).
 *
 *  Returns false (never throws) for a missing user id, an empty `act`, and a scope value that is not a non-empty string or a
 *  finite number — a value is never widened to "all". Throws, so that the caller fails closed, when: `casbin` is not installed;
 *  the schema name is not an identifier; the scope type is empty; `role_scope` has rows but none of this scope type, or rows
 *  whose type differs from it only in letter case; a `role_permission.effect` is neither `allow` nor `deny`; the query fails.
 *  To use it as `Deps.scopeEnforce`, wrap it with `makeScopeEnforce`.
 *  @param pg the host's PostgreSQL query function. Pass the same function object every time: a new closure per call is never a cache hit.
 *  @param userId the bare user id (`user_role.user_id`).
 *  @param dom the scope value. `null`, `undefined` or `'*'` asks scope-independently: only an allow without a scope restriction matches.
 *  @param act the permission code (`permission.code`).
 *  @param src where the policy lives and which dimension is asked. @default the environment, else schema `actiongate` and scope type `SCOPE` */
export async function enforceScope(pg: PgQuery, userId: string | number, dom: string | number | null | undefined, act: string, src?: PdpSource): Promise<boolean> {
  const s = resolveSource(src);
  if (userId === null || userId === undefined || String(userId) === '') return false;
  let d: string;
  if (dom === undefined || dom === null) d = '*';
  else if ((typeof dom === 'string' && dom !== '') || (typeof dom === 'number' && Number.isFinite(dom))) d = String(dom);
  else return false;
  if (typeof act !== 'string' || act === '') return false;
  const e = await userEnforcer(await getPolicy(pg, s), String(userId));
  return (await e.enforce(`u:${userId}`, d, act)) === true;
}

/** A ready `Deps.scopeEnforce` over one policy source. The core hands the hook the dimension the handler declares (`scope.type`)
 *  as its fourth argument, and this wrapper asks the policy in that dimension — so one host can scope different actions by
 *  different dimensions (a line for one, a plant for another) and a value is never judged in a dimension it does not belong to.
 *  `src.scopeType` is only the fallback for a caller that passes no dimension. Pass the same `pg` function object every time:
 *  policies are cached per handle, schema and dimension. Throws what `enforceScope` throws (a dimension the policy does not
 *  know, an unreadable policy); `runHandler` turns that into a failed result with code `ERROR`. */
export function makeScopeEnforce(pg: PgQuery, src?: PdpSource): (userId: string, dom: string, act: string, scopeType?: string) => Promise<boolean> {
  return (userId, dom, act, scopeType) => enforceScope(pg, userId, dom, act, typeof scopeType === 'string' && scopeType !== '' ? { ...src, scopeType } : src);
}
