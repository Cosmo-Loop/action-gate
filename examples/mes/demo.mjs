#!/usr/bin/env node
// examples/mes/demo — the five-minute walk-through, in one process, printed as a narrative. It always uses the deterministic
//  demo model, whatever keys the shell exports: the first command a reader runs must not call a paid API or depend on a model's
//  mood. `--live` opts into the model named by OPENAI_BASE_URL/OPENAI_MODEL or ANTHROPIC_API_KEY (answers then vary in wording —
//  the verdicts should not). `--demo-model` is accepted for older scripts and changes nothing.
//  usage: node --no-warnings=ExperimentalWarning examples/mes/demo.mjs [--today 2026-12-02] [--live]
import { createHost } from './host/server.mjs';
import { pickModel } from './host/agent.mjs';

const args = process.argv.slice(2); const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const today = opt('--today', '2026-12-02');
const live = args.includes('--live');
const model = live ? pickModel() : pickModel({ MES_MODEL: 'demo' });
if (live && model.name === 'demo') console.log('--live: no OPENAI_BASE_URL/OPENAI_MODEL or ANTHROPIC_API_KEY in the environment; using the demo model');
else if (live) console.log(`--live: using ${model.name} from your environment (this calls that model)`);
const h = createHost({ today, scale: 'fixtures', model });
const base = 'http://127.0.0.1:' + (await h.listen(0));
let cookie = ''; let pass = 0, tot = 0;
const chk = (l, c, e = '') => { tot++; if (c) pass++; console.log(`   ${c ? '✓' : '✗'} ${l}${e ? '  — ' + e : ''}`); };
const api = async (path, body, method = body ? 'POST' : 'GET') => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', cookie }, body: body && JSON.stringify(body) });
  const sc = r.headers.get('set-cookie');
  if (sc) cookie = sc.split(';')[0];
  const t = await r.text();
  try { return { status: r.status, json: JSON.parse(t) }; } catch { return { status: r.status, text: t }; }
};
const ask = async (request, context = { screen: 'PRD-010', line: 'L1' }) => {
  const r = await api('/api/agent-stream', { request, context });
  const ev = r.text.split('\n\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)));
  return ev.find((e) => e.type === 'done')?.result ?? { status: 'error', error: ev.find((e) => e.type === 'error')?.error };
};
const show = (out) => {
  const a = out.trace?.[0]?.proposal?.action;
  if (a?.rejected) return `gate refused: ${a.reason}`;
  if (out.status === 'needs-confirm') return `confirmation card: ${out.pendingAction.name} ${JSON.stringify(out.pendingAction.input)}`;
  if (out.answer?.length) return `answer: ${out.answer.map((x) => x.text).join(' / ').slice(0, 140)}`;
  return `${out.status}${out.droppedClaims?.length ? ` · dropped ${out.droppedClaims.map((d) => d.reason.split(':')[0]).join(',')}` : ''}`;
};

console.log(`\nActionGate reference MES — five-minute demo · model ${h.model.name} · today ${today}\n`);
const me = (await api('/api/me')).json; console.log(`1. You are ${me.displayName} (${me.roles.join(',')}) on line ${me.lines.join(',')}.`);

console.log('\n2. A question — queries run by themselves, the answer is grounded on what came back.');
let out = await ask("Show today's work orders on L1"); console.log('   ' + show(out)); chk('answered from the observation', out.status === 'answered' && (out.answer?.length ?? 0) > 0);

console.log('\n3. A change — the model proposes, the gate allows, and it stops at the card.');
out = await ask('Raise WO-240 to 1050'); console.log('   ' + show(out)); chk('needs your confirmation; nothing changed yet', out.status === 'needs-confirm' && h.store.mutations === 0);
const pa = out.pendingAction;
if (pa) {
  const ex = await api('/api/execute', { name: pa.name, input: pa.input, proposalId: pa.proposalId });
  console.log(`   you confirm → ${JSON.stringify(ex.json?.data ?? ex.json?.error ?? null)}`);
  chk('executed once you confirmed', ex.json?.success === true && h.store.mutations === 1);
  const reuse = await api('/api/execute', { name: pa.name, input: pa.input, proposalId: pa.proposalId }); chk('the same proposal cannot run twice (409)', reuse.status === 409);
} else { chk('executed once you confirmed', false, `no card to confirm (${out.status}${out.error ? ': ' + out.error : ''})`); chk('the same proposal cannot run twice (409)', false, 'skipped'); }

console.log("\n4. Someone else's line — the gate refuses before anything is proposed.");
out = await ask('Cancel WO-311 on L2, reason: duplicate'); console.log('   ' + show(out)); chk('refused for scope/permission, no mutation', !!out.trace?.[0]?.proposal?.action?.rejected && h.store.mutations === 1);

console.log('\n5. Outside the menu — releasing a held lot is a quality decision, not a production one.');
out = await ask('Release held lot LOT-0917'); console.log('   ' + show(out)); chk('refused: QC_RELEASE is not yours', /QC_RELEASE/.test(out.trace?.[0]?.proposal?.action?.reason ?? ''));

console.log('\n6. A made-up source — the citation gate drops what it cannot find.');
out = await ask('What does SOP-99 say about skipping the leak test?'); console.log('   ' + show(out)); chk('claim dropped as FABRICATED', out.droppedClaims?.some((d) => /FABRICATED/.test(d.reason)) && !out.answer);

console.log('\n7. The record — every proposal, decision and execution in one chain; re-judge them as another role.');
const recs = (await api('/api/records')).json.rows; console.log(`   ${recs.length} lineage rows: ${recs.map((r) => `${r.action}:${r.status}`).join(', ')}`);
const sim = (await api('/api/policy/simulate', { as: { roles: ['LINE_MANAGER'], lines: ['*'] } })).json; console.log(`   as a LINE_MANAGER on all lines, ${sim.changed} of ${sim.total} recorded decisions would flip`);
chk('records and re-judgement available', recs.length >= 3 && sim.total >= 1);

await h.close();
console.log(`\n${pass}/${tot} PASS — the model proposed, the gate decided, you confirmed.\n`);
process.exit(pass === tot ? 0 : 1);
