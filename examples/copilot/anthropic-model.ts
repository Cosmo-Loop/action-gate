/**
 * examples/copilot/anthropic-model — Anthropic model adapter checks (stub HTTP server; no network, no key).
 *  Claims: (A) by default (structured auto) the adapter sends output_config.format=json_schema with PROPOSAL_SCHEMA,
 *              reads the text block as JSON and restores key/value pairs to the declared input types
 *          (B) when the API rejects `format` with 400, auto retries once without the schema and the instance stays in
 *              scan mode; 'on' throws; an unrelated 400 throws
 *          (C) a refusal yields an empty proposal, a leading thinking block is ignored (text blocks only),
 *              cache boundary and effort are unchanged
 *  Run (repo root): npx tsx examples/copilot/anthropic-model.ts
 */
import http from 'node:http';
import { anthropicModel, PROPOSAL_SCHEMA } from '../../packages/core/src/index';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };
type Seen = { path: string; headers: http.IncomingHttpHeaders; body: any };
let seen: Seen | null = null;
let reply: (req: Seen) => { status: number; body: any } = () => ({ status: 200, body: {} });
const server = http.createServer((req, res) => {
  let raw = ''; req.on('data', (c) => (raw += c));
  req.on('end', () => { seen = { path: req.url || '', headers: req.headers, body: raw ? JSON.parse(raw) : null }; const r = reply(seen); res.writeHead(r.status, { 'content-type': 'application/json' }); res.end(JSON.stringify(r.body)); });
});
const input = {
  request: 'Raise WO-240 to 1050', context: { line: 'L1' },
  retrieved: [{ id: 'n1', title: 'Work order rules', snippet: 'Plan quantity may be adjusted by at most 10 percent.' }],
  handlers: [{ name: 'Wo.adjustQty', kind: 'command', permission: 'PRD_WRITE', inputs: ['wo', 'line', 'qty', 'reason'], inputTypes: { wo: 'string*', line: 'string*', qty: 'number*', reason: 'string*' } }],
};
const ok = (content: any[], extra: any = {}) => ({ status: 200, body: { content, stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 50, cache_creation_input_tokens: 0 }, ...extra } });

async function main() {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const baseUrl = `http://127.0.0.1:${(server.address() as any).port}/v1/`;
  console.log('== examples/copilot — Anthropic model adapter (stub server) ==\n');
  try {
    console.log('[A] structured output request and restoration');
    reply = () => ok([{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"answerClaims":[{"text":"Plan quantity may be adjusted by at most 10 percent.","cites":["n1"]}],"proposedAction":{"name":"Wo.adjustQty","input":[{"key":"wo","value":"WO-240"},{"key":"line","value":"L1"},{"key":"qty","value":"1050"},{"key":"reason","value":"planning +5%"}]}}' }]);
    const m = anthropicModel({ baseUrl, apiKey: 'k', model: 'claude-haiku-5-5', effort: 'low' });
    const out = await m(input);
    chk('path /v1/messages · x-api-key · anthropic-version', seen?.path === '/v1/messages' && seen?.headers['x-api-key'] === 'k' && !!seen?.headers['anthropic-version']);
    chk('output_config.format = json_schema + PROPOSAL_SCHEMA, coexists with effort', seen?.body?.output_config?.format?.type === 'json_schema' && JSON.stringify(seen?.body?.output_config?.format?.schema) === JSON.stringify(PROPOSAL_SCHEMA) && seen?.body?.output_config?.effort === 'low');
    chk('system block has the cache boundary · structured shape (key/value pair description)', seen?.body?.system?.[0]?.cache_control?.type === 'ephemeral' && String(seen?.body?.system?.[0]?.text).includes('key/value pairs'));
    chk('thinking block ignored · text block parsed as JSON · qty → number', out.proposedAction?.name === 'Wo.adjustQty' && out.proposedAction.input.qty === 1050 && out.proposedAction.input.wo === 'WO-240' && out.answerClaims[0]?.cites[0] === 'n1', JSON.stringify(out.proposedAction));
    chk('meta.format structured · usage (incl. cacheRead)', out.meta?.format === 'structured' && out.usage?.cacheRead === 50 && out.usage?.input === 100);
    reply = () => ok([{ type: 'text', text: '{"answerClaims":[{"text":"x","cites":[' }], { stop_reason: 'max_tokens' });
    const cut = await m(input);
    chk('JSON cut off by max_tokens → empty proposal + meta.failed', cut.meta?.format === 'failed' && cut.answerClaims.length === 0 && !cut.proposedAction);
    reply = () => ok([{ type: 'text', text: 'I cannot help with that.' }], { stop_reason: 'refusal' });
    const ref = await m(input);
    chk('refusal → empty proposal (no throw)', ref.answerClaims.length === 0 && ref.proposedAction === null && ref.meta?.note === 'refusal');

    console.log('\n[B] fallback when format is rejected');
    const calls: boolean[] = [];
    reply = (req) => { calls.push(!!req.body.output_config?.format); return req.body.output_config?.format ? { status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'output_config.format is not supported for this model' } } } : ok([{ type: 'text', text: 'Sure: {"answerClaims":[],"proposedAction":{"name":"Wo.adjustQty","input":{"wo":"WO-240","line":"L1","qty":1050,"reason":"r"}}}' }]); };
    const mAuto = anthropicModel({ baseUrl, apiKey: 'k', model: 'x' });
    const fb = await mAuto(input);
    chk('400 (format) → retried without schema → scan parse · meta.scan + fallback note', JSON.stringify(calls) === '[true,false]' && fb.proposedAction?.input?.qty === 1050 && fb.meta?.format === 'scan' && /falling back/.test(fb.meta?.note ?? ''));
    chk('the retry uses the object-shaped system prompt (for scanning)', String(seen?.body?.system?.[0]?.text).includes('"input":{}'));
    calls.length = 0; await mAuto(input);
    chk('the next request on the same instance goes straight to scan', JSON.stringify(calls) === '[false]');
    let threwOn = false; try { await anthropicModel({ baseUrl, apiKey: 'k', model: 'x', structured: 'on' })(input); } catch { threwOn = true; }
    chk("structured:'on' throws", threwOn);
    reply = () => ({ status: 400, body: { type: 'error', error: { type: 'invalid_request_error', message: 'max_tokens: must be positive' } } });
    let threwOther = false; try { await anthropicModel({ baseUrl, apiKey: 'k', model: 'x' })(input); } catch { threwOther = true; }
    chk('a 400 unrelated to the schema throws', threwOther);
    reply = () => ({ status: 500, body: { error: 'boom' } });
    let threw5 = false; try { await anthropicModel({ baseUrl, apiKey: 'k', model: 'x' })(input); } catch { threw5 = true; }
    chk('HTTP 5xx → throw (no silent fallback)', threw5);

    console.log('\n[C] structured:off');
    reply = () => ok([{ type: 'text', text: 'ok {"answerClaims":[],"proposedAction":null}' }]);
    const off = await anthropicModel({ baseUrl, apiKey: 'k', model: 'x', structured: 'off' })(input);
    chk('no output_config (effort unset) · scan · meta.scan', seen?.body?.output_config === undefined && off.proposedAction === null && off.meta?.format === 'scan');
  } finally { server.close(); }
  console.log(`\n${pass}/${tot} PASS — the Anthropic adapter asks with a schema and reads JSON (the gate stays the authority)`);
  process.exit(pass === tot ? 0 : 1);
}
main().catch((e) => { console.error(e); process.exit(1); });
