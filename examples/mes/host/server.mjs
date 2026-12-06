#!/usr/bin/env node
// examples/mes/host/server — the reference host in one small HTTP server (node:http, no framework), so the five host contracts
//  can be read top to bottom: identity (identity.mjs) · catalogue (../domain/catalog.mjs) · decision (decision.mjs) ·
//  executor (executor.mjs) · record (record.mjs). The copilot turn is agent.mjs; policy-sim.mjs re-judges records.
//  usage: node --no-warnings=ExperimentalWarning server.mjs   env (shell, or examples/mes/.env): MES_PORT (8800) · MES_DB (omit → in-memory)
//  · MES_TODAY · MES_SEED · MES_PUBLIC_ORIGIN (origins allowed besides loopback) · MES_MODEL=demo · OPENAI_BASE_URL+OPENAI_MODEL
//  · ANTHROPIC_API_KEY
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadKB } from '@cosmo-loop/action-gate';
import { openStore } from '../domain/store.mjs';
import { seed } from '../domain/seed.mjs';
import { makeCatalog, isCalendarDate } from '../domain/catalog.mjs';
import { MENUS, kbServable } from '../domain/policy.mjs';
import { permitted } from '../domain/access.mjs';
import { makeRecorder } from './record.mjs';
import { currentUserId, resolvePrincipal, setUserCookie, listUsers, IdentityError } from './identity.mjs';
import { makeDeps } from './decision.mjs';
import { makeExecutor, ExecError } from './executor.mjs';
import { makeAgent, pickModel } from './agent.mjs';
import { simulate } from './policy-sim.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

export function createHost(opts = {}) {
  // an empty variable (MES_TODAY= in an env file) means "not set", not "the empty date"
  const today = opts.today || process.env.MES_TODAY || new Date().toISOString().slice(0, 10);
  if (!isCalendarDate(today)) throw new Error('MES_TODAY must be a calendar date YYYY-MM-DD');
  const file = opts.file || process.env.MES_DB || undefined;
  const seedNo = Number(opts.seed ?? (process.env.MES_SEED || 42));
  if (!Number.isInteger(seedNo)) throw new Error('MES_SEED must be an integer');
  const store = openStore({ file });
  // seed when the database has no users, not when the file is missing: a run that died after the schema was written must not
  //  leave a file that every later start trusts (every request would then be 401). seed() is one transaction, so it is all or nothing.
  if (!store.query('SELECT COUNT(*) AS n FROM user_account')[0].n) seed(store, { today, seed: seedNo, scale: opts.scale ?? 'full' });
  const kbRoot = join(HERE, '..', 'domain', 'kb');
  // the host's knowledge base is passed to the gate explicitly — never through the process environment (a test may hand in another)
  const kb = opts.kb ?? loadKB(kbRoot);
  const catalog = makeCatalog({ today, kb });
  // clock and lifetimes are options so tests can age a session or a proposal without waiting
  const clock = opts.clock ?? Date.now;
  const rec = makeRecorder(store, { clock, proposalTtlMs: opts.proposalTtlMs });
  rec.recoverInterrupted(); // nothing of this process is running yet: a confirmed row without an outcome was cut off by a stop
  const { forRequest } = makeDeps(store, rec);
  const model = opts.model ?? pickModel();
  const agent = makeAgent({ catalog, depsFactory: forRequest, rec, model, today, kb, clock, sessionTtlMs: opts.sessionTtlMs });
  const execute = makeExecutor({ store, catalog, depsFactory: forRequest, rec, onExecuted: agent.recordExecution });
  const turn = agent.turn;
  const webDist = join(HERE, 'web', 'dist');
  const glossary = JSON.parse(readFileSync(join(HERE, '..', 'domain', 'glossary.json'), 'utf8'));

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  };
  const fail = (status, message) => Object.assign(new Error(message), { status });

  // Who may talk to this server. A browser names the page that sent a request in `Origin`, and the name it used for this server in
  //  `Host`; neither is trusted on its own. A host name is accepted only when it is a loopback name or the host of a configured public
  //  origin (MES_PUBLIC_ORIGIN, comma-separated, e.g. https://mes.example.com) — a page that rebinds its own DNS name to 127.0.0.1
  //  still sends its own name and is refused. An Origin is accepted only when it is this server itself (a loopback name on the port the
  //  request arrived on) or a configured public origin; the Vite dev proxy rewrites its own origin to the target (web/vite.config.ts).
  const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
  const publicOrigins = String(opts.publicOrigins ?? process.env.MES_PUBLIC_ORIGIN ?? '').split(',').map((o) => o.trim()).filter(Boolean)
    .map((o) => { try { return new URL(o); } catch { throw new Error(`MES_PUBLIC_ORIGIN: not an origin: ${o}`); } });
  const hostAllowed = (req) => {
    let u; try { u = new URL(`http://${req.headers.host ?? ''}`); } catch { return false; }
    return LOOPBACK.has(u.hostname) || publicOrigins.some((o) => o.host === u.host);
  };
  // Every /api request — GET included, since screen reads write a decision row — must come from an allowed origin: an `Origin`, when
  //  sent, must be this server or a configured public origin, and `Sec-Fetch-Site`, when sent, must say the request came from this
  //  site or from the person (an address typed, a bookmark). A request with neither header (a CLI tool) is accepted. So an <img> or
  //  a link on another site — with or without the person's cookie — is refused before it is resolved to an identity or recorded, in a
  //  browser that sends Fetch Metadata; an older browser sends neither header on an image or a link and is treated like a CLI tool.
  //  POST bodies must also be JSON by content-type, which a form on another site cannot send. That is the CSRF defence a demo
  //  without login tokens can offer; a real host adds its session/CSRF token.
  const originAllowed = (req) => {
    const site = req.headers['sec-fetch-site'];
    if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
    const o = req.headers.origin; if (o === undefined) return true;
    let u; try { u = new URL(o); } catch { return false; }
    if (publicOrigins.some((p) => p.origin === u.origin)) return true;
    return u.protocol === 'http:' && LOOPBACK.has(u.hostname) && Number(u.port || 80) === req.socket.localPort;
  };
  const readBody = (req) => new Promise((ok, ko) => {
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) return ko(fail(415, 'content-type must be application/json'));
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e6) ko(fail(413, 'body too large')); });
    req.on('end', () => {
      let b; try { b = raw ? JSON.parse(raw) : {}; } catch { return ko(fail(400, 'malformed JSON')); }
      if (!b || typeof b !== 'object' || Array.isArray(b)) return ko(fail(400, 'body must be a JSON object'));
      ok(b);
    });
  });
  // A turn ends when its client goes away (the person pressed stop, cleared the panel or closed the page): the connection closing
  //  before the answer was written aborts the core loop (RunAgentOptions.signal), so no further model call is made and a proposal
  //  produced after that moment is neither stored nor allowed to expire the card the person still has open.
  const untilClientLeaves = (res) => {
    const ac = new AbortController();
    // Defensive: the body's last chunk resolves readBody in a microtask, so the socket cannot have closed in between today. A client
    //  that sends its request and closes at once is seen 0–1 ms later, when the first model call may already have started: that
    //  call's answer is discarded (nothing is proposed), but the call itself is not prevented.
    if (!res.socket || res.socket.destroyed) ac.abort();
    else res.on('close', () => { if (!res.writableEnded) ac.abort(); });
    return ac.signal;
  };
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? Math.min(Math.floor(n), 1000) : d; };
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.woff2': 'font/woff2' };

  // The screens read through these routes. Each is decided by the rule of the catalogue query it mirrors (same permission, same line)
  //  and recorded as that query's verdict, so a screen cannot show what the gate would refuse and the trail and the policy simulator
  //  see screen reads too. Returns whether the read is allowed.
  //  Every screen route mirrors a line-scoped query, so a missing line is a refusal (recorded), never a plant-wide read.
  const screenRead = (me, action, line) => {
    const perm = catalog.get(action).permission;
    const ok = permitted(me, perm, line);
    const reason = ok ? 'screen read' : !me.perms.includes(perm) ? `missing permission ${perm}`
      : typeof line !== 'string' || line === '' ? 'no line in scope' : `line ${line} is not in scope [${me.lines.join(',')}]`;
    rec.decision({ principal: me.id, action, input: { line }, verdict: ok ? 'allow' : 'deny', reason, perm, scope: line, source: 'gate' });
    return ok;
  };
  const isAdmin = (me) => me.roles.includes('ADMIN');
  // what a person may read from the knowledge base: the rule the model's read (Sop.get) applies — verified, and a tier on the
  //  audience's allow-list — except that an admin, who curates it, sees every node
  const kbReadable = (me, n) => isAdmin(me) || kbServable(n);
  const kbNode = (id) => (Object.prototype.hasOwnProperty.call(kb, id) ? kb[id] : null);

  const WO_SQL = 'SELECT wo, line_code AS line, product_code AS product, status, plan_qty AS planQty, plan_date AS planDate FROM work_order';
  const LOT_SQL = 'SELECT lot, wo, line_code AS line, product_code AS product, qty, status, hold_reason AS holdReason, ship FROM lot';
  const PERF_SQL = 'SELECT line_code AS line, date, shift, good_qty AS goodQty, defect_qty AS defectQty, downtime_min AS downtimeMin FROM line_perf';

  async function route(req, res) {
    let url;
    try { url = new URL(req.url ?? '/', 'http://local'); } catch { return json(res, 400, { error: 'bad request' }); }
    if (!hostAllowed(req)) return json(res, 403, { error: 'unknown host name' }); // DNS rebinding: see hostAllowed
    const p = url.pathname; const q = Object.fromEntries(url.searchParams); const m = req.method;
    if (p.startsWith('/api/') && !originAllowed(req)) return json(res, 403, { error: 'cross-origin request refused' }); // see originAllowed
    const principal = () => resolvePrincipal(store, req);
    try {
      // ── identity ──
      if (m === 'GET' && p === '/api/me') {
        const me = principal();
        return json(res, 200, { id: me.id, displayName: me.displayName, roles: me.roles, lines: me.lines, perms: me.perms, model: model.name, today, users: listUsers(store) });
      }
      if (m === 'POST' && p === '/api/demo/switch-user') {
        const b = await readBody(req);
        if (!listUsers(store).some((u) => u.id === b.user)) return json(res, 404, { error: 'no such user' });
        setUserCookie(res, b.user);
        const from = currentUserId(req);
        rec.decision({ principal: listUsers(store).some((u) => u.id === from) ? from : '(unknown)', action: 'Demo.switchUser', input: { user: b.user }, verdict: 'allow', reason: 'demo affordance', source: 'gate' });
        return json(res, 200, { ok: true, user: b.user });
      }
      // ── catalogue ──
      if (m === 'GET' && p === '/api/catalog') {
        const actions = catalog.list().map((d) => ({
          name: d.name, menu: d.name.split('.')[0], kind: d.kind, permission: d.permission, scope: d.scope?.type ?? null,
          inputs: d.input ? Object.entries(d.input).map(([k, f]) => ({ key: k, type: f.type, required: !!f.required })) : [], desc: d.desc,
        }));
        return json(res, 200, { menus: MENUS, actions });
      }
      if (m === 'GET' && p === '/api/glossary') return json(res, 200, glossary);
      // ── copilot turn (SSE) ──
      if (m === 'POST' && p === '/api/agent-stream') {
        const me = principal(); const body = await readBody(req);
        if (!body.request || typeof body.request !== 'string') return json(res, 400, { error: 'request (string) required' });
        const signal = untilClientLeaves(res);
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        const send = (e) => { try { res.write(`data: ${JSON.stringify(e)}\n\n`); } catch { /* client gone */ } };
        const keep = setInterval(() => { try { res.write(': keep\n\n'); } catch { /* client gone */ } }, 15000);
        try { const out = await turn(me, body, (st) => send({ type: 'step', step: st }), signal); send({ type: 'done', result: out }); }
        catch (e) { send({ type: 'error', error: String(e?.message ?? e) }); }
        finally { clearInterval(keep); }
        return res.end();
      }
      if (m === 'POST' && p === '/api/agent') {
        const me = principal(); const body = await readBody(req);
        if (!body.request || typeof body.request !== 'string') return json(res, 400, { error: 'request (string) required' });
        return json(res, 200, await turn(me, body, () => {}, untilClientLeaves(res)));
      }
      // ── executor ──
      if (m === 'POST' && p === '/api/execute') {
        const me = principal();
        // a malformed execution request is an executor refusal too, and is recorded like one (with the live proposal id it named, if
        //  any): a probe with a proposal id must leave the same trail whatever shape it took. A body that cannot be read as a JSON
        //  object (wrong content-type, broken JSON, an array, null, too large) names nothing we can trust, so it is recorded without
        //  a name. The name is the client's text, so it is cut.
        let b;
        try { b = await readBody(req); } catch (e) {
          if (!e?.status) throw e;
          rec.decision({ principal: me.id, action: '(unreadable)', verdict: 'deny', reason: `BAD_REQUEST: ${e.message}`, source: 'executor' });
          return json(res, e.status, { success: false, code: 'BAD_REQUEST', error: e.message });
        }
        const badRequest = (error) => {
          rec.decision({ principal: me.id, action: typeof b.name === 'string' && b.name !== '' ? b.name.slice(0, 128) : b.name === undefined || b.name === null || b.name === '' ? '(none)' : `(${typeof b.name})`, verdict: 'deny', reason: `BAD_REQUEST: ${error}${b.proposalId ? ' (with a proposal id)' : ''}`, source: 'executor' });
          return json(res, 400, { success: false, code: 'BAD_REQUEST', error });
        };
        if (!b.name || typeof b.name !== 'string') return badRequest('name required');
        if (b.input !== undefined && (typeof b.input !== 'object' || b.input === null || Array.isArray(b.input))) return badRequest('input must be an object');
        // requestId is never taken from the client
        const r = await execute(me, b.name, b.input ?? {}, { proposalId: b.proposalId ? String(b.proposalId) : undefined });
        return json(res, 200, r);
      }
      // ── record ── (any known identity may read the trail: a demo assumption, README § Limits)
      if (m === 'GET' && p === '/api/records') { principal(); return json(res, 200, { rows: rec.list({ limit: num(q.limit, 50), principal: q.principal }) }); }
      if (m === 'GET' && /^\/api\/records\/\d+$/.test(p)) {
        principal(); const r = rec.get(Number(p.split('/').pop()));
        return r ? json(res, 200, r) : json(res, 404, { error: 'not found' });
      }
      if (m === 'GET' && p === '/api/decisions') { principal(); return json(res, 200, { rows: rec.decisions({ limit: num(q.limit, 100) }) }); }
      if (m === 'POST' && p === '/api/policy/simulate') {
        principal(); const b = await readBody(req);
        const as = { roles: Array.isArray(b.as?.roles) ? b.as.roles.map(String) : [], lines: Array.isArray(b.as?.lines) ? b.as.lines.map(String) : [] };
        return json(res, 200, simulate(store, { as, limit: num(b.limit, 100), catalog }));
      }
      // ── data (read-only, for the screens; every write goes through /api/execute) ──
      if (m === 'GET' && p === '/api/data/work-orders') {
        const me = principal(); const line = q.line ?? '*';
        if (!screenRead(me, 'Wo.list', line)) return json(res, 403, { error: 'line out of scope' });
        const sql = `${WO_SQL} WHERE ${line === '*' ? '' : 'line_code = ? AND'} plan_date BETWEEN ? AND ? ORDER BY plan_date DESC, wo`;
        return json(res, 200, { rows: store.query(sql, [...(line === '*' ? [] : [line]), q.from ?? '0000', q.to ?? '9999']) });
      }
      if (m === 'GET' && p === '/api/data/lots') {
        const me = principal();
        if (!q.wo && !q.lot) return json(res, 400, { error: 'wo or lot required' });
        const rows = store.query(`${LOT_SQL} WHERE ${q.wo ? 'wo = ?' : 'lot = ?'} ORDER BY lot`, [q.wo ?? q.lot]);
        // a lot outside the reader's lines is not shown (the screen says "no such lot, or not in your scope"); the refusal is recorded
        const allowed = new Map([...new Set(rows.map((r) => r.line))].map((l) => [l, screenRead(me, 'Lot.trace', l)]));
        return json(res, 200, { rows: rows.filter((r) => allowed.get(r.line)) });
      }
      if (m === 'GET' && p === '/api/data/inspections') {
        const me = principal();
        const l = store.query('SELECT line_code AS line FROM lot WHERE lot = ?', [q.lot ?? ''])[0];
        if (!l) return json(res, 200, { rows: [] });
        // inspections of a lot are part of its trace (Lot.trace), so the trace's rule applies
        if (!screenRead(me, 'Lot.trace', l.line)) return json(res, 403, { error: 'lot out of scope' });
        return json(res, 200, { rows: store.query('SELECT lot, item, value, limit_value AS "limit", result, at FROM inspection WHERE lot = ? ORDER BY id', [q.lot]) });
      }
      if (m === 'GET' && p === '/api/data/perf') {
        // no line asked: the reader's first line ('*' readers start at L1); a reader with no line at all is refused by screenRead
        const me = principal(); const line = q.line ?? (me.lines.includes('*') ? 'L1' : me.lines[0]);
        if (!screenRead(me, 'Perf.byLine', line)) return json(res, 403, { error: 'line out of scope' });
        return json(res, 200, { rows: store.query(`${PERF_SQL} WHERE line_code = ? AND date BETWEEN ? AND ? ORDER BY date DESC, shift`, [line, q.from ?? '0000', q.to ?? '9999']) });
      }
      if (m === 'GET' && p === '/api/data/equipment') {
        const me = principal(); const line = q.line ?? 'L1';
        if (!screenRead(me, 'Eqp.status', line)) return json(res, 403, { error: 'line out of scope' });
        return json(res, 200, { rows: store.query('SELECT eqp, line_code AS line, name, status, since FROM equipment WHERE line_code = ? ORDER BY eqp', [line]) });
      }
      // ── knowledge (list and detail apply the same rule: a node a person may not read is neither listed nor served) ──
      if (m === 'GET' && p === '/api/kb') {
        const me = principal();
        const nodes = Object.values(kb).filter((n) => kbReadable(me, n)).map((n) => ({ id: n.id, title: n.title, tier: n.tier, type: n.type, status: n.status }));
        return json(res, 200, { nodes });
      }
      if (m === 'GET' && p.startsWith('/api/kb/')) {
        let id; try { id = decodeURIComponent(p.slice(8)); } catch { return json(res, 400, { error: 'bad id' }); }
        const n = kbNode(id); if (!n) return json(res, 404, { error: 'no such node' });
        const me = principal();
        if (!kbReadable(me, n)) return n.tier === 'vendor' ? json(res, 403, { error: 'tier' }) : json(res, 404, { error: 'no such node' }); // a draft is not published
        return json(res, 200, { id: n.id, title: n.title, tier: n.tier, status: n.status, body: n.body });
      }
      if (m === 'GET' && p === '/api/health') return json(res, 200, { ok: true, model: model.name, today, db: file ?? ':memory:' });
      if (p.startsWith('/api/')) return json(res, 404, { error: 'not found' }); // unknown API paths never fall back to the SPA
      // ── static web (built UI), SPA fallback ──
      if (m === 'GET' && existsSync(webDist)) {
        let f = join(webDist, p === '/' ? 'index.html' : p);
        if (!f.startsWith(webDist)) return json(res, 403, { error: 'forbidden' });
        if (!existsSync(f) || statSync(f).isDirectory()) f = join(webDist, 'index.html');
        res.writeHead(200, { 'content-type': MIME[extname(f)] ?? 'application/octet-stream' });
        return res.end(readFileSync(f));
      }
      return json(res, 404, { error: 'not found' });
    } catch (e) {
      if (e instanceof ExecError) return json(res, e.status, { success: false, code: e.code, error: e.message, ...e.detail });
      if (e instanceof IdentityError || e?.status) return json(res, e.status ?? 400, { error: e.message });
      return json(res, 500, { error: 'internal error' }); // never echo internals
    }
  }
  // Nothing a request does may take the process down: a rejection that escapes route() (a response already half sent, a write to a
  //  closed socket) ends that one response.
  const server = http.createServer((req, res) => {
    route(req, res).catch(() => {
      if (!res.headersSent) { try { json(res, 500, { error: 'internal error' }); return; } catch { /* fall through */ } }
      res.destroy();
    });
  });
  return {
    server, store, catalog, rec, execute, turn, agent, model, today,
    listen: (port = 0, host = '127.0.0.1') => new Promise((ok) => server.listen(port, host, () => ok(server.address().port))),
    close: () => new Promise((ok) => server.close(() => { store.close(); ok(); })),
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  // examples/mes/.env (copied from .env.example) is read here, on the command line only — never when a test or the demo imports
  //  createHost. Variables already set in the shell win over the file.
  const envFile = join(HERE, '..', '.env');
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const host = createHost();
  const port = await host.listen(Number(process.env.MES_PORT || 8800));
  console.log(`ActionGate reference MES · http://127.0.0.1:${port} · model ${host.model.name} · today ${host.today}`);
}
