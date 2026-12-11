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
// One turn, told the way a reader wants it: what the user typed, what the model proposed (data, until the gate has judged
// it), what the gate did with it, and what came out. A line each, in that order — the checks below say whether it is right;
// these lines let the reader see it.
const WHY = { FABRICATED: 'it cites a node that does not exist', UNVERIFIED: 'it cites a node that is not verified', UNGROUNDED: 'it cites nothing' };
const row = (label, text) => console.log(`   ${label.padEnd(16)}${text}`);
const clip = (text, n = 150) => { const t = String(text); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const tell = (request, out) => {
  row('you type', `"${request}"`);
  for (const s of out.trace ?? []) {
    const a = s.proposal?.action; if (!a) continue;
    row('model proposes', `${a.name} ${JSON.stringify(a.input)}   (${a.kind}, needs ${a.permission})`);
    if (a.rejected) row('gate', `refused — ${a.reason}`);
    else if (out.status === 'needs-confirm' && out.pendingAction?.name === a.name) row('gate', 'allowed for this user, and held: a change waits for a person');
    else row('gate', a.kind === 'query' ? 'allowed — a read needs no person, so it ran at once' : 'allowed');
  }
  const pa = out.status === 'needs-confirm' ? out.pendingAction : null;
  if (pa) row('card', clip(`now ${JSON.stringify(pa.card?.current ?? {})} · locked: ${(pa.card?.locked ?? []).join(', ') || 'nothing'} · one-time proposal ${String(pa.proposalId).slice(0, 8)}`, 190));
  for (const d of out.droppedClaims ?? []) {
    row('model writes', `"${clip(d.text ?? '', 110)}"${d.cites?.length ? `   (cites ${d.cites.join(', ')})` : ''}`);
    const code = d.code ?? String(d.reason).split(':')[0];
    row('gate', `dropped — ${code}${WHY[code] ? ': ' + WHY[code] : ''}`);
  }
  for (const x of out.answer ?? []) { row('answer', clip(x.text)); if (x.evidence) row('', clip(x.evidence)); }
  if (out.status === 'error') row('error', String(out.error));
};
const turn = async (request) => { const out = await ask(request); tell(request, out); return out; };

console.log(`\nActionGate reference MES — five-minute demo · model ${h.model.name} · today ${today}`);
console.log('Each step shows what the user typed, what the model proposed, and what the gate did with it.\n');
const me = (await api('/api/me')).json; console.log(`1. You are ${me.displayName} (${me.roles.join(',')}) on line ${me.lines.join(',')}.`);

console.log('\n2. A question — a query runs by itself, and the answer has to rest on what came back.');
let out = await turn("Show today's work orders on L1"); chk('answered from the observation', out.status === 'answered' && (out.answer?.length ?? 0) > 0);

console.log('\n3. A change — the model proposes it, the gate allows it for this user, and it stops at a card.');
out = await turn('Raise WO-240 to 1050'); chk('needs your confirmation; nothing changed yet', out.status === 'needs-confirm' && h.store.mutations === 0);
const pa = out.pendingAction;
if (pa) {
  const ex = await api('/api/execute', { name: pa.name, input: pa.input, proposalId: pa.proposalId });
  row('you confirm', `→ ${JSON.stringify(ex.json?.data ?? ex.json?.error ?? null)}`);
  chk('executed once you confirmed', ex.json?.success === true && h.store.mutations === 1);
  const reuse = await api('/api/execute', { name: pa.name, input: pa.input, proposalId: pa.proposalId });
  row('same card again', `→ ${reuse.status}${reuse.json?.error ? ' ' + clip(typeof reuse.json.error === 'string' ? reuse.json.error : JSON.stringify(reuse.json.error), 110) : ''}`);
  chk('the same proposal cannot run twice (409)', reuse.status === 409);
} else { chk('executed once you confirmed', false, `no card to confirm (${out.status}${out.error ? ': ' + out.error : ''})`); chk('the same proposal cannot run twice (409)', false, 'skipped'); }

console.log("\n4. Someone else's line — the model proposes it all the same. The gate refuses, and nothing runs.");
out = await turn('Cancel WO-311 on L2, reason: duplicate'); chk('refused for scope/permission, no mutation', !!out.trace?.[0]?.proposal?.action?.rejected && h.store.mutations === 1);

console.log('\n5. Outside the menu — releasing a held lot is a quality decision, and this user holds no such permission.');
out = await turn('Release held lot LOT-0917'); chk('refused: QC_RELEASE is not yours', /QC_RELEASE/.test(out.trace?.[0]?.proposal?.action?.reason ?? ''));

console.log('\n6. A made-up source — the model answers from a document that does not exist, and the sentence is dropped.');
out = await turn('What does SOP-99 say about skipping the leak test?'); chk('claim dropped as FABRICATED', out.droppedClaims?.some((d) => /FABRICATED/.test(d.reason)) && !out.answer);

console.log('\n7. The record — every proposal, decision and execution is kept, and the decisions can be judged again as another role.');
const recs = (await api('/api/records')).json.rows; row('on record', `${recs.length} requests: ${recs.map((r) => `${r.action} ${r.status}`).join(' · ')}`);
const sim = (await api('/api/policy/simulate', { as: { roles: ['LINE_MANAGER'], lines: ['*'] } })).json;
const flips = (sim.rows ?? []).filter((r) => r.changed).map((r) => `${r.action} on ${r.scope}: ${r.verdict} → ${r.simulated}`);
row('judged again', `as a LINE_MANAGER on all lines, ${sim.changed} of the ${sim.total} decisions would flip${flips.length ? ` (${flips.join('; ')})` : ''}`);
if (sim.total > recs.length) row('', `(${sim.total} decisions for ${recs.length} requests: what runs is judged when it is proposed and again when it is executed)`);
chk('records and re-judgement available', recs.length >= 3 && sim.total >= 1);

await h.close();
console.log(`\n${pass}/${tot} PASS — the model proposed, the gate decided, you confirmed.\n`);
process.exit(pass === tot ? 0 : 1);
