/**
 * vb-form extractor (deterministic, no LLM) — one legacy VB.NET WinForms form file →
 *  · form node: title (Me.Text from the Designer), handler list, every message (MsgBox/MessageBox.Show), referenced tables and called procedures
 *  · handler section nodes (button Click, process_-prefixed and Function-style): messages, tables, procedures + code excerpt — "what did this legacy button do"
 *  Links: reads-table/writes-table → schema table docs, calls → PL/SQL routines (only when they exist in a peer source).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { ownerNs, redact } from './peers.js';

const SUB_RE = /^\s*(?:Private|Public|Protected|Friend)?\s*(?:Shared\s+)?(Sub|Function)\s+([A-Za-z0-9_]+)\s*\(([^)]*)\)(?:\s+As\s+[A-Za-z0-9_.]+)?(?:\s+Handles\s+([^\n]+))?\s*$/;
const MSG_RE = /(?:MsgBox|MessageBox\.Show)\s*\(\s*("(?:[^"\\]|\\.)*"(?:\s*[&+]\s*(?:"(?:[^"\\]|\\.)*"|[A-Za-z0-9_.()]+))*)/g;
const TBL_RE = /\b(FROM|JOIN|UPDATE|INSERT\s+INTO|DELETE\s+FROM|MERGE\s+INTO)\s+((?:TB|TM|VW|V)_[A-Z0-9_]+)\b/gi;
const SP_RE = /\b((?:SP|SF|FN|PKG)_[A-Z0-9_]+)\b/g;
const MAX_SEC = 4000, MAX_SECTIONS = 80;

function msgText(expr: string): string {
  return expr.replace(/"((?:[^"\\]|\\.)*)"/g, '$1').replace(/\s*[&+]\s*/g, ' ').replace(/vbCrLf|vbLf|Chr\(\d+\)/g, ' ').replace(/\s+/g, ' ').trim();
}

export const vbFormExtractor: Extractor = {
  id: 'vb-form', method: 'deterministic',
  accepts: (u) => u.kind === 'file' && /\.vb$/i.test(u.key) && !/\.Designer\.vb$/i.test(u.key) && !/\.resx$/i.test(u.key),
  async extract(u: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    const fs = c as FsConnector;
    const src = redact(u.content.replace(/\r\n/g, '\n'));
    const lines = src.split('\n');
    const base = (u.key.split('/').pop() || u.key).replace(/\.vb$/i, '');
    // title: Me.Text from the Designer file in the same folder
    let title = base;
    // read only when the Designer file is itself in the source's view (no link, not excluded) — the same view as capture
    const designerKey = u.key.replace(/\.vb$/i, '.Designer.vb'); const designer = join(fs.root, designerKey);
    if (fs.contains(designerKey)) { const m = readFileSync(designer, 'utf8').match(/Me\.Text\s*=\s*"([^"]+)"/); if (m) title = m[1]; }

    // handler/function blocks
    type Blk = { kind: string; name: string; handles: string | null; start: number; end: number };
    const blocks: Blk[] = [];
    let cur: Blk | null = null;
    lines.forEach((l, i) => {
      if (!cur) { const m = SUB_RE.exec(l); if (m) cur = { kind: m[1], name: m[2], handles: m[4]?.trim() || null, start: i, end: i }; return; }
      if (new RegExp(`^\\s*End\\s+${cur.kind}\\b`, 'i').test(l)) { cur.end = i; blocks.push(cur); cur = null; }
    });
    const pick = (b: Blk) => /\.Click\b/i.test(b.handles || '') || /^process_|^Save|^Delete|^Send|^Confirm|^search_Click|^print/i.test(b.name) || b.kind === 'Function';
    const chosen = blocks.filter(pick).slice(0, MAX_SECTIONS);

    const allMsgs = [...new Set([...src.matchAll(MSG_RE)].map((m) => msgText(m[1])).filter(Boolean))];
    const reads = new Set<string>(), writes = new Set<string>();
    for (const m of src.matchAll(TBL_RE)) { const t = m[2].toUpperCase(); if (/^(FROM|JOIN)$/i.test(m[1].trim())) reads.add(t); else writes.add(t); }
    for (const t of writes) reads.delete(t);
    const sps = [...new Set([...src.matchAll(SP_RE)].map((m) => m[1].toUpperCase()))].sort();

    const links: NodeDraft['links'] = [];
    const tableLink = (t: string, rel: string) => { const ns = ownerNs(fs, `tables/${t}.md`, true); if (ns) links.push({ to: nodeId(ns, 'doc', `tables/${t}.md`), rel }); };
    for (const t of reads) tableLink(t, 'reads-table');
    for (const t of writes) tableLink(t, 'writes-table');
    for (const sp of sps) for (const [dir, ty] of [['PROCEDURE', 'proc'], ['FUNCTION', 'func'], ['PACKAGE', 'pkg']] as const) { const ns = ownerNs(fs, `${dir}/${sp}.sql`, true); if (ns) { links.push({ to: nodeId(ns, ty, sp), rel: 'calls' }); break; } }

    const id = nodeId(fs.ns, 'form', base);
    const secIds = chosen.map((b) => nodeId(fs.ns, 'section', `${base}#${b.name}`));
    const body = [
      `${title}\n`, `- file: \`${u.key}\``, `- lines: ${lines.length}`, `- handlers: ${blocks.length} (section ${chosen.length})`,
      reads.size ? `- reads: ${[...reads].sort().join(', ')}` : '', writes.size ? `- writes: ${[...writes].sort().join(', ')}` : '',
      sps.length ? `- calls: ${sps.join(', ')}` : '',
      chosen.length ? `\n## Handlers\n${chosen.map((b, i) => `- ${b.name}${b.handles ? ` (Handles ${b.handles})` : ''} → [[${secIds[i]}]]`).join('\n')}` : '',
      allMsgs.length ? `\n## Messages\n${allMsgs.map((m) => `- ${m}`).join('\n')}` : '',
    ].filter(Boolean).join('\n');
    const drafts: NodeDraft[] = [{ id, type: 'form', title: `${title} (${base})`, body, grade: 'DICTIONARY', tier: c.tier, links,
      meta: { path: u.key, form: base, lines: lines.length, handlers: blocks.length, messages: allMsgs.length, reads: [...reads], writes: [...writes], calls: sps } }];

    chosen.forEach((b, i) => {
      const text = lines.slice(b.start, b.end + 1).join('\n');
      const msgs = [...new Set([...text.matchAll(MSG_RE)].map((m) => msgText(m[1])).filter(Boolean))];
      const tabs = [...new Set([...text.matchAll(TBL_RE)].map((m) => m[2].toUpperCase()))].sort();
      const bsps = [...new Set([...text.matchAll(SP_RE)].map((m) => m[1].toUpperCase()))].sort();
      const secBody = [
        `- form: [[${id}]]`, `- ${b.kind.toLowerCase()}: ${b.name}${b.handles ? ` (Handles ${b.handles})` : ''}`, `- lines: ${b.start + 1}–${b.end + 1}`,
        tabs.length ? `- tables: ${tabs.join(', ')}` : '', bsps.length ? `- calls: ${bsps.join(', ')}` : '',
        msgs.length ? `\n## Messages\n${msgs.map((m) => `- ${m}`).join('\n')}` : '',
        `\n\`\`\`vb\n${text.length > MAX_SEC ? text.slice(0, MAX_SEC) + '\n\' … truncated' : text}\n\`\`\``,
      ].filter(Boolean).join('\n');
      drafts.push({ id: secIds[i], type: 'section', title: `${title} › ${b.name}`, body: secBody, grade: 'DICTIONARY', tier: c.tier,
        links: [{ to: id, rel: 'part-of' }], meta: { path: u.key, handler: b.name, handles: b.handles, messages: msgs.length } });
    });
    return drafts;
  },
};
