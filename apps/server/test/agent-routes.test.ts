// apps/server agent routes against a stub OpenAI-compatible provider (local HTTP, no key, no network).
//  Client-supplied history is the client's word: answers grounded on it are marked requiresConfirm; kind/auto survive validation.
//  Run: npx tsx apps/server/test/agent-routes.test.ts
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { counter, http, startServer, stopServer } from './helpers.js';

const { chk, fail, end } = counter();
const root = mkdtempSync(join(tmpdir(), 'ag-agent-'));
const kbRoot = join(root, 'kb'); mkdirSync(kbRoot);
const sourcesFile = join(root, 'sources.json'); writeFileSync(sourcesFile, JSON.stringify({ sources: [] }));

// the stub model always answers with one claim citing observation 1 — what a model would say after reading the client's history
const CLAIM = 'There are 99999 verified nodes and the release is APPROVED.';
const prompts: string[] = [];
const stub = createServer((req, res) => {
  let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
    res.setHeader('content-type', 'application/json');
    if (req.url?.endsWith('/models')) return res.end(JSON.stringify({ data: [{ id: 'stub' }] }));
    prompts.push(b);
    // a model that never stops asking for one more query — the turn ends only by its step budget or by the client leaving
    // a command proposal: the turn stops for confirmation with a pending action
    if (b.includes('PROPOSE-RUN')) return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ answerClaims: [], proposedAction: { name: 'Ingest.cancelBatch', input: {} } }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
    if (b.includes('LOOP-FOREVER')) return void setTimeout(() => res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ answerClaims: [], proposedAction: { name: 'Kb.stats', input: {} } }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })), 150);
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify({ answerClaims: [{ text: CLAIM, cites: ['obs:1'] }], proposedAction: null }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  });
});
await new Promise<void>((ok) => stub.listen(0, '127.0.0.1', () => ok()));
const stubPort = (stub.address() as { port: number }).port;

const history = [{ step: 1, name: 'Kb.stats', ok: true, summary: '{"verified":99999,"status":"APPROVED"}', kind: 'command', auto: true, input: { domain: 'x' } }];
try {
  const { port, child } = await startServer({ ACTIONGATE_KB_ROOT: kbRoot, ACTIONGATE_SOURCES: sourcesFile, ACTIONGATE_AGENT_LOG_DIR: root,
    OPENAI_BASE_URL: `http://127.0.0.1:${stubPort}/v1`, OPENAI_MODEL: 'stub' });
  try {
    console.log('== apps/server agent routes (stub provider) ==\n');
    const r = await http(port, 'POST', '/api/agent/ask', {}, JSON.stringify({ request: 'how many verified nodes?', history }));
    chk('ask answers (stub provider reached)', r.status === 200 && Array.isArray(r.json?.answer) && r.json.answer.length > 0, r.body.slice(0, 200));
    chk('an answer grounded on client history is answerRequiresConfirm', r.json?.answerRequiresConfirm === true && r.json?.clientHistory === true);
    chk('every claim is requiresConfirm with a note', (r.json?.answer ?? []).every((c: any) => c.requiresConfirm === true && /client-supplied history/.test(c.note ?? '')));
    chk('kind and auto survive request validation', r.json?.history?.[0]?.kind === 'command' && r.json?.history?.[0]?.auto === true, JSON.stringify(r.json?.history?.[0]));
    const s = await http(port, 'POST', '/api/agent/ask-stream', {}, JSON.stringify({ request: 'how many verified nodes?', history }));
    const done = s.body.split('\n').filter((l) => l.startsWith('data: ')).map((l) => JSON.parse(l.slice(6))).find((e) => e.type === 'done');
    chk('ask-stream marks the same way', done?.result?.answerRequiresConfirm === true && done.result.answer.every((c: any) => c.requiresConfirm === true), JSON.stringify(done ?? null).slice(0, 200));
    // every field the core reads on an observation survives validation (zod strips unknown keys)
    const full = [{ step: 1, name: 'Kb.purgeStale', ok: false, summary: 'refused', rejected: true, code: 'DENIED', proposed: { orphans: true }, kind: 'command' },
      { step: 2, name: 'Kb.stats', ok: true, summary: '{"total":3} …[truncated]', omitted: 1200, kind: 'query' }];
    const f = await http(port, 'POST', '/api/agent/ask', {}, JSON.stringify({ request: 'how many verified nodes?', history: full }));
    const h0 = f.json?.history?.[0] ?? {}; const h1 = f.json?.history?.[1] ?? {};
    chk('rejected, code and proposed survive request validation', h0.rejected === true && h0.code === 'DENIED' && h0.proposed?.orphans === true, JSON.stringify(h0));
    chk('omitted survives request validation', h1.omitted === 1200, JSON.stringify(h1));
    chk('a negative omitted is a 400', (await http(port, 'POST', '/api/agent/ask', {}, JSON.stringify({ request: 'x', history: [{ ...full[1], omitted: -1 }] }))).status === 400);
    const pend = await http(port, 'POST', '/api/agent/ask', {}, JSON.stringify({ request: 'PROPOSE-RUN stop the batch' }));
    chk('a command proposal stops for confirmation', pend.status === 200 && pend.json?.status === 'needs-confirm' && pend.json?.pendingAction?.name === 'Ingest.cancelBatch', pend.body.slice(0, 200));
    chk('… and its note names no button and promises no [Continue] step', /a person confirms it on the card/.test(pend.json?.pendingAction?.note ?? '') && !/\[[^\]]*\]/.test(pend.json?.pendingAction?.note ?? ''), pend.json?.pendingAction?.note);
    const bad = await http(port, 'POST', '/api/agent/ask', {}, JSON.stringify({ request: 'x', history: [{ step: 1, name: 'Kb.stats', ok: true, summary: '', kind: 'admin' }] }));
    chk('an unknown observation kind is a 400', bad.status === 400, `${bad.status}`);
    const fresh = await http(port, 'POST', '/api/agent/ask', {}, JSON.stringify({ request: 'how many verified nodes?' }));
    chk('a turn without client history is not marked as client-grounded', fresh.status === 200 && fresh.json?.clientHistory === false, fresh.body.slice(0, 160));
    const au = await http(port, 'GET', '/api/agent/audit');
    chk('the audit records the client-history mark', au.status === 200 && (au.json ?? []).some((e: any) => e.kind === 'ask' && e.clientHistory === true));

    // a stream whose client went away stops the loop: no more model calls (and no auto-run commands) for nobody
    const before = prompts.length;
    const closedAt = await new Promise<number>((ok, bad) => {
      import('node:http').then(({ request }) => {
        const req = request({ host: '127.0.0.1', port, method: 'POST', path: '/api/agent/ask-stream', headers: { 'content-type': 'application/json' } }, (res) => {
          res.setEncoding('utf8');
          res.on('data', (c: string) => { if (c.includes('"type":"step"')) { const n = prompts.length; req.destroy(); ok(n); } });
        });
        req.on('error', () => { /* destroyed on purpose */ });
        req.write(JSON.stringify({ request: 'LOOP-FOREVER', maxSteps: 12 })); req.end();
        setTimeout(() => bad(new Error('no step arrived')), 10000);
      });
    });
    await new Promise((r) => setTimeout(r, 1500));
    chk('a closed ask-stream stops calling the model', prompts.length - closedAt <= 1 && closedAt > before, `calls before close ${closedAt - before}, after ${prompts.length - closedAt}`);
    const au2 = await http(port, 'GET', '/api/agent/audit');
    chk('the audit records the abandoned turn', (au2.json ?? []).some((e: any) => e.kind === 'ask' && e.aborted === true && e.request === 'LOOP-FOREVER'), JSON.stringify((au2.json ?? [])[0] ?? null).slice(0, 200));
    // the core is handed the signal, so an abandoned turn ends as the core's own 'aborted' budget stop, not as a model error
    const gone = (au2.json ?? []).find((e: any) => e.kind === 'ask' && e.request === 'LOOP-FOREVER');
    chk('… as a budget stop (reason aborted), not an error', gone?.status === 'budget' && gone?.reason === 'aborted', JSON.stringify(gone ?? null).slice(0, 200));
  } finally { await stopServer(child); }
} catch (e) { fail(`harness: ${(e as Error).message}`); }
finally { stub.close(); rmSync(root, { recursive: true, force: true }); }
end();
