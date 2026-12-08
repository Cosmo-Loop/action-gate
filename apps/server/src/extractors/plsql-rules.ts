/**
 * plsql-rules-llm extractor (method=llm → DRAFT, evidence required) — one procedure → one "business rules" draft node.
 *  Deterministic analysis (analyzePlsql) extracts header, branches, errors and tables and hands them to the model, which summarizes them as human-readable rule sentences (JSON).
 *  · Model output is untrusted: code identifiers (cases, error codes, tables) are checked against the deterministic analysis and unknown ones are dropped (hallucination guard).
 *  · Nodes enter as DRAFT only (gate rule 3); a person reads them in Studio and promotes to VERIFIED. Costly, so the source is ondemand.
 *  · Links: → procedure node and branch sections (peer procedure source), reads/writes tables (schema source). Only when they exist.
 */
import type { Extractor, NodeDraft, SourceConnector, SourceUnit } from '@cosmo-loop/action-gate/ingest';
import { nodeId } from '@cosmo-loop/action-gate/ingest';
import type { FsConnector } from '../connectors/fs.js';
import { analyzePlsql, PLSQL_ACCEPT } from './plsql.js';
import { ownerNs, peerNs } from './peers.js';
import { generateJsonRetry, llmEnabled, llmModelName } from '../llm.js';

interface RuleJson {
  purpose?: string;
  inputs?: { key: string; meaning: string }[];
  rules?: { case: string; when: string; then: string; errors?: string[] }[];
  tables?: { name: string; effect: string }[];
  cautions?: string[];
}
const MAX_SRC = 36000;

export const plsqlRulesExtractor: Extractor = {
  id: 'plsql-rules-llm', method: 'llm',
  accepts: (u) => PLSQL_ACCEPT(u) && /PROCEDURE/i.test(u.content.slice(0, 200)),
  async extract(u: SourceUnit, c: SourceConnector): Promise<NodeDraft[]> {
    if (!llmEnabled()) throw new Error('LLM disabled (ANTHROPIC_API_KEY)');
    const fs = c as FsConnector;
    const a = analyzePlsql(u.content);
    if (!a) return [];
    const { name, lines, desc, segments, errs, opts, reads, writes } = a;
    const src = lines.join('\n');
    const body = src.length > MAX_SRC ? src.slice(0, MAX_SRC) + '\n-- … (truncated)' : src;
    const system = [
      'You are an analyst who reads Oracle PL/SQL procedures of a business system and summarizes their business rules. Output JSON only.',
      'Format: {"purpose":"one sentence","inputs":[{"key":"option key","meaning":"meaning"}],"rules":[{"case":"P_CASE value","when":"condition (business language)","then":"effect (what changes)","errors":["ERRxx: when it is raised"]}],"tables":[{"name":"TB_…","effect":"what is read/updated"}],"cautions":["operational caution"]}',
      'Rules: (1) Do not invent cases, error codes or tables that are not in the code. (2) Spell out the meaning of status values (e.g. REQOK) in conditions, but include the code value too. (3) Be concise: one or two sentences per rule. (4) When mentioning change history, never write author names or initials — dates and facts only.',
      `Known cases: ${segments.map((s) => s.name).join(', ') || '(none)'} · error codes: ${errs.map((e) => e.code).join(', ') || '(none)'} · option keys: ${opts.join(', ') || '(none)'} · tables read: ${[...reads].join(', ')} · updated: ${[...writes].join(', ')}`,
    ].join('\n');
    const user = `Procedure ${name}${desc[0] ? ' — ' + desc[0] : ''}\n\n\`\`\`sql\n${body}\n\`\`\``;
    const { json, model, usage } = await generateJsonRetry<RuleJson>({ system, user, maxTokens: 12000 }); // large procedures (7+ rules, many cautions) get truncated at 8000 → 12000

    // hallucination guard: keep only identifiers that exist in the code
    const caseSet = new Set(segments.flatMap((s) => s.name.split('|')));
    const errSet = new Set(errs.map((e) => e.code));
    const tblSet = new Set([...reads, ...writes]);
    const rules = (json.rules || []).filter((r) => r && r.case).map((r) => ({ ...r, case: String(r.case).toUpperCase(), errors: (r.errors || []).filter((e) => errSet.has(String(e).split(':')[0].trim())) }))
      .filter((r) => caseSet.size === 0 || r.case.split(/[|,\s]+/).some((cs) => caseSet.has(cs)));
    const tables = (json.tables || []).filter((t) => t && tblSet.has(String(t.name).toUpperCase()));
    const inputs = (json.inputs || []).filter((i) => i && opts.includes(String(i.key).toUpperCase()));

    const procNs = peerNs(fs, `PROCEDURE/${name}.sql`, true); // the deterministic procedure node belongs to the peer source — own source excluded
    const links: NodeDraft['links'] = [];
    if (procNs) {
      links.push({ to: nodeId(procNs, 'proc', name), rel: 'summarizes' });
      for (const s of segments) links.push({ to: nodeId(procNs, 'section', `${name}#case-${s.name.replace(/\|/g, '-')}`), rel: 'summarizes' });
    }
    for (const t of tblSet) { const ns = ownerNs(fs, `tables/${t}.md`, true); if (ns) links.push({ to: nodeId(ns, 'doc', `tables/${t}.md`), rel: writes.has(t) ? 'writes-table' : 'reads-table' }); }

    const md = [
      json.purpose ? `${json.purpose}\n` : '',
      `- procedure: ${name}`, `- method: llm(${model}) — draft. Not citable until a person reviews and promotes it`,
      inputs.length ? `\n## Inputs (option keys)\n${inputs.map((i) => `- ${String(i.key).toUpperCase()}: ${i.meaning}`).join('\n')}` : '',
      rules.length ? `\n## Rules\n${rules.map((r) => `- **${r.case}** — ${r.when} → ${r.then}${r.errors?.length ? `\n  - errors: ${r.errors.join(' · ')}` : ''}`).join('\n')}` : '',
      tables.length ? `\n## Table effects\n${tables.map((t) => `- ${String(t.name).toUpperCase()}: ${t.effect}`).join('\n')}` : '',
      json.cautions?.length ? `\n## Cautions\n${json.cautions.map((x) => `- ${x}`).join('\n')}` : '',
      `\n## Evidence\n- source \`${u.key}\` ${lines.length} lines · cases ${segments.map((s) => `${s.name}(${s.line + 1}–${s.end})`).join(', ') || 'none'} · errors ${errs.length}`,
    ].filter(Boolean).join('\n');
    const evidence = `llm=${model}; src=${u.key}; lines=${lines.length}; cases=${segments.length}; errors=${errs.length}; rules=${rules.length}${usage ? `; tokens=${usage.input}/${usage.output}` : ''}`;
    return [{ id: nodeId(fs.ns, 'rule', name), type: 'rule', title: `${name} business rules (draft)${desc[0] ? ' — ' + desc[0] : ''}`, body: md, grade: 'DRAFT', tier: c.tier, links,
      meta: { evidence, model: llmModelName(), procedure: name, cases: segments.map((s) => s.name), rules: rules.length, usage } }];
  },
};
