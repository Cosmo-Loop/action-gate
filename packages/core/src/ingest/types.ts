// @cosmo-loop/action-gate core (ingest) — capture / ingest primitives, domain-agnostic. Never import adapters or host code (checked by scripts/build-check.mjs).
/******************************************************************************
 * Ingest types — the contract that lets a deterministic gate decide "what gets promoted to a fact".
 *
 *  Flow: SourceConnector.capture() → SourceUnit → Extractor.extract() → NodeDraft[]
 *        → promotionGate() → KbStore.upsert() (+ Journal)
 *
 *  Principles:
 *   · A node without provenance cannot exist — the precondition of the citation gate
 *   · The grade is decided by how the node was produced (method), and never upgrades automatically:
 *       deterministic→DICTIONARY · observed→INFERRED (evidence required) · llm→DRAFT · human→VERIFIED (separate promote step)
 *   · Ingest can neither create VERIFIED nor overwrite an existing VERIFIED (human judgement is protected)
 *   · Link integrity: a dangling link rejects promotion
 *   · Unit fingerprints make runs idempotent and incremental — running twice gives the same result; only changed units are reprocessed
 *   · A node whose source disappeared is marked STALE, not deleted (knowledge does not evaporate) — this holds per node: a unit
 *     that still exists but no longer produces a node marks that node stale too
 *   · A node id belongs to one origin (source + unit). Another unit producing the same id is refused, never silently overwritten
 ******************************************************************************/

/** How far a node may be trusted. A markdown store writes it in lower case as the node's `status`; the knowledge gate accepts
 *  citations of `VERIFIED` nodes only. */
export type Grade = 'DICTIONARY' | 'VERIFIED' | 'INFERRED' | 'DRAFT';
/** How a node was produced. It decides the grade: see `GRADE_OF_METHOD`. */
export type Method = 'deterministic' | 'observed' | 'llm' | 'human';

/** method → the single grade it may produce: `deterministic` → `DICTIONARY`, `observed` → `INFERRED`, `llm` → `DRAFT`.
 *  `human` is not an ingest path; `VERIFIED` comes from `promoteToVerified` only.
 *  Frozen: this table is the invariant the promotion gate enforces, so no code in the process may rewrite it. Look it up with an
 *  own-property check (a method named 'constructor' must be unknown, not Object). */
export const GRADE_OF_METHOD: Readonly<Record<Exclude<Method, 'human'>, Grade>> = Object.freeze({
  deterministic: 'DICTIONARY',
  observed: 'INFERRED',
  llm: 'DRAFT',
});

/** Where a node came from. Every field except `evidence` and `legacySource` is required by the promotion gate. */
export interface Provenance {
  /** The connector id (a repository, a database dictionary …). */
  sourceId: string;
  /** The unit key within the connector (a file path, an object name …). */
  unitKey: string;
  /** sha256 of the unit content — the basis of incremental, idempotent runs. */
  fingerprint: string;
  /** When the unit was captured, as an ISO timestamp. */
  capturedAt: string;
  /** How the node was produced. */
  method: Method;
  /** For `observed` and `llm`: what the node rests on (sample size, model …). The gate requires it for those two methods. */
  evidence?: string;
  /** Set by a store that read a file recording its origin only in the joined `source: <sourceId>:<unitKey>` form (written before the
   *  exact pair was stored). The split is ambiguous when the source id contains ':', so origin matching also accepts an origin whose
   *  joined form equals this value. A store keeps writing the legacy form while the field is set; the next promotion replaces it. */
  legacySource?: string;
}

/** One captured unit of a source. */
export interface SourceUnit {
  /** The unit's key within its connector; stable across runs. */
  key: string;
  /** Connector-defined kind (file, table, procedure …). */
  kind: string;
  /** The unit's content as text (a connector summarises binaries into `meta`). */
  content: string;
  /** Content fingerprint. @default sha256 of `content`, computed by the engine */
  fingerprint?: string;
  /** Anything else the connector knows about the unit. */
  meta?: Record<string, unknown>;
}

/** A source of units. The host implements it; the engine only iterates `capture()`. */
export interface SourceConnector {
  /** The connector id — the `sourceId` of every node it produces. */
  id: string;
  /** Connector-defined kind (git, database dictionary …). */
  kind: string;
  /** The tier this source lands in. */
  tier: string;
  /** Yields the units of the source. An error thrown mid-way fails the run; the units captured before it are still processed. */
  capture(): AsyncIterable<SourceUnit>;
}

/** A link from one node to another, as an extractor proposes it. */
export interface LinkDraft {
  /** The target node id. It must exist in the store or in the same run. */
  to: string;
  /** The relation name (`LINK_REL_RE`). */
  rel: string;
}

/** A node as an extractor proposes it. Extractor output is untrusted: the promotion gate checks every field. */
export interface NodeDraft {
  /** Deterministic id, at least two `/`-separated segments (`NODE_ID_RE`); build it with `nodeId`. */
  id: string;
  /** The node type (free vocabulary of the host). */
  type: string;
  /** One-line title. */
  title: string;
  /** The markdown body. */
  body: string;
  /** Must equal the grade the extractor's method dictates (`GRADE_OF_METHOD`). */
  grade: Grade;
  /** Who may read the node. Stored exactly as written, or the draft is refused. */
  tier: string;
  /** Links to other nodes. @default none */
  links?: LinkDraft[];
  /** Extractor extras, kept with the node. */
  meta?: Record<string, unknown>;
}

/** An extractor — a deterministic parser (DICTIONARY) or an LLM (DRAFT). It declares its own method, and the gate checks it against the grade. */
export interface Extractor {
  /** The extractor id, for diagnostics. */
  id: string;
  /** How this extractor produces nodes. `human` is not available to an extractor. */
  method: Exclude<Method, 'human'>;
  /** Does this extractor handle the unit? Every accepting extractor runs. */
  accepts(unit: SourceUnit, connector: SourceConnector): boolean;
  /** Produce the drafts of one unit. A throw fails that unit only; the run continues. */
  extract(unit: SourceUnit, connector: SourceConnector): Promise<NodeDraft[]>;
}

/** A node as a store holds it. */
export interface KbNodeRecord extends NodeDraft {
  /** Where the node came from. */
  provenance: Provenance;
  /** The node's source disappeared; it is kept, flagged, and neither retrievable nor citable. */
  stale: boolean;
  /** When the record was last written, as an ISO timestamp. */
  updatedAt: string;
  /** Who verified the node (set by `promoteToVerified`). */
  verifiedBy?: string;
  /** When it was verified, as an ISO timestamp. */
  verifiedAt?: string;
}

/** Where nodes are kept. `MemoryKbStore` and `MarkdownKbStore` implement it; a host may supply its own. A method that throws
 *  while a draft is promoted fails that draft's unit, not the run. */
export interface KbStore {
  /** The record for an id, or null. */
  get(id: string): Promise<KbNodeRecord | null>;
  /** Create or replace a record. */
  upsert(rec: KbNodeRecord): Promise<void>;
  /** Flag a node stale. A missing node is ignored. */
  markStale(id: string, at: string): Promise<void>;
  /** Every node id in the store. */
  listIds(): Promise<string[]>;
  /** Remove a node (e.g. stale cleanup). false when it did not exist. */
  delete(id: string): Promise<boolean>;
}

/** What happened to a unit in a run: `unchanged` (same fingerprint as last time, skipped), `processed`, or `failed`
 *  (an extractor threw, or one of the unit's drafts was refused by the gate or by the store — the next run retries it). */
export type UnitStatus = 'unchanged' | 'processed' | 'failed';

/** The journal's memory of one unit. */
export interface UnitRecord {
  /** The unit key. */
  unitKey: string;
  /** The content fingerprint the unit had when it was recorded. */
  fingerprint: string;
  /** The ids of the nodes the unit produced. */
  nodeIds: string[];
  /** How the unit ended. */
  status: UnitStatus;
  /** The run that recorded it. */
  runId: string;
}

/** One ingest run and its summary. */
export interface IngestRun {
  /** The run id, assigned by the journal. */
  runId: string;
  /** The connector the run read. */
  sourceId: string;
  /** When the run started, as an ISO timestamp. */
  startedAt: string;
  /** When it finished, as an ISO timestamp; absent while it runs. */
  finishedAt?: string;
  /** cancelled = the consumer stopped iterating the run (generator return()) before it finished; work done so far stays in the store. */
  status: 'running' | 'done' | 'failed' | 'cancelled';
  /** What the run did, in numbers. */
  counts: IngestCounts;
  /** Why the run failed or was cancelled. */
  error?: string;
}

/** The numbers of a run. */
export interface IngestCounts {
  /** Units the connector yielded. */
  captured: number;
  /** Units skipped because their fingerprint did not change. */
  unchanged: number;
  /** Drafts the extractors produced. */
  extracted: number;
  /** Records written: nodes created, updated, or revived from stale. */
  promoted: number;
  /** Drafts refused by the gate, by an id collision, or because the store threw while writing (or marking stale) them.
   *  A draft whose id is held by a VERIFIED node of another origin (e.g. written by hand) is rejected with
   *  `verified-protected` + `verified-foreign:<origin>`: the unit stays failed until a person resolves the conflict. */
  rejected: number;
  /** VERIFIED protection: the same content was extracted again and the existing node was kept (not a rejection). */
  protected: number;
  /** Nodes marked stale. */
  stale: number;
  /** Units whose extraction failed. */
  failed: number;
}

/** The journal — records runs and units. The basis of incremental runs (last fingerprint), the STALE pass (unitsOf) and rollback tracing.
 *  `MemoryJournal` implements it; a host may supply a durable one. `recordUnit` replaces the previous record of the same unit.
 *  Nothing in the engine serialises two runs of the same source: the host must not start one while another is running. */
export interface Journal {
  /** Open a run for a source and return its record (status `running`, zeroed counts). */
  startRun(sourceId: string): Promise<IngestRun>;
  /** Store the final state of a run. */
  finishRun(run: IngestRun): Promise<void>;
  /** The latest record of a unit, or null. */
  lastUnit(sourceId: string, unitKey: string): Promise<UnitRecord | null>;
  /** Store a unit's record, replacing the previous one for the same unit key. */
  recordUnit(sourceId: string, rec: UnitRecord): Promise<void>;
  /** The latest record of every unit of a source. */
  unitsOf(sourceId: string): Promise<UnitRecord[]>;
}

/** The promotion gate's verdict on one draft. */
export interface PromotionVerdict {
  /** True when the draft may be written to the store. */
  ok: boolean;
  /** Why not: reason strings such as `bad-id:<id>`, `no-title`, `no-body`, `no-type`, `no-tier`, `bad-control-char:tier`,
   *  `bad-tier-format`, `no-provenance:<field>`, `human-method-not-ingestable`, `bad-method:<m>`, `grade-mismatch:<method>-><grade>`, `no-evidence`,
   *  `tier-not-allowed:<tier>`, `verified-protected`, `verified-foreign:<origin>`, `id-collision:<origin>`, `bad-link`,
   *  `dangling-link:<id>`, `bad-draft[:<field>]`. The part before the first `:` is stable. Empty when `ok`. */
  reasons: string[];
}

/** What `runIngest` yields while it works. */
export type IngestEvent =
  | { type: 'run-start'; run: IngestRun }
  | { type: 'unit'; unitKey: string; status: UnitStatus; drafts: number; error?: string }
  | { type: 'node'; id: string; grade: Grade; tier: string; nodeType: string; title: string; unitKey: string; created: boolean }
  | { type: 'reject'; id: string; unitKey: string; reasons: string[] }
  | { type: 'protected'; id: string; unitKey: string }
  | { type: 'stale'; id: string; unitKey: string }
  | { type: 'run-end'; run: IngestRun };
