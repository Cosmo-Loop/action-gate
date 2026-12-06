/**
 * examples/copilot/openai-model — OpenAI-compatible model adapter checks (no PG, no external network).
 *  A local stub HTTP server imitates /chat/completions so the request shape (path, model, messages, key header)
 *  and the response parsing (string / part array / non-JSON / errors) can be asserted. That the gate stays the
 *  authority however weak or wrong the model is belongs to the copilot suites; here only "does the adapter ask
 *  and read as contracted" is checked.
 *  Run (repo root): npx tsx examples/copilot/openai-model.ts
 */
import http from 'http';
import { openaiModel, systemPrompt, parseProposal, PROPOSAL_SCHEMA } from '../../packages/core/src/index';

let pass = 0, tot = 0;
const chk = (l: string, cond: boolean, e = '') => { tot++; if (cond) pass++; console.log(`  ${cond ? '✅' : '❌'} ${l}${e ? '   → ' + e : ''}`); };

type Seen = { path: string; headers: http.IncomingHttpHeaders; body: any };
let seen: Seen | null = null;
let reply: (req: Seen) => { status: number; body: any } = () => ({ status: 200, body: {} });

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    seen = { path: req.url || '', headers: req.headers, body: raw ? JSON.parse(raw) : null };
    const r = reply(seen);
    res.writeHead(r.status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(r.body));
  });
});

// Fixture request/KB text is Korean on purpose: the adapter must pass non-ASCII content through untouched.
const input = {
  request: '작업지시를 조회해 줘', context: { screen: 'WO/List' },
  retrieved: [{ id: 'n1', title: '작업지시 조회' }],
  handlers: [{ name: 'Wo.list', kind: 'query', permission: 'wo:read', desc: 'filter keys: STATUS' }],
};
const inputTyped = { ...input, handlers: [{ ...input.handlers[0], inputs: ['status', 'qty', 'flag', 'filter'], inputTypes: { status: 'string', qty: 'number', flag: 'boolean', filter: 'object' } }] };

async function main() {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}/v1/`; // trailing slash on purpose — normalisation is checked
  console.log('== examples/copilot — OpenAI-compatible model adapter (stub server) ==\n');
  try {
    console.log('[1] request shape — structured output (default auto)');
    reply = () => ({ status: 200, body: { choices: [{ message: { role: 'assistant', content: '{"answerClaims":[{"text":"작업지시는 WO 목록 화면에서 조회한다","cites":["n1"]}],"proposedAction":{"name":"Wo.list","input":[{"key":"status","value":"OPEN"},{"key":"qty","value":"12"},{"key":"flag","value":"true"},{"key":"filter","value":"{\\"STATUS\\":\\"A\\"}"}]}}' } }], usage: { prompt_tokens: 10, completion_tokens: 5 } } });
    const m = openaiModel({ baseUrl, model: 'local-test', apiKey: 'k-1' });
    const out = await m(inputTyped);
    chk('path = <normalised baseUrl>/chat/completions', seen?.path === '/v1/chat/completions', seen?.path);
    chk('model name · temperature 0 · max_tokens default 1024', seen?.body?.model === 'local-test' && seen?.body?.temperature === 0 && seen?.body?.max_tokens === 1024);
    chk('messages = system + user', seen?.body?.messages?.length === 2 && seen?.body?.messages[0].role === 'system' && seen?.body?.messages[1].role === 'user');
    chk('system prompt lists the handler and evidence node catalogue', String(seen?.body?.messages[0].content).includes('Wo.list(query/wo:read') && String(seen?.body?.messages[0].content).includes('[n1] 작업지시 조회'));
    chk('system prompt = shared systemPrompt(structured) — same source as the Anthropic adapter', seen?.body?.messages[0].content === systemPrompt({ ...inputTyped, structured: true }));
    chk('response_format = json_schema (strict) + PROPOSAL_SCHEMA', seen?.body?.response_format?.type === 'json_schema' && seen?.body?.response_format?.json_schema?.strict === true && JSON.stringify(seen?.body?.response_format?.json_schema?.schema) === JSON.stringify(PROPOSAL_SCHEMA));
    chk('user prompt carries the request and context', String(seen?.body?.messages[1].content).includes('작업지시를 조회해 줘') && String(seen?.body?.messages[1].content).includes('WO/List'));
    chk('apiKey → Authorization: Bearer', seen?.headers.authorization === 'Bearer k-1');
    chk('key/value pairs restored to declared types (number·boolean·object), undeclared keys stay strings', out.proposedAction?.name === 'Wo.list' && out.proposedAction.input.qty === 12 && out.proposedAction.input.flag === true && out.proposedAction.input.filter?.STATUS === 'A' && out.proposedAction.input.status === 'OPEN', JSON.stringify(out.proposedAction));
    chk('meta.format = structured · usage passed through', out.meta?.format === 'structured' && out.usage?.input === 10 && out.answerClaims?.[0]?.cites?.[0] === 'n1');
    reply = () => ({ status: 200, body: { choices: [{ message: { content: '설명 앞말 {"answerClaims":[]}' } }] } });
    const outBad = await m(inputTyped);
    chk('non-JSON in structured mode → empty proposal + meta.failed (no brace-scan rescue)', outBad.meta?.format === 'failed' && outBad.answerClaims.length === 0 && !outBad.proposedAction);

    console.log('\n[1b] server rejects response_format (400) → auto retries once, then the instance stays in scan mode');
    const calls: any[] = [];
    reply = (req) => { calls.push(!!req.body.response_format); return req.body.response_format ? { status: 400, body: { error: { message: "'response_format' is not supported" } } } : { status: 200, body: { choices: [{ message: { content: '앞말 {"answerClaims":[],"proposedAction":{"name":"Wo.list","input":{"qty":12}}} 뒷말' } }] } }; };
    const mAuto = openaiModel({ baseUrl, model: 'x' });
    const outFb = await mAuto(inputTyped);
    chk('first request with schema → 400 → retried without schema → scan parse succeeds', JSON.stringify(calls) === '[true,false]' && outFb.proposedAction?.input?.qty === 12 && outFb.meta?.format === 'scan' && /falling back/.test(outFb.meta?.note ?? ''), JSON.stringify(calls));
    calls.length = 0; await mAuto(inputTyped);
    chk('next request on the same instance goes straight to scan (no schema retry)', JSON.stringify(calls) === '[false]');
    chk('scan-mode system prompt describes an object-shaped input', String(seen?.body?.messages[0].content).includes('"input":{}') && !String(seen?.body?.messages[0].content).includes('key/value pairs'));
    let threwOn = false; try { await openaiModel({ baseUrl, model: 'x', structured: 'on' })(inputTyped); } catch { threwOn = true; }
    chk("structured:'on' throws on rejection (no silent fallback)", threwOn);
    reply = () => ({ status: 400, body: { error: { message: 'model not found' } } });
    let threwOther = false; try { await openaiModel({ baseUrl, model: 'x' })(inputTyped); } catch { threwOther = true; }
    chk('a 400 unrelated to the schema throws instead of falling back', threwOther);

    console.log('\n[1c] structured:off = plain scan');
    reply = () => ({ status: 200, body: { choices: [{ message: { role: 'assistant', content: '설명 앞말 {"answerClaims":[{"text":"작업지시는 WO 목록 화면에서 조회한다","cites":["n1"]}],"proposedAction":{"name":"Wo.list","input":{"filter":{"STATUS":"A"}}}} 뒷말' } }] } });
    const outOff = await openaiModel({ baseUrl, model: 'x', structured: 'off' })(inputTyped);
    chk('no response_format · JSON extracted from surrounding prose → proposal · meta.scan', seen?.body?.response_format === undefined && outOff.proposedAction?.input?.filter?.STATUS === 'A' && outOff.meta?.format === 'scan');

    console.log('\n[2] response variants');
    reply = () => ({ status: 200, body: { choices: [{ message: { content: [{ type: 'text', text: '{"answerClaims":[]' }, { type: 'text', text: ',"proposedAction":null}' }] } }] } });
    const out2 = await openaiModel({ baseUrl, model: 'x', structured: 'off' })(input);
    chk('content part array → text parts joined, then parsed', Array.isArray(out2.answerClaims) && out2.proposedAction === null);
    chk('no apiKey → no Authorization header (local server)', seen?.headers.authorization === undefined);
    reply = () => ({ status: 200, body: { choices: [{ message: { content: '죄송합니다, JSON 을 만들 수 없습니다.' } }] } });
    const out3 = await openaiModel({ baseUrl, model: 'x', structured: 'off' })(input);
    chk('non-JSON response → empty proposal (the gate accepts nothing) · meta.failed', Array.isArray(out3.answerClaims) && out3.answerClaims.length === 0 && !out3.proposedAction && out3.meta?.format === 'failed');
    reply = () => ({ status: 500, body: { error: 'boom' } });
    let threw = false; try { await openaiModel({ baseUrl, model: 'x' })(input); } catch { threw = true; }
    chk('HTTP error → throw (silent fallback is forbidden)', threw);

    console.log('\n[3] configuration resolution');
    let msg = ''; try { await openaiModel({ model: 'x' })(input); } catch (e: any) { msg = e.message; }
    chk('no baseUrl → explicit error', /OPENAI_BASE_URL/.test(msg));
    msg = ''; try { await openaiModel({ baseUrl })(input); } catch (e: any) { msg = e.message; }
    chk('no model → explicit error', /OPENAI_MODEL/.test(msg));
    process.env.OPENAI_BASE_URL = baseUrl; process.env.OPENAI_MODEL = 'env-model';
    reply = () => ({ status: 200, body: { choices: [{ message: { content: '{}' } }] } });
    await openaiModel()(input);
    chk('no arguments → env (OPENAI_BASE_URL·OPENAI_MODEL)', seen?.body?.model === 'env-model' && seen?.path === '/v1/chat/completions');
    chk('parseProposal alone: no braces → empty proposal', parseProposal('no json here').answerClaims?.length === 0);
  } finally {
    server.close();
  }
  console.log(`\n${pass}/${tot} PASS — the OpenAI-compatible adapter asks and reads as contracted (the gate stays the authority)`);
  process.exit(pass === tot ? 0 : 1);
}
main().catch((e) => { console.error('SMOKE_ERR', e?.message || e); process.exit(1); });
