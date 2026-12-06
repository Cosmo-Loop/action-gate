// @cosmo-loop/action-gate/pdp — the optional policy decision point. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Entry `@cosmo-loop/action-gate/pdp`: a ready scope decision function over role tables in PostgreSQL.
 *  It is the only part of the package that needs `casbin`, which is an optional peer dependency: a host that writes its own
 *  `Deps.scopeEnforce` never loads this entry and never installs it.
 ******************************************************************************/
export { enforceScope, makeScopeEnforce, invalidatePdp, isPdpEnabled } from './pdp';
export type { PdpSource } from './pdp';
export type { PgQuery } from '../pg';
