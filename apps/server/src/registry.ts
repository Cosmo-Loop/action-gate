/** Source/extractor registry — the extension seam. New connectors and extractors are registered here only. */
import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import type { Extractor, NodeDraft, SourceConnector } from '@cosmo-loop/action-gate/ingest';
import { config } from './config.js';
import { FsConnector, type FsSourceDef } from './connectors/fs.js';
import { tsModuleExtractor } from './extractors/ts-module.js';
import { markdownExtractor } from './extractors/markdown.js';
import { tsContractExtractor } from './extractors/ts-contract.js';
import { configFileExtractor } from './extractors/config-file.js';
import { plsqlExtractor } from './extractors/plsql.js';
import { vbFormExtractor } from './extractors/vb-form.js';
import { screenMapExtractor } from './extractors/screen-map.js';
import { plsqlRulesExtractor } from './extractors/plsql-rules.js';
import { redactProse } from './extractors/peers.js';

export type SourceDef = FsSourceDef;

let warnedMissing = false;
/** The sources file as parsed JSON. A missing file means "no sources registered yet": the server runs with an empty list and says
 *  so once, instead of failing every route. A file that exists but does not parse still throws — a broken registration is not
 *  silently read as an empty one. */
function readSourcesFile(): { sources?: unknown[]; partitions?: unknown; consumers?: unknown } {
  let text: string;
  try { text = readFileSync(config.sourcesFile, 'utf8'); }
  catch (e) {
    if ((e as NodeJS.ErrnoException)?.code !== 'ENOENT') throw e;
    if (!warnedMissing) { warnedMissing = true; console.warn(`[sources] ${basename(config.sourcesFile)} not found — running with no sources (copy actiongate.sources.example.json, or set ACTIONGATE_SOURCES)`); }
    return {};
  }
  return JSON.parse(text);
}

export function loadSourceDefs(): SourceDef[] {
  return (readSourcesFile().sources || []) as SourceDef[];
}

/** Partition metadata — product / project. The `partitions` key of the sources file. Partitions without metadata count as project. */
export interface PartitionMeta { id: string; kind: 'product' | 'project'; label: string; order: number; note?: string }
export function loadPartitionMeta(): Record<string, PartitionMeta> {
  const raw = readSourcesFile();
  const out: Record<string, PartitionMeta> = {};
  for (const [id, m] of Object.entries((raw.partitions || {}) as Record<string, Partial<PartitionMeta>>)) {
    out[id] = { id, kind: m.kind === 'product' ? 'product' : 'project', label: m.label || id, order: Number(m.order ?? 99), note: m.note };
  }
  return out;
}

/** Consumer definitions — which bundle of partitions each consumer (copilot etc.) sees. Materialized as `.kb-consumer/<id>` directories (scripts/kb-consumer.mjs). */
export interface ConsumerDef { id: string; partitions: string[]; note?: string }
export function loadConsumers(): ConsumerDef[] {
  const raw = readSourcesFile();
  return Object.entries((raw.consumers || {}) as Record<string, { partitions?: string[]; note?: string }>)
    .map(([id, c]) => ({ id, partitions: c.partitions || [], note: c.note }));
}

export function buildConnector(def: SourceDef): SourceConnector & { root?: string } {
  const base = dirname(config.sourcesFile);
  switch (def.kind) {
    case 'fs': {
      const c = new FsConnector(def, resolve(base, def.root));
      // linkPeers: files of peer sources sharing the same root are link-resolution candidates too (peers are built without their own peers — no recursion)
      if (def.linkPeers?.length) {
        const all = loadSourceDefs();
        const peers = def.linkPeers
          .map((id) => all.find((d) => d.id === id))
          .filter((d): d is SourceDef => !!d && d.kind === 'fs')
          .map((d) => new FsConnector(d, resolve(base, d.root)));
        c.setPeers(peers);
      }
      return c;
    }
    default: throw new Error(`unknown connector kind: ${(def as any).kind}`);
  }
}

const redactValue = (v: unknown): unknown =>
  typeof v === 'string' ? redactProse(v)
    : Array.isArray(v) ? v.map(redactValue)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, redactValue(x)]))
        : v;
/** Every registered extractor's drafts pass through redactProse() on their way to the store: title, body and the string values
 *  of meta. Node bodies reach the Studio, the MCP server, the agent and the model provider, so redaction is not left to each
 *  extractor remembering it. The code extractors already apply the stricter code rule (redact()) themselves; redactProse()
 *  leaves an already redacted value alone, so the second pass changes nothing there. */
export function redacting(e: Extractor): Extractor {
  return {
    id: e.id, method: e.method,
    accepts: (u, c) => e.accepts(u, c),
    async extract(u, c): Promise<NodeDraft[]> {
      return (await e.extract(u, c)).map((d) => ({ ...d, title: redactValue(d.title) as string, body: redactValue(d.body) as string, ...(d.meta ? { meta: redactValue(d.meta) as Record<string, unknown> } : {}) }));
    },
  };
}

export const extractors: Extractor[] = [tsModuleExtractor, tsContractExtractor, markdownExtractor, configFileExtractor, plsqlExtractor, vbFormExtractor, screenMapExtractor, plsqlRulesExtractor].map(redacting);
/** If a source specifies `extractors`, only those ids run (avoids two extractors accepting the same file — e.g. .sql is accepted by both config-file and plsql) */
export function extractorsFor(def: SourceDef): Extractor[] {
  if (!def.extractors?.length) return extractors.filter((e) => !['plsql', 'vb-form', 'screen-map', 'plsql-rules-llm'].includes(e.id));
  const want = new Set(def.extractors);
  return extractors.filter((e) => want.has(e.id));
}
