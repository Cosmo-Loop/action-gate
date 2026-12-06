// Type declarations for @cosmo-loop/action-gate-authoring (the implementation is plain ESM in src/).
// Self-contained on purpose: the package declares no dependency, so these types import nothing.

export type InputType = 'string' | 'number' | 'boolean' | 'array' | 'object';
export type Op = 'listScoped' | 'insertScoped' | 'updateScoped' | 'deleteScoped' | 'getScoped';
/** `Domain.action`, e.g. `Book.listByBranch`. */
export const NAME_RE: RegExp;
/** Frozen at run time. */
export const OPS: readonly Op[];
/** Frozen at run time. */
export const INPUT_TYPES: readonly InputType[];
/** Frozen at run time. */
export const NODE_TYPES: readonly ['input', 'table', 'columns', 'filter', 'sort', 'output'];

/** A declared input. Keys of `Hreq.input` must be plain identifiers (`/^[A-Za-z_][A-Za-z0-9_]*$/`, at most 64 characters, not an Object.prototype name). */
export interface HreqInputField { type: InputType; required?: boolean }
/** A filter from a declared input to a catalogue column (listScoped). A filter on an input that is not `required` is skipped when the input is absent or null. */
export interface HreqFilter { col: string; input: string }

interface PgBase { table: string }                                   // a key of the injected catalogue (cat.wl)
/** listScoped (query): columns from wl[table].list, ordered by `orderBy` (default columns[0]), filters AND-ed. */
export interface PgList extends PgBase { op: 'listScoped'; columns: string[]; orderBy?: string; filters?: HreqFilter[] }
/** getScoped (query): one row by primary key; `key` names the input that carries it, which must be `required: true`. */
export interface PgGet extends PgBase { op: 'getScoped'; columns: string[]; key: string }
/** insertScoped (command): column → input key, columns from wl[table].insert. */
export interface PgInsert extends PgBase { op: 'insertScoped'; values: Record<string, string> }
/** updateScoped (command): column → input key, columns from wl[table].update; the `key` input must be `required: true`. */
export interface PgUpdate extends PgBase { op: 'updateScoped'; set: Record<string, string>; key: string }
/** deleteScoped (command): soft (default, needs wl[table].softDeleteCol) or hard (needs wl[table].hardDelete: true); the `key` input must be `required: true`. */
export interface PgDelete extends PgBase { op: 'deleteScoped'; key: string; mode?: 'soft' | 'hard' }
export type HreqPg = PgList | PgGet | PgInsert | PgUpdate | PgDelete;

/**
 * A handler request: the closed spec the generator turns into a handler source file. Any key not listed here is an
 * error, every declared input must be used, and reads are `kind: 'query'`, writes `kind: 'command'`.
 */
export interface Hreq {
  name: string;
  kind: 'query' | 'command';
  /** Required for queries and commands; must be a key of `perms` (with `write: true` for a write op). */
  permission: string;
  desc?: string;
  input?: Record<string, HreqInputField>;
  pg: HreqPg;
}

/** One catalogue table. Every name is a lower-case unquoted SQL identifier (at most 63 characters, no reserved words); the table has a tenant_id column. */
export interface CatalogTable {
  pk: string;
  list: string[];
  insert?: string[];
  update?: string[];
  softDeleteCol?: string;
  hardDelete?: boolean;
}
/** The table whitelist a domain injects. */
export type Whitelist = Record<string, CatalogTable>;
/** The permission catalogue a domain injects; `write: true` marks a permission that may gate a write op. */
export type PermCatalog = Record<string, { write?: boolean }>;

export interface ValidateCatalog { wl: Whitelist; perms: PermCatalog }
export interface GenerateCatalog {
  wl: Whitelist;
  /** PostgreSQL schema the generated SQL is qualified with (lower-case unquoted identifier). */
  schema: string;
  /** Module the generated file imports defineHandler from (default '@cosmo-loop/action-gate'). */
  runtimeImport?: string;
  /** When given, genHandler also checks the permission against it (as validateHreq does). */
  perms?: PermCatalog;
}
/** Compatibility name for either catalogue shape. */
export type AuthoringCatalog = ValidateCatalog | GenerateCatalog;

/** Input gate: validate an hreq against the grammar and the injected catalogue. Returns the list of problems (empty = valid); throws only when wl or perms is missing. */
export function validateHreq(h: unknown, cat: ValidateCatalog): string[];
/** Generate the TypeScript source of a handler. Re-runs the whole input check itself and throws on any problem, so it is safe to call without validateHreq. */
export function genHandler(h: Hreq, cat: GenerateCatalog): string;
/**
 * Regression check of genHandler output: presence and absence checks on the source text (structure, no verb the
 * generator never emits, write SQL only in a command, tenant guard and identity binding present on each write).
 * Not a safety gate: it does not prove what a source does. Never use it to vet handler code written by a model or by hand.
 */
export function verifyHandler(src: string): string[];

export type GraphNode =
  | { id: string; type: 'input'; field: string; dataType: InputType; required?: boolean }
  | { id: string; type: 'table'; table: string }
  | { id: string; type: 'columns'; cols: string[] }
  | { id: string; type: 'filter'; col: string }
  | { id: string; type: 'sort'; col: string }
  | { id: string; type: 'output'; kind: 'query' | 'command'; name: string; permission: string; desc?: string };
/** An edge; `as` names the column an input feeds (input → output in a command graph). */
export interface GraphEdge { from: string; to: string; as?: string }
/** Compile a visual node graph to an hreq. `errors` is non-empty when the wiring is invalid; catalogue checks stay in validateHreq. */
export function compileGraph(g: { nodes: GraphNode[]; edges: GraphEdge[] }): { hreq: Hreq | null; errors: string[] };
