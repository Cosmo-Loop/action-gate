/**
 * ts-module extractor (deterministic, no LLM) — one TS/TSX file → one module node.
 *  · list of exports (function/const/class/interface/type/enum/default)
 *  · relative import → 'imports' link if the file is within the same source (otherwise skipped: no dangling)
 *  · the first block comment becomes the description — cut to 12 lines first, then passed through redact(): a file header
 *    is where deploy notes and sample credentials tend to sit, so it gets the stricter code rule
 */
import { existsSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { redact } from './peers.js';

const EXPORT_RE = /^export\s+(?:default\s+)?(?:async\s+)?(function\*?|const|let|var|class|interface|type|enum|abstract class)\s*([A-Za-z_$][\w$]*)/gm;
const EXPORT_LIST_RE = /^export\s*\{([^}]+)\}/gm;
const IMPORT_RE = /^import\s+(?:[^'"]+\s+from\s+)?['"](\.{1,2}\/[^'"]+)['"]/gm;
const DOC_RE = /\/\*\*?([\s\S]*?)\*\//;

export const tsModuleExtractor: Extractor = {
  id: 'ts-module', method: 'deterministic',
  accepts: (u) => u.kind === 'file' && /\.(ts|tsx)$/.test(u.key) && !/\.d\.ts$/.test(u.key),
  async extract(u: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    const fs = c as FsConnector;
    const exports: string[] = [];
    for (const m of u.content.matchAll(EXPORT_RE)) exports.push(`${m[2]} (${m[1]})`);
    for (const m of u.content.matchAll(EXPORT_LIST_RE)) for (const n of m[1].split(',')) { const s = n.trim().split(/\s+as\s+/).pop()?.trim(); if (s) exports.push(s); }
    const links: NodeDraft['links'] = [];
    for (const m of u.content.matchAll(IMPORT_RE)) {
      const target = resolveLocal(u.key, m[1], fs);
      if (target) links.push({ to: nodeId(target.ns, 'module', target.key), rel: 'imports' });
    }
    const doc = redact((u.content.match(DOC_RE)?.[1] || '').split('\n').map((l) => l.replace(/^\s*\*\s?/, '').trim()).filter(Boolean).slice(0, 12).join('\n'));
    const lines = u.content.split('\n').length;
    const body = [
      doc ? `${doc}\n` : '',
      `- path: \`${u.key}\``, `- lines: ${lines}`, `- exports: ${exports.length}`,
      exports.length ? `\n## Exports\n${exports.map((e) => `- ${e}`).join('\n')}` : '',
    ].filter(Boolean).join('\n');
    return [{ id: nodeId(fs.ns, 'module', u.key), type: 'module', title: u.key, body, grade: 'DICTIONARY', tier: c.tier, links: dedupe(links),
      meta: { exports: exports.length, lines } }];
  },
};

/**
 * Resolve a relative import → (ns, key).
 *  · Inside the root: own ns.  · Outside the root (escaping via `../`): reinterpreted relative to a linkPeers peer root → peer ns
 *    (e.g. a module importing ../../controllers from a sibling source → cross-partition 'imports' link).
 *    If no peer has it either, the link is skipped — never misread as the own ns, which would dangle.
 */
function resolveLocal(fromKey: string, spec: string, fs: FsConnector): { ns: string; key: string } | null {
  const base = normalize(join(dirname(fromKey), spec)).replace(/\\/g, '/');
  for (const cand of [base, `${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`]) {
    if (!/\.(ts|tsx)$/.test(cand)) continue;
    const abs = join(fs.root, cand);
    if (!existsSync(abs)) continue;
    if (cand.startsWith('..')) return fs.resolveInPeers(abs);
    if (fs.accepts(cand)) return { ns: fs.ns, key: cand };
  }
  return null;
}
function dedupe(links: NonNullable<NodeDraft['links']>) { const seen = new Set<string>(); return links.filter((l) => !seen.has(l.to) && seen.add(l.to)); }
