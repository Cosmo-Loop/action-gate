/**
 * plsql extractor (deterministic, no LLM) — one Oracle PL/SQL object file (DDL mirror `CREATE OR REPLACE PROCEDURE|FUNCTION|PACKAGE`) →
 *  · object node (proc/func/pkg/pkgbody): header description, history, parameters, P_CASE branch list, error codes/messages, option keys, referenced tables, called routines
 *  · one section node per P_CASE branch (excerpt of that branch + its errors) — "under which conditions is SEND blocked" is answered by a single node
 *  Links: reads-table/writes-table → table docs of a peer source (schema export), calls → routines in the same source. Only to files that exist (no dangling).
 *  Secrets (identified by / password=) are redacted. Data rows are never handled (source code only).
 */
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { bannerComment, ownerNs, redact } from './peers.js';

const HEAD_RE = /CREATE\s+OR\s+REPLACE\s+(?:EDITIONABLE\s+|NONEDITIONABLE\s+)?(PROCEDURE|FUNCTION|PACKAGE\s+BODY|PACKAGE)\s+(?:"?[A-Z0-9_]+"?\.)?"?([A-Za-z0-9_$#]+)"?/i;
const CASE_RE = /^\s*(?:IF|ELSIF)\s+(?:UPPER\()?P_CASE\)?\s*(?:=|IN)\s*\(?\s*'([A-Z0-9_]+)'(?:\s*,\s*'([A-Z0-9_]+)')*\s*\)?\s*THEN/i;
// error codes: V_ERRTYPE := 'ERRxx'; — the description (V_ERRDESC) may be on the same line or the next one
const ERR_RE = /V_ERRTYPE\s*:=\s*'([^']+)'\s*;/g;
const ERRDESC_RE = /V_ERRDESC\s*:=\s*'([^']*)'/;
const OPT_RE = /(?:FN_)?JSON_VALUE\s*\(\s*(?:P_QUERY_OPTION|P_OPTION|[A-Z_]+)\s*,\s*'\$?\.?([A-Za-z0-9_]+)'/g;
const TBL_RE = /\b(FROM|JOIN|UPDATE|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\s+(?:[A-Z0-9_]+\.)?((?:TB|TM|VW|V|TMP)_[A-Z0-9_]+)\b/gi;
// comma joins in FROM (FROM A x, B y, C) — the tables after the first one
const FROM_LIST_RE = /\bFROM\s+((?:[A-Z0-9_]+\.)?(?:TB|TM|VW|V|TMP)_[A-Z0-9_]+(?:\s+[A-Z0-9_]+)?(?:\s*,\s*(?:[A-Z0-9_]+\.)?(?:TB|TM|VW|V|TMP)_[A-Z0-9_]+(?:\s+[A-Z0-9_]+)?)+)/gi;
/** Blank out block comments (/* … *\/) and line comments (-- …) — line count and positions are preserved (so commented-out validation code is not counted) */
export function stripComments(src: string): string {
  let out = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  out = out.replace(/--[^\n]*/g, (m) => ' '.repeat(m.length));
  return out;
}
const CALL_RE = /\b((?:SP|SF|FN|PKG|PG)_[A-Z0-9_]+(?:\.[A-Z0-9_]+)?)\s*\(/gi;
const MAX_BODY = 14000, MAX_SEC = 6000;

export const PLSQL_ACCEPT = (u: SourceUnit) => u.kind === 'file' && /\.sql$/i.test(u.key) && /CREATE\s+OR\s+REPLACE\s+(?:EDITIONABLE\s+|NONEDITIONABLE\s+)?(PROCEDURE|FUNCTION|PACKAGE)/i.test(u.content.slice(0, 400));

export interface PlsqlAnalysis {
  name: string; type: 'proc' | 'func' | 'pkg' | 'pkgbody'; kindRaw: string; lines: string[]; desc: string[]; hist: string[]; params: string[];
  segments: { name: string; line: number; end: number }[]; errs: { code: string; msg: string; line: number }[]; opts: string[]; reads: Set<string>; writes: Set<string>; calls: string[];
}
/** PL/SQL source analysis (deterministic) — shared by the deterministic extractor and the LLM rules extractor */
export function analyzePlsql(content: string): PlsqlAnalysis | null {
  const src = redact(content.replace(/\r\n/g, '\n'));
  const head = HEAD_RE.exec(src);
  if (!head) return null;
  const kindRaw = head[1].toUpperCase().replace(/\s+/g, ' ');
  const type = kindRaw === 'PROCEDURE' ? 'proc' : kindRaw === 'FUNCTION' ? 'func' : kindRaw === 'PACKAGE BODY' ? 'pkgbody' : 'pkg';
  const name = head[2].toUpperCase();
  const lines = src.split('\n');

    // ── header comment: description, history
    const hdr = bannerComment(src, 3).split('\n').map((l) => l.replace(/^\s*\*\s?/, '').replace(/\s+$/, ''));
    const desc: string[] = []; const hist: string[] = [];
    let mode: 'desc' | 'hist' | '' = '';
    for (const l of hdr) {
      if (/^DESCRIPTION\s*:/i.test(l)) { mode = 'desc'; desc.push(l.replace(/^DESCRIPTION\s*:\s*/i, '')); continue; }
      if (/^=+$/.test(l) || /^DATE\s+DEVELOPER/i.test(l) || /^-{4,}\s+-{4,}/.test(l)) { mode = 'hist'; continue; }
      if (/^(PROCEDURE|FUNCTION|PACKAGE)\s*:/i.test(l)) continue;
      if (mode === 'desc' && l.trim()) desc.push(l.trim());
      if (mode === 'hist' && l.trim()) { const m = /^\s*(\d{8})\s+(\S+)\s+(.*)$/.exec(l); if (m) hist.push(`- ${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)} ${m[2]}: ${m[3]}`); else if (hist.length) hist[hist.length - 1] += ' ' + l.trim(); }
    }

    // ── parameters
    const pm = src.slice(head.index + head[0].length).match(/^\s*\(([\s\S]*?)\)\s*(?:RETURN\s+[A-Z0-9_.]+\s*)?(?:AS|IS)\b/i);
    const params = (pm?.[1] || '').split(/\n|,/).map((s) => s.trim().replace(/^,\s*/, '')).filter((s) => /^[A-Z_][A-Z0-9_]*\s+(IN|OUT|IN\s+OUT)\b/i.test(s)).map((s) => s.replace(/\s+/g, ' '));

    // ── branches (P_CASE)
    const cases: { name: string; line: number }[] = [];
    lines.forEach((l, i) => { const m = CASE_RE.exec(l); if (m) { const all = [...l.matchAll(/'([A-Z0-9_]+)'/g)].map((x) => x[1]); cases.push({ name: all.join('|'), line: i }); } });
    const endLine = (() => { const i = lines.findIndex((l, i) => i > 0 && /^\s*EXCEPTION\s*$/i.test(l)); return i > 0 ? i : lines.length; })();
    const segments = cases.map((cs, i) => ({ ...cs, end: i + 1 < cases.length ? cases[i + 1].line : endLine }));

    // ── errors, options, tables, calls
    const code = stripComments(src); // commented-out validation blocks are not counted
    const codeLines = code.split('\n');
    const errs: { code: string; msg: string; line: number }[] = [];
    codeLines.forEach((l, i) => {
      for (const m of l.matchAll(ERR_RE)) {
        const same = l.slice(m.index! + m[0].length).match(ERRDESC_RE);
        const next = !same && i + 1 < codeLines.length ? codeLines[i + 1].match(ERRDESC_RE) : null;
        errs.push({ code: m[1], msg: (same || next)?.[1] ?? '', line: i });
      }
    });
    const opts = [...new Set([...code.matchAll(OPT_RE)].map((m) => m[1].toUpperCase()))].sort();
    const reads = new Set<string>(), writes = new Set<string>();
    for (const m of code.matchAll(TBL_RE)) { const t = m[2].toUpperCase(); if (/^(FROM|JOIN)$/i.test(m[1].trim())) reads.add(t); else writes.add(t); }
    for (const m of code.matchAll(FROM_LIST_RE)) for (const part of m[1].split(',')) { const t = part.trim().split(/\s+/)[0].replace(/^[A-Z0-9_]+\./i, '').toUpperCase(); if (/^(TB|TM|VW|V|TMP)_/.test(t)) reads.add(t); }
    for (const t of writes) reads.delete(t);
    const calls = [...new Set([...src.matchAll(CALL_RE)].map((m) => m[1].toUpperCase()))].filter((n) => n !== name).sort(); // every routine called, other than the object itself (a recursive call)
  return { name, type, kindRaw, lines, desc, hist, params, segments, errs, opts, reads, writes, calls };
}

export const plsqlExtractor: Extractor = {
  id: 'plsql', method: 'deterministic',
  accepts: PLSQL_ACCEPT,
  async extract(u: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    const fs = c as FsConnector;
    const a = analyzePlsql(u.content);
    if (!a) return [];
    const { name, type, kindRaw, lines, desc, hist, params, segments, errs, opts, reads, writes, calls } = a;

    // ── links (only to files that exist)
    const links: NodeDraft['links'] = [];
    const tableLink = (t: string, rel: string) => { const ns = ownerNs(fs, `tables/${t}.md`, true); if (ns) links.push({ to: nodeId(ns, 'doc', `tables/${t}.md`), rel }); };
    for (const t of reads) tableLink(t, 'reads-table');
    for (const t of writes) tableLink(t, 'writes-table');
    for (const r of calls) {
      const base = r.split('.')[0];
      for (const [dir, ty] of [['PROCEDURE', 'proc'], ['FUNCTION', 'func'], ['PACKAGE', 'pkg']] as const) {
        const ns = ownerNs(fs, `${dir}/${base}.sql`, true);
        if (ns) { links.push({ to: nodeId(ns, ty, base), rel: 'calls' }); break; }
      }
    }

    const id = nodeId(fs.ns, type, name);
    const title = `${name}${desc[0] ? ' — ' + desc[0] : ''}`;
    const secIds = segments.map((s) => nodeId(fs.ns, 'section', `${name}#case-${s.name.replace(/\|/g, '-')}`));
    const body = [
      desc.length ? desc.join('\n') + '\n' : '',
      `- object: ${kindRaw} ${name}`, `- path: \`${u.key}\``, `- lines: ${lines.length}`,
      params.length ? `- params: ${params.length}` : '', opts.length ? `- option keys: ${opts.join(', ')}` : '',
      reads.size ? `- reads: ${[...reads].sort().join(', ')}` : '', writes.size ? `- writes: ${[...writes].sort().join(', ')}` : '',
      calls.length ? `- calls: ${calls.join(', ')}` : '',
      segments.length ? `\n## Cases\n${segments.map((s, i) => `- ${s.name} (line ${s.line + 1}) → [[${secIds[i]}]]`).join('\n')}` : '',
      errs.length ? `\n## Errors\n| code | message | line |\n|---|---|---|\n${errs.map((e) => `| ${e.code} | ${e.msg.replace(/\|/g, '\\|')} | ${e.line + 1} |`).join('\n')}` : '',
      hist.length ? `\n## History\n${hist.join('\n')}` : '',
      params.length ? `\n## Params\n${params.map((p) => `- ${p}`).join('\n')}` : '',
    ].filter(Boolean).join('\n');
    const drafts: NodeDraft[] = [{ id, type, title, body: body.length > MAX_BODY ? body.slice(0, MAX_BODY) + '\n…' : body, grade: 'DICTIONARY', tier: c.tier, links,
      meta: { path: u.key, object: kindRaw, name, lines: lines.length, cases: segments.map((s) => s.name), errors: errs.length, optionKeys: opts, reads: [...reads], writes: [...writes], calls } }];

    segments.forEach((s, i) => {
      const text = lines.slice(s.line, s.end).join('\n');
      const secErrs = errs.filter((e) => e.line >= s.line && e.line < s.end);
      const secTables = new Set<string>(); for (const m of text.matchAll(TBL_RE)) secTables.add(m[2].toUpperCase());
      const secBody = [
        `- object: [[${id}]]`, `- case: ${s.name}`, `- lines: ${s.line + 1}–${s.end}`,
        secTables.size ? `- tables: ${[...secTables].sort().join(', ')}` : '',
        secErrs.length ? `\n## Errors\n${secErrs.map((e) => `- ${e.code}: ${e.msg}`).join('\n')}` : '',
        `\n\`\`\`sql\n${text.length > MAX_SEC ? text.slice(0, MAX_SEC) + '\n-- … truncated' : text}\n\`\`\``,
      ].filter(Boolean).join('\n');
      drafts.push({ id: secIds[i], type: 'section', title: `${name} › ${s.name}`, body: secBody, grade: 'DICTIONARY', tier: c.tier,
        links: [{ to: id, rel: 'part-of' }], meta: { path: u.key, case: s.name, errors: secErrs.map((e) => e.code) } });
    });
    return drafts;
  },
};
