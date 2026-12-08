// @cosmo-loop/action-gate core — domain-agnostic primitive. Never import adapters or host code (checked by scripts/build-check.mjs).

/** A query function over a PostgreSQL connection or pool: SQL text with `$1`-style parameters in, rows out. The two optional
 *  helpers that read the host's tables themselves take one — `enforceScope` (policy tables) and `loadProfiles` /
 *  `makeInputGuard` (audit table) — because the statements they send use PostgreSQL syntax. `T` is the caller's own statement
 *  about the row shape. Pass the same function object on every call: both helpers cache per function object. */
export type PgQuery = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
