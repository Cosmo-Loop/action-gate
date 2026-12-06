/**
 * screen-map extractor (deterministic, no LLM) — one header block of a new screen (tsx) → one screen node.
 *  Header convention (the host's screen template, Korean field labels): `* 화면 명칭 : …` (screen name), `* 화면 설명 : …` (description), `* VB 원본 : frm310.vb + …` (legacy VB form), `* SP : SP_… / …`, history table.
 *  Links: implements → the screen's module node in the same partition (ts-module, peer source), replaces → legacy form (vb-form, peer), calls → PL/SQL (peer).
 *  → screen ↔ legacy form ↔ procedure ↔ table become one connected graph. Links only to files that exist (no dangling).
 */
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { bannerComment, findByBasename, ownerNs } from './peers.js';

const FIELD = (src: string, label: string) => { const m = new RegExp(`^\\s*\\*\\s*${label}\\s*:\\s*(.+)$`, 'm').exec(src); return m ? m[1].trim() : ''; };
const PROC_LIT = /p_proc\s*:\s*['"]([A-Za-z0-9_]+)['"]/g;
const SP_TOKEN = /\b((?:SP|SF)_[A-Z0-9_]+)\b/g;
const FRM_TOKEN = /\b(frm\d{3}[A-Za-z0-9_]*)/g;

export const screenMapExtractor: Extractor = {
  id: 'screen-map', method: 'deterministic',
  accepts: (u) => u.kind === 'file' && /\.tsx$/.test(u.key) && /^\s*\/\*{2,}/.test(u.content) && /화면 설명|화면 명칭/.test(u.content.slice(0, 3000)),
  async extract(u: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    const fs = c as FsConnector;
    const head = bannerComment(u.content, 2);
    const name = FIELD(head, '화면 명칭'), desc = FIELD(head, '화면 설명'), vb = FIELD(head, 'VB 원본'), spLine = FIELD(head, 'SP');
    const file = (u.key.split('/').pop() || u.key).replace(/\.tsx$/, '');
    const procs = [...new Set([...[...u.content.matchAll(PROC_LIT)].map((m) => m[1].toUpperCase()), ...[...spLine.matchAll(SP_TOKEN)].map((m) => m[1].toUpperCase())])].sort();
    const forms = [...new Set([...vb.matchAll(FRM_TOKEN)].map((m) => m[1]))];
    const hist = head.split('\n').map((l) => l.replace(/^\s*\*?\s?/, '')).filter((l) => /^\d+\.\s+\d{8}\s+\S+/.test(l)).map((l) => '- ' + l.replace(/^\d+\.\s+/, ''));

    const links: NodeDraft['links'] = [];
    // the exemplar source (ts-module, root one level up) holds the same file as `pages/<key>` → link to that module node
    const modKey = `pages/${u.key}`;
    const modNs = fs.peerConnectors().find((p) => p.accepts(modKey) && p.keys().includes(modKey))?.ns ?? null;
    if (modNs) links.push({ to: nodeId(modNs, 'module', modKey), rel: 'implements' });
    const replaced: string[] = [];
    for (const f of forms) { const hit = findByBasename(fs, `${f}.vb`); if (hit) { links.push({ to: nodeId(hit.ns, 'form', f), rel: 'replaces' }); replaced.push(f); } }
    const called: string[] = [];
    for (const p of procs) for (const [dir, ty] of [['PROCEDURE', 'proc'], ['FUNCTION', 'func']] as const) { const ns = ownerNs(fs, `${dir}/${p}.sql`, true); if (ns) { links.push({ to: nodeId(ns, ty, p), rel: 'calls' }); called.push(p); break; } }

    const title = desc || name || file;
    const body = [
      name ? `- screen name: ${name}` : '', desc ? `- description: ${desc}` : '', `- file: \`${u.key}\``,
      vb ? `- legacy VB form: ${vb}` : '', spLine ? `- SP (header): ${spLine}` : '',
      procs.length ? `- SP (called): ${procs.join(', ')}` : '',
      replaced.length ? `- legacy forms (linked): ${replaced.join(', ')}` : '',
      hist.length ? `\n## History\n${hist.slice(0, 30).join('\n')}` : '',
    ].filter(Boolean).join('\n');
    return [{ id: nodeId(fs.ns, 'screen', file), type: 'screen', title: `${title} (${file})`, body, grade: 'DICTIONARY', tier: c.tier, links,
      meta: { path: u.key, file, name, desc, vb, procs, forms: replaced, history: hist.length } }];
  },
};
