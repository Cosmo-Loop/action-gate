/**
 * config-file extractor (deterministic, no LLM) — one config/deploy file → one config node.
 *  next.config.js · ecosystem.config.js(pm2) · nginx *.conf · docker-compose.yml · Dockerfile · .env.example …
 *  Node bodies reach the KB, its readers (UI, MCP, the agent's Kb.node) and the model provider, and config files are where
 *  secrets live. So by default the node holds the file's SHAPE only: keys and structure, every value replaced by
 *  [redacted] — "what is configured where" without what it is set to. Embedding the text itself (still passed through
 *  redact()) is an explicit per-source opt-in: `"configText": "raw"` in the source definition.
 *  .ts/.tsx/.md are excluded since dedicated extractors handle them.
 */
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { redact } from './peers.js';

const MAX = 16000;
const ACCEPT = /(\.(js|cjs|mjs|yml|yaml|conf|json|toml|ini|sh|ps1|sql|env\.example)|(^|\/)Dockerfile[^/]*)$/i; // ps1: Windows deploy scripts
const LANG: Record<string, string> = { js: 'js', cjs: 'js', mjs: 'js', yml: 'yaml', yaml: 'yaml', conf: 'nginx', json: 'json', toml: 'toml', ini: 'ini', sh: 'bash', ps1: 'powershell', sql: 'sql' };
const HIDDEN = '[redacted]';

/** JSON: same structure, every scalar value replaced */
function jsonShape(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(jsonShape);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, jsonShape(x)]));
  return v === null ? null : HIDDEN;
}

/** A value that only opens or closes structure (kept so the shape stays readable) */
const OPENER = /^(\{|\[|\(|\||>|[|>][+-]?|\{\s*\}|\[\s*\])?,?$/;
const KEY = String.raw`["']?[A-Za-z_$][\w$.-]*["']?`;
const ASSIGN = new RegExp(String.raw`^(\s*(?:export\s+|set\s+|\$env:)?)(${KEY})(\s*(?::=|=|:)\s*)(.*)$`, 'i'); // env/ini/toml/sh/yaml/js
const LIST_ITEM = /^(\s*-\s+)(.*)$/;                                                                          // yaml list entry
const DIRECTIVE = /^(\s*)([A-Za-z_][\w-]*)(\s+)(.+?)(\s*[;{]?)\s*$/;                                         // nginx directive, Dockerfile instruction
const SECTION = /^\s*(\[[^\]]+\]|[}\])]+[,;]?|\{)\s*$/;                                                      // [section] headers, lone brackets

/** A YAML block scalar indicator (`key: |`, `key: >-`, `- |2`): the indented lines after it are one opaque value */
const BLOCK_SCALAR = /^[|>][+-]?\d*$/;
const indentOf = (line: string) => line.length - line.trimStart().length;

/** Line formats: keep the key of each key/value line with its value hidden, keep pure structure, drop everything else.
 *  `directives` (nginx *.conf, Dockerfile) also keeps the first word of `word args…` lines; in other formats such a line
 *  is free text (a continuation, a multi-line string) and its first word may be part of a value, so it is dropped. */
function lineShape(text: string, directives: boolean): string {
  const out: string[] = [];
  let blockIndent = -1; // >= 0 while inside a YAML block scalar opened at that indent
  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = raw.replace(/\s+$/, '');
    if (blockIndent >= 0) {
      if (!line.trim() || indentOf(line) > blockIndent) continue; // the block's body is the value: nothing of it is kept
      blockIndent = -1;
    }
    if (!line.trim() || /^\s*(#|\/\/|--|;|\/\*|\*|<#|REM\b)/i.test(line)) continue; // comments can carry values too
    if (SECTION.test(line)) { out.push(line); continue; }
    let m = line.match(ASSIGN);
    if (m) {
      const v = m[4].trim();
      if (BLOCK_SCALAR.test(v)) blockIndent = indentOf(line);
      out.push(`${m[1]}${m[2]}${m[3]}${OPENER.test(v) ? v : HIDDEN}`.replace(/\s+$/, '')); continue;
    }
    m = line.match(LIST_ITEM);
    if (m) {
      const inner = m[2].match(ASSIGN);
      const v = (inner ? inner[4] : m[2]).trim();
      if (BLOCK_SCALAR.test(v)) blockIndent = indentOf(line);
      out.push(inner ? `${m[1]}${inner[2]}${inner[3]}${OPENER.test(v) ? v : HIDDEN}` : `${m[1]}${BLOCK_SCALAR.test(v) ? v : HIDDEN}`); continue;
    }
    if (!directives) continue;
    m = line.match(DIRECTIVE);
    if (m) { out.push(`${m[1]}${m[2]} ${HIDDEN}${m[5].trim() ? m[5].trim() : ''}`); continue; }
  }
  return out.join('\n');
}

/** The default body text of a config file: its shape with no values */
export function configShape(key: string, content: string): string {
  if (/\.json$/i.test(key)) { try { return JSON.stringify(jsonShape(JSON.parse(content)), null, 2); } catch { /* not strict JSON (comments, trailing commas) → line view */ } }
  return lineShape(content, /\.conf$/i.test(key) || /(^|\/)Dockerfile[^/]*$/i.test(key));
}

export const configFileExtractor: Extractor = {
  id: 'config-file', method: 'deterministic',
  accepts: (u) => u.kind === 'file' && ACCEPT.test(u.key) && !/package-lock\.json$/.test(u.key),
  async extract(u: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    const fs = c as FsConnector;
    const ext = (u.key.split('.').pop() || '').toLowerCase();
    const lang = /Dockerfile/i.test(u.key) ? 'dockerfile' : LANG[ext] || '';
    const raw = fs.configText === 'raw';
    // shape mode is redacted again as a second line of defence (a key that is itself a credential, a URL in a section name)
    const safe = redact(raw ? u.content : configShape(u.key, u.content));
    const text = safe.length > MAX ? safe.slice(0, MAX) + '\n… [truncated]' : safe;
    const lines = u.content.split('\n').length;
    const body = [`- path: \`${u.key}\``, `- lines: ${lines}`, `- content: ${raw ? 'text (secrets redacted)' : 'keys and structure only — values are not stored'}`, '', '```' + lang, text, '```'].join('\n');
    return [{ id: nodeId(fs.ns, 'config', u.key), type: 'config', title: u.key, body, grade: 'DICTIONARY', tier: c.tier, links: [], meta: { path: u.key, lines, content: raw ? 'raw' : 'shape' } }];
  },
};
